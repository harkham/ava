// The preview of Ava, to look at the interface without touching real data: the server on throwaway data (a temporary
// folder, deleted on exit), the password already set, and Vite's development interface (reloaded on every change) on
// http://localhost:5173. This is what Claude Code starts to see the result of its work (see CLAUDE.md):
//   npm run preview
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PASSWORD = 'preview-of-ava';
const ADDRESS = 'http://localhost:5173';
const root = path.resolve(import.meta.dirname, '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-preview-'));

// The password, set before startup: no first sign-in code to go and find.
process.env.DATA_DIR = data;
const { setPassword } = await import('../src/core/auth.ts');
const { db } = await import('../src/core/db.ts');
await setPassword(PASSWORD);
db().close();

// Nothing from the environment (a token, an API key that would make real calls): only what is needed to start node.
const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.tmpdir(), DATA_DIR: data, HIVE_URL: ADDRESS };
const children: ChildProcess[] = [
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.ts'], { cwd: root, env, stdio: 'inherit' }),
  // --strictPort: on another port, the interface would no longer be at the announced address (nor accepted by the
  // server).
  spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--config', 'web/vite.config.ts', '--strictPort'], { cwd: root, env, stdio: 'inherit' }),
];
console.log(`Ava preview: ${ADDRESS}, password “${PASSWORD}” (throwaway data, deleted on exit: ${data})`);

// One of them stops (or the preview is stopped): everything stops, and the throwaway data is deleted.
const stop = () => children.forEach((child) => child.exitCode === null && child.kill('SIGTERM'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);
let remaining = children.length;
for (const child of children) {
  child.on('exit', () => {
    stop();
    if (--remaining === 0) {
      fs.rmSync(data, { recursive: true, force: true });
      process.exit(0);
    }
  });
}
