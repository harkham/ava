// What an agent needs to work: the key of its model, Google, MCP servers. Ava checks these connections herself, without
// a model, so at no cost: an agent whose connection is cut is not started for nothing (pauses.ts).
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { getPack } from '../tools/packs.ts';
import { googleAccessToken, googleStatus, probeDrive } from '../tools/google-drive.ts';
import { db, now } from './db.ts';
import { providerOf, type ModelSource } from './llm.ts';
import { accountsWith, credentialOf, getMailAccount } from './mail.ts';
import { getMcpServer, pingServer } from './mcp.ts';
import { oauthStatus } from './mcp-oauth.ts';
import { sourceName, testSource } from './providers.ts';
import { declaredTools, type ReadyAgent } from './registry.ts';
import { getSettings } from './settings.ts';
import { getAgentToolSettings } from './toolsources.ts';
import { t } from './language.ts';
import type { Right } from './google-accounts.ts';

/** What is wrong with a connection. */
export interface Fault {
  /** In plain words, never the raw error: it may hold an address or an identifier. */
  message: string;
  /** Access was refused: only you can restore it. Otherwise the service does not answer, and may come back on its own. */
  lost: boolean;
}

/**
 * The connections an agent needs: “model:anthropic”, “model:server:<id>”, “google-drive”, “mail:<account>”, “mcp:<server>”. In each group, one
 * that works is enough (several mail accounts). Not here: what was never connected (its page already says so), and the
 * SMTP and IMAP accounts (repeated sign-ins with a wrong password could lock them).
 */
export function neededConnections(agent: ReadyAgent): string[][] {
  const groups = [[`model:${providerOf(getSettings(agent).model)}`]];
  const tools = new Set(declaredTools(agent.def).map((tool) => tool.name));
  const servers = new Set<string>();
  for (const { tool_key } of getAgentToolSettings(agent.id)) {
    const [kind, source, name] = tool_key.split(':');
    if (kind === 'pack' && name) tools.add(name);
    if (kind === 'mcp' && source && getMcpServer(source)) servers.add(source);
  }
  if (googleStatus().connected && getPack('google-drive')!.tools.some((tool) => tools.has(tool.name))) groups.push(['google-drive']);
  const accounts = (right: Right) => {
    try {
      const all = accountsWith(right);
      if (all.every((account) => account.provider === 'google')) groups.push(all.map((account) => `mail:${account.id}`));
    } catch {
      // No account with this right: nothing was connected, so nothing is cut.
    }
  };
  if (tools.has('mail_envoyer')) accounts('send');
  if (tools.has('mail_chercher') || tools.has('mail_lire')) accounts('read');
  if (tools.has('agenda_lire')) accounts('calendar');
  if (tools.has('calendar_create') || tools.has('calendar_update')) accounts('events');
  for (const id of servers) groups.push([`mcp:${id}`]);
  return groups;
}

const idOf = (connection: string): string => connection.slice(connection.indexOf(':') + 1);

export function connectionName(connection: string): string {
  if (connection.startsWith('model:')) return sourceName(idOf(connection) as ModelSource);
  if (connection.startsWith('mail:')) return getMailAccount(Number(idOf(connection)))?.label ?? connection;
  if (connection.startsWith('mcp:')) return getMcpServer(idOf(connection))?.name ?? connection;
  return 'Google Drive';
}

// ---- Drive: also shown on Today and in Tools, with the time of the last check.
const googleVersion = () => JSON.stringify(db().prepare("SELECT name, updated_at FROM secrets WHERE name LIKE 'google.%' ORDER BY name").all());

let driveCheck: { version: string; state: string; problem: boolean; lost: boolean; checkedAt: string } | undefined;
let checkingDrive: Promise<void> | undefined;

/** The last check, unless Drive was reconnected since. */
export function lastDriveCheck() {
  if (!driveCheck || driveCheck.version !== googleVersion()) return null;
  const { state, problem, checkedAt } = driveCheck;
  return { state, problem, checkedAt };
}

export function checkDrive(): Promise<void> {
  if (checkingDrive) return checkingDrive;
  checkingDrive = (async () => {
    if (!googleStatus().connected) return;
    const version = googleVersion();
    const fault = await probeDrive();
    driveCheck = { version, state: fault?.message ?? t('Read access checked'), problem: !!fault, lost: !!fault?.lost, checkedAt: now() };
  })().finally(() => { checkingDrive = undefined; });
  return checkingDrive;
}

// ---- The checks
async function probe(connection: string): Promise<Fault | null> {
  if (connection.startsWith('model:')) {
    try {
      await testSource(idOf(connection) as ModelSource);
      return null;
    } catch (error) {
      const lost = !!(error as { refused?: boolean }).refused;
      return { message: lost ? t('API key missing or refused') : t('The service is not responding'), lost };
    }
  }
  if (connection === 'google-drive') {
    await checkDrive();
    return driveCheck?.problem ? { message: driveCheck.state, lost: driveCheck.lost } : null;
  }
  if (connection.startsWith('mail:')) {
    const account = getMailAccount(Number(idOf(connection)));
    if (!account) return null;
    try {
      await googleAccessToken(credentialOf(account));
      return null;
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Without a code: the token is missing from the vault, or Google cannot be reached.
      const lost = ['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(code ?? '');
      return { message: lost ? t('Access expired or revoked') : t('The service is not responding'), lost };
    }
  }
  const id = idOf(connection);
  if (!getMcpServer(id)) return null;
  try {
    await pingServer(id);
    return null;
  } catch (error) {
    const oauth = oauthStatus(id);
    const status = (error as { code?: unknown }).code;
    const lost = (oauth.configured && !oauth.connected) || error instanceof UnauthorizedError || status === 401 || status === 403;
    return { message: lost ? t('Access expired or revoked') : t('The service is not responding'), lost };
  }
}

/** A connection can stumble for a second: before saying that it does not answer, Ava tries once more. */
async function probeTwice(connection: string): Promise<Fault | null> {
  const fault = await probe(connection);
  if (!fault || fault.lost) return fault;
  await new Promise((resolve) => setTimeout(resolve, 3000));
  return probe(connection);
}

let check = probeTwice;
/** The tests replace the check, to reach nothing. */
export function setConnectionCheck(next: typeof probeTwice): void {
  check = next;
}

/** Several agents are often due at the same time, with the same connections. */
const FRESH_MS = 60_000;
const recent = new Map<string, { at: number; fault: Promise<Fault | null> }>();
export const forgetChecks = (): void => recent.clear();

/** Is this connection working? (null: yes.) A check that breaks does not block an agent: it counts as working. */
export function checkConnection(connection: string): Promise<Fault | null> {
  const last = recent.get(connection);
  if (last && Date.now() - last.at < FRESH_MS) return last.fault;
  const fault = check(connection).catch((error) => {
    console.error(`[connections] ${connection}`, error);
    return null;
  });
  recent.set(connection, { at: Date.now(), fault });
  return fault;
}
