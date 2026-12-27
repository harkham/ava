// A PDF from Markdown (pdf_creer): a letter, meeting notes. In pure JavaScript (pdfkit, standard fonts: nothing to
// install on the server). The Markdown recognized: headings (#, ##, ###), paragraphs, lists (- or 1.), bold (**…**),
// italic (*…* or _…_), code (`…`), horizontal rule (---). An A4 page, with the margins of a letter. The standard PDF
// fonts cover French (accents, « », ’, œ, €, …, —); the few characters they do not have (→, ✓, emoji…) are replaced
// with a readable equivalent rather than coming out as boxes.
import PDFDocument from 'pdfkit';

/** The characters outside basic Latin that the standard fonts know (WinAnsi encoding). */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const REPLACEMENTS: Record<string, string> = { '→': '->', '←': '<-', '⇒': '=>', '✓': 'v', '✔': 'v', '✗': 'x', '≥': '>=', '≤': '<=', '≠': '!=', '×': 'x', '\u202f': '\u00a0', '\t': '    ' };

const drawable = (char: string) => {
  const code = char.codePointAt(0)!;
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || char === '\n' || WIN_ANSI_EXTRA.has(char);
};

/** The text, with only characters the standard fonts can draw. */
export function printable(text: string): string {
  let out = '';
  // French quotation marks are not separated from their text at the end of a line (non-breaking space).
  const typographic = text.replace(/« /g, '«\u00a0').replace(/ »/g, '\u00a0»');
  for (const char of typographic) {
    const code = char.codePointAt(0)!;
    if (REPLACEMENTS[char] !== undefined) out += REPLACEMENTS[char];
    else if (drawable(char)) out += char;
    else if (/\p{Extended_Pictographic}/u.test(char) || code === 0xfe0f || code === 0x200d) continue;
    else {
      // An accented letter missing from the fonts (ř, ł, ğ…): without its accent rather than a “?”.
      const bare = char.normalize('NFD').replace(/\p{M}/gu, '');
      out += bare && [...bare].every(drawable) ? bare : '?';
    }
  }
  return out;
}

const FONT = { normal: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', boldItalic: 'Helvetica-BoldOblique', code: 'Courier' };

type Span = { text: string; bold: boolean; italic: boolean; code: boolean };

/** The pieces of a line: bold, italic, code. */
export function spans(line: string): Span[] {
  const result: Span[] = [];
  // Italic with _…_ only outside a word: jean_dupont@exemple.fr stays as is.
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|(?<![\p{L}\p{N}])_[^_\s][^_]*_(?![\p{L}\p{N}]))/gu;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index! > last) result.push({ text: line.slice(last, match.index), bold: false, italic: false, code: false });
    const token = match[0];
    if (token.startsWith('**')) result.push({ text: token.slice(2, -2), bold: true, italic: false, code: false });
    else if (token.startsWith('`')) result.push({ text: token.slice(1, -1), bold: false, italic: false, code: true });
    else result.push({ text: token.slice(1, -1), bold: false, italic: true, code: false });
    last = match.index! + token.length;
  }
  if (last < line.length) result.push({ text: line.slice(last), bold: false, italic: false, code: false });
  return result;
}

/** The PDF of a Markdown text. compress: false for the tests (readable text in the file). */
export function markdownToPdf(markdown: string, options: { title?: string; compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 64, bottom: 64, left: 66, right: 66 },
      compress: options.compress ?? true,
      info: { Title: printable(options.title ?? ''), Producer: 'Ava' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const write = (line: string, size: number, extra: { indent?: number; bullet?: string; gap?: number } = {}) => {
      const parts = spans(printable(line));
      const x = doc.page.margins.left + (extra.indent ?? 0);
      const width = doc.page.width - doc.page.margins.right - x;
      if (extra.bullet) doc.font(FONT.normal).fontSize(size).text(extra.bullet, x - 16, doc.y, { width: 16, continued: false, lineBreak: false });
      if (extra.bullet) doc.moveUp();
      parts.forEach((part, i) => {
        const font = part.code ? FONT.code : part.bold && part.italic ? FONT.boldItalic : part.bold ? FONT.bold : part.italic ? FONT.italic : FONT.normal;
        doc.font(font).fontSize(part.code ? size - 1 : size);
        const continued = i < parts.length - 1;
        // The position and width on the first piece only: the next ones continue the same line.
        if (i === 0) doc.text(part.text, x, doc.y, { width, continued, lineGap: 2.5 });
        else doc.text(part.text, { continued });
      });
      if (parts.length === 0) doc.text('', x);
      doc.moveDown(extra.gap ?? 0.5);
    };

    let paragraph: string[] = [];
    // A list ends with the same space as a paragraph (its items are closer together).
    let inList = false;
    const endList = () => {
      if (inList) doc.moveDown(0.25);
      inList = false;
    };
    // A line break in a paragraph is kept: a letter needs it (the signature, an address).
    const flush = () => {
      if (paragraph.length) write(paragraph.join('\n'), 11);
      paragraph = [];
    };
    for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.trimEnd();
      const heading = /^(#{1,3})\s+(.*)$/.exec(line);
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      const numberedItem = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      if (!bullet && !numberedItem) endList();
      if (!line.trim()) flush();
      else if (heading) {
        flush();
        doc.moveDown(0.3);
        write(`**${heading[2]}**`, heading[1]!.length === 1 ? 16 : heading[1]!.length === 2 ? 13.5 : 12, { gap: 0.35 });
      } else if (/^-{3,}$/.test(line.trim())) {
        flush();
        const y = doc.y + 4;
        doc.moveTo(doc.page.margins.left, y).lineTo(doc.page.width - doc.page.margins.right, y).lineWidth(0.6).strokeColor('#999999').stroke();
        doc.moveDown(0.8);
      } else if (bullet) {
        flush();
        write(bullet[1]!, 11, { indent: 16, bullet: '•', gap: 0.25 });
        inList = true;
      } else if (numberedItem) {
        flush();
        write(numberedItem[2]!, 11, { indent: 16, bullet: `${numberedItem[1]}.`, gap: 0.25 });
        inList = true;
      } else paragraph.push(line.trim());
    }
    flush();
    doc.end();
  });
}
