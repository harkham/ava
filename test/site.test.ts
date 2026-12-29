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

test('site: the commands match both READMEs and the source archive matches the release', () => {
  for (const name of ['README.md', 'README.fr.md']) {
    assert.ok(fs.readFileSync(path.join(root, name), 'utf8').includes(`\`\`\`bash\n${COMMANDS.join('\n')}\n\`\`\``), name);
  }
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const { html } of pages) {
    assert.ok(html.includes(COMMANDS.join('\n')));
    assert.ok(attributes(html, 'href').includes(`https://github.com/harkham/ava/archive/refs/tags/v${version}.zip`));
  }
});

test('site: the languages have the same structure, and each image a description in its language', () => {
  const [english, ...others] = pages.map(({ html }) => ({ tags: [...html.matchAll(/<\/?([a-z][a-z0-9]*)/g)].map((m) => m[1]).join(' '), alts: attributes(html, 'alt') }));
  for (const other of others) {
    assert.equal(other.tags, english!.tags);
    assert.equal(other.alts.length, english!.alts.length);
    other.alts.forEach((alt, i) => assert.ok(alt && alt !== english!.alts[i], alt));
  }
});

test('site: every script that another one imports was built', () => {
  const scripts = fs.readdirSync(folder).filter((name) => name.endsWith('.js'));
  assert.ok(scripts.length > 3);
  for (const name of scripts) {
    const code = fs.readFileSync(path.join(folder, name), 'utf8');
    for (const [, imported] of code.matchAll(/^import .* from '\.\/([^']+)';$/gm)) assert.ok(scripts.includes(imported!), `${name}: ${imported}`);
    // The page allows no style written in the HTML, and no script from elsewhere.
    assert.doesNotMatch(code, /https?:\/\/|innerHTML/, name);
  }
});

test('site: the hive has a scene for each stop of the day', () => {
  const scenes = [...fs.readFileSync(path.join(root, 'site/day.js'), 'utf8').matchAll(/^ {4}\['(\w+)', async/gm)];
  for (const { language, html } of pages) {
    const stops = [...html.matchAll(/<li data-who="[^"]+"><time datetime="([^"]+)"/g)].map(([, hour]) => hour);
    assert.equal(stops.length, scenes.length, language);
    // The shortcuts precede the animation and name the use cases, even on a small screen.
    const shortcuts = html.slice(html.indexOf('<div class="hours '), html.indexOf('<div class="day-stage">'));
    const hours = [...shortcuts.matchAll(/<button class="hour"[^>]*><i><\/i><strong>([^<]+)<\/strong><span>.*?<\/svg>([^<]+)<\/span>/g)];
    assert.deepEqual(hours.map(([, hour]) => hour), stops, language);
    assert.equal(new Set(hours.map(([, , label]) => label)).size, stops.length, language);
    assert.ok(html.includes(`<p class="clock" aria-hidden="true">${stops[0]}</p>`), language);
  }
});

test('site: the door of the vault has a bolt for each lock', () => {
  for (const { language, html } of pages) {
    const locks = /<ol class="locks">([\s\S]*?)<\/ol>/.exec(html)![1]!;
    assert.equal([...locks.matchAll(/<li>/g)].length, 6, language);
    assert.equal([...html.matchAll(/<g class="bolt">/g)].length, 6, language);
  }
});

test('site: the agents to start with are those of the library, with their cap', () => {
  const library = [...fs.readFileSync(path.join(root, 'src/core/templates.ts'), 'utf8').matchAll(/^ {4}name: '([^']+)',[\s\S]*?^ {4}monthlyBudget: (\d+),/gm)].map(([, name, cap]) => `${name} ${cap}`);
  const shown = [...pages[0]!.html.matchAll(/<h3>([^<]+)<\/h3><p>[^<]+<\/p><p class="when">[^<]+<span>\$(\d+) a month/g)].map(([, name, cap]) => `${name} ${cap}`);
  assert.ok(library.length >= 7);
  assert.deepEqual(shown.toSorted(), library.toSorted());
});

test('site: the bar goes from one language to the other', () => {
  const [english, french] = pages.map(({ html }) => /<nav class="languages"[^>]*>(.*?)<\/nav>/.exec(html)![1]!);
  assert.match(english!, /href="\.\/" lang="en"[^>]* aria-current="page">EN<.*href="fr\/" lang="fr"[^>]*>FR</);
  assert.match(french!, /href="\.\.\/" lang="en"[^>]*>EN<.*href="\.\/" lang="fr"[^>]* aria-current="page">FR</);
});

test('site: the window starts with an agent that waits for nobody, then shows requests', () => {
  for (const { language, html } of pages) {
    const scenes = html.split('<div class="talk" id="scene-').slice(1).map((s) => s.slice(0, s.indexOf('<section')));
    assert.deepEqual(scenes.map((s) => s.includes('data-do="accept"')), [false, true, true, true, true], language);
    const ids = scenes.map((s) => s.split('"')[0]);
    assert.deepEqual(ids, ['news', 'call', 'sms', 'agent', 'mail'], language);
    for (const target of attributes(html, 'data-scene')) assert.ok(ids.includes(target), target);
    assert.match(html, /href="#try" data-scene="call"/);
    assert.match(scenes[0]!, /data-scene="call"/);
    assert.match(scenes[1]!, /phone_call[\s\S]*data-scene="sms"/);
    assert.match(scenes[2]!, /phone_sms/);
    const phone = /<section class="pocket" id="phone">([\s\S]*?)<\/section>/.exec(html)![1]!;
    assert.match(phone, /ElevenLabs[\s\S]*Twilio/);
    assert.ok(attributes(phone, 'href').includes('#install'));
    assert.ok(attributes(phone, 'href').some((link) => link.endsWith(language === 'fr' ? '#appels-et-sms' : '#calls-and-sms')));
  }
});
