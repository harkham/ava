// The tool packs built into Ava: code from the repository, which can be added to any agent from the interface. The
// access level written in each tool is the one offered by default (you can change it agent by agent). To add a pack:
// write its tools in src/tools/<name>.ts and add it to the list below.
import type { AnyTool } from '../core/types.ts';
import { notebookTools } from './notebook.ts';
import { googleDriveTools, googleStatus } from './google-drive.ts';
import { listMailAccounts } from '../core/mail.ts';
import { calendarTools } from './calendar.ts';
import { listDevices } from '../core/push.ts';
import { mailTools } from './mail.ts';
import { workFileTools } from './work-files.ts';
import { notifierTools } from './notifier.ts';
import { missingForCalls, missingForSms } from '../core/phone.ts';
import { phoneTools } from './phone.ts';
import { listServers } from '../core/servers.ts';
import { remindersReachYou } from '../core/reminders.ts';
import { reminderTools } from './reminders.ts';
import { reportsTools } from './reports.ts';
import { serverTools } from './servers.ts';
import { webTools } from './web.ts';
import { t, tn } from '../core/language.ts';

export interface Pack {
  id: string;
  name: string;
  description: string;
  tools: AnyTool[];
  /** Ready to use, or what is missing. */
  status(): { ready: boolean; message?: string };
}

export const packs: Pack[] = [
  {
    id: 'carnet',
    name: 'Notebook',
    description: 'Search, read and write in the notebook (the memory shared with you).',
    tools: notebookTools,
    status: () => ({ ready: true }),
  },
  {
    id: 'web',
    name: 'Web',
    description: 'Search the web and read pages. Run by the Claude API: 1 cent per search, plus the tokens read.',
    tools: webTools,
    status: () => ({ ready: true, message: t('Run by the Claude API') }),
  },
  {
    id: 'notifications',
    name: 'Notifications',
    description: 'Notify the user on their phone (notifier), or ask them a question and wait for the answer (demander).',
    tools: notifierTools,
    status: () => {
      const devices = listDevices().filter((d) => d.topics.includes('agent'));
      return devices.length > 0
        ? { ready: true, message: tn(devices.length, '{n} device', '{n} devices') }
        : { ready: false, message: t('Turn on notifications in Settings') };
    },
  },
  {
    id: 'reminders',
    name: 'Reminders',
    description: 'Remind the user of something at a given time, once: a notification, and an SMS or a call to their own phone if they ask for it. Ava already has it in the chat.',
    tools: reminderTools,
    // Ready even without a device: a reminder then shows in Ava, and the tool says so.
    status: () => ({ ready: true, ...(remindersReachYou() ? {} : { message: t('Turn on notifications in Settings') }) }),
  },
  {
    id: 'mail',
    name: 'Mail##tool pack',
    description:
      'Send emails from your accounts (Google or SMTP), with attachments, with your approval by default. Search and read the emails of the accounts you allow, without changing anything.',
    tools: mailTools,
    status: () => {
      const accounts = listMailAccounts().filter((a) => a.rights.send || a.rights.read).length;
      if (accounts === 0) return { ready: false, message: t('Add a mail account') };
      return { ready: true, message: tn(accounts, '{n} account', '{n} accounts') };
    },
  },
  {
    id: 'phone',
    name: 'Phone',
    description:
      'Call someone in your name with a natural voice, and send SMS. Every call and every SMS waits for your approval, unless you let some leave directly: what you ask for in the chat, the SMS to yourself. Nobody can call Ava.',
    tools: phoneTools,
    status: () => {
      const [calls, sms] = [missingForCalls() === null, missingForSms() === null];
      if (calls && sms) return { ready: true, message: t('Calls and SMS') };
      if (calls) return { ready: true, message: t('Calls only') };
      if (sms) return { ready: true, message: t('SMS only') };
      return { ready: false, message: t('Needs setup') };
    },
  },
  {
    id: 'agenda',
    name: 'Google Calendar',
    description:
      'Read the events of your Google Calendar: the day, the week, a search. Add an event or move one, always with your approval, in the accounts where you allow it. Nothing is ever deleted.',
    tools: calendarTools,
    status: () => {
      const accounts = listMailAccounts().filter((a) => a.rights.calendar).length;
      return accounts > 0 ? { ready: true, message: tn(accounts, '{n} account', '{n} accounts') } : { ready: false, message: t('Connect a Google account') };
    },
  },
  {
    id: 'rapports',
    name: 'Agent reports',
    description: 'Read the recent reports of all your other agents, their failures and what has changed: for a briefing or a review.',
    tools: reportsTools,
    status: () => ({ ready: true }),
  },
  {
    id: 'fichiers-travail',
    name: 'Working files',
    description:
      'Write a file or a PDF, read those dropped for the agent, save one to Ava’s shared folder. Deleted at the end of the run.',
    tools: workFileTools,
    status: () => ({ ready: true }),
  },
  {
    id: 'serveurs',
    name: 'Servers',
    description:
      'Run commands over SSH on your servers. Depending on the server, each command waits for your approval (a question on your phone) or runs directly.',
    tools: serverTools,
    status: () => {
      const count = listServers().length;
      return count > 0 ? { ready: true, message: tn(count, '{n} server', '{n} servers') } : { ready: false, message: t('Add a server') };
    },
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Search and read your Drive files (Docs, Sheets, PDFs, text), create Google Docs and add to spreadsheets.',
    tools: googleDriveTools,
    status: () => {
      const s = googleStatus();
      if (s.connected) {
        const folder = s.folder ? t(' · limited to the folder “{name}”', { name: s.folder.name }) : '';
        return { ready: true, message: `${s.account ? t('Connected: {account}', { account: s.account }) : t('Connected')}${folder}` };
      }
      return { ready: false, message: s.configured ? t('Client ID saved, connection still to do') : t('Needs setup') };
    },
  },
];

export const getPack = (id: string): Pack | undefined => packs.find((p) => p.id === id);
