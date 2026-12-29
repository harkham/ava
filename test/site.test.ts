// The website (site/), built as it is published: nothing missing, nothing loaded from elsewhere, and the installation
// commands of the README.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { buildSite } from '../scripts/site.ts';
import { ADDRESS, COMMANDS, LANGUAGES } from '../site/page.ts';

const root = path.resolve(import.meta.dirname, '..');
const folder = buildSite(fs.mkdtempSync(path.join(os.tmpdir(), 'ava-site-')));
after(() => fs.rmSync(folder, { recursive: true, force: true }));

const fileOf = (language: string) => path.join(folder, language === 'en' ? '' : language, 'index.html');
const pages = LANGUAGES.map((language) => ({ language, file: fileOf(language), html: fs.readFileSync(fileOf(language), 'utf8') }));
const attributes = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, 'g'))].map((m) => m[1]!);

test('site: every file a page or the style names was built, and every anchor exists', () => {
  for (const { language, file, html } of pages) {
    for (const link of [...attributes(html, 'src'), ...attributes(html, 'srcset'), ...attributes(html, 'href')]) {
      if (link.startsWith('https://')) continue;
      if (link.startsWith('#')) assert.ok(html.includes(` id="${link.slice(1)}"`), `${language}: ${link}`);
      else assert.ok(fs.existsSync(path.join(path.dirname(file), link, link.endsWith('/') ? 'index.html' : '')), `${language}: ${link}`);
    }
  }
  const css = fs.readFileSync(path.join(folder, 'style.css'), 'utf8');
  for (const [, link] of css.matchAll(/url\('([^']+)'\)/g)) assert.ok(fs.existsSync(path.join(folder, link!)), link);
  const image = /og:image" content="([^"]+)"/.exec(pages[0]!.html)![1]!;
  assert.ok(image.startsWith(ADDRESS) && fs.existsSync(path.join(folder, image.slice(ADDRESS.length))), image);
});

test('site: nothing is loaded from another site', () => {
  for (const { html } of pages) {
    const loaded = [...attributes(html, 'src'), ...attributes(html, 'srcset'), ...[...html.matchAll(/<link rel="(?:stylesheet|preload|icon)" href="([^"]+)"/g)].map((m) => m[1]!)];
    assert.ok(loaded.length > 5);
    assert.deepEqual(loaded.filter((link) => /^(https?:)?\/\//.test(link)), []);
  }
});

test('site: the installation commands are those of both READMEs', () => {
  for (const name of ['README.md', 'README.fr.md']) {
    assert.ok(fs.readFileSync(path.join(root, name), 'utf8').includes(`\`\`\`bash\n${COMMANDS.join('\n')}\n\`\`\``), name);
  }
  for (const { html } of pages) assert.ok(html.includes(COMMANDS.join('\n')));
});

test('site: the languages have the same structure, and each image a description in its language', () => {
  const [english, ...others] = pages.map(({ html }) => ({ tags: [...html.matchAll(/<\/?([a-z][a-z0-9]*)/g)].map((m) => m[1]).join(' '), alts: attributes(html, 'alt') }));
  for (const other of others) {
    assert.equal(other.tags, english!.tags);
    assert.equal(other.alts.length, english!.alts.length);
    other.alts.forEach((alt, i) => assert.ok(alt && alt !== english!.alts[i], alt));
  }
});
