// The settings of Ava herself, shared by all your devices (hive_settings table): when to stay quiet, how long to keep
// the detail of the logs, and the model the agents follow.
import { z } from 'zod';
import { db, parseJson } from './db.ts';
import { isLanguage, type Language } from './language.ts';
import type { PhoneSettings } from './phone.ts';

const Hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected time format: HH:MM');
export const NotificationPrefs = z.object({
  /** During these hours (Paris time), only what is urgent is sent; the rest arrives in a single summary at the end. */
  quiet: z.object({ from: Hour, to: Hour }).nullable(),
  /** The same message coming back within 6 hours (a failure at every due time) is sent only once. */
  group: z.boolean(),
  /** When the message of the day arrives (daily.ts), null: never. */
  daily: Hour.nullable(),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;

function read<T>(key: string, fallback: T): T {
  const row = db().prepare('SELECT value FROM hive_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return parseJson<T>(row?.value) ?? fallback;
}
function write(key: string, value: unknown): void {
  db().prepare('INSERT INTO hive_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

export const notificationPrefs = (): NotificationPrefs => ({ quiet: null, group: true, daily: '07:30', ...read<Partial<NotificationPrefs>>('notifications', {}) });
export const saveNotificationPrefs = (prefs: NotificationPrefs): void => write('notifications', prefs);

/** The message of the day (daily.ts): the last day dealt with, when the last one went out, and since when it counts. */
export interface DailyState {
  day: string;
  at: string | null;
  since: string | null;
}
export const dailyState = (): DailyState | null => read<DailyState | null>('daily', null);
export const saveDailyState = (state: DailyState): void => write('daily', state);

/** The first steps (setup.ts): opened by themselves until you close them, and what you took off the list. */
export interface SetupState {
  open: boolean;
  hidden: string[];
}
export const setupState = (): SetupState | null => read<SetupState | null>('setup', null);
export const saveSetupState = (state: SetupState): void => write('setup', state);

/** The detail of the logs is erased after this number of days (null, at first: everything is kept). */
export const journalDays = (): number | null => read<{ days: number | null }>('journaux', { days: null }).days;
/** The general model chosen in Settings (null: no choice yet, see providers.ts). */
export const chosenModel = (): string | null => read<string | null>('modele', null);
export const saveChosenModel = (model: string): void => write('modele', model);
/** The last general model that could search the web: the agents that need it stay on it (providers.ts). */
export const chosenWebModel = (): string | null => read<string | null>('web_model', null);
export const saveChosenWebModel = (model: string): void => write('web_model', model);

/**
 * The chosen language (null: never chosen, and Ava says nothing about it to the agents). To change it: changeLanguage
 * (registry.ts).
 */
export function chosenLanguage(): Language | null {
  const choice = read<unknown>('langue', null);
  return isLanguage(choice) ? choice : null;
}
/**
 * The language Ava speaks: the chosen one or, for an installation older than the move to English, French (migration 32 noted
 * it). Null: a new installation where no one has chosen yet.
 */
export function knownLanguage(): Language | null {
  const before = read<unknown>('langue_d_origine', null);
  return chosenLanguage() ?? (isLanguage(before) ? before : null);
}
export const saveLanguage = (language: Language): void => write('langue', language);

export const saveJournalDays = (days: number | null): void => write('journaux', { days });

/** The search for a new version (updates.ts): on unless you turn it off, and what the last check found. */
export interface UpdateState {
  check: boolean;
  checkedAt: string | null;
  error: string | null;
  /** The number of the last release. */
  latest: string | null;
  /** The version whose notice you hid. */
  hidden: string | null;
}
export const updateState = (): UpdateState => ({ check: true, checkedAt: null, error: null, latest: null, hidden: null, ...read<Partial<UpdateState>>('updates', {}) });
export const saveUpdateState = (patch: Partial<UpdateState>): void => write('updates', { ...updateState(), ...patch });

/** The Phone pack (phone.ts): your settings, and what Ava keeps to use them. The secrets are in the vault. */
export interface PhoneState {
  settings: Partial<PhoneSettings>;
  /** The agent Ava created at ElevenLabs to talk, and what it was last given. */
  agentId: string | null;
  agentPrint: string | null;
  /** The Twilio account and the name of the key; its secret is in the vault. */
  twilio: { account: string; key: string } | null;
}
export const phoneState = (): PhoneState => ({ settings: {}, agentId: null, agentPrint: null, twilio: null, ...read<Partial<PhoneState>>('phone', {}) });
export const savePhoneState = (patch: Partial<PhoneState>): void => write('phone', { ...phoneState(), ...patch });

/** The ElevenLabs voices in the chat (speech.ts): the most they may cost in a month, and what this month has cost. */
export interface SpeechState {
  /** In dollars, like spent. */
  budget: number;
  /** The month spent is about (monthStart). */
  month: string | null;
  spent: number;
}
export const speechState = (): SpeechState => ({ budget: 5, month: null, spent: 0, ...read<Partial<SpeechState>>('speech', {}) });
export const saveSpeechState = (patch: Partial<SpeechState>): void => write('speech', { ...speechState(), ...patch });
