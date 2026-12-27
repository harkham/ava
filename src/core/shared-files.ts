// Ava's shared folder: {{data}}/fichiers, the one of the “Files” MCP server (read, write text, search, move). Files are
// only put there on explicit request; any agent that has its tools sees it. Ava adds what the MCP server cannot do: add
// a binary file (a PDF), attach a file to an email, have Claude read a PDF, and manage the folder from the interface.
// It is included in the backup (src/core/backup.ts). No path leaves the folder: no “..”, no absolute path, no symbolic
// link that would lead elsewhere.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { t } from './language.ts';

export const MAX_SHARED_FILE_BYTES = 10 * 1024 * 1024;

export const sharedRoot = (): string => path.join(config.dataDir, 'fichiers');

/** A path relative to the shared folder, checked: it stays inside, even through symbolic links. */
export function resolveShared(relative: string, { mustExist = true } = {}): string {
  const clean = relative.trim().replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || path.isAbsolute(clean) || clean.split(/[/\\]/).includes('..')) {
    throw new Error(t('Path refused: “{relative}” (a path inside the shared folder, without “..”).', { relative }));
  }
  fs.mkdirSync(sharedRoot(), { recursive: true });
  const root = fs.realpathSync(sharedRoot());
  const target = path.resolve(root, clean);
  // The closest existing parent folder, resolved: a symbolic link to the outside is refused.
  let parent = path.dirname(target);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const real = fs.realpathSync(parent);
  const inside = (p: string) => p === root || p.startsWith(root + path.sep);
  if (!inside(real)) throw new Error(t('Path refused: “{relative}” leaves the shared folder.', { relative }));
  if (fs.existsSync(target)) {
    if (!inside(fs.realpathSync(target))) throw new Error(t('Path refused: “{relative}” leaves the shared folder.', { relative }));
  } else if (mustExist) {
    throw new Error(t('File not found in the shared folder: {clean}.', { clean }));
  }
  return target;
}

export function readShared(relative: string): { name: string; data: Buffer } {
  const file = resolveShared(relative);
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(t('“{relative}” is not a file.', { relative }));
  if (stat.size > MAX_SHARED_FILE_BYTES) throw new Error(t('“{relative}” is too large: 10 MB at most.', { relative }));
  return { name: path.basename(file), data: fs.readFileSync(file) };
}

/** Adds a file, without ever overwriting one (the résumé you put there, for example). Returns its relative path. */
export function depositShared(relative: string, data: Buffer): string {
  if (data.length > MAX_SHARED_FILE_BYTES) throw new Error(t('File too large: 10 MB at most.'));
  const file = resolveShared(relative, { mustExist: false });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, data, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(t('A file “{relative}” already exists in the shared folder: choose another name.', { relative }));
    throw error;
  }
  return path.relative(fs.realpathSync(sharedRoot()), file).split(path.sep).join('/');
}

export function deleteShared(relative: string): void {
  const file = resolveShared(relative);
  if (!fs.statSync(file).isFile()) throw new Error(t('“{relative}” is not a file.', { relative }));
  fs.rmSync(file);
}

export interface SharedEntry {
  path: string;
  size: number;
  modified: string;
}

/** All the files in the shared folder (subfolders included), from newest to oldest. */
export function listShared(limit = 500): SharedEntry[] {
  const root = sharedRoot();
  if (!fs.existsSync(root)) return [];
  const entries: SharedEntry[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entries.length >= limit) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const stat = fs.statSync(full);
        entries.push({ path: path.relative(root, full).split(path.sep).join('/'), size: stat.size, modified: stat.mtime.toISOString() });
      }
    }
  };
  walk(root);
  return entries.sort((a, b) => b.modified.localeCompare(a.modified));
}

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  ics: 'text/calendar',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The type of a file, from its extension. */
export function mediaTypeOf(name: string): string {
  return TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

export const isText = (mediaType: string) => mediaType.startsWith('text/') || mediaType === 'application/json' || mediaType === 'application/xml';
