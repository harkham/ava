// The documentation: the installation guide says the same thing in each language, and no link leads nowhere, in the
// Markdown files or from the interface.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fr } from '../languages/fr/interface.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const FENCE = /^ *```.*\n[\s\S]*?^ *```$/gm;

/** The anchor GitHub gives to a heading: accents stay, punctuation goes. */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
const headings = (file: string) => [...read(file).replace(FENCE, '').matchAll(/^(#+) (.+)$/gm)].map((m) => ({ level: m[1]!.length, text: m[2]! }));
const anchors = (file: string) => headings(file).map((h) => anchor(h.text));

const GUIDES = ['docs/installation.md', 'docs/installation.fr.md'];

/** What a translation never changes, section by section: the commands, the names in `code` and the addresses. */
const unchanged = (file: string) =>
  read(file).split(/^(?=#+ [^\n]+$)/m).slice(1).map((section) => ({
    level: /^#+/.exec(section)![0],
    commands: section.match(FENCE) ?? [],
    names: [...new Set(section.replace(FENCE, '').match(/`[^`\n]+`/g))].sort(),
    addresses: [...new Set(section.match(/https?:\/\/[^\s)`|,]+/g))].sort(),
  }));

test('installation guide: the same sections in each language, with the same commands, names and addresses', () => {
  const [english, french] = GUIDES.map(unchanged);
  assert.equal(french!.length, english!.length);
  english!.forEach((section, i) => assert.deepEqual(french![i], section, headings(GUIDES[0]!)[i]!.text));
});

test('installation guide: the contents list every section, in order', () => {
  for (const file of GUIDES) {
    const contents = [...read(file).split(/^## /m)[0]!.matchAll(/^- \[(.+)\]\(#(.+)\)$/gm)].map((m) => [m[1], m[2]]);
    assert.deepEqual(contents, headings(file).filter((h) => h.level === 2).map((h) => [h.text, anchor(h.text)]), file);
  }
});

test('documentation: every link leads to a file and a section that exist', () => {
  const files = ['.', 'docs', 'deploy'].flatMap((folder) => fs.readdirSync(path.join(root, folder)).filter((f) => f.endsWith('.md')).map((f) => path.join(folder, f)));
  // The changelog is written by Release Please.
  for (const file of files.filter((f) => f !== 'CHANGELOG.md')) {
    const text = read(file).replace(FENCE, '');
    for (const [, link] of text.matchAll(/(?:\]\(|(?:href|src|srcset)=")([^)"\s]+)/g)) {
      if (/^[a-z]+:/.test(link!)) continue;
      const [target, section] = link!.split('#');
      const to = target ? path.join(path.dirname(file), target) : file;
      assert.ok(fs.existsSync(path.join(root, to)), `${file}: ${link}`);
      if (section) assert.ok(anchors(to).includes(section), `${file}: ${link}`);
    }
  }
});

test('interface: its links to the installation guide open a section that exists, in the language of the reader', () => {
  const links = Object.entries(fr).filter(([key]) => key.startsWith('installation.md#')) as Array<[string, string]>;
  assert.ok(links.length > 0);
  for (const link of links.flat()) {
    const [file, section] = link.split('#');
    assert.ok(anchors(`docs/${file}`).includes(section!), link);
  }
  assert.ok(links.every(([, french]) => french.startsWith('installation.fr.md#')));
});
