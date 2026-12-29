// The public privacy policy page (/privacy), open without signing in. Google requires it to publish the OAuth
// app (Branding: “privacy policy”); each installation has it on its own domain, that of its redirect address. It
// describes what the software does, not a person: Ava is self-hosted.
import { config } from './config.ts';
import { language, t } from './core/language.ts';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function privacyPage(): string {
  const url = escape(config.publicUrl);
  return `<!doctype html>
<html lang="${language()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ava · ${t('Privacy policy')}</title>
<style>
  :root { color-scheme: light dark; --ink: #1d1b16; --muted: #5d584c; --bg: #fbfaf7; --line: #e4e0d6; }
  @media (prefers-color-scheme: dark) { :root { --ink: #ece8de; --muted: #a8a294; --bg: #16150f; --line: #2e2c25; } }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 system-ui, -apple-system, 'Segoe UI', sans-serif; }
  main { max-width: 42rem; margin: 0 auto; padding: 48px 20px 64px; }
  h1 { font-size: 1.7rem; line-height: 1.2; margin: 0 0 4px; }
  h2 { font-size: 1.1rem; margin: 32px 0 8px; padding-top: 16px; border-top: 1px solid var(--line); }
  p, li { color: var(--ink); }
  .lead { color: var(--muted); margin-top: 0; }
  a { color: inherit; }
  ul { padding-left: 1.2rem; }
</style>
</head>
<body>
<main>
<h1>${t('Privacy policy')}</h1>
<p class="lead">${t('Ava, at {url}', { url })}</p>

<p>${t('Ava is a platform of personal agents, installed and hosted by a single person on their own server. There is no central service: the data stays on this installation’s server, and the author of the software receives none of it.')}</p>

<h2>${t('What Ava does with a Google account')}</h2>
<p>${t('Only if the person using this installation connects their Google account, and only for the tools they enable:')}</p>
<ul>
<li>${t('<strong>Google Drive</strong>: read their files and create new ones. Ava only modifies files it created itself. If automatic upload is turned on for an agent, Ava saves its reports in the chosen folder. After the upload is turned off, the documents remain accessible to the people and apps authorized on Google Drive. The person who created them can delete them in Drive.')}</li>
<li>${t('<strong>Gmail</strong>: send emails on their behalf, at their request or at the request of one of their agents, with their approval by default; and, only if they allow it, search and read the emails received. Ava cannot modify or delete their emails.')}</li>
<li>${t('<strong>Google Calendar</strong>: only if they allow it, read their events; and, if they allow that too, add an event or modify one of theirs, after they approve each change. Ava never deletes an event.')}</li>
<li>${t('<strong>The account’s email address</strong>, to know which account is connected.')}</li>
</ul>

<h2>${t('Where the data goes')}</h2>
<ul>
<li>${t('Google access tokens are encrypted in this installation’s vault, on its server.')}</li>
<li>${t('Content that an agent reads (a Drive document, an email, an event) or writes (an email) is sent to the API of the model in use (Claude by Anthropic, OpenAI, or a server that the person who installed Ava connected to it), only to carry out the requested task, under the terms of that API.')}</li>
<li>${t('No data is sold, used for advertising, or used by Ava to train an AI model.')}</li>
<li>${t('Ava’s use and transfer to any other app of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.')}</li>
</ul>

<h2>${t('Retention and deletion')}</h2>
<ul>
<li>${t('Disconnecting Google Drive or deleting a mail account in Ava erases its tokens from this installation.')}</li>
<li>${t('Access can be removed at any time from the Google account: <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.')}</li>
<li>${t('A run’s working files are deleted when it ends; what must be kept is saved where the user asked.')}</li>
</ul>

<h2>${t('Contact')}</h2>
<p>${t('The person hosting this installation of Ava, at the address shown on Google’s authorization screen.')}</p>
</main>
</body>
</html>
`;
}
