// Platform settings, read from the environment (.env locally, Secret/Deployment on the server).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// .env is loaded here rather than with the --env-file-if-exists option: combined with node --watch, that option makes
// the server restart in a loop as long as .env does not exist. Variables already set (Secret on the server) are kept.
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = path.resolve(rootDir, process.env.DATA_DIR ?? 'data');

export const config = {
  rootDir,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir,
  // The harnesses: the agents' code, in the repository.
  harnessDir: path.join(rootDir, 'harnesses'),
  // The agents: data (agent.json, instructions.md), created and changed from the interface.
  agentsDir: path.join(dataDir, 'agents'),
  // The agents included with Ava (Ava, Notebook), copied into agentsDir at the first start.
  seedAgentsDir: path.join(rootDir, 'agents'),
  webDist: path.join(rootDir, 'web', 'dist'),
  timezone: process.env.FUSEAU ?? 'Europe/Paris',
  // Public address of the interface: the base of the OAuth redirects (Google Drive).
  publicUrl: (process.env.HIVE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  // Changing the agents' code from the interface: only locally (npm run dev). On the server, the code comes from the
  // repository, and a change made in the container would be lost at the next deployment.
  sourceEditing: process.env.HIVE_EDITION_CODE === '1',
};
