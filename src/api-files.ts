// File routes: the files of a run (produced, uploaded, received; downloadable until they are deleted) and Ava's shared
// folder (Notebook → Files: list, upload, download, delete).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { filesOfRuns, filesOfScenarioRun, runFileData, visibleFiles } from './core/run-files.ts';
import { deleteShared, depositShared, listShared, mediaTypeOf, readShared } from './core/shared-files.ts';
import { t } from './core/language.ts';

const Id = z.object({ id: z.coerce.number().int() });
const Path = z.object({ path: z.string().min(1).max(500) });
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const attachment = (name: string) => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

export async function registerFilesApi(app: FastifyInstance): Promise<void> {
  // ---- The files of a run
  app.get('/api/runs/:id/files', async (req) => {
    const { id } = Id.parse(req.params);
    const own = new Set(filesOfRuns([id]).map((f) => f.id));
    return visibleFiles(id).map((f) => ({ ...f, received: !own.has(f.id) }));
  });
  app.get('/api/scenario-runs/:id/files', async (req) => filesOfScenarioRun(Id.parse(req.params).id));
  app.get('/api/run-files/:id', async (req, reply) => {
    const file = runFileData(Id.parse(req.params).id);
    if (!file) return reply.status(410).send({ error: t('File deleted at the end of its run.') });
    return reply.header('content-type', file.media_type).header('content-disposition', attachment(file.name)).send(file.data);
  });

  // ---- The shared folder
  app.get('/api/files', async () => listShared());
  app.get('/api/files/content', async (req, reply) => {
    const { path } = Path.parse(req.query);
    try {
      const file = readShared(path);
      return reply.header('content-type', mediaTypeOf(file.name)).header('content-disposition', attachment(file.name)).send(file.data);
    } catch (error) {
      throw httpError(404, error instanceof Error ? error.message : String(error));
    }
  });
  app.post('/api/files', { bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const { path, data } = z.object({ path: z.string().trim().min(1).max(240), data: z.string() }).parse(req.body);
    try {
      depositShared(path, Buffer.from(data, 'base64'));
    } catch (error) {
      throw httpError(400, error instanceof Error ? error.message : String(error));
    }
    return listShared();
  });
  app.delete('/api/files', async (req) => {
    const { path } = Path.parse(req.query);
    try {
      deleteShared(path);
    } catch (error) {
      throw httpError(400, error instanceof Error ? error.message : String(error));
    }
    return listShared();
  });
}
