// The form of the Mail agent (Overview tab): the sending account, the recipients, an instruction or your exact text,
// the files to attach, and whether the email waits for your approval. The agent cannot change what you set here: the
// sending tool refuses another account, other recipients, another subject and, with an exact text, another text. The
// attached files are files of the run: deleted once the email is sent (or rejected).
import { useState } from 'react';
import { api, toolsApi, type AgentDetail } from '../api';
import { base64Of, EmptyState, ErrorBox, FileChips, go, Icon, useData } from '../lib';
import { t } from '../language';

// Like src/core/mail.ts: 10 MB of attachments at most per email.
const MAX_FILES_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const addresses = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

export function SendMailForm({ agent }: { agent: AgentDetail }) {
  const { data: mail, error: mailError } = useData(toolsApi.mail, []);
  const [account, setAccount] = useState('');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState('');
  const [mode, setMode] = useState<'consigne' | 'exact'>('consigne');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [approve, setApprove] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!mail) return <ErrorBox message={mailError} />;
  const accounts = mail.accounts.filter((a) => a.rights.send);
  if (accounts.length === 0) {
    return (
      <EmptyState icon="send" title={t('No sending account')} action={<a className="button" href="#/tools">{t('Add an account in Tools → Mail')}</a>}>
        {t('Mail sends from your accounts: add the one for your address, with its SMTP server.')}
      </EmptyState>
    );
  }
  const chosen = accounts.find((a) => a.label === account) ?? accounts[0]!;

  const addFiles = (list: FileList) => {
    // A file with the same name replaces the previous one: in the run, the name is the key.
    const added = [...list];
    setFiles([...files.filter((f) => !added.some((a) => a.name === f.name)), ...added].slice(0, MAX_FILES));
  };

  async function send() {
    setError(undefined);
    const recipients = addresses(to);
    const copies = addresses(cc);
    const wrong = [...recipients, ...copies].filter((a) => !EMAIL.test(a));
    const total = files.reduce((sum, f) => sum + f.size, 0);
    const problem =
      recipients.length === 0
        ? t('Enter at least one recipient.')
        : wrong.length
          ? t('Invalid address: {wrong}.', { wrong: wrong.join(', ') })
          : mode === 'exact' && !subject.trim()
            ? t('With your exact text, the subject is required.')
            : !body.trim()
              ? mode === 'exact'
                ? t('Write the text of the email.')
                : t('Tell Mail what the email should say.')
              : total > MAX_FILES_BYTES
                ? t('Attachments too large: 10 MB at most in total.')
                : null;
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const payload = await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, data: await base64Of(f) })));
      const task = [
        t('Send an email from the account “{label}” ({from_address}).', { label: chosen.label, from_address: chosen.from_address }),
        t('To: {recipients}', { recipients: recipients.join(', ') }),
        copies.length ? t('Cc: {copies}', { copies: copies.join(', ') }) : '',
        subject.trim() ? t('Subject, as is: {subject}', { subject: subject.trim() }) : t('Subject: yours to write, short and clear.'),
        files.length ? t('Attachments (files of this run, by name): {files}', { files: files.map((f) => f.name).join(', ') }) : '',
        mode === 'exact' ? t('Exact text, to send without changing anything:\n\n{body}', { body: body.trim() }) : t('What the email should say:\n\n{body}', { body: body.trim() }),
      ]
        .filter(Boolean)
        .join('\n');
      const { runId } = await api.startRun(agent.id, task, false, {
        files: payload,
        mailValidation: approve ? 'avec_accord' : 'direct',
        mailLock: {
          account: chosen.label,
          to: recipients,
          cc: copies,
          ...(subject.trim() ? { subject: subject.trim() } : {}),
          ...(mode === 'exact' ? { text: body.trim() } : {}),
        },
      });
      go(`/runs/${runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form
      className="composer send-mail-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <span className="composer-label">{t('Write an email')}</span>
      <div className="row form-pair">
        <label className="field">
          <span>{t('From##sender')}</span>
          <select value={chosen.label} onChange={(e) => setAccount(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.label}>
                {a.label} ({a.from_address})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('To')}</span>
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('address@example.com, other@example.com')} inputMode="email" autoComplete="off" />
        </label>
      </div>
      <div className="row form-pair">
        <label className="field">
          <span>{t('Cc (optional)')}</span>
          <input value={cc} onChange={(e) => setCc(e.target.value)} inputMode="email" autoComplete="off" />
        </label>
        <label className="field">
          <span>{t('Subject{extra}', { extra: mode === 'consigne' ? t(' (optional: Mail writes it)') : '' })}</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
        </label>
      </div>
      <div className="visibility" role="radiogroup" aria-label={t('The text of the email')}>
        <span className="visibility-label">{t('The text')}</span>
        <label className="check">
          <input type="radio" name="send-mail-mode" checked={mode === 'consigne'} onChange={() => setMode('consigne')} />
          <span>{t('Mail writes it from your instructions')}</span>
        </label>
        <label className="check">
          <input type="radio" name="send-mail-mode" checked={mode === 'exact'} onChange={() => setMode('exact')} />
          <span>{t('My text, sent as is')}</span>
        </label>
      </div>
      <textarea
        rows={mode === 'exact' ? 8 : 4}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label={mode === 'exact' ? t('Text of the email') : t('Instructions for Mail')}
        placeholder={mode === 'exact' ? t('Hello,\n\n…') : t('e.g. Reply that I am available on Thursday afternoon, in a friendly tone, and attach my CV.')}
      />
      <div className="send-mail-files">
        {files.length > 0 && <FileChips files={files} onRemove={(i) => setFiles(files.filter((_, j) => j !== i))} />}
        <label className="button file-button">
          <Icon name="clip" size={15} />
          {t('Attach files')}
          <input
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <div className="composer-bar">
        <label className="switch">
          <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
          <span className="switch-track" aria-hidden />
          <span>
            {t('Approve before sending')}
            <small>{approve ? t('The email waits for your approval in “Approvals”') : t('The email leaves as soon as it is ready')}</small>
          </span>
        </label>
        <span className="composer-hint">{t('Attached files are deleted once the email has been sent.')}</span>
        <button className="primary" disabled={busy}>
          <Icon name="send" size={16} />
          {approve ? t('Prepare the email') : t('Send')}
        </button>
      </div>
      <ErrorBox message={error} />
    </form>
  );
}
