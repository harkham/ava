// HTTP routes used by the interface.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkDrive } from './core/connections.ts';
import { diagnostic } from './core/diagnostic.ts';
import { config } from './config.ts';
import { countPendingApprovals, listApprovals, originsOf, type Approval } from './core/approvals.ts';
import { answerQuestion, countPendingQuestions, listQuestions, type Question } from './core/questions.ts';
import { countUnreadNotifications } from './core/push.ts';
import { setGeneralModel, KEYS, generalModel, checkModel, modelGroups, sourceName, sourceReady, webModel } from './core/providers.ts';
import { PROVIDERS, providerOf } from './core/llm.ts';
import { checkWebWith, searchesWeb } from './core/toolsources.ts';
import { db } from './core/db.ts';
import { setupSummary } from './core/setup.ts';
import { agentChanged, checkAgain, checkMissing, correctionsView, deleteCorrection, editRule, uncheckedWithGeneralModel } from './core/corrections.ts';
import { applyImprovement, countPendingImprovements, dismissImprovement, improve, improvementView, listImprovements, retryImprovement } from './core/improvements.ts';
import { laboratory, startTrials } from './core/laboratory.ts';
import { recentDecisions, saveRole, versions } from './core/memory.ts';
import { listEvents } from './core/journal.ts';
import { adoptNote, addFeedback, createNote, deleteNote, getNote, listNotes, updateNote } from './core/notes.ts';
import { CHAT_AGENT, chatSearchesWeb } from './api-chat.ts';
import {
  agentFilePath,
  agentFiles,
  createAgent,
  declaredTools,
  changeLanguage,
  deleteAgent,
  getAgent,
  getReadyAgent,
  harnessName,
  isCode,
  listAgents,
  listHarnesses,
  roleTemplate,
  updateAgent,
  type LoadedAgent,
  type ReadyAgent,
} from './core/registry.ts';
import { acceptApproval, acceptApprovals, cancelRun, isAgentRunning, leavesIn, rejectApproval, rejectApprovals, startRun } from './core/runner.ts';
import { agentMonthCost, getRun, lastRun, listRuns, historyPage, setOpinion, sinceVisit, monthCosts, monthStart, stats } from './core/runs.ts';
import { disableReports, enableReports, reportStatus } from './core/report-exports.ts';
import { pauseOf, resumeAgent } from './core/pauses.ts';
import { callsOfApprovals } from './core/phone.ts';
import { nextRunOf, previewSchedule, refreshSchedules } from './core/scheduler.ts';
import { search } from './core/search.ts';
import { updateInfo } from './core/updates.ts';
import { getSettings, saveSettings } from './core/settings.ts';
import { listState } from './core/state.ts';
import { toToolDefinition } from './core/tools.ts';
import { WatchBody, checkWatch, getWatchState, validateWatch, watchableTools } from './core/watch.ts';
import { backupState, checkLastBackup, clearBackupFolder, nextBackup, overdueBackup, runBackup, setBackupFolder } from './core/backup.ts';
import { googleStatus } from './tools/google-drive.ts';
import { mediaTypeOf } from './core/shared-files.ts';
import { privacyPage } from './privacy.ts';
import { codes, language, t, translateAll } from './core/language.ts';

const Id = z.object({ id: z.coerce.number().int() });
const AgentParam = z.object({ id: z.string() });

function summary(agent: LoadedAgent) {
  const harness = { harness: agent.harness, harnessName: harnessName(agent.harness) };
  if (!agent.def) return { id: agent.id, name: agent.id, description: '', ...harness, error: agent.error ?? t('Unknown error') };
  return {
    id: agent.id,
    name: agent.def.name,
    description: agent.def.description,
    ...harness,
    settings: getSettings(agent as ReadyAgent),
    spentMonth: agentMonthCost(agent.id),
    running: isAgentRunning(agent.id),
    lastRun: lastRun(agent.id) ?? null,
    nextRun: nextRunOf(agent.id),
    pause: pauseOf(agent.id),
  };
}

export async function registerApi(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async () => ({ ok: true }));
  // Open without signing in (src/api-auth.ts): Google reads it to publish the OAuth app. The French address is the one
  // that installations before version 0.3 gave to Google.
  for (const url of ['/privacy', '/confidentialite']) {
    app.get(url, async (_req, reply) => reply.type('text/html; charset=utf-8').send(privacyPage()));
  }

  // Keep the search terms out of the URLs and logs of the HTTP proxy.
  app.post('/api/search', async (req, reply) => {
    const { query } = z.object({ query: z.string().trim().min(1).max(100) }).parse(req.body);
    return reply.header('Cache-Control', 'no-store').send(search(query));
  });

  app.get('/api/history', async (req) => historyPage(z.object({
    agent: z.string().optional(), trigger: z.string().optional(), status: z.string().optional(),
    today: z.literal('1').optional().transform(Boolean), before: z.coerce.number().int().positive().optional(),
  }).parse(req.query)));

  app.get('/api/news', async (req) => {
    const { since } = z.object({ since: z.iso.datetime() }).parse(req.query);
    return sinceVisit(new Date(since).toISOString());
  });

  app.get('/api/agents/:id/decisions', async (req) => recentDecisions(AgentParam.parse(req.params).id));

  app.get('/api/agents/:id/versions', async (req) => {
    const agent = getAgent(AgentParam.parse(req.params).id);
    if (!agent) throw notFound(t('Agent not found.'));
    return versions(agent);
  });

  app.get('/api/diagnostic', async () => diagnostic());
  app.post('/api/diagnostic/drive', async () => {
    await checkDrive();
    return diagnostic();
  });

  app.get('/api/overview', async () => ({
    ...stats(),
    pendingApprovals: countPendingApprovals(),
    pendingQuestions: countPendingQuestions(),
    pendingImprovements: countPendingImprovements(),
    unreadNotifications: countUnreadNotifications(),
    models: modelGroups(),
    sourceEditing: config.sourceEditing,
    timezone: config.timezone,
    // What the general model depends on, its key most often: without it, most agents cannot work.
    modelReady: sourceReady(providerOf(generalModel())),
    provider: sourceName(providerOf(generalModel())),
    generalModel: generalModel(),
    chatWeb: chatSearchesWeb(),
    update: updateInfo().available,
    setup: setupSummary(),
  }));

  // ---- Settings: each provider's key (stored in the vault, never sent back), and the general model
  const Key = z.object({ provider: z.enum(PROVIDERS) });
  const key = (params: unknown) => KEYS[Key.parse(params).provider];
  app.get('/api/settings/keys', async () => Object.fromEntries(PROVIDERS.map((id) => [id, KEYS[id].status()])));
  app.put('/api/settings/keys/:provider', async (req) => {
    const { apiKey } = z.object({ apiKey: z.string().min(10) }).parse(req.body);
    return key(req.params).save(apiKey);
  });
  app.delete('/api/settings/keys/:provider', async (req) => key(req.params).retirer());
  app.post('/api/settings/keys/:provider/test', async (req) => {
    await key(req.params).testerActive();
    return { ok: true };
  });
  const model = () => ({
    model: generalModel(),
    exceptions: listAgents().flatMap((agent) => {
      const own = agent.def && getSettings(agent as ReadyAgent).ownModel;
      return own ? [{ id: agent.id, name: agent.def!.name, model: own }] : [];
    }),
    // Those that follow it and search the web: with a model that cannot, they stay on this one (null: there is no key).
    web: {
      model: webModel(),
      agents: listAgents().flatMap((agent) =>
        agent.def && !getSettings(agent as ReadyAgent).ownModel && searchesWeb(agent as ReadyAgent) ? [{ id: agent.id, name: agent.def.name }] : []),
    },
  });
  // Ava's language: that of the interface, the notifications and what the agents write.
  app.put('/api/settings/language', async (req) => {
    await changeLanguage(z.object({ language: z.enum(codes) }).parse(req.body).language);
    return { language: language() };
  });
  app.get('/api/settings/model', async () => model());
  app.put('/api/settings/model', async (req) => {
    setGeneralModel(z.object({ model: z.string() }).parse(req.body).model);
    return model();
  });

  // ---- Agents: data (data/agents/<id>/), created, changed and deleted here, without a restart.
  app.get('/api/agents', async () => listAgents().map(summary));

  app.get('/api/harnesses', async () => ({ harnesses: listHarnesses(), roleTemplate: roleTemplate() }));

  app.post('/api/agents', async (req) => {
    const input = z
      .object({
        id: z.string().trim(),
        name: z.string().trim().min(1),
        description: z.string().trim().min(1),
        harness: z.string(),
        instructions: z.string().trim().min(1),
      })
      .parse(req.body);
    const agent = await createAgent(input);
    refreshSchedules();
    return summary(agent);
  });

  app.put('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const patch = z.object({ name: z.string().trim().min(1), description: z.string().trim().min(1) }).partial().parse(req.body);
    return summary(await updateAgent(id, patch));
  });

  app.delete('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    if (id === CHAT_AGENT) throw badRequest(t('Ava is the assistant of the Chat page: it cannot be deleted.'));
    if (isAgentRunning(id, { trials: true })) throw badRequest(t('This agent is working right now: stop it or wait until it finishes.'));
    await deleteAgent(id);
    refreshSchedules();
    return { ok: true };
  });

  app.get('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const agent = getAgent(id);
    if (!agent) throw notFound(t('Unknown agent: {id}', { id }));
    return {
      ...summary(agent),
      files: agentFiles(agent),
      tools: agent.def ? declaredTools(agent.def).map((tool) => ({ ...toToolDefinition(tool), access: tool.access })) : [],
      state: listState(id),
      searchesWeb: !!agent.def && searchesWeb(agent as ReadyAgent),
    };
  });

  app.get('/api/agents/:id/files/:name', async (req) => {
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    const agent = getAgent(id);
    if (!agent) throw notFound(t('Unknown agent: {id}', { id }));
    return { name, content: fs.readFileSync(agentFilePath(agent, name), 'utf8'), editable: !isCode(name) || config.sourceEditing };
  });

  app.put('/api/agents/:id/files/:name', async (req) => {
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    // The agent's role is data: it can be edited anywhere. The harness code comes from the repository: only editable
    // locally.
    if (isCode(name) && !config.sourceEditing) throw forbidden(t('Code editing is turned off here: change the harness in the repository, then redeploy.'));
    const { content, expected } = z.object({ content: z.string(), expected: z.string().optional() }).parse(req.body);
    const agent = getAgent(id);
    if (!agent) throw notFound(t('Unknown agent: {id}', { id }));
    if (name === 'instructions.md') {
      saveRole(agent, content, expected);
      void agentChanged(id);
    } else fs.writeFileSync(agentFilePath(agent, name), content);
    // Locally, node --watch restarts the server when a harness changes; instructions.md is read again on every run.
    return { ok: true, restart: isCode(name) };
  });

  app.put('/api/agents/:id/settings', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const patch = z
      .object({
        enabled: z.boolean(),
        schedule: z.string().trim().nullable(),
        ownModel: z.string().nullable(),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
        task: z.string(),
        watch: WatchBody.nullable(),
        monthlyBudget: z.number().positive().max(10_000).nullable(),
        guarded: z.boolean(),
        checkCorrections: z.boolean(),
      })
      .partial()
      .parse(req.body);
    if (patch.schedule) {
      const check = previewSchedule(patch.schedule);
      if ('error' in check) throw badRequest(t('Invalid schedule: {error}', { error: check.error }));
    }
    const agent = getReadyAgent(id);
    // The model already chosen can be saved again (to change the effort), even if its key has been removed since.
    if (patch.ownModel && patch.ownModel !== getSettings(agent).ownModel) {
      checkModel(patch.ownModel);
      checkWebWith(agent, patch.ownModel);
    }
    if (patch.watch) validateWatch(agent, patch.watch);
    const { model: before } = getSettings(agent);
    const settings = saveSettings(agent, patch);
    refreshSchedules();
    if (settings.model !== before) void agentChanged(id);
    return settings;
  });

  // A paused agent: it runs now, then follows its schedule again.
  app.post('/api/agents/:id/resume', async (req) => {
    resumeAgent(AgentParam.parse(req.params).id);
    return { ok: true };
  });

  app.get('/api/agents/:id/reports', async (req) => {
    const { id } = AgentParam.parse(req.params);
    if (!getAgent(id)?.def) throw notFound(t('Unknown agent: {id}', { id }));
    return reportStatus(id);
  });
  app.put('/api/agents/:id/reports', async (req) => {
    const { id } = AgentParam.parse(req.params);
    if (!getAgent(id)?.def) throw notFound(t('Unknown agent: {id}', { id }));
    const { account, link } = z.object({ account: z.string().min(1), link: z.string().trim().min(1).max(2048) }).parse(req.body);
    try {
      await enableReports(id, account, link);
    } catch (e) {
      throw badRequest(e instanceof Error ? e.message : t('Folder not accessible.'));
    }
    return reportStatus(id);
  });
  app.delete('/api/agents/:id/reports', async (req) => {
    const { id } = AgentParam.parse(req.params);
    disableReports(id);
    return { ok: true };
  });

  // Only when there is something new: the tools Ava can call on her own for this agent, and the last check.
  app.get('/api/agents/:id/watch', async (req) => {
    const agent = getReadyAgent(AgentParam.parse(req.params).id);
    return {
      state: getWatchState(agent.id),
      tools: watchableTools(agent).map((tool) => {
        const { input_schema } = toToolDefinition(tool) as { input_schema?: { properties?: Record<string, { description?: string }> } };
        return {
          name: tool.name,
          description: translateAll(tool.description),
          params: Object.entries(input_schema?.properties ?? {}).map(([name, p]) => ({ name, description: p.description ?? '' })),
        };
      }),
    };
  });

  // “Check now”: the same check as at a due time (it starts the agent if there is something new).
  app.post('/api/agents/:id/watch/check', async (req) => checkWatch(AgentParam.parse(req.params).id, { manualCheck: true }));

  // What each agent has cost since the 1st of the month, against its cap (Spending page).
  app.get('/api/costs', async () => {
    const costs = monthCosts();
    const agents = listAgents()
      .filter((a): a is ReadyAgent => !!a.def)
      .map((a) => ({ id: a.id, name: a.def.name, spent: costs.get(a.id)?.cost ?? 0, runs: costs.get(a.id)?.runs ?? 0, budget: getSettings(a).monthlyBudget }))
      .filter((a) => a.runs > 0 || a.budget !== null)
      .sort((a, b) => b.spent - a.spent);
    return { since: monthStart(), total: [...costs.values()].reduce((sum, c) => sum + c.cost, 0), agents };
  });

  // Backup to a Google Drive folder (Settings).
  const backupView = () => ({ ...backupState(), overdue: !!overdueBackup(), next: nextBackup(), googleConnected: googleStatus().connected });
  app.get('/api/backup', async () => backupView());
  app.put('/api/backup/folder', async (req) => {
    const { link } = z.object({ link: z.string().trim().min(1) }).parse(req.body);
    await setBackupFolder(link);
    return backupView();
  });
  app.delete('/api/backup/folder', async () => {
    clearBackupFolder();
    return backupView();
  });
  app.post('/api/backup/run', async () => {
    await runBackup();
    return backupView();
  });
  // Proof that the last backup can be restored, in a temporary folder.
  app.post('/api/backup/check', async () => {
    await checkLastBackup();
    return backupView();
  });

  app.get('/api/schedule/preview', async (req) => {
    const { expression } = z.object({ expression: z.string() }).parse(req.query);
    return previewSchedule(expression);
  });

  // Start an agent by hand. The Mail form adds files (base64), the approval of its emails for this run, and what
  // sending accepts (account, recipients and, as exact text, the subject and the body).
  app.post('/api/agents/:id/runs', { bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const { id } = AgentParam.parse(req.params);
    const body = z
      .object({
        task: z.string().optional(),
        dryRun: z.boolean().optional(),
        files: z
          .array(z.object({ name: z.string().trim().min(1).max(120), type: z.string().max(200), data: z.string() }))
          .max(10)
          .default([]),
        mailValidation: z.enum(['avec_accord', 'direct']).optional(),
        mailLock: z
          .object({
            account: z.string().optional(),
            to: z.array(z.email()).max(20).optional(),
            cc: z.array(z.email()).max(20).optional(),
            subject: z.string().optional(),
            text: z.string().optional(),
          })
          .optional(),
      })
      .parse(req.body ?? {});
    const files = body.files.map((f) => ({ name: f.name, mediaType: f.type || mediaTypeOf(f.name), data: Buffer.from(f.data, 'base64') }));
    try {
      const { runId } = startRun(id, {
        trigger: 'manuel',
        task: body.task,
        dryRun: body.dryRun,
        files,
        ...(body.mailValidation ? { accessOverrides: { mail_envoyer: body.mailValidation === 'direct' ? 'ecriture' : 'validation' } } : {}),
        ...(body.mailLock ? { mailLock: body.mailLock } : {}),
      });
      return { runId };
    } catch (error) {
      // A rejected file name, a file that is too big: 400. An error that already has its status keeps it.
      if ((error as { statusCode?: number }).statusCode) throw error;
      throw badRequest(error instanceof Error ? error.message : String(error));
    }
  });

  // ---- Runs
  app.get('/api/runs/:id/laboratory', async (req) => laboratory(Id.parse(req.params).id));
  app.post('/api/runs/:id/laboratory', async (req) => {
    const variants = z.array(z.object({ model: z.string(), role: z.string().max(150_000) })).min(1).max(3).parse(req.body);
    return startTrials(Id.parse(req.params).id, variants).map(r => r.runId);
  });
  app.put('/api/trials/:id/rating', async (req) => {
    const { rating } = z.object({ rating: z.number().int().min(1).max(5).nullable() }).parse(req.body);
    if (!db().prepare('UPDATE trials SET rating = ? WHERE run_id = ?').run(rating, Id.parse(req.params).id).changes) {
      throw notFound(t('Trial not found.'));
    }
    return { ok: true };
  });

  app.get('/api/runs', async (req) => {
    const query = z.object({ agent: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query);
    return listRuns({ agentId: query.agent, limit: query.limit });
  });

  app.get('/api/runs/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const { after } = z.object({ after: z.coerce.number().default(0) }).parse(req.query);
    const run = getRun(id);
    if (!run) throw notFound(t('Run #{id} not found', { id }));
    return { run, events: listEvents(id, after) };
  });

  app.post('/api/runs/:id/cancel', async (req) => {
    const { id } = Id.parse(req.params);
    return { cancelled: cancelRun(id) };
  });

  // Your feedback on a run: added to the agent's feedback note in the notebook, which it reads again on every run.
  app.post('/api/runs/:id/feedback', async (req) => {
    const { id } = Id.parse(req.params);
    const { opinion, text } = z.object({ opinion: z.enum(['bien', 'a_corriger']), text: z.string().trim().min(1).max(1000) }).parse(req.body);
    const run = getRun(id);
    if (!run) throw notFound(t('Run #{id} not found', { id }));
    const agent = getAgent(run.agent_id);
    if (!agent) throw notFound(t('The agent {agent_id} no longer exists.', { agent_id: run.agent_id }));
    setOpinion(id, opinion);
    return addFeedback({ agentId: agent.id, agentName: agent.def?.name ?? agent.id, runId: id, what: opinion === 'bien' ? t('Good') : t('To fix'), text });
  });
  // One tap, without a word: the runs you found good are those a change is tried on (improvements.ts).
  app.put('/api/runs/:id/opinion', async (req) => {
    const { id } = Id.parse(req.params);
    const { opinion } = z.object({ opinion: z.enum(['bien', 'a_corriger']).nullable() }).parse(req.body);
    if (!getRun(id)) throw notFound(t('Run #{id} not found', { id }));
    setOpinion(id, opinion);
    return { ok: true };
  });

  // ---- The changes an agent proposes to its instructions
  const Remark = z.string().trim().max(1000);
  app.post('/api/runs/:id/improve', async (req) => {
    const { comment } = z.object({ comment: Remark.optional() }).parse(req.body ?? {});
    return { id: improve({ runId: Id.parse(req.params).id, comment }).id };
  });
  app.get('/api/improvements', async (req) => {
    const query = z.object({ run: z.coerce.number().int().positive().optional(), agent: z.string().optional() }).parse(req.query);
    return listImprovements({ runId: query.run, agentId: query.agent });
  });
  app.get('/api/improvements/:id', async (req) => improvementView(Id.parse(req.params).id));
  app.post('/api/improvements/:id/apply', async (req) => applyImprovement(Id.parse(req.params).id));
  app.post('/api/improvements/:id/dismiss', async (req) => {
    dismissImprovement(Id.parse(req.params).id);
    return { ok: true };
  });
  // The corrections you accepted, checked again when the agent changes (corrections.ts).
  app.get('/api/agents/:id/corrections', async (req) => correctionsView(AgentParam.parse(req.params).id));
  app.post('/api/agents/:id/corrections/check', async (req) => {
    void checkAgain(AgentParam.parse(req.params).id);
    return { ok: true };
  });
  app.put('/api/corrections/:id', async (req) => {
    const { rule } = z.object({ rule: z.string().trim().max(300) }).parse(req.body);
    void editRule(Id.parse(req.params).id, rule);
    return { ok: true };
  });
  app.delete('/api/corrections/:id', async (req) => {
    deleteCorrection(Id.parse(req.params).id);
    return { ok: true };
  });
  // After a change of the general model: which agents are concerned, then those you chose to check.
  app.get('/api/corrections/unchecked', async () => uncheckedWithGeneralModel());
  app.post('/api/corrections/check', async (req) => {
    void checkMissing(z.object({ agents: z.array(z.string()).min(1).max(200) }).parse(req.body).agents);
    return { ok: true };
  });
  app.post('/api/improvements/:id/retry', async (req) => {
    const { remark } = z.object({ remark: Remark.min(1) }).parse(req.body);
    return { id: retryImprovement(Id.parse(req.params).id, remark).id };
  });

  // ---- Notebook
  // A note you write is pinned by default: it is usually a rule or a preference.
  // Visible to all agents (“global”) or only to the chosen ones (“agents”).
  const NoteFields = {
    title: z.string().trim().min(1),
    content: z.string(),
    scope: z.enum(['global', 'agents']),
    agents: z.array(z.string().min(1)),
    pinned: z.boolean(),
  };
  const NoteBody = z.object({
    ...NoteFields,
    scope: NoteFields.scope.default('global'),
    agents: NoteFields.agents.default([]),
    pinned: NoteFields.pinned.default(true),
  });
  // For a change, no default values: a missing field stays as it is.
  const NotePatch = z.object(NoteFields).partial();

  /** Rejects an agent that does not exist (a typo), unless it was already there (agent deleted since). */
  const checkAgents = (agents: string[] | undefined, already: string[] = []) => {
    const known = new Set([...listAgents().map((a) => a.id), ...already]);
    const unknown = (agents ?? []).filter((a) => !known.has(a));
    if (unknown.length > 0) throw httpError(400, t('Unknown agent: {unknown}', { unknown: unknown.join(', ') }));
  };

  app.get('/api/notes', async (req) => {
    const { agent } = z.object({ agent: z.string().optional() }).parse(req.query);
    return listNotes(agent);
  });
  app.post('/api/notes', async (req) => {
    const body = NoteBody.parse(req.body);
    checkAgents(body.agents);
    return createNote({ ...body, author: 'moi' });
  });
  app.put('/api/notes/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const patch = NotePatch.parse(req.body);
    checkAgents(patch.agents, getNote(id)?.agents);
    return updateNote(id, patch);
  });
  app.delete('/api/notes/:id', async (req) => {
    deleteNote(Id.parse(req.params).id);
    return { ok: true };
  });
  // A note written by an agent becomes yours, pinned.
  app.post('/api/notes/:id/adopt', async (req) => {
    const { id } = Id.parse(req.params);
    if (!getNote(id)) throw notFound(t('Note #{id} not found', { id }));
    return adoptNote(id);
  });

  // ---- Approvals
  app.get('/api/approvals', async (req) => {
    const { status } = z.object({ status: z.enum(['en_attente', 'acceptee', 'refusee', 'echec']).optional() }).parse(req.query);
    const approvals = listApprovals(status as Approval['status'] | undefined);
    // Only for those still to decide: the page groups them by run.
    const origins = originsOf(approvals.filter((a) => a.status === 'en_attente'));
    const calls = callsOfApprovals(approvals);
    return approvals.map((a) => ({ ...a, origin: origins.get(a.id) ?? null, call: calls.get(a.id) ?? null, leavesIn: leavesIn(a.id) }));
  });
  // Several at once: exactly the ones that were on the screen, never one that arrived since.
  const Several = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200) });
  app.post('/api/approvals/accept', async (req) => acceptApprovals(Several.parse(req.body).ids));
  app.post('/api/approvals/reject', async (req) => {
    const { ids, reason } = Several.extend({ reason: z.string().trim().max(1000).optional() }).parse(req.body);
    return { rejected: rejectApprovals(ids, reason || undefined) };
  });
  app.post('/api/approvals/:id/accept', async (req) => {
    await acceptApproval(Id.parse(req.params).id);
    return { ok: true };
  });
  // A rejection can say why: the reason goes into the agent's feedback note, which it reads again on every run.
  app.post('/api/approvals/:id/reject', async (req) => {
    const { id } = Id.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    rejectApproval(id, reason || undefined);
    return { ok: true };
  });

  // ---- The agents' questions: your answer goes back to the run waiting for it.
  app.get('/api/questions', async (req) => {
    const { status } = z.object({ status: z.enum(['en_attente', 'repondue', 'expiree', 'annulee']).optional() }).parse(req.query);
    return listQuestions(status as Question['status'] | undefined);
  });
  app.post('/api/questions/:id/answer', async (req) => {
    const { answer: response } = z.object({ answer: z.string().trim().min(1).max(2000) }).parse(req.body);
    return answerQuestion(Id.parse(req.params).id, response);
  });
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const notFound = (message: string) => httpError(404, message);
const badRequest = (message: string) => httpError(400, message);
const forbidden = (message: string) => httpError(403, message);
