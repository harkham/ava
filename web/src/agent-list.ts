interface Agent {
  id: string;
  name: string;
  description: string;
  settings?: { enabled: boolean; schedule: string | null; model: string };
}

export const planned = (a: Agent) => !!(a.settings?.enabled && a.settings.schedule);
const searchable = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export type AgentFilter = 'all' | 'scheduled' | 'manual';

export function filterAgents<T extends Agent>(agents: T[], filter: AgentFilter, query: string) {
  const search = searchable(query);
  return agents.filter((a) =>
    (filter === 'all' || planned(a) === (filter === 'scheduled')) &&
    (!search || searchable([a.name, a.id, a.description, a.settings?.model].join(' ')).includes(search)),
  );
}
