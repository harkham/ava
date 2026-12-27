// Entry point of the server: API + interface (web/dist once built) + scheduling.
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { checkDrive } from './core/diagnostic.ts';
import { db } from './core/db.ts';
import { closeAllClients } from './core/mcp.ts';
import { startSync, syncIfStale } from './core/mcp-registry.ts';
import { Cron } from 'croner';
import { listAgents, loadAgents } from './core/registry.ts';
import { startNotifications } from './core/notifications.ts';
import { markInterruptedRuns } from './core/runs.ts';
import { markInterruptedScenarioRuns } from './core/scenarios.ts';
import { purgeSettledFiles } from './core/run-files.ts';
import { expireOrphanQuestions } from './core/questions.ts';
import { refreshSchedules } from './core/scheduler.ts';
import { startBackups } from './core/backup.ts';
import { flushHeld } from './core/push.ts';
import { purgeJournals } from './core/retention.ts';
import { startUpdateChecks } from './core/updates.ts';
import { ensureSetupCode } from './core/auth.ts';
import { t } from './core/language.ts';

db();
markInterruptedRuns();
markInterruptedScenarioRuns();
// The files of the runs interrupted by the restart: deleted, unless an approval request is still waiting for them (or,
// for a scenario, during the 24 hours when it can be resumed). Then every hour, for those past that time.
purgeSettledFiles();
new Cron('17 * * * *', { protect: true }, () => purgeSettledFiles());
// The questions left unanswered: the restart interrupted the run that was waiting for them.
expireOrphanQuestions();
await loadAgents();
// Notify your phone: actions to approve, chat answers, errors of scheduled agents.
startNotifications();
refreshSchedules();
const verifyDrive = () => void checkDrive().catch(() => console.warn(t('[Drive] Check failed')));
verifyDrive();
new Cron('13 * * * *', verifyDrive);
// Index of the MCP registry: at startup if it is more than a day old, then every night at 4:00.
syncIfStale();
new Cron('0 4 * * *', { timezone: config.timezone, protect: true }, () => void startSync());
// Backup to your Google Drive every night at 3:00, if a folder is chosen in Settings.
startBackups();
// The end of quiet hours: a summary of what was held back.
new Cron('* * * * *', { protect: true }, () => void flushHeld().catch((error) => console.error('[notifications]', error)));
// The details of old logs, if a duration is chosen in Settings (after the 3:00 backup).
new Cron('30 4 * * *', { timezone: config.timezone, protect: true }, () => {
  const runs = purgeJournals();
  if (runs) console.log(t('[logs] {runs} run(s) trimmed', { runs }));
});
// A new version of Ava: once a day, unless it is turned off in Settings.
startUpdateChecks();
// No password yet: the first sign-in code, in the server logs.
ensureSetupCode();

const app = await buildApp();

await app.listen({ port: config.port, host: config.host });
const agents = listAgents();
console.log(
  `Ava: http://${config.host}:${config.port}  (${agents.length} agent(s): ${agents.map((a) => a.id + (a.error ? ' ⚠' : '')).join(', ') || t('none')})`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await closeAllClients(); // also stops the local MCP servers (stdio)
    db().close();
    process.exit(0);
  });
}
