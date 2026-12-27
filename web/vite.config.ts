import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
function revision() {
  // The production image is built without the .git directory.
  if (process.env.AVA_COMMIT) return process.env.AVA_COMMIT;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

// Locally: the interface on http://localhost:5173, which passes /api on to the server (port 3000).
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  define: { __VERSION__: JSON.stringify(version), __COMMIT__: JSON.stringify(revision()) },
  plugins: [react()],
  // fs.allow: the interface also reads languages/, at the root of the repository.
  server: { proxy: { '/api': 'http://127.0.0.1:3000' }, fs: { allow: ['..'] } },
  build: { outDir: 'dist', emptyOutDir: true },
});
