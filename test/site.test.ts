// The website (site/), built as it is published: nothing missing, nothing loaded from elsewhere, and the installation
// commands of the README.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { buildSite } from '../scripts/site.ts';
import { costUsd, MODELS } from '../src/core/cost.ts';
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

test('site: the door of the vault has a bolt for each lock, and each lock a risk and what stops it', () => {
  const bolts = /^export const BOLTS = \[([\d, ]+)\];$/m.exec(fs.readFileSync(path.join(root, 'site/vault.js'), 'utf8'))![1]!.split(', ').map(Number);
  // One every 60 degrees: the first half on the left, next to the texts on the left, then the others on the right.
  assert.deepEqual(bolts.toSorted((a, b) => a - b), [0, 60, 120, 180, 240, 300]);
  assert.ok(bolts.slice(0, 3).every((angle) => angle > 90 && angle < 270));
  for (const { language, html } of pages) {
    const locks = [.../<ol class="locks">([\s\S]*?)<\/ol>/.exec(html)![1]!.matchAll(/<li data-risk="([^"]+)" data-held="([^"]+)"><h3>[^<]+<\/h3><p>[^<]+<\/p><\/li>/g)];
    assert.equal(locks.length, bolts.length, language);
    assert.equal(new Set(locks.flatMap(([, risk, held]) => [risk, held])).size, bolts.length * 2, language);
    // Without WebGL, a picture takes the place of the door.
    assert.match(html, /<div class="door">\s*<img src="[^"]*images\/vault\.webp"/);
  }
});

test('site: an agent improves after a remark, or by itself, and always waits for a decision', () => {
  const cells = fs.readFileSync(path.join(root, 'site/improve.js'), 'utf8');
  for (const { language, html } of pages) {
    const changes = html.split('<div class="change').slice(1).filter((c) => c.startsWith('"') || c.startsWith(' alone"'));
    const agents = changes.map((c) => /data-agent="(\w+)"/.exec(c)![1]!);
    assert.deepEqual(agents, ['news', 'documents', 'servers'], language);
    for (const agent of agents) {
      const name = agent[0]!.toUpperCase() + agent.slice(1);
      // Its column, and the two runs that the new instructions are tried on.
      for (const cell of [agent, `past${name}`, `older${name}`]) assert.match(cells, new RegExp(`\\b${cell}: \\{ row: \\d+, column: \\d+ \\}`), cell);
    }
    assert.equal(/<div class="reasons[\s\S]*?<\/div>/.exec(html)![0].match(/<button/g)!.length, changes.length, language);
    // The one that nobody asked for: everything is its own work, except the decision.
    assert.deepEqual(changes.map((c) => c.startsWith(' alone"')), [false, false, true], language);
    const turns = changes.map((c) => [...c.matchAll(/<li class="(its|mine)">/g)].map(([, who]) => who));
    assert.deepEqual(turns, [['mine', 'its', 'its', 'mine'], ['mine', 'its', 'its', 'mine'], ['its', 'its', 'its', 'mine']], language);
    for (const change of changes) {
      assert.match(change, /data-verdict-is="applied"[\s\S]*data-verdict-is="dismissed"/);
      const versions = [...change.matchAll(/<strong>Version (\d)<\/strong>/g)].map(([, n]) => Number(n));
      assert.deepEqual(versions, versions.map((_, i) => i + 1));
      assert.match(change, new RegExp(`<li class="next"><strong>Version ${versions.length}</strong>`));
    }
  }
});

test('site: each note has its sheet of paper, and an agent never receives all of them', () => {
  const sheets = /const PLACES = \[([\s\S]*?)\n\];/.exec(fs.readFileSync(path.join(root, 'site/notes.js'), 'utf8'))![1]!.match(/\[[^\]]+\]/g)!;
  for (const { language, html } of pages) {
    const memory = /<section class="memory"[\s\S]*?<\/section>/.exec(html)![0];
    const notes = [...memory.matchAll(/<li data-readers="([^"]+)"><h3>[^<]+<\/h3><p>[^<]+<\/p><span class="readers">[^<]+<\/span><\/li>/g)].map(([, readers]) => readers!.split(' '));
    assert.equal(notes.length, sheets.length, language);
    const choices = attributes(memory, 'data-reader');
    assert.deepEqual(choices, ['you', 'ava', 'mail', 'spending'], language);
    for (const agent of choices.slice(1)) {
      const received = notes.filter((readers) => readers.includes(agent)).length;
      assert.ok(received > 0 && received < notes.length, `${language}: ${agent}`);
    }
    // The trap of the text: the accounts are for the spending agent alone.
    assert.deepEqual(notes[1], ['spending'], language);
    assert.match(memory, /data-reader="mail"[^>]* data-first/);
  }
});

test('site: each tool of the comparison has its sources, read on the day the page gives', () => {
  const sources = fs.readFileSync(path.join(root, 'docs/comparison.md'), 'utf8');
  for (const { language, html } of pages) {
    const why = /<section class="why"[\s\S]*?<\/section>/.exec(html)![0];
    const names = [.../<div class="rivals"[\s\S]*?<\/div>/.exec(why)![0].matchAll(/<button[^>]*>([^<]+)</g)].map(([, name]) => name!);
    const rivals = why.split('<div class="rival" ').slice(1);
    assert.equal(rivals.length, names.length, language);
    rivals.forEach((rival, i) => {
      const section = sources.split(`\n## ${names[i]}\n`)[1]?.split('\n## ')[0];
      assert.match(section ?? '', /\*\*Choose it if\*\*[\s\S]*\nSources: \[/, names[i]);
      // Three situations, then when to choose the other one, and when to choose Ava.
      assert.equal(rival.match(/<p class="key">/g)!.length, 6, names[i]);
      assert.match(rival, /<li class="choose">/);
    });
    const day = language === 'fr' ? '29 décembre 2026' : '29 December 2026';
    assert.ok(why.includes(day), language);
    for (const file of ['docs/comparison.md', language === 'fr' ? 'README.fr.md' : 'README.md']) assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes(file.startsWith('docs') ? '29 December 2026' : day), file);
  }
});

test('site: the notifications have the topics of Ava, and the night keeps what can wait', () => {
  const topics = [...fs.readFileSync(path.join(root, 'src/core/push.ts'), 'utf8').matchAll(/^ {2}\{ id: '(\w+)', label:/gm)].map(([, id]) => id!);
  assert.equal(topics.length, 6);
  for (const { language, html } of pages) {
    const switches = [...html.matchAll(/role="switch"[^>]* data-topic="(\w+)"[^>]*><\/button><em( class="passes")?>/g)];
    assert.deepEqual(switches.map(([, topic]) => topic!).toSorted(), topics.toSorted(), language);
    // src/core/push.ts: a decision always gets through; src/core/reminders.ts sends a reminder as urgent.
    assert.deepEqual(switches.filter(([, , passes]) => passes).map(([, topic]) => topic!).toSorted(), ['reminder', 'validation'], language);
    const [day, night] = ['day', 'night'].map((moment) => {
      const list = new RegExp(`<ol class="notices" data-moment="${moment}"[^>]*>([\\s\\S]*?)</ol>`).exec(html)![1]!;
      return [...list.matchAll(/<li data-topic="(\w+)" data-at="([\d:]+)"( data-kept)?>/g)].map(([, topic, at, kept]) => ({ topic: topic!, at: at!, kept: !!kept }));
    });
    // The latest is at the top.
    assert.deepEqual(day!.map((n) => n.at), day!.map((n) => n.at).toSorted().toReversed(), language);
    assert.deepEqual(day!.map((n) => n.topic).toSorted(), topics.toSorted(), language);
    assert.ok(night!.filter((n) => !n.kept).every((n) => ['validation', 'reminder', 'daily'].includes(n.topic)), language);
    assert.ok(night!.some((n) => n.kept) && night![0]!.topic === 'daily', language);
  }
});

test('site: the cost of each model is worked out with the prices of Ava', () => {
  for (const { language, html } of pages) {
    const bench = /<div class="bench">([\s\S]*?)<\/ul>\s*<p class="sum"[^>]*>[\s\S]*?<strong>([^<]+)<\/strong>/.exec(html)!;
    const amount = (text: string) => Number(text.replace(/[^\d.,]/g, '').replace(',', '.'));
    const rows = bench[1]!.split('<li>').slice(1);
    assert.equal(rows.length, 3, language);
    let sum = 0;
    for (const row of rows) {
      const options = [...row.matchAll(/<option value="([^"]+)" data-month="([\d.]+)"( selected)?>/g)];
      // A model of your own costs nothing, and is not offered to the agent that needs the web.
      const own = options.findIndex(([, id]) => id === 'own');
      assert.equal(own === -1, /news|web|veille/i.test(row.slice(0, row.indexOf('<select'))), language);
      if (own !== -1) assert.equal(Number(options.splice(own, 1)[0]![2]), 0);
      for (const [, id] of options) assert.ok(MODELS.includes(id!), id);
      // The same work: between two models, only the price changes.
      const month = (id: string) => Number(options.find(([, other]) => other === id)![2]);
      const price = (id: string) => costUsd(id, { input_tokens: 10_000, output_tokens: 0 });
      assert.ok(Math.abs(month('claude-opus-5-6') / month('claude-sonnet-5-6') - price('claude-opus-5-6') / price('claude-sonnet-5-6')) < 0.01);
      const chosen = options.filter(([, , , selected]) => selected);
      assert.equal(chosen.length, 1);
      const shown = amount(/<span class="month">([^<]+)</.exec(row)![1]!);
      assert.equal(shown, Number(Number(chosen[0]![2]).toFixed(2)), language);
      sum += shown;
    }
    assert.equal(amount(bench[2]!), Number(sum.toFixed(2)), language);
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
    // Calls need ElevenLabs. Talking to Ava does not: the device's voice, or Google's, will do.
    assert.match(phone, /Google (or|ou) ElevenLabs/);
    assert.ok(attributes(html, 'href').some((link) => link.endsWith(language === 'fr' ? '#voix' : '#voice')));
    assert.ok(attributes(phone, 'href').includes('#install'));
    assert.ok(attributes(phone, 'href').some((link) => link.endsWith(language === 'fr' ? '#appels-et-sms' : '#calls-and-sms')));
  }
});
