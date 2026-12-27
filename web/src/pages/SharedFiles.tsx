// Notebook → Files: Ava's shared folder ({{data}}/fichiers). Any agent that has the Files tools sees it: your CV, a
// letter template, what an agent put there at your request. You can upload, download and delete files; nothing there is
// ever overwritten.
import { useState } from 'react';
import { api, type SharedFile } from '../api';
import { ago, base64Of, dateTime, EmptyState, ErrorBox, fileSize, go, Icon, useData } from '../lib';
import { t } from '../language';

const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The Notebook tabs: the notes and the shared folder. */
export function NotebookTabs({ current }: { current: 'notes' | 'files' }) {
  return (
    <div className="tabs" role="tablist">
      <button role="tab" aria-selected={current === 'notes'} className={current === 'notes' ? 'active' : ''} onClick={() => go('/notebook')}>
        {t('Notes')}
      </button>
      <button role="tab" aria-selected={current === 'files'} className={current === 'files' ? 'active' : ''} onClick={() => go('/notebook/files')}>
        {t('Files')}
      </button>
    </div>
  );
}

export function SharedFilesPage() {
  const { data: files, error, setData } = useData(api.sharedFiles, []);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [confirm, setConfirm] = useState<string>();

  async function act(call: () => Promise<SharedFile[]>) {
    setBusy(true);
    setActionError(undefined);
    try {
      setData(await call());
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
    setConfirm(undefined);
  }

  const upload = (list: FileList) =>
    act(async () => {
      let last: SharedFile[] = files ?? [];
      for (const file of [...list]) {
        if (file.size > MAX_FILE_BYTES) throw new Error(t('{name} is too large: 10 MB at most.', { name: file.name }));
        const where = folder.trim().replace(/^\/+|\/+$/g, '');
        last = await api.uploadSharedFile(where ? `${where}/${file.name}` : file.name, await base64Of(file));
      }
      return last;
    });

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Notebook')}</h1>
          <p className="lead">
            {t('Ava’s shared folder: agents that have the Files tools read it (your CV, a letter template). An agent only puts a file here if you ask it to, and nothing here is ever overwritten.')}
          </p>
        </div>
      </header>
      <NotebookTabs current="files" />

      <section className="panel shared-upload">
        <div className="row">
          <label className="field">
            <span>{t('In the folder (optional)')}</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={t('e.g. applications')} maxLength={120} />
          </label>
          <label className="button primary file-button">
            <Icon name="plus" size={15} />
            {t('Add files')}
            <input
              type="file"
              multiple
              hidden
              disabled={busy}
              onChange={(e) => {
                if (e.target.files?.length) void upload(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <ErrorBox message={actionError} />
      </section>

      {!files ? (
        <ErrorBox message={error} />
      ) : files.length === 0 ? (
        <EmptyState icon="notes" title={t('The folder is empty')}>
          {t('Put here what your agents should be able to read or attach to an email: your CV, a standard letter, a certificate.')}
        </EmptyState>
      ) : (
        <ul className="shared-files">
          {files.map((file) => {
            const slash = file.path.lastIndexOf('/');
            return (
              <li key={file.path}>
                <a className="shared-file-name" href={`/api/files/content?path=${encodeURIComponent(file.path)}`}>
                  {slash > 0 && <span className="muted">{file.path.slice(0, slash + 1)}</span>}
                  {file.path.slice(slash + 1)}
                </a>
                <span className="muted small">{fileSize(file.size)}</span>
                <span className="muted small" title={dateTime(file.modified)}>
                  {ago(file.modified)}
                </span>
                {confirm === file.path ? (
                  <button className="danger" disabled={busy} onClick={() => act(() => api.deleteSharedFile(file.path))}>
                    {t('Confirm')}
                  </button>
                ) : (
                  <button className="ghost" onClick={() => setConfirm(file.path)}>
                    {t('Delete')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
