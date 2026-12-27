// The tool catalog: a checked selection, and search in the official MCP registry. The registry is an open directory:
// anyone can publish to it, including middlemen who would see your tokens go by (e.g. a fake “github-mcp-server” that
// relays to a proxy). Hence the selection, and the warnings.
import { t } from './language.ts';

/** A setting to provide on installation: an HTTP header (remote server) or an environment variable (local server). */
export interface InstallField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  default?: string;
  /** For a header: the form of the value, where {{value}} is replaced by what you type (e.g. “Bearer {{value}}”). */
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
  /** Built into Ava (a pack in src/tools) or an MCP server. */
  kind: 'integre' | 'mcp';
  verified: boolean;
  install?: InstallSpec;
  /** For a registry entry that cannot be installed here (Python, Docker…). */
  unsupported?: string;
  notes?: string;
}

export const curated: CatalogEntry[] = [
  {
    id: 'carnet',
    name: 'Notebook',
    description: 'Search, read and write in Ava’s notebook.',
    publisher: 'Ava',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'web',
    name: 'Web',
    description: 'Search the web and read pages, with nothing to install: the Claude API takes care of it (1 cent per search).',
    publisher: 'Anthropic',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'notifications',
    name: 'Notifications',
    description: 'An agent notifies you on your phone by itself. Turn it on first in Settings, on the phone.',
    publisher: 'Ava',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Search and read your Drive files, create Google Docs. No middleman: your own Google OAuth access.',
    publisher: 'Ava',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'actual-budget',
    name: 'Actual Budget',
    description: 'Your Actual budget: accounts, transactions, categories, rules, reports. Read-only by default.',
    publisher: 's-stefanov (community)',
    homepage: 'https://github.com/s-stefanov/actual-mcp',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'actual-mcp@1.15.1'],
      env: [
        { name: 'ACTUAL_SERVER_URL', label: 'Address of the Actual server', secret: false, required: true, placeholder: 'https://budget.exemple.fr' },
        { name: 'ACTUAL_PASSWORD', label: 'Password of the Actual server', secret: true, required: true },
        {
          name: 'ACTUAL_BUDGET_SYNC_ID',
          label: 'Budget ID (Settings → Advanced → Sync ID)',
          secret: false,
          required: false,
        },
        {
          name: 'ACTUAL_BUDGET_ENCRYPTION_PASSWORD',
          label: 'Budget encryption password, if it is encrypted',
          secret: true,
          required: false,
        },
        { name: 'ACTUAL_DATA_DIR', label: 'Local cache folder', secret: false, required: true, default: '{{data}}/mcp/actual-budget' },
      ],
    },
    notes: 'To allow changes, add the argument --enable-write (then keep these tools on “with your approval”).',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Repositories, issues, pull requests, code search. Official server hosted by GitHub.',
    publisher: 'GitHub',
    homepage: 'https://github.com/github/github-mcp-server',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: [
        {
          name: 'Authorization',
          label: 'GitHub personal access token (fine-grained, minimal permissions)',
          secret: true,
          required: true,
          format: 'Bearer {{value}}',
        },
      ],
    },
  },
  {
    id: 'fichiers',
    name: 'Files',
    description: 'A working folder for your agents: read, write and search files. Limited to the folder you choose.',
    publisher: 'Model Context Protocol (reference)',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', '{{data}}/fichiers'],
      env: [],
    },
  },
  {
    id: 'demo-mcp',
    name: 'MCP demo',
    description: 'The protocol’s demo server (example tools). To check that installing an MCP server works.',
    publisher: 'Model Context Protocol (reference)',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/everything',
    kind: 'mcp',
    verified: true,
    install: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything@2.4.0'], env: [] },
  },
];

// ---- Official MCP registry (the local index is in mcp-registry.ts)
export interface RegistryField {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  value?: string;
}
export interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: { url?: string };
  remotes?: Array<{ type: string; url: string; headers?: RegistryField[] }>;
  packages?: Array<{
    registryType?: string;
    identifier?: string;
    version?: string;
    transport?: { type?: string };
    environmentVariables?: RegistryField[];
  }>;
}

export function fromRegistry(server: RegistryServer): CatalogEntry {
  const base = {
    id: server.name,
    name: server.title ?? server.name.split('/').pop() ?? server.name,
    description: server.description ?? '',
    publisher: publisherLabel(server.name),
    homepage: server.websiteUrl ?? server.repository?.url,
    kind: 'mcp' as const,
    verified: false,
  };
  const remote = server.remotes?.find((r) => r.type === 'streamable-http') ?? server.remotes?.find((r) => r.type === 'sse');
  if (remote) {
    return {
      ...base,
      install: {
        transport: 'http',
        url: remote.url,
        headers: (remote.headers ?? []).map((h) => ({
          name: h.name,
          label: h.description ?? h.name,
          secret: h.isSecret ?? true,
          required: h.isRequired ?? false,
          // The registry often describes the Authorization header without giving its form: we suggest “Bearer …”.
          format: h.name.toLowerCase() === 'authorization' ? 'Bearer {{value}}' : undefined,
        })),
      },
    };
  }
  const npm = server.packages?.find((p) => p.registryType === 'npm' && (p.transport?.type ?? 'stdio') === 'stdio');
  if (npm?.identifier) {
    return {
      ...base,
      install: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', npm.version ? `${npm.identifier}@${npm.version}` : npm.identifier],
        env: (npm.environmentVariables ?? []).map((v) => ({
          name: v.name,
          label: v.description ?? v.name,
          secret: v.isSecret ?? false,
          required: v.isRequired ?? false,
          default: v.default,
        })),
      },
    };
  }
  const types = [...new Set((server.packages ?? []).map((p) => p.registryType ?? '?'))].join(', ');
  return { ...base, unsupported: types ? t('{types} package: not supported by Ava (only npm and remote servers are).', { types }) : t('No installation method described.') };
}

/**
 * The readable publisher, from the namespace that the registry checked on publication: “com.notion/…” → notion.com
 * (proven by the domain's DNS), “io.github.x/…” → github.com/x (proven by GitHub).
 */
export function publisherLabel(name: string): string {
  const namespace = name.split('/')[0] ?? name;
  if (namespace.startsWith('io.github.')) return `github.com/${namespace.slice('io.github.'.length)}`;
  return namespace.split('.').reverse().join('.');
}
