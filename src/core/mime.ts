// Reading an email as it travels (RFC 5322 and MIME): its headers, its text and the list of its attachments. Written to be
// tolerant: an odd or truncated message gives what can be read, never an error. The text comes from outside: it is data,
// and the tools that return it are marked as such (external).
import { t } from './language.ts';

export interface MimePart {
  /** In lowercase: “text/plain”, “multipart/mixed”. */
  type: string;
  charset?: string;
  filename?: string;
  /** Shown inside the text (a logo), not a real attachment. */
  inline?: boolean;
  /** Decoded (base64, quoted-printable); missing when only its size is known. */
  data?: Buffer;
  size: number;
  parts: MimePart[];
}

export type Headers = Map<string, string>;

const latin = (data: Buffer) => data.toString('latin1');

/**
 * The bytes in text. UTF-8 first, whatever is announced: a text in another charset that has accents is almost never valid
 * UTF-8, and Gmail returns texts already converted. Except for the charsets written with ASCII bytes only.
 */
export function decodeText(data: Buffer, charset = 'utf-8'): string {
  const name = charset.trim().toLowerCase();
  for (const label of /^(iso-2022|utf-16)/.test(name) ? [name, 'utf-8'] : ['utf-8', name]) {
    try {
      return new TextDecoder(label, { fatal: true }).decode(data);
    } catch {
      // Unknown charset, or invalid bytes: the next one.
    }
  }
  return new TextDecoder('windows-1252').decode(data);
}

const quotedPrintable = (text: string): Buffer =>
  Buffer.from(text.replace(/[ \t]+$/gm, '').replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1');

/** “=?UTF-8?Q?Pr=C3=A9nom?=”: the encoded words of a header. */
export function decodeWords(value: string): string {
  return value
    // The space between two encoded words is not part of the text.
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (_, charset: string, kind: string, text: string) =>
      decodeText(kind.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : quotedPrintable(text.replaceAll('_', ' ')), charset),
    );
}

/** A header's own text, on one line. An unencoded accent is read as UTF-8, or as Latin-1. */
const clean = (raw: string) => decodeWords(decodeText(Buffer.from(raw, 'latin1'))).replace(/\s+/g, ' ').trim();

/** The first of each header, with a lowercase name. Raw: decoded by clean(), or by parameter() for the structured ones. */
export function parseHeaders(raw: string): Headers {
  const headers: Headers = new Map();
  // A line that starts with a space continues the previous one.
  for (const line of raw.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':');
    const name = line.slice(0, at).trim().toLowerCase();
    if (at > 0 && !headers.has(name)) headers.set(name, line.slice(at + 1).trim());
  }
  return headers;
}

export const header = (headers: Headers, name: string): string => clean(headers.get(name) ?? '');

/** A parameter of a header: charset="utf-8", filename="cv.pdf", filename*=UTF-8''r%C3%A9sum%C3%A9.pdf, filename*0="…". */
function parameter(value: string, name: string): string | undefined {
  const found = [...value.matchAll(new RegExp(`;\\s*${name}(\\*\\d+)?(\\*)?\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]*))`, 'gi'))];
  if (found.length === 0) return undefined;
  const text = found.map((m) => (m[3] ?? m[4] ?? '').replace(/\\(.)/g, '$1')).join('');
  if (!found.some((m) => m[2])) return clean(text);
  const [, charset = 'utf-8', encoded = text] = /^([^']*)'[^']*'(.*)$/s.exec(text) ?? [];
  return decodeText(Buffer.from(encoded.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1'), charset);
}

/** What the headers of a part say about it. */
export function describePart(headers: Headers): Pick<MimePart, 'type' | 'charset' | 'filename' | 'inline'> {
  const contentType = headers.get('content-type') ?? 'text/plain';
  const disposition = headers.get('content-disposition') ?? '';
  const filename = parameter(disposition, 'filename') ?? parameter(contentType, 'name');
  const charset = parameter(contentType, 'charset');
  return {
    type: contentType.split(';')[0]!.trim().toLowerCase() || 'text/plain',
    ...(charset ? { charset } : {}),
    ...(filename ? { filename } : {}),
    ...(/^inline/i.test(disposition) || headers.has('content-id') ? { inline: true } : {}),
  };
}

/** The part between its headers and its end; a multipart is split along its boundary. */
function parsePart(raw: string, depth: number): { headers: Headers; part: MimePart } {
  const gap = /\r?\n\r?\n/.exec(raw);
  const starts = /^\r?\n/.exec(raw);
  const head = starts ? '' : raw.slice(0, gap?.index ?? raw.length);
  const body = starts ? raw.slice(starts[0].length) : gap ? raw.slice(gap.index + gap[0].length) : '';
  const headers = parseHeaders(head);
  const about = describePart(headers);
  const boundary = about.type.startsWith('multipart/') ? parameter(headers.get('content-type')!, 'boundary') : undefined;
  if (boundary && depth < 20) {
    const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The text before the first line and after the last one is not part of the message.
    const [, ...inside] = `\n${body}`.split(new RegExp(`\\r?\\n--${escaped}(?=--|[ \\t]*\\r?\\n|[ \\t]*$)`));
    const parts = inside.filter((text) => !text.startsWith('--')).map((text) => parsePart(text.replace(/^[ \t]*\r?\n/, ''), depth + 1).part);
    return { headers, part: { ...about, size: body.length, parts } };
  }
  const encoding = (headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  const data = encoding === 'base64' ? Buffer.from(body, 'base64') : encoding === 'quoted-printable' ? quotedPrintable(body) : Buffer.from(body, 'latin1');
  return { headers, part: { ...about, data, size: data.length, parts: [] } };
}

export const parseMessage = (raw: Buffer): { headers: Headers; part: MimePart } => parsePart(latin(raw), 0);

// Those of Latin-1, in order from 160, then the most common others.
const ENTITIES = new Map<string, number>([
  ...`nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil
    sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute
    Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc
    atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide
    oslash ugrave uacute ucirc uuml yacute thorn yuml`
    .split(/\s+/)
    .map((name, i): [string, number] => [name, 160 + i]),
  ...Object.entries({
    amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, OElig: 338, oelig: 339, ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218,
    ldquo: 8220, rdquo: 8221, bdquo: 8222, bull: 8226, hellip: 8230, euro: 8364, trade: 8482, larr: 8592, rarr: 8594, zwnj: 8204, zwj: 8205,
  }),
]);
export const decodeEntities = (text: string): string =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]*));/gi, (all, dec?: string, hex?: string, name?: string) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : ENTITIES.get(name!);
    if (code === undefined) return all;
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });

/** The text of an HTML email: its lines, its list items, and the address of each link next to its words. */
export function htmlText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi, (_, a: string | undefined, b: string | undefined, words: string) => {
      const url = a ?? b ?? '';
      return /^https?:/i.test(url) && !words.includes(url) && words.replace(/<[^>]*>|\s/g, '') ? `${words} (${url})` : words;
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|tr|table|ul|ol|h[1-6]|blockquote|section|article|header|footer)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return tidy(decodeEntities(text));
}

// Newsletters fill their preview with invisible characters.
const tidy = (text: string) =>
  text
    .replace(/[\u200b-\u200f\u2060\ufeff\u034f\u00ad]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const isAttachment = (part: MimePart) => part.parts.length === 0 && !part.type.startsWith('multipart/') && (!!part.filename || !/^text\//.test(part.type));

/** The text to read: the plain text if there is one, otherwise that of the HTML version. */
export function textOf(part: MimePart): string {
  if (isAttachment(part)) return '';
  if (part.parts.length > 0) {
    if (part.type === 'multipart/alternative') {
      const plain = part.parts.find((p) => p.type === 'text/plain' && textOf(p));
      return plain ? textOf(plain) : (part.parts.map(textOf).filter(Boolean).at(-1) ?? '');
    }
    return part.parts.map(textOf).filter(Boolean).join('\n\n');
  }
  if (!part.data) return '';
  const text = decodeText(part.data, part.charset);
  return part.type === 'text/html' ? htmlText(text) : tidy(text);
}

/** The attachments, without the images shown inside the text. */
export function attachmentsOf(part: MimePart): Array<{ name: string; type: string; size: number }> {
  if (part.parts.length > 0) return part.parts.flatMap(attachmentsOf);
  if (!isAttachment(part) || (part.inline && part.type.startsWith('image/'))) return [];
  return [{ name: part.filename ?? t('(unnamed)'), type: part.type, size: part.size }];
}
