// The text of a Word file (.docx), for drive_lire: a CV, a letter. A .docx is a zip archive of XML files; the text is
// in word/document.xml (with the headers and footers next to it). Read here with zlib, without a dependency: paragraphs
// become lines, so do table cells, and formatting and images are ignored.
import zlib from 'node:zlib';
import { t } from './language.ts';

/**
 * The most allowed, once decompressed, for one file of the archive: a booby-trapped document does not fill the memory.
 */
const MAX_INFLATED_BYTES = 20_000_000;

const unreadable = () => new Error(t('Unreadable Word file (not a valid .docx, or protected by a password).'));

/** The files of a zip archive, by name, read on demand (“stored” and “deflate” methods, without zip64). */
function readZip(zip: Buffer): Map<string, () => Buffer> {
  // The end of the central directory: in the last 22 bytes, plus a comment of at most 65,535 bytes.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw unreadable();
  const files = new Map<string, () => Buffer>();
  let p = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw unreadable();
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const name = zip.toString('utf8', p + 46, p + 46 + zip.readUInt16LE(p + 28));
    const header = zip.readUInt32LE(p + 42);
    files.set(name, () => {
      if (header + 30 > zip.length || zip.readUInt32LE(header) !== 0x04034b50) throw unreadable();
      const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_INFLATED_BYTES });
      throw unreadable();
    });
    p += 46 + zip.readUInt16LE(p + 28) + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return files;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoder = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (everything, name: string) =>
    name.startsWith('#x') || name.startsWith('#X')
      ? String.fromCodePoint(parseInt(name.slice(2), 16))
      : name.startsWith('#')
        ? String.fromCodePoint(Number(name.slice(1)))
        : (ENTITIES[name] ?? everything),
  );

/** The text of one part of the document (document.xml, a header…): the text of the “runs”, line breaks and tabs. */
function xmlText(xml: string): string {
  // A text box is written twice (modern version, and fallback for old versions of Word): only the first is read.
  const withoutFallback = xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');
  let text = '';
  for (const [everything, content] of withoutFallback.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>|<\/w:p>|<\/w:tr>/g)) {
    if (content !== undefined) text += decoder(content);
    else if (everything === '<w:tab/>') text += '\t';
    else text += '\n';
  }
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The text of a .docx: the body, then the headers and footers if they have any (often the name and contact details of a
 * CV).
 */
export function docxText(file: Buffer): string {
  const parts = readZip(file);
  const body = parts.get('word/document.xml');
  if (!body) throw unreadable();
  const margins = [...parts.keys()]
    .filter((name) => /^word\/(header|footer)\d*\.xml$/.test(name))
    .sort()
    .map((name) => xmlText(parts.get(name)!().toString('utf8')))
    .filter((t, i, all) => t && all.indexOf(t) === i);
  const text = xmlText(body().toString('utf8'));
  return margins.length ? t('{text}\n\nHeaders and footers:\n{margins}', { text, margins: margins.join('\n') }) : text;
}
