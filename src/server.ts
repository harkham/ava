// Entry point of the server: API + interface (web/dist once built) + scheduling.
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { checkDrive } from './core/connections.ts';
import { dailySoon, sendDaily } from './core/daily.ts';
import { db } from './core/db.ts';
import { closeAllClients } from './core/mcp.ts';
import { startSync, syncIfStale } from './core/mcp-registry.ts';
import { Cron } from 'croner';
import { listAgents, loadAgents } from './core/registry.ts';
import { startNotifications } from './core/notifications.ts';
import { resumeCorrections } from './core/corrections.ts';
import { markInterruptedImprovements } from './core/improvements.ts';
import { markInterruptedRuns } from './core/runs.ts';
import { purgeSettledFiles } from './core/run-files.ts';
import { reviewAgents, reviewIfNeeded } from './core/pauses.ts';
import { purgePhoneDetail, resumeCalls } from './core/phone.ts';
import { expireOrphanQuestions } from './core/questions.ts';
import { sendDueReminders } from './core/reminders.ts';
import { refreshSchedules } from './core/scheduler.ts';
import { startBackups } from './core/backup.ts';
import { flushHeld } from './core/push.ts';
import { purgeJournals } from './core/retention.ts';
import { startUpdateChecks } from './core/updates.ts';
import { ensureSetupCode } from './core/auth.ts';
import { t } from './core/language.ts';

db();
markInterruptedRuns();
markInterruptedImprovements();
// The files of the runs interrupted by the restart: deleted, unless an approval request is still waiting for them. Then
// every hour, in case one was missed.
purgeSettledFiles();
new Cron('17 * * * *', { protect: true }, () => purgeSettledFiles());
// The questions left unanswered: the restart interrupted the run that was waiting for them.
expireOrphanQuestions();
await loadAgents();
void resumeCorrections();
// Notify your phone: actions to approve, chat answers, errors of scheduled agents.
startNotifications();
refreshSchedules();
// The calls in progress when Ava stopped: their report is still to come.
resumeCalls();
// The connections of the scheduled agents, checked without a model: every hour, to notify you before a due time is
// missed, and every ten minutes when one is cut, to restart the agents waiting for it. Drive even if no agent needs it
// (the backup).
const verifyConnections = () => {
  void checkDrive().catch(() => console.warn(t('[Drive] Check failed')));
  void reviewAgents().catch((error) => console.error('[pauses]', error));
};
verifyConnections();
new Cron('13 * * * *', verifyConnections);
new Cron('3-59/10 * * * *', { protect: true }, () => void reviewIfNeeded().catch((error) => console.error('[pauses]', error)));
// Index of the MCP registry: at startup if it is more than a day old, then every night at 4:00.
syncIfStale();
new Cron('0 4 * * *', { timezone: config.timezone, protect: true }, () => void startSync());
// Backup to your Google Drive every night at 3:00, if a folder is chosen in Settings.
startBackups();
// The message of the day, and at the end of quiet hours a summary of what was held back, unless the message is about to
// say it. At the 30th second: an agent due at the same minute has then started, and the message can wait for it.
const everyMinute = async () => {
  await sendDaily();
  if (!dailySoon()) await flushHeld();
};
new Cron('30 * * * * *', { protect: true }, () => void everyMinute().catch((error) => console.error('[notifications]', error)));
// The reminders whose time has come, including those missed while Ava was off.
const remind = () => sendDueReminders().catch((error) => console.error('[reminders]', error));
void remind();
new Cron('*/15 * * * * *', { protect: true }, remind);
// The details of old logs, if a duration is chosen in Settings (after the 3:00 backup).
new Cron('30 4 * * *', { timezone: config.timezone, protect: true }, () => {
  const runs = purgeJournals();
  purgePhoneDetail();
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
