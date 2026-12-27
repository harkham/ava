import { useState } from 'react';
import { api, type AgentDetail } from '../api';
import { followUpPrompt } from '../dots';
import { dateTime, ErrorBox, Icon, Setting, useData } from '../lib';
import { t, tr } from '../language';

export function DotPrompt({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(t('Copied. Paste the message into the conversation with your dot.'));
    } catch {
      setMessage(t('Automatic copy unavailable. Select the text to copy it.'));
    }
  }
  return (
    <div className="dot-prompt">
      <label className="field">
        <span>{t('Message for your dot')}</span>
        <textarea rows={7} value={text} onChange={(e) => { setText(e.target.value); setMessage(''); }} />
      </label>
      <div className="row">
        <button disabled={!text.trim()} onClick={copy}>{t('Copy the message')}</button>
        <a href="https://chatgpt.com/dots" target="_blank" rel="noreferrer">{t('Open Dots')}</a>
        <span className="muted small" role="status">{message}</span>
      </div>
    </div>
  );
}

const docUrl = (id: string) => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;

export function ReportsSummary({ agent }: { agent: AgentDetail }) {
  const { data, error } = useData(() => api.reports(agent.id), [agent.id], 15000);
  const target = data?.target;
  const blocked = target && !target.sameAccount;
  if (!data && !error) return null;
  const status = error ? t('Tracking unavailable') : !target ? t('Export disabled')
    : blocked ? t('Drive account to check') : target.error ? t('Export not confirmed')
    : target.documentId ? t('Saved to Drive') : !agent.nextRun ? t('No active schedule') : t('Waiting for the first report');
  return (
    <section className="report-summary">
      <Icon name="document" size={21} />
      <div>
        <h2>{t('Reports for Dots')}</h2>
        <span className={error || blocked || target?.error ? 'bad-text' : 'muted'}>{status}</span>
        {target?.lastRun && <> · <a href={`#/runs/${target.lastRun}`}>{t('Run #{lastRun} of {endedAt}', { lastRun: target.lastRun, endedAt: dateTime(target.endedAt) })}</a></>}
        {target?.error && <p className="muted">{target.error}</p>}
      </div>
      <div className="row">
        {target?.documentId && <a className="button" href={docUrl(target.documentId)} target="_blank" rel="noreferrer">{t('Read the report')} <Icon name="external" size={15} /></a>}
        <a href={`#/agents/${agent.id}/reports`}>{target ? t('Manage') : t('Set up')}</a>
      </div>
    </section>
  );
}

export function ReportsRow({ agent, defaultOpen }: { agent: AgentDetail; defaultOpen: boolean }) {
  const { data, error, setData } = useData(() => api.reports(agent.id), [agent.id], 15000);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const target = data?.target;
  const blocked = target && !target.sameAccount;
  const info = error ? t('Settings unavailable') : !data ? t('Loading…') : !target ? t('Automatic export disabled')
    : blocked ? t('Drive account to check') : target.error ? t('Last export not confirmed') : t('Google Drive · {name}', { name: target.name });
  async function save() {
    if (!data) return;
    setBusy(true);
    setProblem('');
    try {
      if (target) {
        await api.disableReports(agent.id);
        setData({ ...data, target: null });
      } else if (data.account) {
        setData(await api.enableReports(agent.id, data.account, link));
        setLink('');
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Setting defaultOpen={defaultOpen} id="agent-reports" name={t('Reports for Dots')} info={info}
      state={error || blocked || target?.error ? 'bad' : target ? 'ok' : 'neutre'}>
      <p className="small">
        {t('After each successful scheduled run, Ava creates a Google Doc if no action is waiting for your approval. This includes runs triggered by new content. The export works even if the agent has no access to Drive. The full final answer will be readable by anyone with access to the folder. Choose a dedicated private folder.')}
      </p>
      {(!agent.settings?.enabled || !agent.settings.schedule) && <p className="muted small">{t('No active schedule. You can set one in “Schedule”.')}</p>}
      <ErrorBox message={error || problem} />
      {data && (!data.account || blocked) && (
        <p>{tr('Check the connected account in <a>Tools → Google Drive</a>.', { a: (x) => <a href="#/tools">{x}</a> })}</p>
      )}
      {target ? (
        <>
          <div className="row">
            <a href={`https://drive.google.com/drive/folders/${encodeURIComponent(target.folderId)}`} target="_blank" rel="noreferrer">
              {t('Open the folder “{name}”', { name: target.name })}
            </a>
            <button disabled={busy} onClick={save}>{t('Disable the export')}</button>
          </div>
          {target.lastRun && (
            <div className="row small">
              <a href={`#/runs/${target.lastRun}`}>{t('Run {lastRun}', { lastRun: target.lastRun })}</a>
              {target.error && <span className="bad-text">{target.error}</span>}
              {target.documentId && (
                <a href={docUrl(target.documentId)} target="_blank" rel="noreferrer">
                  {t('Read the last report')}
                </a>
              )}
            </div>
          )}
          <p className="muted small">
            {t('For follow-up, connect Google Drive to your dot and give it these instructions. Ava does not contact it directly.')}
          </p>
          <DotPrompt key={target.folderId} initial={followUpPrompt(agent.id, target.folderId)} />
        </>
      ) : data?.account && (
        <>
          <p className="muted small">{t('Drive account · {account}{x}', { account: data.account, x: data.limit && t(' · Allowed folder “{limit}” and its subfolders', { limit: data.limit }) })}</p>
          <div className="row">
            <input className="wide-input" aria-label={t('Link to the reports folder')} placeholder={t('Google Drive folder link')}
              value={link} onChange={(e) => setLink(e.target.value)} disabled={busy} />
            <button className="primary" onClick={save} disabled={!link.trim() || busy}>{busy ? t('Checking…') : t('Enable the export')}</button>
          </div>
        </>
      )}
    </Setting>
  );
}
