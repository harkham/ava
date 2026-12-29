// Access to the server's API and types of the data exchanged.
import { t, type Language } from './language';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Opinion = 'bien' | 'a_corriger';
export type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';

export interface WatchFilter {
  list: string;
  key: string;
  field: string;
  op: 'all' | 'equals' | 'contains' | 'empty' | 'above';
  value: string;
}
export interface Settings {
  enabled: boolean;
  schedule: string | null;
  /** The model used: its own, otherwise the general model. */
  model: string;
  /** Its own model (null: it follows the general model). */
  ownModel: string | null;
  effort: Effort;
  task: string;
  /** Only when there is something new: the tool Ava calls at each due time, and its parameters. */
  watch: { tool: string; input: Record<string, unknown>; filter?: WatchFilter } | null;
  /** Spending cap in dollars per month (null: no cap). */
  monthlyBudget: number | null;
  /** After reading outside content, its writes wait for your approval. */
  guarded: boolean;
  /** The corrections you accepted are checked again when its instructions or its model change. */
  checkCorrections: boolean;
}

/** The last check of the watched tool (see src/core/watch.ts). */
export interface WatchState {
  seen: string | null;
  checkedAt: string;
  outcome: 'reference' | 'rien' | 'lance' | 'occupe' | 'plafond' | 'erreur';
  message?: string;
  runId?: number;
}
export interface WatchInfo {
  state: WatchState | null;
  /** The read-only tools enabled for the agent, which Ava can call on her own. */
  tools: Array<{ name: string; description: string; params: Array<{ name: string; description: string }> }>;
}

export interface Run {
  id: number;
  agent_id: string;
  trigger: string;
  task: string;
  dry_run: number;
  status: RunStatus;
  result: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
  conversation_id: number | null;
  parent_run_id: number | null;
  /** What you thought of it, given in one tap. */
  opinion: Opinion | null;
}

export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  /** The chosen harness (harnesses/<id>/harness.ts) and its name. */
  harness: string | null;
  harnessName: string | null;
  error?: string;
  settings?: Settings;
  /** What it has cost since the 1st of the month. */
  spentMonth?: number;
  running?: boolean;
  lastRun?: Run | null;
  nextRun?: string | null;
  pause?: Pause | null;
}

export interface ToolInfo {
  name: string;
  description: string;
  input_schema: unknown;
  access: 'lecture' | 'ecriture' | 'validation';
}

export interface Harness {
  id: string;
  name: string;
  description: string;
  error?: string;
}

export interface AgentDetail extends AgentSummary {
  files: string[];
  tools: ToolInfo[];
  state: Array<{ key: string; value: unknown; updated_at: string }>;
  /** It needs a model that searches the web by itself. */
  searchesWeb: boolean;
}

export interface RunEvent {
  id: number;
  run_id: number;
  at: string;
  type: string;
  title: string;
  data: unknown;
}

export interface Note {
  id: number;
  /** 'global': read by all agents. 'agents': only by those in `agents`. */
  scope: 'global' | 'agents';
  agents: string[];
  title: string;
  content: string;
  author: string;
  /** Pinned: the agents read it in full on every run. Otherwise, they only see its title. */
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export type NoteInput = Pick<Note, 'title' | 'content' | 'scope' | 'agents' | 'pinned'>;

/** Signing in to Ava: signed in or not, password already chosen, and the number of devices signed in. */
export interface AuthState {
  connected: boolean;
  passwordSet: boolean;
  /** Ava's language, for all devices; null: never chosen. */
  language: Language | null;
  sessions?: number;
}

/** An agent's API key (webhook): it is never sent back after it is created. */
export interface HookInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

/** A question an agent asks you during a run: it waits for your answer. */
export interface Question {
  id: number;
  run_id: number;
  agent_id: string;
  question: string;
  choices: string[];
  answer: string | null;
  status: 'en_attente' | 'repondue' | 'expiree' | 'annulee';
  created_at: string;
  answered_at: string | null;
}

export interface Approval {
  id: number;
  run_id: number | null;
  agent_id: string;
  tool: string;
  input: unknown;
  summary: string | null;
  status: 'en_attente' | 'acceptee' | 'refusee' | 'echec';
  result: string | null;
  created_at: string;
  decided_at: string | null;
  /** Where it comes from, on the “Approvals” page, as long as it is pending. */
  origin?: { runId: number; agentId: string } | null;
  /** The phone call it became, once accepted. */
  call?: { id: number; running: boolean } | null;
  /** It leaves by itself in this many milliseconds, because you let it, in the chat (null: it waits for you). */
  leavesIn?: number | null;
}

export type SearchResult = {
  kind: 'agent' | 'report';
  id: string | number;
  title: string;
  detail: string;
};

export interface Overview {
  runsToday: number;
  errorsToday: number;
  costMonth: number;
  pendingApprovals: number;
  pendingQuestions: number;
  pendingImprovements: number;
  unreadNotifications: number;
  models: ModelGroup[];
  sourceEditing: boolean;
  timezone: string;
  /** Whether the general model has what it needs (its key), and the name of its provider. */
  modelReady: boolean;
  provider: string;
  generalModel: string;
  /** Whether the model of the chat can search the web. */
  chatWeb: boolean;
  /** A version newer than this one. */
  update: UpdateInfo['available'];
  /** The first steps; null: this Ava was in use before they existed. */
  setup: { open: boolean; left: SetupStep[] } | null;
}

export interface UpdateInfo {
  current: string;
  check: boolean;
  checkedAt: string | null;
  error: string | null;
  available: { version: string; url: string; hidden: boolean } | null;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  // Session closed or expired: the app goes back to the sign-in screen (App.tsx).
  if (response.status === 401 && (data as { code?: string }).code === 'connexion_requise') window.dispatchEvent(new Event('hive:signed-out'));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? t('Error {status}', { status: response.status }));
  return data as T;
}

export interface RoleHistory {
  role: string;
  versions: { id: number; content: string; replaced_at: string }[];
  suggestions: { text: string; count: number }[];
}
export interface Variant { model: string; role: string }
export interface Laboratory extends Variant {
  run: Run;
  trials: (Run & Variant & { batch: number; variant: number; rating: number | null })[];
}
/** A change an agent proposes to its instructions (src/core/improvements.ts). */
export interface ImprovementSummary {
  id: number;
  agentId: string;
  agentName: string;
  runId: number;
  status: 'running' | 'proposed' | 'none' | 'failed' | 'applied' | 'dismissed' | 'replaced';
  /** Your remark; null: it started from a failure. */
  comment: string | null;
  explanation: string | null;
  error: string | null;
  createdAt: string;
}
export interface Improvement extends ImprovementSummary {
  /** Line by line; null: too long to compare. */
  changes: Array<{ kind: 'commun' | 'ajout' | 'retrait'; text: string }> | null;
  roleAfter: string | null;
  trials: Array<{
    source: { id: number; task: string; startedAt: string; status: RunStatus; opinion: Opinion | null; result: string | null; error: string | null };
    trial: { id: number; status: RunStatus; result: string | null; error: string | null };
  }>;
  /** The corrections accepted before, with these new instructions; null: not tried. */
  review: ProposalReview | null;
  /** Applied, and now one of the corrections to check. */
  kept: boolean;
  cost: number;
  decidedAt: string | null;
  paused: boolean;
  runError: string | null;
}
/** The corrections you accepted, checked again when the agent changes (src/core/corrections.ts). */
export interface CorrectionCheck {
  /** unstable: broken once out of two; failed: the check itself could not be done. */
  verdict: 'holds' | 'broken' | 'unstable' | 'unsure' | 'failed';
  /** The passage at fault; for failed, the error. */
  evidence: string | null;
  answer: string | null;
}
export interface ProposalReview {
  status: 'running' | 'done' | 'stopped';
  problem: string | null;
  checks: Array<CorrectionCheck & { correctionId: number; remark: string; rule: string }>;
}
export interface Correction {
  id: number;
  runId: number;
  improvementId: number | null;
  remark: string;
  rule: string | null;
  /** manual: nothing checks it, and problem says why. */
  status: 'checking' | 'active' | 'manual';
  problem: string | null;
  createdAt: string;
  /** null: not checked yet with the current instructions and model. */
  check: CorrectionCheck | null;
}
export interface AgentCorrections {
  /** Who checks them, when it is a model of your servers, and how well (null: never measured). */
  judge: { name: string; score: JudgeScore | null } | null;
  automatic: boolean;
  running: boolean;
  problem: string | null;
  checkedAt: string | null;
  /** About what checking them all costs, in dollars. */
  cost: number;
  corrections: Correction[];
}
export interface News {
  at: string;
  runs: { id: number; agent_id: string; preview: string; status: RunStatus; ended_at: string }[];
  pending: { id: number; agent_id: string; tool: string; summary: string | null }[];
}

export const api = {
  news: (since: string) => request<News>('GET', '/api/news?since=' + encodeURIComponent(since)),
  history: (filters: Record<string, string>) =>
    request<{ runs: Run[]; agents: string[]; more: boolean }>('GET', '/api/history?' + new URLSearchParams(filters)),
  decisions: (id: string) => request<Pick<Approval, 'id' | 'tool' | 'status' | 'decided_at' | 'run_id'>[]>('GET', `/api/agents/${id}/decisions`),
  versions: (id: string) => request<RoleHistory>('GET', `/api/agents/${id}/versions`),
  laboratory: (id: number) => request<Laboratory>('GET', `/api/runs/${id}/laboratory`),
  simulate: (id: number, variants: Variant[]) => request<number[]>('POST', `/api/runs/${id}/laboratory`, variants),
  rate: (id: number, rating: number | null) => request('PUT', `/api/trials/${id}/rating`, { rating }),
  authState: () => request<AuthState>('GET', '/api/auth/status'),
  login: (password: string) => request<{ connected: boolean }>('POST', '/api/auth/login', { password }),
  firstLogin: (code: string, password: string, language: Language) =>
    request<{ connected: boolean; setup: boolean }>('POST', '/api/auth/first-login', { code, password, language }),
  logout: () => request<{ connected: boolean }>('POST', '/api/auth/logout'),
  changePassword: (current: string, next: string) => request<{ sessions: number }>('POST', '/api/auth/password', { current, next }),
  logoutOthers: () => request<{ sessions: number }>('POST', '/api/auth/logout-others'),
  search: (query: string) => request<SearchResult[]>('POST', '/api/search', { query }),
  diagnostic: () => request<Diagnostic>('GET', '/api/diagnostic'),
  checkDrive: () => request<Diagnostic>('POST', '/api/diagnostic/drive'),
  overview: () => request<Overview>('GET', '/api/overview'),
  agents: () => request<AgentSummary[]>('GET', '/api/agents'),
  agent: (id: string) => request<AgentDetail>('GET', `/api/agents/${id}`),
  harnesses: () => request<{ harnesses: Harness[]; roleTemplate: string }>('GET', '/api/harnesses'),
  createAgent: (agent: { id: string; name: string; description: string; harness: string; instructions: string }) =>
    request<AgentSummary>('POST', '/api/agents', agent),
  updateAgent: (id: string, patch: { name?: string; description?: string }) => request<AgentSummary>('PUT', `/api/agents/${id}`, patch),
  deleteAgent: (id: string) => request<{ ok: boolean }>('DELETE', `/api/agents/${id}`),
  file: (id: string, name: string) =>
    request<{ name: string; content: string; editable: boolean }>('GET', `/api/agents/${id}/files/${encodeURIComponent(name)}`),
  saveFile: (id: string, name: string, content: string, expected?: string) =>
    request<{ ok: boolean; restart: boolean }>('PUT', `/api/agents/${id}/files/${encodeURIComponent(name)}`, { content, expected }),
  saveSettings: (id: string, settings: Partial<Settings>) => request<Settings>('PUT', `/api/agents/${id}/settings`, settings),
  resume: (id: string) => request<{ ok: boolean }>('POST', `/api/agents/${id}/resume`),
  watch: (id: string) => request<WatchInfo>('GET', `/api/agents/${id}/watch`),
  checkWatch: (id: string) => request<WatchState>('POST', `/api/agents/${id}/watch/check`),
  previewSchedule: (expression: string) =>
    request<{ next: string[] } | { error: string }>('GET', `/api/schedule/preview?expression=${encodeURIComponent(expression)}`),
  startRun: (id: string, task: string, dryRun: boolean, extra: LaunchExtra = {}) =>
    request<{ runId: number }>('POST', `/api/agents/${id}/runs`, { task, dryRun, ...extra }),
  runFiles: (runId: number) => request<RunFile[]>('GET', `/api/runs/${runId}/files`),
  sharedFiles: () => request<SharedFile[]>('GET', '/api/files'),
  uploadSharedFile: (path: string, data: string) => request<SharedFile[]>('POST', '/api/files', { path, data }),
  deleteSharedFile: (path: string) => request<SharedFile[]>('DELETE', `/api/files?path=${encodeURIComponent(path)}`),
  runs: (agent?: string, limit = 50) => request<Run[]>('GET', `/api/runs?limit=${limit}${agent ? `&agent=${agent}` : ''}`),
  run: (id: number, after = 0) => request<{ run: Run; events: RunEvent[] }>('GET', `/api/runs/${id}?after=${after}`),
  cancelRun: (id: number) => request<{ cancelled: boolean }>('POST', `/api/runs/${id}/cancel`),
  setOpinion: (id: number, opinion: Opinion | null) => request<{ ok: boolean }>('PUT', `/api/runs/${id}/opinion`, { opinion }),
  improve: (runId: number, comment?: string) => request<{ id: number }>('POST', `/api/runs/${runId}/improve`, { comment }),
  improvements: (filter: { run?: number; agent?: string } = {}) =>
    request<ImprovementSummary[]>('GET', '/api/improvements' + (filter.run ? `?run=${filter.run}` : filter.agent ? `?agent=${filter.agent}` : '')),
  improvement: (id: number) => request<Improvement>('GET', `/api/improvements/${id}`),
  applyImprovement: (id: number) => request<{ resumed: boolean }>('POST', `/api/improvements/${id}/apply`),
  dismissImprovement: (id: number) => request<{ ok: boolean }>('POST', `/api/improvements/${id}/dismiss`),
  corrections: (agentId: string) => request<AgentCorrections>('GET', `/api/agents/${agentId}/corrections`),
  checkCorrections: (agentId: string) => request<{ ok: boolean }>('POST', `/api/agents/${agentId}/corrections/check`),
  saveCorrection: (id: number, rule: string) => request<{ ok: boolean }>('PUT', `/api/corrections/${id}`, { rule }),
  deleteCorrection: (id: number) => request<{ ok: boolean }>('DELETE', `/api/corrections/${id}`),
  uncheckedCorrections: () => request<Array<{ id: string; name: string; corrections: number; cost: number }>>('GET', '/api/corrections/unchecked'),
  checkUnchecked: (agents: string[]) => request<{ ok: boolean }>('POST', '/api/corrections/check', { agents }),
  retryImprovement: (id: number, remark: string) => request<{ id: number }>('POST', `/api/improvements/${id}/retry`, { remark }),
  addFeedback: (id: number, opinion: Opinion, text: string) => request<Note>('POST', `/api/runs/${id}/feedback`, { opinion, text }),
  notes: (agent?: string) => request<Note[]>('GET', '/api/notes' + (agent ? '?agent=' + agent : '')),
  createNote: (note: NoteInput) => request<Note>('POST', '/api/notes', note),
  updateNote: (id: number, note: Partial<NoteInput>) => request<Note>('PUT', `/api/notes/${id}`, note),
  deleteNote: (id: number) => request<{ ok: boolean }>('DELETE', `/api/notes/${id}`),
  adoptNote: (id: number) => request<Note>('POST', `/api/notes/${id}/adopt`),
  approvals: (status?: Approval['status']) => request<Approval[]>('GET', `/api/approvals${status ? `?status=${status}` : ''}`),
  accept: (id: number) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/accept`),
  acceptAll: (ids: number[]) =>
    request<{ accepted: number; failed: { id: number; error: string } | null; left: number }>('POST', '/api/approvals/accept', { ids }),
  rejectAll: (ids: number[], reason?: string) => request<{ rejected: number }>('POST', '/api/approvals/reject', { ids, ...(reason ? { reason } : {}) }),
  reject: (id: number, reason?: string) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/reject`, reason ? { reason } : undefined),
  hook: (id: string) => request<{ hook: HookInfo | null }>('GET', `/api/agents/${id}/hook`),
  createHook: (id: string) => request<{ token: string; hook: HookInfo }>('POST', `/api/agents/${id}/hook`),
  deleteHook: (id: string) => request<{ hook: null }>('DELETE', `/api/agents/${id}/hook`),
  reports: (id: string) => request<ReportStatus>('GET', `/api/agents/${id}/reports`),
  enableReports: (id: string, account: string, link: string) =>
    request<ReportStatus>('PUT', `/api/agents/${id}/reports`, { account, link }),
  disableReports: (id: string) => request<{ ok: boolean }>('DELETE', `/api/agents/${id}/reports`),
  questions: (status?: Question['status']) => request<Question[]>('GET', `/api/questions${status ? `?status=${status}` : ''}`),
  answer: (id: number, response: string) => request<Question>('POST', `/api/questions/${id}/answer`, { answer: response }),
};

// ---- Tools: sources, catalog, MCP, vault, Google
export type Access = 'lecture' | 'ecriture' | 'validation';

export interface SourceTool {
  key: string;
  name: string;
  description: string;
  inputSchema: unknown;
  defaultAccess: Access;
  /** Levels you can choose (none for a tool run by the API). */
  choices: Access[];
  readOnlyHint?: boolean;
}

export interface ToolSource {
  id: string;
  kind: 'integre' | 'mcp';
  name: string;
  description: string;
  ready: boolean;
  message?: string;
  error?: string | null;
  details?: {
    transport: string;
    target: string;
    source: string;
    toolsAt: string | null;
    /** Remote servers: their OAuth connection. */
    oauth?: { configured: boolean; clientId: string | null; connected: boolean; redirectUri: string };
  };
  tools: SourceTool[];
}

export interface InstallField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  default?: string;
  format?: string;
}

export type InstallSpec =
  | { transport: 'http'; url: string; headers: InstallField[] }
  | { transport: 'stdio'; command: string; args: string[]; env: InstallField[] };

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  publisher: string;
  homepage?: string;
  kind: 'integre' | 'mcp';
  verified: boolean;
  install?: InstallSpec;
  unsupported?: string;
  notes?: string;
  installed?: boolean;
}

export interface InstallRequest {
  id: string;
  name: string;
  description: string;
  source: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args: string[];
  fields: Array<{ kind: 'header' | 'env'; name: string; value: string; secret: boolean; format?: string }>;
}

export interface ReportStatus {
  account: string | null;
  limit: string | null;
  target: {
    folderId: string;
    name: string;
    sameAccount: boolean;
    lastRun: number | null;
    endedAt: string | null;
    documentId: string | null;
    error: string | null;
  } | null;
}

export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  account: string | null;
  /** The folder the Drive tools are limited to (with its subfolders); null: the whole Drive. */
  folder: { id: string; name: string } | null;
  redirectUri: string;
}

export interface AgentTools {
  /** access: the level written in the code. The one chosen in the interface is in active, key harnais:<nom>. */
  declared: Array<{ name: string; description: string; access: Access; choices: Access[] }>;
  active: Array<{ tool_key: string; access: Access }>;
  sources: ToolSource[];
}

export const toolsApi = {
  sources: () => request<ToolSource[]>('GET', '/api/sources'),
  catalog: () => request<CatalogEntry[]>('GET', '/api/catalog'),
  install: (body: InstallRequest) => request<{ last_error: string | null; tools: unknown[] }>('POST', '/api/mcp-servers', body),
  refresh: (id: string) => request<{ tools: number }>('POST', `/api/mcp-servers/${id}/refresh`),
  remove: (id: string) => request<{ ok: boolean }>('DELETE', `/api/mcp-servers/${id}`),
  saveOAuthClient: (id: string, clientId: string, clientSecret: string) =>
    request<unknown>('PUT', `/api/mcp-servers/${id}/oauth/client`, { clientId, clientSecret }),
  startOAuth: (id: string) => request<{ url?: string; connected?: boolean }>('POST', `/api/mcp-servers/${id}/oauth/start`),
  disconnectOAuth: (id: string) => request<unknown>('POST', `/api/mcp-servers/${id}/oauth/disconnect`),
  vault: () => request<Array<{ name: string; updated_at: string }>>('GET', '/api/vault'),
  setSecret: (name: string, value: string) => request<{ ok: boolean }>('PUT', `/api/vault/${encodeURIComponent(name)}`, { value }),
  deleteSecret: (name: string) => request<{ ok: boolean }>('DELETE', `/api/vault/${encodeURIComponent(name)}`),
  agentTools: (id: string) => request<AgentTools>('GET', `/api/agents/${id}/tools`),
  saveAgentTools: (id: string, tools: Array<{ key: string; access: Access }>) =>
    request<{ ok: boolean }>('PUT', `/api/agents/${id}/tools`, { tools }),
  google: () => request<GoogleStatus>('GET', '/api/google/status'),
  saveGoogleClient: (clientId: string, clientSecret: string) =>
    request<GoogleStatus>('PUT', '/api/google/client', { clientId, clientSecret }),
  disconnectGoogle: () => request<GoogleStatus>('POST', '/api/google/disconnect'),
  setGoogleFolder: (link: string) => request<GoogleStatus>('PUT', '/api/google/folder', { link }),
  clearGoogleFolder: () => request<GoogleStatus>('DELETE', '/api/google/folder'),
  mail: () => request<MailView>('GET', '/api/mail'),
  createMailAccount: (account: MailAccountInput) => request<MailView>('POST', '/api/mail/accounts', account),
  updateMailAccount: (id: number, account: MailAccountInput) => request<MailView>('PUT', `/api/mail/accounts/${id}`, account),
  updateGoogleMailAccount: (id: number, account: { label: string; fromName: string | null; dailyLimit: number }) =>
    request<MailView>('PUT', `/api/mail/accounts/${id}`, account),
  deleteMailAccount: (id: number) => request<MailView>('DELETE', `/api/mail/accounts/${id}`),
  testMailAccount: (id: number, a?: string) => request<{ ok: boolean; message: string }>('POST', `/api/mail/accounts/${id}/test`, a ? { a } : {}),
  testMailReading: (id: number) => request<{ ok: boolean; message: string }>('POST', `/api/mail/accounts/${id}/test-reading`),
  servers: () => request<ServersView>('GET', '/api/servers'),
  createServer: (server: ServerInput) => request<ServersView & { id: number }>('POST', '/api/servers', server),
  updateServer: (id: number, server: ServerInput) => request<ServersView>('PUT', `/api/servers/${id}`, server),
  deleteServer: (id: number) => request<ServersView>('DELETE', `/api/servers/${id}`),
  testServer: (id: number) => request<{ ok: boolean; message: string }>('POST', `/api/servers/${id}/test`),
};

// ---- Files (src/core/run-files.ts, src/core/shared-files.ts)
/** What the Mail form adds when starting a run. */
export interface LaunchExtra {
  files?: Array<{ name: string; type: string; data: string }>;
  mailValidation?: 'avec_accord' | 'direct';
  mailLock?: { account?: string; to?: string[]; cc?: string[]; subject?: string; text?: string };
}
export interface RunFile {
  id: number;
  run_id: number;
  name: string;
  media_type: string;
  size: number;
  origin: 'produit' | 'depose';
  created_at: string;
  purged_at: string | null;
}
export interface SharedFile {
  path: string;
  size: number;
  modified: string;
}

// ---- Mail (src/core/mail.ts)
export interface MailRights {
  send: boolean;
  read: boolean;
  calendar: boolean;
  /** Add and change events: with calendar only. */
  events: boolean;
}
export interface MailAccount {
  id: number;
  label: string;
  from_address: string;
  from_name: string | null;
  host: string;
  port: number;
  security: 'ssl' | 'starttls';
  username: string;
  daily_limit: number;
  /** smtp, or google (connected through OAuth: no server or password). */
  provider: 'smtp' | 'google';
  /** It can be used: its password, or for Google its token, is saved. */
  hasPassword: boolean;
  /** What Ava may do with it. calendar: Google only. */
  rights: MailRights;
  /** SMTP: the server Ava reads from (null: this account only sends). */
  imap_host: string | null;
  imap_port: number | null;
  sentLastDay: number;
}
export interface MailAccountInput {
  label: string;
  fromAddress: string;
  fromName: string | null;
  host: string;
  port: number;
  security: 'ssl' | 'starttls';
  username: string;
  /** Missing when editing: the saved password stays. */
  password?: string;
  dailyLimit: number;
  imapHost: string | null;
  imapPort: number;
}
export interface MailView {
  accounts: MailAccount[];
  /** The Google OAuth client is saved (Tools → Google Drive): a Google account can be added. */
  googleReady: boolean;
  /** A remark after an action (e.g. a Google authorization left in place). */
  notice?: string;
  recent: Array<{ id: number; account: string; to: string[]; subject: string; attachments: string[]; sent_at: string; run_id: number | null }>;
}

// ---- Index of the MCP registry
export type BrowseSort = 'popularite' | 'telechargements' | 'recents' | 'nom';
export interface BrowseItem extends CatalogEntry {
  stars: number | null;
  downloads: number | null;
  publishedAt: string | null;
  samePackage: number;
}
export interface RegistrySync {
  running: boolean;
  phase: 'copie' | 'popularite' | null;
  seen: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  count: number;
  starsAvailable: boolean;
}

export const registryApi = {
  browse: (p: { q: string; sort: BrowseSort; kind: string; offset: number }) =>
    request<{ total: number; items: BrowseItem[]; sync: RegistrySync }>(
      'GET',
      `/api/registry/browse?${new URLSearchParams({ q: p.q, sort: p.sort, kind: p.kind, offset: String(p.offset) })}`,
    ),
  status: () => request<RegistrySync>('GET', '/api/registry/status'),
  sync: () => request<RegistrySync>('POST', '/api/registry/sync'),
};

// ---- Settings
export interface ApiKeyStatus {
  source: 'interface' | 'environnement' | 'aucune';
  updatedAt: string | null;
}
export type Provider = 'anthropic' | 'openai';
export interface GeneralModel {
  model: string;
  /** The agents that have their own model. */
  exceptions: Array<{ id: string; name: string; model: string }>;
  /** The agents that follow it and search the web, and the model they stay on when it cannot (null: they stop working). */
  web: { model: string | null; agents: Array<{ id: string; name: string }> };
}

/** The models of one provider, or of one of your servers. */
export interface ModelGroup {
  name: string;
  models: string[];
}
/** In dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
}
export interface JudgeScore {
  right: number;
  total: number;
  missed: number;
}
/** A model of one of your servers (src/core/model-servers.ts). Null: the server does not say, or it was never tried. */
export interface ServerModel extends ModelPrice {
  id: string;
  name: string;
  listed: boolean;
  context: number | null;
  images: boolean | null;
  tools: boolean | null;
  judge: JudgeScore | null;
  judging: { done: number; total: number; error: string | null } | null;
}
export interface ModelServer {
  id: string;
  name: string;
  url: string;
  ollama: boolean;
  key: boolean;
  models: ServerModel[];
}
export interface ModelOffer {
  name: string;
  title: string | null;
  price: ModelPrice | null;
  context: number | null;
  images: boolean | null;
  tools: boolean | null;
  runsAt: string | null;
}
export interface ModelTrial {
  tools: boolean;
  seconds: number;
  cost: number;
  context: number | null;
  answer: string;
}
export interface ModelServerInput {
  name: string;
  url: string;
  key?: string;
}
const ofServer = (id: string) => `/api/settings/model-servers/${encodeURIComponent(id)}`;
export const modelServersApi = {
  list: () => request<{ servers: ModelServer[]; container: boolean }>('GET', '/api/settings/model-servers'),
  add: (server: ModelServerInput) => request<ModelServer>('POST', '/api/settings/model-servers', server),
  update: (id: string, server: ModelServerInput) => request<ModelServer>('PUT', ofServer(id), server),
  remove: (id: string) => request<{ ok: boolean }>('DELETE', ofServer(id)),
  test: (id: string) => request<{ ok: boolean }>('POST', `${ofServer(id)}/test`),
  offers: (id: string) => request<{ offers: ModelOffer[] | null }>('GET', `${ofServer(id)}/offers`),
  choose: (id: string, name: string, price: 'listed' | { input: number; output: number }) => request<ServerModel>('PUT', `${ofServer(id)}/models`, { name, price }),
  removeModel: (id: string, name: string) => request<ModelServer>('POST', `${ofServer(id)}/models/remove`, { name }),
  tryModel: (id: string, name: string) => request<ModelTrial>('POST', `${ofServer(id)}/models/try`, { name }),
  judge: (id: string, name: string) => request<{ ok: boolean }>('POST', `${ofServer(id)}/models/judge`, { name }),
};
export const settingsApi = {
  apiKeys: () => request<Record<Provider, ApiKeyStatus>>('GET', '/api/settings/keys'),
  saveApiKey: (provider: Provider, apiKey: string) => request<ApiKeyStatus>('PUT', `/api/settings/keys/${provider}`, { apiKey }),
  deleteApiKey: (provider: Provider) => request<ApiKeyStatus>('DELETE', `/api/settings/keys/${provider}`),
  testApiKey: (provider: Provider) => request<{ ok: boolean }>('POST', `/api/settings/keys/${provider}/test`),
  model: () => request<GeneralModel>('GET', '/api/settings/model'),
  saveModel: (model: string) => request<GeneralModel>('PUT', '/api/settings/model', { model }),
  saveLanguage: (language: Language) => request<{ language: Language }>('PUT', '/api/settings/language', { language }),
};

/** The ElevenLabs voices for the voice conversation (src/core/speech.ts). Amounts in dollars. */
export interface ElevenSpeech {
  configured: boolean;
  voices: Array<{ id: string; name: string; accent: string | null; speaks: boolean; calls: boolean }>;
  error: string | null;
  budget: number;
  spent: number;
}

// ---- The keys of the voices (Settings → Voice): for all devices, never shown again.
export const voiceApi = {
  eleven: () => request<ElevenSpeech>('GET', '/api/voice/eleven'),
  saveElevenKey: (key: string) => request<ElevenSpeech>('PUT', '/api/voice/eleven/key', { key }),
  saveElevenBudget: (budget: number) => request<ElevenSpeech>('PUT', '/api/voice/eleven/budget', { budget }),
  googleKey: () => request<{ configured: boolean }>('GET', '/api/voice/google'),
  saveGoogleKey: (apiKey: string) => request<{ configured: boolean; voices: number }>('PUT', '/api/voice/google', { apiKey }),
  deleteGoogleKey: () => request<{ configured: boolean }>('DELETE', '/api/voice/google'),
};

// ---- Chat
export interface Conversation {
  pinned: number;
  archived: number;
  id: number;
  agent_id: string;
  title: string;
  about_run_id: number | null;
  created_at: string;
  updated_at: string;
}
/** A chat message: what you wrote, and the agent's reply (a run). */
export interface ChatMessage {
  runId: number;
  message: string;
  /** The files attached to your message. */
  attachments: Array<{ name: string; kind: 'image' | 'document'; size: number }>;
  status: RunStatus;
  reply: string | null;
  /** The reply being written, while it is working (reply stays empty until the end). */
  partial: string | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  /** Tasks handed over included. */
  costUsd: number;
  /** What it is doing, while it is working. */
  activity: string[];
  delegations: Array<{ runId: number; agentId: string; agentName: string; status: RunStatus }>;
  /** The actions put in “Approvals” by Ava or the agents she handed a task over to, decided or not. */
  approvals: Array<Approval & { agentName: string }>;
}
/** The report a conversation opened with “Discuss” is about. */
/** What a conversation is about: a report, or the message of the day (runId null). */
export interface ConversationAbout {
  runId: number | null;
  agentId: string;
  agentName: string;
  task: string;
  startedAt: string;
}
export interface ConversationDetail {
  conversation: Conversation;
  agent: { id: string; name: string };
  about: ConversationAbout | null;
  messages: ChatMessage[];
  busy: boolean;
}
/** A file attached to a message, in base64 (the server sends it to the Files API). */
export interface ChatFile {
  name: string;
  type: string;
  data: string;
}
export const chatApi = {
  find: (query: string, archived: boolean, offset: number) =>
    request<Conversation[]>('POST', '/api/conversations/search', { query, archived, offset }),
  edit: (id: number, patch: { title?: string; pinned?: boolean; archived?: boolean }) =>
    request<Conversation>('PATCH', `/api/conversations/${id}`, patch),
  conversations: () => request<Conversation[]>('GET', '/api/conversations'),
  // visible: the page is on screen (a reply that arrives needs no notification).
  conversation: (id: number, visible = false) =>
    request<ConversationDetail>('GET', `/api/conversations/${id}${visible ? '?visible=1' : ''}`),
  // about: the conversation starts from a report (“Discuss”) or answers the message of the day, attached to the message.
  // voice: dictated in a voice conversation (Ava replies in short sentences, read aloud).
  // shared: its text or its files come from another app (“Share”).
  start: (message: string, files: ChatFile[] = [], about: { runId?: number; day?: boolean } = {}, { voice = false, shared = false } = {}) =>
    request<{ id: number; runId: number }>('POST', '/api/conversations', { message, files, aboutRunId: about.runId, aboutDay: about.day, voice, shared }),
  send: (id: number, message: string, files: ChatFile[] = [], { voice = false, shared = false } = {}) =>
    request<{ runId: number }>('POST', `/api/conversations/${id}/messages`, { message, files, voice, shared }),
  remove: (id: number) => request<{ ok: boolean }>('DELETE', `/api/conversations/${id}`),
  // Ava's personality (Settings): when empty, the tone is that of her role.
  personality: () => request<Personality>('GET', '/api/chat/personality'),
  savePersonality: (personality: Personality) => request<Personality>('PUT', '/api/chat/personality', personality),
};
export interface Personality {
  ecrit: string;
  oral: string;
}

// ---- Spending of the month, per agent
export interface CostsView {
  since: string;
  total: number;
  agents: Array<{ id: string; name: string; spent: number; runs: number; budget: number | null }>;
}
export const costsApi = { month: () => request<CostsView>('GET', '/api/costs') };

// ---- Backup to Google Drive
export interface BackupView {
  folder: { id: string; name: string } | null;
  last: { at: string; ok: boolean; name?: string; size?: number; deleted?: number; error?: string; retryAt?: string } | null;
  /** The last good one, kept when a later one fails. */
  lastOk: { at: string; size?: number } | null;
  /** No good backup for two days. */
  overdue: boolean;
  /** The last test restore. */
  check: {
    at: string;
    ok: boolean;
    name?: string;
    content?: { agents: number; notes: number; conversations: number; runs: number; secrets: number };
    error?: string;
  } | null;
  next: string | null;
  googleConnected: boolean;
}
export const backupApi = {
  state: () => request<BackupView>('GET', '/api/backup'),
  setFolder: (link: string) => request<BackupView>('PUT', '/api/backup/folder', { link }),
  clearFolder: () => request<BackupView>('DELETE', '/api/backup/folder'),
  run: () => request<BackupView>('POST', '/api/backup/run'),
  verify: () => request<BackupView>('POST', '/api/backup/check'),
};

// ---- Reminders (src/core/reminders.ts)
export type ReminderChannel = 'notification' | 'sms' | 'call';
export interface Reminder {
  id: number;
  /** Null: written on the Reminders page. */
  agent_id: string | null;
  text: string;
  due_at: string;
  channel: ReminderChannel;
  /** Null: still waiting. */
  notified_at: string | null;
  problem: string | null;
}
export interface RemindersView {
  pending: Reminder[];
  sent: Reminder[];
  /** A device receives them. */
  reachable: boolean;
  /** Is there what it takes to send you an SMS, or to call you? */
  channels: { sms: boolean; call: boolean };
}
export const remindersApi = {
  list: () => request<RemindersView>('GET', '/api/reminders'),
  add: (reminder: { text: string; channel: ReminderChannel } & ({ at: string } | { inMinutes: number })) => request<RemindersView>('POST', '/api/reminders', reminder),
  remove: (id: number) => request<RemindersView>('DELETE', `/api/reminders/${id}`),
};

// ---- Notifications
export type PushTopic = 'daily' | 'reminder' | 'validation' | 'chat' | 'erreur' | 'agent';
export interface PushDevice {
  id: string;
  label: string;
  topics: PushTopic[];
  created_at: string;
  last_success_at: string | null;
  last_error: string | null;
}
/** A notification sent by Ava (Notifications page). */
export interface SentNotification {
  id: number;
  topic: PushTopic;
  title: string;
  body: string;
  url: string;
  /** Devices whose push service accepted the notification. */
  sent: number;
  failed: number;
  /** 1: held during quiet hours; 2: arrived in the summary at the end of quiet hours. */
  held: number;
  /** How many times the same one came back, without being sent again. */
  repeats: number;
  created_at: string;
  read_at: string | null;
}
export interface PushInfo {
  publicKey: string;
  topics: Array<{ id: PushTopic; label: string }>;
  devices: PushDevice[];
}
export const pushApi = {
  info: () => request<PushInfo>('GET', '/api/push'),
  register: (subscription: PushSubscriptionJSON, label: string, topics?: PushTopic[]) =>
    request<PushDevice>('POST', '/api/push/devices', { subscription, label, topics }),
  setTopics: (id: string, topics: PushTopic[]) => request<{ ok: boolean }>('PUT', `/api/push/devices/${id}`, { topics }),
  remove: (id: string) => request<{ ok: boolean }>('DELETE', `/api/push/devices/${id}`),
  test: (id: string) => request<{ sent: number }>('POST', '/api/push/test', { id }),
  notifications: () => request<SentNotification[]>('GET', '/api/notifications'),
  markRead: (until: number) => request<{ ok: boolean }>('POST', '/api/notifications/read', { until }),
};

// ---- The first steps (src/api-setup.ts), page #/start
export type SetupStep = 'key' | 'phone' | 'agent' | 'backup';
export interface SetupView {
  open: boolean;
  done: Record<SetupStep, boolean>;
  /** The only address Ava answers on (HIVE_URL). */
  address: string;
  reach: 'https' | 'computer' | 'network';
  timezone: string;
  devices: Array<{ id: string; label: string }>;
  /** The first agent searches the web: false when no model you connected can. */
  web: boolean;
  /** The first agent you added, and its last run. */
  agent: { id: string; name: string; runId: number | null } | null;
}
export const setupApi = {
  view: () => request<SetupView>('GET', '/api/setup'),
  close: () => request<{ ok: boolean }>('POST', '/api/setup/close'),
  hide: (step: SetupStep) => request<{ ok: boolean }>('POST', '/api/setup/hide', { step }),
  watch: (topics: string, time: string) => request<{ agentId: string; runId: number }>('POST', '/api/setup/watch', { topics, time }),
};

// ---- SSH servers (src/api-servers.ts): Tools → Servers, for the Servers pack
export interface Server {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  mode: 'accord' | 'auto';
  /** limite: a user without privileges; complet: sudo without a password. */
  acces: 'limite' | 'complet';
  public_key: string;
  host_key: string | null;
  created_at: string;
}
export type ServerInput = Pick<Server, 'name' | 'host' | 'port' | 'username' | 'mode' | 'acces'>;
export interface ServersView {
  servers: Server[];
}

// ---- Calls and SMS (src/api-phone.ts): Tools → Phone
export interface PhoneSettings {
  numberId: string | null;
  number: string | null;
  voiceId: string | null;
  voiceName: string | null;
  language: string;
  introduction: string;
  maxMinutes: number;
  smsSender: string | null;
  smsSignature: string;
  monthlyBudget: number;
  countries: string[];
  /** Asking in the chat is enough: the call or the SMS leaves without an approval. */
  directChat: boolean;
  /** With directChat: so does every call of the chat, whoever gave the number and whatever was read. */
  anyChatCall: boolean;
  /** Your own phone: “me” for the agents (empty: not given). */
  ownNumber: string;
  /** The SMS to this number leave without an approval, up to freeSmsPerDay. */
  smsToMe: boolean;
  contacts: Array<{ name: string; number: string }>;
}
export interface PhoneCall {
  id: number;
  agent_id: string | null;
  run_id: number | null;
  number: string;
  /** The number, easier to read. */
  readable: string;
  callee: string;
  goal: string;
  opening: string;
  status: 'starting' | 'running' | 'done' | 'failed' | 'unknown';
  answer: string | null;
  /** How it ended, in Ava's language. */
  outcome: string;
  summary: string | null;
  /** Null: not known, or deleted with the log detail. */
  transcript: Array<{ who: 'ava' | 'other'; text: string; at: number }> | null;
  seconds: number | null;
  /** In dollars: the voice, plus the phone network once it is known. */
  cost: number;
  error: string | null;
  started_at: string;
}
export interface PhoneView {
  /** The ElevenLabs key is saved. */
  eleven: boolean;
  /** The Twilio account whose key is saved. */
  twilio: string | null;
  settings: PhoneSettings;
  /** What is missing, in Ava's language (null: ready). */
  missing: { calls: string | null; sms: string | null };
  countries: Array<{ code: string; name: string }>;
  spent: number;
  freeSmsPerDay: number;
  calls: PhoneCall[];
  sms: Array<{ id: number; run_id: number | null; number: string; readable: string; sender: string; text: string; parts: number; status: 'sent' | 'delivered' | 'failed' | 'unknown'; cost: number | null; error: string | null; sent_at: string }>;
}
export interface PhoneAccount {
  numbers: Array<{ id: string; number: string; readable: string; country: string | null; label: string; answeredBy: { id: string; name: string } | null }>;
  voices: Array<{ id: string; name: string; languages: Array<{ language: string; accent: string | null; sample: string | null }>; sample: string | null }>;
}
export const phoneApi = {
  view: () => request<PhoneView>('GET', '/api/phone'),
  account: () => request<PhoneAccount>('GET', '/api/phone/account'),
  saveEleven: (key: string) => request<PhoneView>('PUT', '/api/phone/elevenlabs', { key }),
  forgetEleven: () => request<PhoneView>('DELETE', '/api/phone/elevenlabs'),
  saveTwilio: (access: { account: string; key: string; secret: string }) => request<PhoneView>('PUT', '/api/phone/twilio', access),
  forgetTwilio: () => request<PhoneView>('DELETE', '/api/phone/twilio'),
  save: (settings: PhoneSettings) => request<PhoneView>('PUT', '/api/phone/settings', settings),
  testCall: (to: string) => request<PhoneView>('POST', '/api/phone/test-call', { to }),
  testSms: (to: string) => request<PhoneView>('POST', '/api/phone/test-sms', { to }),
  call: (id: number) => request<PhoneCall>('GET', `/api/phone/calls/${id}`),
};

/** A scheduled agent that stopped on its own (src/core/pauses.ts). */
export interface Pause {
  /** The connection that is cut; null: several failures in a row. */
  connection: string | null;
  reason: string;
  since: string;
  /** The due times that went by. */
  missed: number;
  runId: number | null;
}

export interface Diagnostic {
  at: string;
  costMonth: number;
  runsToday: number;
  errorsToday: number;
  approvals: number;
  questions: number;
  /** No good backup for two days: the date of the last good one, if there is one. */
  backupOverdue: { lastOk: string | null } | null;
  update: UpdateInfo;
  /** The changes that agents propose to their instructions, waiting for you or being written. */
  improvements: ImprovementSummary[];
  /** The agents that make again a mistake you had corrected. */
  comebacks: Array<{ agentId: string; agentName: string; rules: string[] }>;
  agents: Array<{
    id: string;
    name: string;
    spent: number;
    issues: string[];
    reportProblem: string | null;
    last: { id: number; status: RunStatus; started_at: string; reason: string | null } | null;
    next: string | null;
    pause: Pause | null;
  }>;
  /** The connections that are cut, and the agents waiting for them. lost: only you can restore access. */
  outages: Array<{ connection: string; name: string; message: string; lost: boolean; since: string; agents: Array<{ id: string; name: string; missed: number }> }>;
  connections: Array<{
    name: string;
    state: string;
    problem: boolean;
    checkedAt: string | null;
    href: string;
    mcp?: string;
    drive?: boolean;
  }>;
}

// ---- Activity (src/api-activity.ts): live, calendar, statistics, comparison, favorites, library, shared settings
export interface LiveRun {
  id: number;
  agentId: string;
  agentName: string;
  /** The run in progress that handed this task over to it. */
  parentId: number | null;
  conversationId: number | null;
  task: string;
  trigger: string;
  startedAt: string;
  doing: string;
}
export interface Statistics {
  days: Array<{ day: string; cost: number; runs: number; errors: number }>;
  /** seconds: the average duration of a run. */
  agents: Array<{ id: string; name: string; cost: number; runs: number; errors: number; seconds: number }>;
}
export interface CalendarData {
  past: Array<{ id: number; agentId: string; agentName: string; status: RunStatus; startedAt: string }>;
  upcoming: Array<{ id: string; name: string; at: string[] }>;
  reminders: Array<{ id: number; text: string; at: string }>;
}
export interface Comparison {
  previous: { id: number; startedAt: string };
  added: number;
  removed: number;
  /** null: too long to be compared line by line. */
  lines: Array<{ kind: 'commun' | 'ajout' | 'retrait'; text: string }> | null;
}
export interface Favorite {
  kind: 'agent';
  id: string;
}
export interface AgentTemplate {
  id: string;
  name: string;
  description: string;
  role: string;
  task: string;
  schedule: string | null;
  monthlyBudget: number | null;
  /** The number of tools enabled on creation. */
  tools: number;
  /** What still has to be connected for it to be useful. */
  missing: string[];
  installed: boolean;
  similar: { id: string; name: string } | null;
}
export interface NotificationPrefs {
  quiet: { from: string; to: string } | null;
  group: boolean;
  /** When the message of the day arrives; null: never. */
  daily: string | null;
}
export interface DailyNews {
  runId: number;
  agentId: string;
  agentName: string;
  status: RunStatus;
  at: string;
  runs: number;
  highlights: string[];
  unchanged: boolean;
  error: string | null;
}
/** The message of the day (src/core/daily.ts). */
export interface Daily {
  time: string | null;
  sentAt: string | null;
  since: string;
  briefing: { runId: number; text: string; at: string } | null;
  briefingInstalled: boolean;
  news: DailyNews[];
  messages: Array<{ id: number; title: string; body: string; url: string; at: string }>;
  next: Array<{ agentId: string; agentName: string; at: string }>;
  reminders: Array<{ id: number; text: string; at: string }>;
  spent: number;
}
export interface JournalInfo {
  days: number | null;
  events: number;
  bytes: number;
}
export const activityApi = {
  daily: () => request<Daily>('GET', '/api/daily'),
  live: () => request<LiveRun[]>('GET', '/api/activity'),
  statistics: (days: number) => request<Statistics>('GET', `/api/statistics?days=${days}`),
  calendar: (start: Date, end: Date) =>
    request<CalendarData>('GET', `/api/calendar?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`),
  comparison: (runId: number) => request<{ comparison: Comparison | null }>('GET', `/api/runs/${runId}/comparison`),
  favorites: () => request<Favorite[]>('GET', '/api/favorites'),
  setFavorite: (agentId: string, on: boolean) =>
    request<Favorite[]>(on ? 'PUT' : 'DELETE', `/api/favorites/agent/${encodeURIComponent(agentId)}`),
  templates: () => request<{ agents: AgentTemplate[] }>('GET', '/api/templates'),
  installAgent: (id: string) => request<{ id: string }>('POST', `/api/templates/agents/${id}`),
  notificationPrefs: () => request<NotificationPrefs & { quietNow: boolean }>('GET', '/api/settings/notifications'),
  saveNotificationPrefs: (prefs: NotificationPrefs) => request<NotificationPrefs & { quietNow: boolean }>('PUT', '/api/settings/notifications', prefs),
  journals: () => request<JournalInfo>('GET', '/api/settings/journals'),
  updates: () => request<UpdateInfo>('GET', '/api/settings/updates'),
  saveUpdates: (patch: { check?: boolean; hidden?: string }) => request<UpdateInfo>('PUT', '/api/settings/updates', patch),
  saveJournals: (days: number | null) => request<JournalInfo>('PUT', '/api/settings/journals', { days }),
};
