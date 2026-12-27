// Restores a backup of Ava (.enc, downloaded from Google Drive) into a new folder, and checks that it is complete:
// database intact and up to date, vault readable with this key. Nothing is touched in the Ava in place.
//   HIVE_VAULT_KEY=… npm run restore -- hive-sauvegarde-2026-12-02_03h00.enc ./data-restored
// To try it: DATA_DIR=./data-restored HIVE_VAULT_KEY=… npm start. See docs/installation.md, “Backups”.
import fs from 'node:fs';
import path from 'node:path';

const [file, target] = process.argv.slice(2);
if (!file || !target || !process.env.HIVE_VAULT_KEY) {
  console.error('Usage: HIVE_VAULT_KEY=… npm run restore -- <.enc file> <new folder>  (the vault key, or HIVE_VAULT_KEY=$(cat data/vault.key))');
  process.exit(1);
}
const { restoreBackup } = await import('../src/core/backup.ts');
const dir = path.resolve(target);
try {
  const content = await restoreBackup(fs.readFileSync(file), dir);
  console.log(
    `Restored in ${dir}: ${content.agents} agents, ${content.notes} notes, ${content.conversations} conversations, ${content.runs} runs, ${content.secrets} readable secrets.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
