import { useEffect, useRef, useState } from 'react';
import { api, type SearchResult } from './api';
import { AgentEmblem, Icon } from './lib';
import { t, tn } from './language';

const kinds = {
  agent: [t('Agent'), 'agents'],
  scenario: [t('Scenario'), 'scenarios'],
  report: [t('Report'), 'runs'],
} as const;
const href = (item: SearchResult) => `#/${kinds[item.kind][1]}/${item.id}`;

export function Search({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SearchResult[]>([]);
  const [active, setActive] = useState(0);
  const [message, setMessage] = useState('');
  const term = query.trim();

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector('input')?.focus();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!term) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const results = await api.search(term);
        if (!current) return;
        setItems(results);
        setMessage(results.length ? '' : t('No results. Try another word.'));
      } catch {
        if (current) setMessage(t('Search is unavailable. Try again in a moment.'));
      }
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [term]);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, items]);

  return (
    <dialog ref={dialog} className="search-dialog" aria-label={t('Search in Ava')} onCancel={close}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="search-field">
        <Icon name="search" size={22} />
        <input type="text" placeholder={t('Agent, scenario or report…')} maxLength={100} value={query} autoComplete="off"
          role="combobox" aria-label={t('Search Ava')} aria-expanded="true" aria-controls="search-results"
          aria-activedescendant={items.length ? `search-${active}` : undefined}
          onChange={e => {
            const value = e.target.value;
            if (value.trim() !== term) {
              setItems([]);
              setActive(0);
              setMessage(value.trim() ? t('Searching…') : '');
            }
            setQuery(value);
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !items.length) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
            } else if (e.key === 'Enter') {
              location.hash = href(items[active]);
              close();
            }
          }}
        />
        <button className="ghost" aria-label={t('Close search')} onClick={close}><Icon name="close" /></button>
      </div>
      <div className="search-results" role="listbox" aria-label={t('Results')} id="search-results">
        {items.map((item, i) => (
          <a role="option" id={`search-${i}`} key={href(item)} aria-selected={i === active} href={href(item)} onClick={close} tabIndex={-1}>
            {item.kind === 'agent' ? <AgentEmblem id={String(item.id)} /> : <Icon name={item.kind === 'scenario' ? 'flow' : 'document'} />}
            <span><strong>{item.title}</strong><small>{item.detail}</small></span>
            <small>{kinds[item.kind][0]}</small>
          </a>
        ))}
      </div>
      <p role="status">{!term ? t('Search by word or by report number, for example #42.') : message || tn(items.length, '{n} result · ↑ ↓ to browse, Enter to open', '{n} results · ↑ ↓ to browse, Enter to open')}</p>
    </dialog>
  );
}
