// Decrypts an Ava backup downloaded from Google Drive, and writes the archive (.tar.gz) next to it.
// It needs the vault key that made it (HIVE_VAULT_KEY, or the content of data/vault.key without Kubernetes):
//   HIVE_VAULT_KEY=… node scripts/decrypt-backup.ts hive-sauvegarde-2026-12-02_03h00.enc
//   HIVE_VAULT_KEY=$(cat data/vault.key) node scripts/decrypt-backup.ts hive-sauvegarde-2026-12-02_03h00.enc
// Then: tar -xzf hive-sauvegarde-2026-12-02_03h00.tar.gz (hive.db, agents/, fichiers/). See docs/installation.md,
// “Backups”.
import fs from 'node:fs';
import { decryptBackup } from '../src/core/backup.ts';

const file = process.argv[2];
if (!file || !process.env.HIVE_VAULT_KEY) {
  console.error('Usage: HIVE_VAULT_KEY=… node scripts/decrypt-backup.ts <.enc file>  (the vault key, or HIVE_VAULT_KEY=$(cat data/vault.key))');
  process.exit(1);
}
const out = file.replace(/\.enc$/, '') + '.tar.gz';
fs.writeFileSync(out, decryptBackup(fs.readFileSync(file)));
console.log(`Decrypted archive: ${out}`);
