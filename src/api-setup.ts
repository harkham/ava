// HTTP routes of the first steps (page #/start, src/core/setup.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { closeSetup, hideStep, SETUP_STEPS, setupView, startWatch } from './core/setup.ts';

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export async function registerSetupApi(app: FastifyInstance): Promise<void> {
  app.get('/api/setup', async () => setupView());

  // “Later”, or the end: the page no longer opens by itself.
  app.post('/api/setup/close', async () => {
    closeSetup();
    return { ok: true };
  });

  app.post('/api/setup/hide', async (req) => {
    hideStep(z.object({ step: z.enum(SETUP_STEPS) }).parse(req.body).step);
    return { ok: true };
  });

  app.post('/api/setup/watch', async (req) => startWatch(z.object({ topics: z.string().trim().min(2).max(2000), time: Time }).parse(req.body)));
}
