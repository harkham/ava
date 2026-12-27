// Creating an agent from the site: a data folder (data/agents/<id>/) that chooses a harness from the repository. It can
// be used right away, without a restart; its tools and its schedule are then set on its page.
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorBox, go, Icon, useData } from '../lib';
import { t, tr } from '../language';

/** “Email sorting” → “email-sorting”: lowercase letters, digits and hyphens, 40 characters at most. */
const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

export function NewAgentPage() {
  const { data, error: loadError } = useData(api.harnesses, []);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [harness, setHarness] = useState('modele');
  // The ID follows the name until you change it; the role follows the template until you edit it.
  const [customId, setCustomId] = useState<string>();
  const [customRole, setCustomRole] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const id = customId ?? slug(name);
  const role =
    customRole ?? (data?.roleTemplate ?? '').replaceAll('NOM_AGENT', name.trim() || t('this agent')).replaceAll('DESCRIPTION_AGENT', description.trim() || '…');
  const chosen = data?.harnesses.find((h) => h.id === harness);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const agent = await api.createAgent({ id, name, description, harness, instructions: role });
      go(`/agents/${agent.id}/tools`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/">
            <Icon name="back" size={16} />
            {t('Agents')}
          </a>
          <h1>{t('New agent')}</h1>
          <p className="lead">
            {t('A name, what it does, its role, and the loop that runs it. It can be used as soon as it is created: you then choose its tools.')}
          </p>
          <p className="run-origin">
            {tr('Or start from a ready-made agent, in the <a>library</a>, or describe it to Ava in the <a2>chat</a2>.', { a: (x) => <a href="#/library">{x}</a>, a2: (x) => <a href="#/chat">{x}</a> })}
          </p>
        </div>
      </header>
      <ErrorBox message={loadError} />

      <form className="panel form compact-form" onSubmit={submit}>
        {/* Two fields per line when there is room: the whole form almost fits on one screen. */}
        <div className="row form-pair">
          <label className="field">
            <span>{t('Name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Email sorting')} required autoFocus />
          </label>
          <label className="field">
            <span>{t('Identifier (does not change afterwards)')}</span>
            <input className="mono" value={id} onChange={(e) => setCustomId(e.target.value)} placeholder={t('email-sorting')} required />
            <small>
              {tr('Lowercase letters, digits and hyphens: its address, and the <code>agent_{id}</code> tool.', { id: id.replaceAll('-', '_') || '…', code: (x) => <code>{x}</code> })}
            </small>
          </label>
        </div>
        <div className="row form-pair">
          <label className="field">
            <span>{t('Description')}</span>
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} required />
            <small>{t('What Ava reads to decide whether to hand it a task.')}</small>
          </label>
          <label className="field">
            <span>{t('Harness (its loop, in the repository)')}</span>
          <select value={harness} onChange={(e) => setHarness(e.target.value)}>
            {(data?.harnesses ?? []).map((h) => (
              <option key={h.id} value={h.id} disabled={!!h.error}>
                {h.name}
                {h.error ? t(' (error)') : ''}
              </option>
            ))}
          </select>
            {chosen && (
              <small>
                {tr('{description} Code: <code>harnesses/{id}/harness.ts</code>.', { description: chosen.description, id: chosen.id, code: (x) => <code>{x}</code> })}
              </small>
            )}
          </label>
        </div>
        <label className="field">
          <span>{t('Role')}</span>
          <textarea className="editor" rows={11} value={role} onChange={(e) => setCustomRole(e.target.value)} required spellCheck={false} />
          <small>{t('Read again on every run, editable later in the Instructions tab.')}</small>
        </label>
        <ErrorBox message={error} />
        <div className="row">
          <button className="primary" type="submit" disabled={saving || !data || !name.trim() || !id || !description.trim()}>
            {saving ? t('Creating…') : t('Create the agent')}
          </button>
          <a className="button ghost" href="#/">
            {t('Cancel')}
          </a>
        </div>
      </form>
    </>
  );
}
