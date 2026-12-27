// Creates a custom harness from the harnesses/modele template:
//   npm run new-harness -- depenses "Dépenses"
// The generated harness (harnesses/<id>/harness.ts) is a full copy of the template's loop: change it freely, future
// changes to the template will not overwrite it. Then choose it for an agent, when creating the agent on the site. (The
// agents themselves are created in the interface: “New agent” button.)
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.ts';

const [id, name] = process.argv.slice(2);

if (!id || !name) {
  console.log('Usage: npm run new-harness -- <id> "<Name>"');
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
  console.error('The id must contain only lowercase letters, digits and hyphens (e.g. “spending”, “mail-sorting”).');
  process.exit(1);
}

const source = path.join(config.harnessDir, 'modele', 'harness.ts');
const target = path.join(config.harnessDir, id);
if (fs.existsSync(target)) {
  console.error(`harnesses/${id} already exists.`);
  process.exit(1);
}

// In the code, values are between single quotes: we escape the ones in the name (“l'agent”…).
const quoted = name.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
let code = fs.readFileSync(source, 'utf8');
for (const [before, after] of [
  [' * “Model” harness: the standard loop of an agent.', ` * “${name}” harness.`],
  ["  name: 'Model',", `  name: '${quoted}',`],
  [/ {2}description: '[^\n]*',/, "  description: 'To describe: what this loop does differently from the standard one.',"],
] as Array<[string | RegExp, string]>) {
  // The standard harness was reworded and this script was not: better to stop than to make a copy under the wrong name.
  if (typeof before === 'string' ? !code.includes(before) : !before.test(code)) throw new Error(`Not found in ${source}: ${before}`);
  code = code.replace(before, () => after);
}
fs.mkdirSync(target);
fs.writeFileSync(path.join(target, 'harness.ts'), code);

console.log(`Harness created: harnesses/${id}/harness.ts

Next steps: edit its loop (run) and its tools, restart the server (automatic with npm run dev), then create an agent on
the site and choose the “${name}” harness.`);
