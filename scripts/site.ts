// Builds the website (site/) into site/dist, ready to be published as it is:
//   npm run site:build
//   npm run site           the same, then http://localhost:4173/ava/ to look at it
// English at the root, the other languages in their folder. The fonts and the icon are those of the interface, and
// nothing is loaded from another site. .github/workflows/site.yml publishes it on GitHub Pages.
import fs from 'node:fs';
import path from 'node:path';
import { LANGUAGES, page } from '../site/page.ts';

const root = path.resolve(import.meta.dirname, '..');

export function buildSite(folder = path.join(root, 'site/dist')): string {
  fs.rmSync(folder, { recursive: true, force: true });
  const copy = (from: string, to: string) => {
    fs.mkdirSync(path.dirname(path.join(folder, to)), { recursive: true });
    fs.copyFileSync(path.join(root, from), path.join(folder, to));
  };
  copy('site/style.css', 'style.css');
  for (const script of ['ready.js', 'page.js', 'frames.js', 'sign.js', 'day.js', 'hive.js', 'improve.js', 'memory.js', 'notes.js', 'models.js', 'notices.js', 'locks.js', 'vault.js', 'versus.js']) copy(`site/${script}`, script);
  copy('web/public/favicon.svg', 'favicon.svg');
  copy('docs/social-preview.jpg', 'images/social-preview.jpg');
  copy('node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', 'fonts/archivo.woff2');
  copy('node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', 'fonts/jetbrains-mono.woff2');
  fs.cpSync(path.join(root, 'site/images'), path.join(folder, 'images'), { recursive: true });
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  for (const language of LANGUAGES) {
    const file = path.join(folder, language === 'en' ? '' : language, 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, page(language, version));
  }
  return folder;
}

if (import.meta.main) console.log(`Website built in ${path.relative(root, buildSite())}/`);
