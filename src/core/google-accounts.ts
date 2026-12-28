// The Google accounts of Tools → Mail and Tools → Google Calendar (OAuth, Google APIs over HTTPS): what each one may do, its
// access tokens, the requests and their errors in clear words. Each account has its own authorization, separate from
// Drive's, limited to what you ticked.
import { googleAccessToken } from '../tools/google-drive.ts';
import { t } from './language.ts';

/**
 * What an account may do. events goes with calendar: adding and changing events. Nothing lets Ava change or delete an
 * email, and she never deletes an event.
 */
export interface Rights {
  send: boolean;
  read: boolean;
  calendar: boolean;
  events: boolean;
}
export type Right = keyof Rights;

export const RIGHTS: Right[] = ['send', 'read', 'calendar', 'events'];
// Without the calendar, Ava could not even tell which calendars there are: events alone is worth nothing.
export const rightsOf = (list: readonly Right[]): Rights => ({
  send: list.includes('send'), read: list.includes('read'), calendar: list.includes('calendar'), events: list.includes('events') && list.includes('calendar'),
});
export const rightsList = (rights: Rights): Right[] => RIGHTS.filter((right) => rights[right]);
/** In a sentence: “send emails, read the calendar”. */
export const rightsText = (rights: readonly Right[]): string =>
  rights
    .map((right) => ({ send: t('send emails'), read: t('read emails'), calendar: t('read the calendar'), events: t('add and change events') })[right])
    .join(', ');

interface Account {
  id: number;
  label: string;
}

/** An error from a Google API, with what is needed to explain it (explainGoogle). */
export class GoogleError extends Error {
  readonly httpStatus: number;
  readonly reason: string;
  constructor(message: string, httpStatus: number, reason: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.reason = reason;
  }
}

const accessTokens = new Map<number, { value: string; expiresAt: number }>();
/** The account is reconnected or deleted: its access token is no longer valid. */
export const forgetAccessToken = (accountId: number): boolean => accessTokens.delete(accountId);

/** A request to a Google API on behalf of an account. */
export async function googleRequest<T>(account: Account, refreshToken: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = 30_000, ...request } = init;
  // An access token refused (401): a new one, and only one more try before concluding that access was revoked.
  for (let attempt = 1; ; attempt++) {
    let token = accessTokens.get(account.id);
    if (!token || token.expiresAt <= Date.now()) {
      token = await googleAccessToken(refreshToken);
      accessTokens.set(account.id, token);
    }
    const response = await fetch(url, {
      ...request,
      headers: { ...(request.headers as Record<string, string>), authorization: `Bearer ${token.value}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await response.json().catch(() => ({}))) as T & {
      error?: { message?: string; status?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> };
    };
    if (response.ok) return data;
    if (response.status === 401) {
      accessTokens.delete(account.id);
      if (attempt === 1) continue;
    }
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.details?.find((d) => d.reason)?.reason ?? data.error?.status ?? '';
    throw new GoogleError(data.error?.message ?? t('Error {status}', { status: response.status }), response.status, reason);
  }
}

/** The errors of a Google account: access revoked or expired, API not enabled, missing right, quota. */
export function explainGoogle(error: unknown, account: Account, right: Right): Error {
  const e = error as { code?: string; httpStatus?: number; reason?: string; message?: string; name?: string };
  const message = e.message ?? String(error);
  const api = right === 'calendar' || right === 'events' ? 'Google Calendar' : 'Gmail';
  if (e.code === 'invalid_grant' || e.httpStatus === 401) {
    return new Error(
      t('Google access for “{label}” was removed or has expired: reconnect this account (Tools → Mail, “Access”). If this happens every week, move the Google app to production (docs/installation.md, “Google Drive”).', { label: account.label }),
    );
  }
  if (e.httpStatus === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(`${e.reason} ${message}`)) {
    return new Error(t('The {api} API is not enabled in your Google Cloud project (the one used for Google Drive): enable it, wait a minute, then try again.', { api }));
  }
  if (e.httpStatus === 403 && /insufficient|scope/i.test(`${e.reason} ${message}`)) {
    return new Error(
      t('Google does not allow this for “{label}” ({right}): reconnect this account (Tools → Mail) and accept it.', { label: account.label, right: rightsText([right]) }),
    );
  }
  if (e.httpStatus === 429 || /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/.test(e.reason ?? '')) {
    return new Error(t('{api} is limiting the requests of “{label}” for now: try again later. ({message})', { api, label: account.label, message }));
  }
  if (e.name === 'TimeoutError' || e.name === 'TypeError') return new Error(t('Cannot reach {api} ({message}): check the server’s connection.', { api, message }));
  return right === 'send'
    ? new Error(t('Sending refused by Gmail for “{label}”: {message}', { label: account.label, message }))
    : new Error(t('{api} could not answer for “{label}”: {message}', { api, label: account.label, message }));
}
