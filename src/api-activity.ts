// Activity routes: what is running now, the calendar, the statistics, the comparison of two reports, the favorites, the
// template library, and the shared settings (notifications, logs).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { compareRun } from './core/compare.ts';
import { costSeries, liveRuns, runsBetween } from './core/activity.ts';
import { db } from './core/db.ts';
import { NotificationPrefs, notificationPrefs, saveJournalDays, saveNotificationPrefs } from './core/hive-settings.ts';
import { installTemplate, listTemplates } from './core/templates.ts';
import { flushHeld, isQuiet } from './core/push.ts';
import { getAgent } from './core/registry.ts';
import { journalInfo } from './core/retention.ts';
import { getRun } from './core/runs.ts';
import { getScenario } from './core/scenarios.ts';
import { upcomingRuns } from './core/scheduler.ts';
import { setUpdates, updateInfo } from './core/updates.ts';
import { t } from './core/language.ts';

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const DAY = 86_400_000;

export async function registerActivityApi(app: FastifyInstance): Promise<void> {
  app.get('/api/activity', async () => liveRuns());

  app.get('/api/statistics', async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(7).max(365).default(30) }).parse(req.query);
    return costSeries(days, config.timezone);
  });

  // A period of 6 weeks at most (the grid of a month).
  app.get('/api/calendar', async (req) => {
    const { start, end } = z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).parse(req.query);
    const from = new Date(start);
    const to = new Date(end);
    if (to <= from || to.getTime() - from.getTime() > 43 * DAY) throw httpError(400, t('Invalid period: 6 weeks at most.'));
    const nameOf = (kind: 'agent' | 'scenario', id: string) => (kind === 'agent' ? getAgent(id)?.def?.name : getScenario(Number(id))?.name) ?? id;
    return {
      past: runsBetween(from, to),
      upcoming: to.getTime() < Date.now() ? [] : upcomingRuns(to)
        .map((u) => ({ kind: u.kind, id: u.id, name: nameOf(u.kind, u.id), at: u.at.filter((at) => at >= from.toISOString()) }))
        .filter((u) => u.at.length > 0),
    };
  });

  app.get('/api/runs/:id/comparison', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    if (!getRun(id)) throw httpError(404, t('Run #{id} not found', { id }));
    return { comparison: compareRun(id) };
  });

  // ---- Favorites: shared between your devices.
  const favorites = () => db().prepare('SELECT kind, id FROM favorites ORDER BY kind, id').all();
  const Favorite = z.object({ kind: z.enum(['agent', 'scenario']), id: z.string().min(1).max(64) });
  app.get('/api/favorites', async () => favorites());
  app.put('/api/favorites/:kind/:id', async (req) => {
    const { kind, id } = Favorite.parse(req.params);
    if (kind === 'agent' ? !getAgent(id) : !getScenario(Number(id))) throw httpError(404, t('Not found.'));
    db().prepare('INSERT OR IGNORE INTO favorites (kind, id) VALUES (?, ?)').run(kind, id);
    return favorites();
  });
  app.delete('/api/favorites/:kind/:id', async (req) => {
    const { kind, id } = Favorite.parse(req.params);
    db().prepare('DELETE FROM favorites WHERE kind = ? AND id = ?').run(kind, id);
    return favorites();
  });

  // ---- Templates
  app.get('/api/templates', async () => listTemplates());
  app.post('/api/templates/agents/:id', async (req) => ({ id: await installTemplate(z.object({ id: z.string() }).parse(req.params).id) }));

  // ---- Shared settings
  app.get('/api/settings/notifications', async () => ({ ...notificationPrefs(), quietNow: isQuiet() }));
  app.put('/api/settings/notifications', async (req) => {
    saveNotificationPrefs(NotificationPrefs.parse(req.body));
    // Quiet hours removed or shortened: what was waiting goes out right away.
    await flushHeld();
    return { ...notificationPrefs(), quietNow: isQuiet() };
  });
  app.get('/api/settings/journals', async () => journalInfo());
  app.put('/api/settings/journals', async (req) => {
    // The deletion only happens at night: time enough to undo a wrong choice.
    saveJournalDays(z.object({ days: z.number().int().min(7).max(3650).nullable() }).parse(req.body).days);
    return journalInfo();
  });
  app.get('/api/settings/updates', async () => updateInfo());
  app.put('/api/settings/updates', async (req) =>
    setUpdates(z.object({ check: z.boolean(), hidden: z.string().regex(/^\d+\.\d+\.\d+$/) }).partial().parse(req.body)),
  );
}
