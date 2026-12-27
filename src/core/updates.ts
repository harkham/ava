// A new version of Ava: once a day, she asks GitHub for the number of the last release and says so in the interface. The
// request carries nothing about you or your installation, not even its version, and nothing is ever installed by itself.
// It can be turned off in Settings.
import { Cron } from 'croner';
import pkg from '../../package.json' with { type: 'json' };
import { now } from './db.ts';
import { saveUpdateState, updateState } from './hive-settings.ts';

const LATEST_RELEASE = 'https://api.github.com/repos/harkham/ava/releases/latest';
const RELEASE_PAGE = 'https://github.com/harkham/ava/releases/tag/v';
const ONE_DAY_MS = 24 * 3600_000;

export interface UpdateInfo {
  current: string;
  /** The daily check is on. */
  check: boolean;
  checkedAt: string | null;
  /** Why the last check failed (the version found before stays known). */
  error: string | null;
  /** The version newer than this one, if there is one. */
  available: { version: string; url: string; hidden: boolean } | null;
}

/** “0.10.0” is newer than “0.9.3”: compared number by number. */
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a![i] !== b![i]) return a![i]! > b![i]!;
  return false;
}

export function updateInfo(current = pkg.version): UpdateInfo {
  const { check, checkedAt, error, latest, hidden } = updateState();
  // Turned off: what was found before is not brought up either.
  const newer = check && latest !== null && isNewer(latest, current);
  return { current, check, checkedAt, error, available: newer ? { version: latest, url: RELEASE_PAGE + latest, hidden: hidden === latest } : null };
}

export async function checkForUpdate(): Promise<void> {
  try {
    // GitHub refuses a request without a user agent: a name, without the version.
    const response = await fetch(LATEST_RELEASE, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Ava' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`GitHub: HTTP ${response.status}`);
    const { tag_name: tag } = (await response.json()) as { tag_name?: unknown };
    // Only a plain number: the address of the page is built from it, never taken from the answer.
    const version = typeof tag === 'string' ? /^v?(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
    if (!version) throw new Error('GitHub: no version number');
    saveUpdateState({ checkedAt: now(), error: null, latest: version });
  } catch (error) {
    saveUpdateState({ checkedAt: now(), error: error instanceof Error ? error.message : String(error) });
  }
}

/** Once a day at most, even after a failure or several restarts. */
export async function checkIfDue(): Promise<void> {
  const { check, checkedAt } = updateState();
  if (check && (!checkedAt || Date.now() - Date.parse(checkedAt) >= ONE_DAY_MS)) await checkForUpdate();
}

export function startUpdateChecks(): void {
  void checkIfDue();
  // Every hour, for the day to end at the right time whatever the hour of the last check.
  new Cron('43 * * * *', { protect: true }, () => checkIfDue());
}

/** Turning it on checks right away; hiding applies to one version, the next one shows again. */
export async function setUpdates(patch: { check?: boolean; hidden?: string }): Promise<UpdateInfo> {
  const before = updateState().check;
  saveUpdateState(patch);
  if (patch.check && !before) await checkForUpdate();
  return updateInfo();
}
