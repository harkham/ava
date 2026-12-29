// Same view for “Today” and the chat. Never pass on raw errors, requests to the model, file contents, account
// identifiers or MCP parameters.
import { countPendingApprovals } from './approvals.ts';
import { comebacks } from './corrections.ts';
import { listImprovements } from './improvements.ts';
import { overdueBackup } from './backup.ts';
import { lastDriveCheck } from './connections.ts';
import { db, now } from './db.ts';
import { generalModel, sourceName, sourceReady } from './providers.ts';
import { isServer, PROVIDERS, providerOf, type ModelSource } from './llm.ts';
import { listModelServers } from './model-servers.ts';
import { countPendingQuestions } from './questions.ts';
import { includedAgents, declaredTools, listAgents, type ReadyAgent } from './registry.ts';
import { outagesView, pauseOf } from './pauses.ts';
import { reportIssue } from './report-exports.ts';
import { monthCosts, stats, type Run } from './runs.ts';
import { nextRunOf } from './scheduler.ts';
import { getSettings } from './settings.ts';
import { getAgentToolSettings, listSources } from './toolsources.ts';
import { getWatchState, watchableTools } from './watch.ts';
import { updateInfo } from './updates.ts';
import { t } from './language.ts';

interface Connection {
  name: string;
  state: string;
  problem: boolean;
  checkedAt: string | null;
  href: string;
  mcp?: string;
  drive?: boolean;
}

function lastResult(id: string) {
  const run = db().prepare(`SELECT id, status, started_at, error FROM runs
    WHERE agent_id = ? AND dry_run = 0 ORDER BY id DESC LIMIT 1`).get(id) as Pick<Run, 'id' | 'status' | 'started_at' | 'error'> | undefined;
  if (!run) return null;
  const { status, started_at, error } = run;
  let reason: string | null = null;
  if (status === 'interrompu') reason = t('Run interrupted by a restart.');
  if (status === 'erreur') {
    const failures = db().prepare(`SELECT title, substr(data,1,500) AS detail FROM run_events
      WHERE run_id = ? AND type = 'resultat_outil' AND (title LIKE '%(erreur)' OR json_extract(data, '$.isError')) ORDER BY id DESC LIMIT 12`).all(run.id);
    const clues = [error, ...failures.map(f => f.title + ' ' + f.detail)].join(' ');
    if (/invalid_grant|expired or revoked/i.test(clues)) reason = t('Google access expired or revoked during this run.');
    else if (/web_search|invalid_tool_input/i.test(clues)) reason = t('Search or tool call refused. Check the parameters in the log.');
    else if (/Google OAuth|drive_/i.test(clues)) reason = t('Google error. Check the connection and the folder’s permissions.');
    else if (/timeout|fetch failed|ECONN/i.test(clues)) reason = t('Timed out or service unreachable. Check the connection before running again.');
    else if (/429|rate_limit/i.test(clues)) reason = t('Rate limit reached. Try again later.');
    else reason = t('Failure to look into in the log.');
  }
  return { id: run.id, status, started_at, reason };
}

export function diagnostic() {
  const sources = listSources();
  const connections: Connection[] = [];
  // A provider is shown if it has a key, or if it would need one: the general model or an agent's model is from that
  // provider.
  const needed = new Set<ModelSource>([providerOf(generalModel())]);
  const available = new Map<string, Connection>();
  const related = new Map<string, Connection>();
  for (const source of sources) {
    const mcp = source.kind === 'mcp';
    const drive = !mcp && source.id === 'google-drive';
    const check = drive && source.ready ? lastDriveCheck() : null;
    const oauth = source.details?.oauth;
    const disconnected = oauth?.configured && !oauth.connected;
    let state = source.ready ? t('Configured') : drive ? t('Not connected') : t('Not configured');
    if (mcp) state = source.error ? t('Connection failed') : source.ready ? t('Tools listed') : t('No tools');
    if (disconnected) state = t('OAuth needs reconnecting');
    const connection: Connection = {
      name: source.name,
      href: !mcp && source.id === 'notifications' ? '#/settings/notifications' : '#/tools',
      problem: check?.problem ?? (!source.ready || !!disconnected),
      state: check?.state ?? state,
      checkedAt: check?.checkedAt ?? (mcp && !source.error && !disconnected ? source.details?.toolsAt : null) ?? null,
      drive: drive && source.ready,
      ...(mcp ? { mcp: source.id } : {}),
    };
    if (mcp || drive || ['mail', 'serveurs', 'notifications'].includes(source.id)) connections.push(connection);
    for (const tool of source.tools) {
      available.set(tool.key, connection);
      if (!mcp) related.set(tool.name, connection);
    }
  }

  // The agents Ava comes with, as long as they have never worked: nobody has asked to send email yet, so the missing
  // account is not an incident.
  const included = new Set(includedAgents());
  const unset = new Set(sources.filter((s) => s.kind !== 'mcp' && s.id === 'mail' && !s.ready).flatMap((s) => s.tools.map((tool) => available.get(tool.key))));

  const used = new Set<Connection>();
  const costs = monthCosts();
  const agents = listAgents().map(agent => {
    const id = agent.id;
    const issues = new Set<string>();
    let reportProblem: string | null = null;
    const spent = costs.get(id)?.cost ?? 0;
    const last = lastResult(id);
    const idle = included.has(id) && !last;
    const inspect = (connection?: Connection) => {
      if (!connection || (idle && unset.has(connection))) return;
      used.add(connection);
      if (connection.problem) issues.add(connection.name + ' · ' + connection.state);
    };
    if (!agent.def) issues.add(t('Cannot load the harness.'));
    else try {
      const tools = new Set(declaredTools(agent.def).map(t => t.name));
      for (const name of tools) inspect(related.get(name));
      for (const { tool_key: key } of getAgentToolSettings(id)) {
        const name = key.split(':').at(-1)!;
        if (key.startsWith('harnais:') ? !tools.has(name) : !available.has(key)) issues.add(t('Missing tool · {name}', { name }));
        else inspect(available.get(key));
      }
      reportProblem = reportIssue(id);
      const settings = getSettings(agent as ReadyAgent);
      needed.add(providerOf(settings.model));
      if (settings.monthlyBudget && spent >= settings.monthlyBudget) issues.add(t('Monthly cap reached.'));
      if (settings.watch) {
        const name = settings.watch.tool;
        if (!watchableTools(agent as ReadyAgent).some(tool => tool.name === name)) issues.add(t('Cannot watch · {name}', { name }));
        else if (getWatchState(id)?.outcome === 'erreur') issues.add(t('The last watch check failed.'));
      }
    } catch { issues.add(t('Check this agent’s tools and settings.')); }
    return { id, name: agent.def?.name ?? id, issues: [...issues], reportProblem, spent, last, next: nextRunOf(id), pause: pauseOf(id) };
  });
  const providers = [...new Set<ModelSource>([...PROVIDERS, ...listModelServers().map((server) => `server:${server.id}` as const), ...needed])].flatMap((source): Connection[] => {
    const ready = sourceReady(source);
    if (!ready && !needed.has(source)) return [];
    const state = isServer(source) ? (ready ? t('Configured') : t('Not configured')) : ready ? t('Key configured') : t('Missing key');
    return [{ name: sourceName(source), state, problem: !ready, href: '#/settings/data', checkedAt: null }];
  });
  return {
    at: now(), ...stats(), approvals: countPendingApprovals(), questions: countPendingQuestions(), improvements: listImprovements(), comebacks: comebacks(), backupOverdue: overdueBackup(), update: updateInfo(), outages: outagesView(), agents,
    connections: [...providers, ...connections.filter(c => used.has(c) || c.mcp || !c.problem || c.checkedAt)],
  };
}
