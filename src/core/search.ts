import { db } from './db.ts';
import { listAgents } from './registry.ts';
import { t } from './language.ts';

const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const excerpt = (text: string) => text.slice(0, 200).replace(/[*_`#>|]/g, ' ').replace(/\s+/g, ' ').trim();

export function search(query: string) {
  const number = /^#(\d{1,15})$/.exec(query);
  const terms = normalize(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!terms.length) return [];
  const matches = (text: string) => {
    const value = normalize(text);
    return terms.every(term => value.includes(term));
  };
  const agents = listAgents();
  const names = new Map(agents.map(a => [a.id, a.def?.name ?? a.id]));
  const foundAgents = number ? [] : agents.filter(a => matches(`${a.id} ${a.def?.name ?? ''} ${a.def?.description ?? ''}`))
    .slice(0, 6).map(a => ({ kind: 'agent', id: a.id, title: names.get(a.id)!, detail: excerpt(a.def?.description ?? '') }));
  const scenarios = number ? [] : db().prepare('SELECT id, name, goal FROM scenarios ORDER BY name COLLATE NOCASE').all() as Array<{
    id: number; name: string; goal: string;
  }>;
  const foundScenarios = scenarios.filter(s => matches(s.name + ' ' + s.goal)).slice(0, 6)
    .map(s => ({ kind: 'scenario', id: s.id, title: s.name, detail: excerpt(s.goal) }));

  // Only words in quotes, no FTS operator supplied by the user.
  const expression = terms.map(term => `"${term}"*`).join(' AND ');
  const reports = (number
    ? db().prepare('SELECT id, agent_id, substr(result,1,200) AS detail FROM reports WHERE id = ?').all(Number(number[1]))
    : db().prepare(`SELECT rowid AS id, agent_id, snippet(report_search, 2, '', '', '…', 18) AS detail
        FROM report_search WHERE report_search MATCH ? ORDER BY rowid DESC LIMIT 12`).all(expression)
  ) as Array<{ id: number; agent_id: string; detail: string }>;
  return [...foundAgents, ...foundScenarios, ...reports.map(r => ({
    kind: 'report', id: r.id, title: t('{names} · Report #{id}', { names: names.get(r.agent_id) ?? r.agent_id, id: r.id }), detail: excerpt(r.detail),
  }))];
}
