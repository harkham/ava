// Routes of the Servers pack (Tools → Servers): the servers agents can reach over SSH. Ava creates a key for each one:
// the private key goes to the vault and never comes back out, the public key is shown so that it can be installed on
// the server.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createServer, deleteServer, listServers, testServer, updateServer } from './core/servers.ts';

const Id = z.object({ id: z.coerce.number().int() });

const ServerInput = z.object({
  name: z.string().trim().min(1).max(40),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1).max(64),
  mode: z.enum(['accord', 'auto']).default('accord'),
  // Absent: limited on creation, unchanged on update.
  acces: z.enum(['limite', 'complet']).optional(),
});

const view = () => ({ servers: listServers() });

export async function registerServersApi(app: FastifyInstance): Promise<void> {
  app.get('/api/servers', async () => view());
  app.post('/api/servers', async (req) => {
    const server = createServer(ServerInput.parse(req.body));
    return { id: server.id, ...view() };
  });
  app.put('/api/servers/:id', async (req) => {
    updateServer(Id.parse(req.params).id, ServerInput.parse(req.body));
    return view();
  });
  app.delete('/api/servers/:id', async (req) => {
    deleteServer(Id.parse(req.params).id);
    return view();
  });
  app.post('/api/servers/:id/test', async (req) => testServer(Id.parse(req.params).id));
}
