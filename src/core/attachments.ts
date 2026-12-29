// The files attached to a chat message. They are sent once to the Files API of the current provider, then the harness
// puts them in the message by their file_id: the conversation keeps only this reference, not megabytes of base64 sent
// again with every message. Ava keeps a copy: if the conversation continues with another provider, the file is sent
// there in turn (filesFor). A server of yours has no Files API: it receives the content itself, each time. Everything is
// deleted, here and on their side, with the conversation.
import crypto from 'node:crypto';
import { toFile } from '@anthropic-ai/sdk';
import { anthropicClient } from './anthropic.ts';
import { db, now } from './db.ts';
import { isServer, PROVIDER_NAME, providerOf, splitModel, type ModelSource, type Provider } from './llm.ts';
import { serverModel } from './model-servers.ts';
import { openaiClient } from './openai.ts';
import type { Attachment, BetaContentBlockParam, BetaMessageParam } from './types.ts';
import { t } from './language.ts';

/** A file received from the interface, not sent yet. */
export interface IncomingFile {
  name: string;
  /** The type given by the browser (sometimes empty: the extension is then used). */
  type: string;
  data: Buffer;
}

/** Per message. The request body (in base64) is kept in memory while it is being sent: stay reasonable. */
export const MAX_FILES = 10;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};
/** Read as text. A document block only accepts PDF or text/plain: they are sent as text/plain. */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'html']);

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** How the API will read the file, or null if it is not supported (Word, Excel…: convert to PDF first). */
export function kindOf(name: string, type: string): Pick<Attachment, 'kind' | 'mediaType'> | null {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const mediaType = type || TYPE_BY_EXTENSION[extension] || '';
  if (IMAGE_TYPES.has(mediaType)) return { kind: 'image', mediaType };
  if (mediaType === 'application/pdf') return { kind: 'document', mediaType };
  if (mediaType.startsWith('text/') || mediaType === 'application/json' || TEXT_EXTENSIONS.has(extension)) {
    return { kind: 'document', mediaType: 'text/plain' };
  }
  return null;
}

/**
 * Rejects right away what the API will not read: called before anything is sent, so a rejection leaves nothing at
 * Anthropic.
 */
export function checkFiles(files: IncomingFile[]): void {
  if (files.length > MAX_FILES) throw badRequest(t('{max_files} files at most per message.', { max_files: MAX_FILES }));
  for (const file of files) {
    if (file.data.length === 0) throw badRequest(t('{name} is empty.', { name: file.name }));
    if (!kindOf(file.name, file.type)) {
      throw badRequest(t('{name}: unsupported type. Images (JPEG, PNG, GIF, WebP), PDFs and text files only.', { name: file.name }));
    }
  }
  const total = files.reduce((sum, file) => sum + file.data.length, 0);
  if (total > MAX_TOTAL_BYTES) throw badRequest(t('Files too large: {max_total_bytes} MB at most per message.', { max_total_bytes: MAX_TOTAL_BYTES / 1024 / 1024 }));
}

/** Rejects what this model cannot read, before the message leaves: the models of your servers only know text and images. */
export function checkFilesFor(model: string, files: IncomingFile[]): void {
  if (!isServer(providerOf(model))) return;
  const { name } = splitModel(model)!;
  for (const file of files) {
    const { kind, mediaType } = kindOf(file.name, file.type)!;
    if (kind === 'image' && serverModel(model)?.images === false) throw badRequest(t('{name}: {model} cannot see images. Choose another model to send it.', { name: file.name, model: name }));
    if (mediaType === 'application/pdf') throw badRequest(t('{name}: {model} cannot read PDFs. Choose a Claude or OpenAI model to send it, or paste its text.', { name: file.name, model: name }));
  }
}

const TEXT = 'text/plain';

/** Sends a file to a provider and returns its identifier there. */
async function send(provider: Provider, name: string, mediaType: string, data: Uint8Array): Promise<string> {
  const file = await toFile(data, name, { type: mediaType });
  if (provider === 'anthropic') return (await anthropicClient().files.upload({ file })).id;
  return (await openaiClient().files.create({ file, purpose: mediaType.startsWith('image/') ? 'vision' : 'user_data' })).id;
}

/** Sends the files to the provider and keeps a copy of them. If one fails, those already sent are deleted. */
export async function uploadFiles(files: IncomingFile[], source: ModelSource = 'anthropic'): Promise<Attachment[]> {
  const uploaded: Attachment[] = [];
  try {
    for (const file of files) {
      const { kind, mediaType } = kindOf(file.name, file.type)!;
      // OpenAI chooses how to read a file from its extension, and does not know them all: a text file goes there
      // directly in the message (filesFor), without an upload.
      const provider = isServer(source) || (source === 'openai' && mediaType === TEXT) ? null : source;
      const fileId = provider ? await send(provider, file.name, mediaType, file.data) : `hive_${crypto.randomUUID()}`;
      uploaded.push({ fileId, name: file.name, mediaType, kind, size: file.data.length });
      db()
        .prepare('INSERT OR REPLACE INTO file_copies (file_id, provider, name, media_type, data) VALUES (?, ?, ?, ?, ?)')
        .run(fileId, provider ?? 'hive', file.name, mediaType, file.data);
    }
    return uploaded;
  } catch (error) {
    await deleteFiles(uploaded.map((a) => a.fileId));
    throw error;
  }
}

/**
 * The messages, with files the model can read: the identifier of its provider (the file is sent to it if it does not have
 * it), or the content itself (a text for OpenAI, everything for your servers). The stored history does not change.
 */
export async function filesFor(source: ModelSource, messages: BetaMessageParam[]): Promise<BetaMessageParam[]> {
  const result: BetaMessageParam[] = [];
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      result.push(message);
      continue;
    }
    const content: BetaContentBlockParam[] = [];
    for (const block of message.content) {
      content.push((block.type === 'image' || block.type === 'document') && block.source.type === 'file' ? await blockFor(source, block, block.source.file_id) : block);
    }
    result.push({ ...message, content });
  }
  return result;
}

async function blockFor(source: ModelSource, block: Extract<BetaContentBlockParam, { type: 'image' | 'document' }>, fileId: string): Promise<BetaContentBlockParam> {
  const copy = db().prepare('SELECT provider, name, media_type, data FROM file_copies WHERE file_id = ?').get(fileId) as
    | { provider: string; name: string; media_type: string; data: Uint8Array }
    | undefined;
  if (!copy) {
    // Attached before Ava kept copies: it exists only at Anthropic.
    if (source === 'anthropic') return block;
    const name = (block.type === 'document' && block.title) || t('an image');
    return { type: 'text', text: t('[Attached file: {name}. It was sent to another provider and can no longer be read here: ask the user to attach it again if you need it.]', { name }) };
  }
  if (source !== 'anthropic' && copy.media_type === TEXT) {
    return { type: 'document', source: { type: 'text', media_type: TEXT, data: Buffer.from(copy.data).toString('utf8') }, title: copy.name };
  }
  if (isServer(source)) return { ...block, source: { type: 'base64', media_type: copy.media_type, data: Buffer.from(copy.data).toString('base64') } } as BetaContentBlockParam;
  const provider = source;
  if (copy.provider === provider) return block;
  const twin = db().prepare('SELECT remote_id FROM file_twins WHERE file_id = ? AND provider = ?').get(fileId, provider) as { remote_id: string } | undefined;
  let remoteId = twin?.remote_id;
  if (!remoteId) {
    remoteId = await send(provider, copy.name, copy.media_type, copy.data);
    db().prepare('INSERT INTO file_twins (file_id, provider, remote_id) VALUES (?, ?, ?)').run(fileId, provider, remoteId);
  }
  return { ...block, source: { type: 'file', file_id: remoteId } } as BetaContentBlockParam;
}

/** Deletes files, here and at the providers. A failure there blocks nothing: it is reported in the server logs. */
export async function deleteFiles(fileIds: string[]): Promise<void> {
  const remotes: Array<{ provider: Provider; id: string }> = [];
  for (const fileId of fileIds) {
    const copy = db().prepare('SELECT provider FROM file_copies WHERE file_id = ?').get(fileId) as { provider: string } | undefined;
    if (copy?.provider !== 'hive') remotes.push({ provider: (copy?.provider as Provider | undefined) ?? 'anthropic', id: fileId });
    const twins = db().prepare('SELECT provider, remote_id FROM file_twins WHERE file_id = ?').all(fileId) as Array<{ provider: Provider; remote_id: string }>;
    remotes.push(...twins.map((t) => ({ provider: t.provider, id: t.remote_id })));
    db().prepare('DELETE FROM file_copies WHERE file_id = ?').run(fileId);
  }
  await Promise.all(
    remotes.map(async ({ provider, id }) => {
      try {
        await (provider === 'anthropic' ? anthropicClient().files.delete(id) : openaiClient().files.delete(id));
      } catch (error) {
        console.error(t('[files] {id} not deleted at {provider_name}: {message}', { id, provider_name: PROVIDER_NAME[provider], message: error instanceof Error ? error.message : String(error) }));
      }
    }),
  );
}

export function saveAttachments(runId: number, attachments: Attachment[]): void {
  const insert = db().prepare(
    'INSERT INTO attachments (run_id, file_id, name, media_type, kind, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const a of attachments) insert.run(runId, a.fileId, a.name, a.mediaType, a.kind, a.size, now());
}

export function attachmentsOf(runId: number): Attachment[] {
  const rows = db()
    .prepare('SELECT file_id, name, media_type, kind, size FROM attachments WHERE run_id = ? ORDER BY id')
    .all(runId) as Array<{ file_id: string; name: string; media_type: string; kind: Attachment['kind']; size: number }>;
  return rows.map((r) => ({ fileId: r.file_id, name: r.name, mediaType: r.media_type, kind: r.kind, size: r.size }));
}

/**
 * Deletes the files of a conversation, at the providers and here: call it before deleting the conversation. They are
 * found through its runs, not its history: a message that failed left nothing in the history, but its files were indeed
 * sent.
 */
export async function deleteConversationFiles(conversationId: number): Promise<void> {
  const rows = db()
    .prepare('SELECT a.file_id FROM attachments a JOIN runs r ON r.id = a.run_id WHERE r.conversation_id = ?')
    .all(conversationId) as Array<{ file_id: string }>;
  await deleteFiles(rows.map((r) => r.file_id));
  db().prepare('DELETE FROM attachments WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)').run(conversationId);
}
