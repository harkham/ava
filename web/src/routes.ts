// The page addresses (#/agents/news/settings) were in French until version 0.3. The old ones still work: they are in
// the notifications already sent, in the shortcuts of an installed app and in bookmarks.

const PAGES: Record<string, string> = {
  aujourdhui: 'today',
  calendrier: 'calendar',
  carnet: 'notebook',
  couts: 'costs',
  historique: 'history',
  laboratoire: 'laboratory',
  modeles: 'library',
  'nouvel-agent': 'new-agent',
  outils: 'tools',
  reglages: 'settings',
  validations: 'approvals',
};

/** What follows the page, by page: an agent called “carnet” or “outils” keeps its id. */
const PARTS: Record<string, Record<string, string>> = {
  chat: { rapport: 'report' },
  history: { jour: 'today', erreurs: 'errors' },
  notebook: { fichiers: 'files' },
  scenarios: { nouveau: 'new' },
  settings: { apparence: 'appearance', donnees: 'data', hive: 'ava', securite: 'security' },
  tools: { catalogue: 'catalog', coffre: 'vault', 'google-erreur': 'google-error', 'mcp-erreur': 'mcp-error' },
};
const AGENT_TABS: Record<string, string> = { etat: 'memory', historique: 'history', lancer: 'overview', outils: 'tools', rapports: 'reports', reglages: 'settings' };
const AGENT_SETTINGS: Record<string, string> = { fiche: 'profile', modele: 'model', rapports: 'reports', securite: 'security', travail: 'work' };

const translated = (names: Record<string, string> | undefined, part: string) => (names && Object.hasOwn(names, part) ? names[part]! : part);

/** The parts of an address, with today's names. */
export function currentRoute(parts: string[]): string[] {
  const [first, second, ...rest] = parts;
  if (first === undefined) return parts;
  const page = translated(PAGES, first);
  if (second === undefined) return [page];
  if (page === 'agents') {
    const [tab, section, ...others] = rest;
    return [page, second, ...(tab === undefined ? [] : [translated(AGENT_TABS, tab)]), ...(section === undefined ? [] : [translated(AGENT_SETTINGS, section)]), ...others];
  }
  const part = page === 'scenarios' ? second.replace(/^copie-/, 'copy-').replace(/^modele-/, 'template-') : second;
  return [page, translated(PARTS[page], part), ...rest];
}
