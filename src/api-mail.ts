// Routes of the Mail and Calendar packs (Tools → Mail, Tools → Google Calendar): your SMTP accounts (the password goes to the
// vault and never comes back out) or Google accounts (added through OAuth: src/api-tools.ts,
// /api/oauth/google/mail/start), and the latest emails sent.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createMailAccount,
  deleteMailAccount,
  getMailAccount,
  listMailAccounts,
  recentMails,
  sendTestMail,
  updateGoogleMailAccount,
  updateMailAccount,
} from './core/mail.ts';
import { testReading } from './core/mail-read.ts';
import { googleStatus } from './tools/google-drive.ts';
import { t } from './core/language.ts';

const Id = z.object({ id: z.coerce.number().int() });

const Account = z.object({
  label: z.string().trim().min(1).max(60),
  fromAddress: z.email(),
  fromName: z.string().trim().max(80).nullable().optional(),
  host: z.string().trim().min(1).max(200),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['ssl', 'starttls']),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(500).optional(),
  dailyLimit: z.number().int().min(1).max(500).default(20),
  imapHost: z.string().trim().max(200).nullable().optional(),
  imapPort: z.number().int().min(1).max(65535).nullable().optional(),
});

/** A Google account: only its name, its display name and its limit. */
const GoogleAccount = z.object({
  label: z.string().trim().min(1).max(60),
  fromName: z.string().trim().max(80).nullable().optional(),
  dailyLimit: z.number().int().min(1).max(500).default(20),
});

// googleReady: the Google OAuth client is saved (Tools → Google Drive), so the “Add a Google account” button works.
const view = () => ({
  accounts: listMailAccounts(),
  recent: recentMails(),
  googleReady: googleStatus().configured,
});

export async function registerMailApi(app: FastifyInstance): Promise<void> {
  app.get('/api/mail', async () => view());

  app.post('/api/mail/accounts', async (req) => {
    createMailAccount(Account.parse(req.body));
    return view();
  });
  app.put('/api/mail/accounts/:id', async (req) => {
    const { id } = Id.parse(req.params);
    if (getMailAccount(id)?.provider === 'google') updateGoogleMailAccount(id, GoogleAccount.parse(req.body));
    else updateMailAccount(id, Account.parse(req.body));
    return view();
  });
  app.delete('/api/mail/accounts/:id', async (req) => {
    const { revokeSkipped } = await deleteMailAccount(Id.parse(req.params).id);
    return {
      ...view(),
      ...(revokeSkipped
        ? { notice: t('Account removed from Ava. Its access is still listed in your Google account, because Drive uses the same address: removing it there would disconnect Drive too.') }
        : {}),
    };
  });
  app.post('/api/mail/accounts/:id/test', async (req) => {
    const { a } = z.object({ a: z.email().optional() }).parse(req.body ?? {});
    return sendTestMail(Id.parse(req.params).id, a);
  });
  app.post('/api/mail/accounts/:id/test-reading', async (req) => testReading(Id.parse(req.params).id));
}
