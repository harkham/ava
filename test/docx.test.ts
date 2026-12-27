// Tests reading the text of a Word file (.docx), on archives built here: no real file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { docxText } from '../src/core/docx.ts';

/** A minimal zip archive: each file compressed (deflate), or stored as is if its name ends with “!”. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let shift = 0;
  for (const [key, content] of Object.entries(files)) {
    const stored = key.endsWith('!');
    const name = Buffer.from(stored ? key.slice(0, -1) : key);
    const raw = Buffer.from(content);
    const data = stored ? raw : zlib.deflateRawSync(raw);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(stored ? 0 : 8, 4);
    common.writeUInt32LE(zlib.crc32(raw), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, name, data]);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    common.copy(entry, 6, 0, 26);
    entry.writeUInt32LE(shift, 42);
    central.push(Buffer.concat([entry, name]));
    locals.push(local);
    shift += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(shift, 16);
  return Buffer.concat([...locals, directory, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const body = (xml: string) => `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${xml}</w:body></w:document>`;
const para = (...runs: string[]) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${runs.join('')}</w:p>`;
const run = (text: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

test('docx: paragraphs, tabs, line breaks, entities and table; the headers at the end, without duplicates', () => {
  const file = zip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': body(
      para(run('Développeuse web')) +
        para(run('Profil :'), '<w:r><w:tab/></w:r>', run('TypeScript &amp; React &lt;full-stack&gt;'), '<w:r><w:br/></w:r>', run('Angers, l&#8217;Ardèche, caf&#xE9;')) +
        `<w:tbl><w:tr><w:tc>${para(run('2022–2026'))}</w:tc><w:tc>${para(run('Lead dev'))}</w:tc></w:tr></w:tbl>` +
        para('<w:r><w:br w:type="page"/></w:r>', run('Langues')),
    ),
    'word/header1.xml': `<w:hdr ${W}>${para(run('Camille Exemple — camille@exemple.fr'))}</w:hdr>`,
    'word/header2.xml': `<w:hdr ${W}>${para(run('Camille Exemple — camille@exemple.fr'))}</w:hdr>`,
    'word/footer1.xml': `<w:ftr ${W}>${para()}</w:ftr>`,
  });
  assert.equal(
    docxText(file),
    'Développeuse web\nProfil :\tTypeScript & React <full-stack>\nAngers, l’Ardèche, café\n2022–2026\nLead dev\n\nLangues\n\nHeaders and footers:\nCamille Exemple — camille@exemple.fr',
  );
});

test('docx: a text box written twice (modern version and fallback) comes out only once; a file stored without compression can be read too', () => {
  const zone = (text: string) =>
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:txbxContent>${para(run(text))}</w:txbxContent></mc:Choice>` +
    `<mc:Fallback><w:pict><v:textbox><w:txbxContent>${para(run(text))}</w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const file = zip({ 'word/document.xml!': body(`<w:p>${zone('Contact : 06 00 00 00 00')}</w:p>`) });
  assert.equal(docxText(file), 'Contact : 06 00 00 00 00');
});

test('docx: an invalid archive, or one without a document, is rejected with a clear message', () => {
  assert.throws(() => docxText(Buffer.from('PK pas une vraie archive')), /Unreadable Word file/);
  assert.throws(() => docxText(zip({ 'autre.xml': '<x/>' })), /Unreadable Word file/);
});
