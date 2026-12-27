// The little of IMAP (RFC 3501) that Ava needs to read a mailbox: sign in, open the inbox read-only, search, fetch. Always
// over TLS. Nothing is ever changed on the server: EXAMINE opens the folder read-only, and BODY.PEEK does not mark a
// message as read.
import tls from 'node:tls';
import { t } from './language.ts';

export interface ImapServer {
  host: string;
  port: number;
  username: string;
  password: string;
}

/** A value of a response: a word, a text (quoted or literal), a list. */
type Value = string | Buffer | Value[];
/** A part of a command: as is, or a text that the user or the agent provides. */
type Piece = string | { text: string };

export class ImapError extends Error {
  /** “login” when the server refuses the username or the password. */
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/** Beyond this, a message is cut: its attachments are not read anyway. */
export const MAX_MESSAGE_BYTES = 15_000_000;
// Searching the text of a large mailbox takes time.
const TIMEOUT_MS = 45_000;
const WHOLE_SESSION_MS = 90_000;

// Replaceable: the tests connect to a fake server, without TLS.
let connect = (server: ImapServer): import('node:net').Socket => tls.connect({ host: server.host, port: server.port, servername: server.host });
export function setImapConnection(next: typeof connect): void {
  connect = next;
}

/** Reads the values of a response, with its literals already set aside (each “{n}” is followed by its bytes). */
function parseValues(data: Buffer): Value[] {
  let at = 0;
  const list = (closing: boolean): Value[] => {
    const values: Value[] = [];
    while (at < data.length) {
      const c = String.fromCharCode(data[at]!);
      const literal = c === '{' ? /^\{(\d+)\}\r\n/.exec(data.toString('latin1', at, at + 24)) : null;
      if (/\s/.test(c)) at++;
      else if (c === ')') {
        at++;
        if (closing) return values;
      } else if (c === '(') {
        at++;
        values.push(list(true));
      } else if (c === '"') {
        let text = '';
        for (at++; at < data.length && data[at] !== 0x22; at++) {
          if (data[at] === 0x5c) at++;
          text += String.fromCharCode(data[at]!);
        }
        at++;
        values.push(text);
      } else if (literal) {
        at += literal[0].length;
        values.push(data.subarray(at, at + Number(literal[1])));
        at += Number(literal[1]);
      } else {
        // A word. BODY[HEADER.FIELDS (FROM TO)] is only one, spaces included.
        let word = '';
        for (let depth = 0; at < data.length; at++) {
          const next = String.fromCharCode(data[at]!);
          if (depth === 0 && /[\s()"]/.test(next)) break;
          if (next === '[') depth++;
          if (next === ']') depth--;
          word += next;
        }
        values.push(word);
      }
    }
    return values;
  };
  return list(false);
}

export class Imap {
  private readonly socket: import('node:net').Socket;
  private buffer = Buffer.alloc(0);
  /** Received since the last read: joined only when a response can be complete (an email arrives in many pieces). */
  private chunks: Buffer[] = [];
  private received = 0;
  private needed = 0;
  private wake: (() => void) | undefined;
  private closed: Error | undefined;
  private tag = 0;

  constructor(server: ImapServer) {
    this.socket = connect(server);
    this.socket.setTimeout(TIMEOUT_MS, () => this.socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    this.socket.on('data', (chunk: Buffer) => {
      this.chunks.push(chunk);
      this.received += chunk.length;
      if (this.buffer.length + this.received >= this.needed) this.wake?.();
    });
    this.socket.on('error', (error) => {
      this.closed ??= error;
      this.wake?.();
    });
    this.socket.on('close', () => {
      this.closed ??= Object.assign(new Error('connection closed'), { code: 'ECONNRESET' });
      this.wake?.();
    });
  }

  close(): void {
    this.closed ??= new Error('closed');
    this.socket.destroy();
  }

  /** The next response: a line, with the literals it announces. */
  private async response(): Promise<Buffer> {
    for (;;) {
      if (this.chunks.length > 0) {
        this.buffer = Buffer.concat([this.buffer, ...this.chunks]);
        this.chunks = [];
        this.received = 0;
      }
      this.needed = 0;
      const end = this.endOfResponse();
      if (end > 0) {
        const response = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        return response;
      }
      if (this.closed) throw this.closed;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }

  private endOfResponse(): number {
    for (let from = 0; ; ) {
      const line = this.buffer.indexOf('\r\n', from);
      if (line < 0) return -1;
      const literal = /\{(\d+)\}$/.exec(this.buffer.toString('latin1', Math.max(from, line - 24), line));
      if (!literal) return line + 2;
      const size = Number(literal[1]);
      if (size > MAX_MESSAGE_BYTES * 2) throw new ImapError(t('The server announces a response that is too large.'), 'size');
      from = line + 2 + size;
      if (this.buffer.length < from) {
        this.needed = from;
        return -1;
      }
    }
  }

  async greeting(): Promise<void> {
    const text = (await this.response()).toString('latin1');
    if (!text.startsWith('* OK') && !text.startsWith('* PREAUTH')) throw new ImapError(text.trim(), 'greeting');
  }

  /** Sends a command and returns the untagged responses. A text goes in quotes, or as a literal if it has accents. */
  async command(...pieces: Piece[]): Promise<Array<{ line: string; values: Value[] }>> {
    const tag = `A${++this.tag}`;
    let pending = tag;
    for (const piece of pieces) {
      if (typeof piece === 'string') pending += ` ${piece}`;
      else if (/^[\x20-\x7e]*$/.test(piece.text)) pending += ` "${piece.text.replace(/["\\]/g, '\\$&')}"`;
      else {
        const bytes = Buffer.from(piece.text, 'utf8');
        this.socket.write(`${pending} {${bytes.length}}\r\n`);
        const answer = (await this.response()).toString('latin1');
        if (!answer.startsWith('+')) throw new ImapError(answer.replace(/^\S+\s+\S+\s*/, '').trim(), 'refused');
        this.socket.write(bytes);
        pending = '';
      }
    }
    this.socket.write(`${pending}\r\n`);
    const untagged: Array<{ line: string; values: Value[] }> = [];
    for (;;) {
      const response = await this.response();
      const line = response.toString('latin1', 0, Math.min(response.length, 1000)).split('\r\n')[0]!;
      if (line.startsWith('* ')) untagged.push({ line: line.slice(2), values: parseValues(response.subarray(2)) });
      else if (line.startsWith(`${tag} OK`)) return untagged;
      else if (line.startsWith(`${tag} `)) throw new ImapError(line.replace(/^\S+\s+\S+\s*/, '') || line, 'refused');
    }
  }
}

/** Opens a session, signs in, opens the inbox read-only, and always closes. */
export async function withInbox<T>(server: ImapServer, action: (imap: Imap, validity: string) => Promise<T>): Promise<T> {
  const imap = new Imap(server);
  const limit = setTimeout(() => imap.close(), WHOLE_SESSION_MS);
  try {
    await imap.greeting();
    try {
      await imap.command('LOGIN', { text: server.username }, { text: server.password });
    } catch (error) {
      if (error instanceof ImapError) throw new ImapError(error.message, 'login');
      throw error;
    }
    const opened = await imap.command('EXAMINE', 'INBOX');
    // The numbers of the messages are only valid with it: it changes if the mailbox is rebuilt.
    const validity = opened.map((r) => /\[UIDVALIDITY (\d+)\]/i.exec(r.line)?.[1]).find(Boolean) ?? '0';
    const result = await action(imap, validity);
    await imap.command('LOGOUT').catch(() => undefined);
    return result;
  } finally {
    clearTimeout(limit);
    imap.close();
  }
}

/** The attributes of each message of a FETCH, by name (“UID”, “FLAGS”, “BODY[]”). */
export function fetched(responses: Array<{ values: Value[] }>): Array<Map<string, Value>> {
  return responses.flatMap(({ values }) => {
    const [, kind, attributes] = values;
    if (kind !== 'FETCH' || !Array.isArray(attributes)) return [];
    const map = new Map<string, Value>();
    for (let i = 0; i + 1 < attributes.length; i += 2) {
      // “BODY[]<0>” when only the beginning was asked for; “BODY[HEADER.FIELDS (…)]” is found by its start.
      const name = String(attributes[i]).toUpperCase().replace(/<\d+>$/, '').replace(/^BODY\[HEADER.*/, 'HEADER');
      map.set(name, attributes[i + 1]!);
    }
    return [map];
  });
}
