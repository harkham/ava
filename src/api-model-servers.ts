// The model servers you connect (Settings → Models and data): their address, their key (never sent back), the models you
// chose there and their price.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CHAT_AGENT } from './api-chat.ts';
import { judging, measureJudge } from './core/judge-score.ts';
import { chooseModel, connectServer, getModelServer, hasKey, inContainer, listModelServers, offersOf, removeModel, removeServer, testServer, tryModel, type ModelServer } from './core/model-servers.ts';
import { checkModel } from './core/providers.ts';
import { agentFilePath, getReadyAgent } from './core/registry.ts';
import { notesFor } from './core/notes.ts';
import { toToolDefinition } from './core/tools.ts';
import { resolveAgentTools } from './core/toolsources.ts';

const Price = z.number().min(0).max(10_000);
const Named = z.object({ name: z.string().min(1).max(200) });

const view = (server: ModelServer) => ({
  ...server,
  key: hasKey(server.id),
  models: server.models.map((model) => ({ ...model, judging: judging(model.id) })),
});

/** The size of a first message in the chat, in characters: what a model has to be able to read. */
function chatSize(): number {
  const agent = getReadyAgent(CHAT_AGENT);
  const tools = resolveAgentTools(agent).filter((tool) => !tool.server).map((tool) => toToolDefinition(tool));
  const role = fs.readFileSync(agentFilePath(agent, 'instructions.md'), 'utf8');
  return Math.min(60_000, JSON.stringify(tools).length + role.length + notesFor(CHAT_AGENT).forPrompt().length);
}

export async function registerModelServersApi(app: FastifyInstance): Promise<void> {
  const idOf = (params: unknown) => z.object({ id: z.string() }).parse(params).id;
  const modelOf = (params: unknown, body: unknown) => {
    const model = `${idOf(params)}:${Named.parse(body).name}`;
    checkModel(model);
    return model;
  };

  app.get('/api/settings/model-servers', async () => ({ servers: listModelServers().map(view), container: inContainer() }));

  const Server = z.object({ name: z.string().trim().min(1).max(40), url: z.string().trim().min(1).max(500), key: z.string().max(500).optional() });
  app.post('/api/settings/model-servers', async (req) => view(await connectServer(Server.parse(req.body))));
  app.put('/api/settings/model-servers/:id', async (req) => view(await connectServer(Server.parse(req.body), idOf(req.params))));
  app.delete('/api/settings/model-servers/:id', async (req) => {
    removeServer(idOf(req.params));
    return { ok: true };
  });
  app.post('/api/settings/model-servers/:id/test', async (req) => {
    await testServer(idOf(req.params));
    return { ok: true };
  });

  app.get('/api/settings/model-servers/:id/offers', async (req) => ({ offers: await offersOf(idOf(req.params)) }));
  // The name of a model holds slashes and colons: it stays in the body.
  app.put('/api/settings/model-servers/:id/models', async (req) => {
    const { name, price } = Named.extend({ price: z.union([z.literal('listed'), z.object({ input: Price, output: Price })]) }).parse(req.body);
    return chooseModel(idOf(req.params), name, price);
  });
  app.post('/api/settings/model-servers/:id/models/remove', async (req) => {
    removeModel(idOf(req.params), Named.parse(req.body).name);
    return view(getModelServer(idOf(req.params))!);
  });
  app.post('/api/settings/model-servers/:id/models/try', async (req) => tryModel(modelOf(req.params, req.body), chatSize()));
  app.post('/api/settings/model-servers/:id/models/judge', async (req) => {
    void measureJudge(modelOf(req.params, req.body));
    return { ok: true };
  });
}
