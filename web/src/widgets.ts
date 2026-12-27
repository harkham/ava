// The home page (“Today”): which blocks, in which column, in which order. Kept on the device: a phone and a large
// screen do not have the same needs. Without React, so that it can be tested.
import { t } from './language.ts';
export const WIDGETS = {
  briefing: { label: t('Message of the day'), column: 'left' },
  nouveautes: { label: t('Since your last visit'), column: 'left' },
  direct: { label: t('Live'), column: 'left' },
  examiner: { label: t('To review'), column: 'left' },
  dernieres: { label: t('Last run per agent'), column: 'left' },
  favoris: { label: t('Favorites'), column: 'right' },
  consommation: { label: t('Spending'), column: 'right' },
  echeances: { label: t('Coming up'), column: 'right' },
  connexions: { label: t('Connections'), column: 'right' },
} as const;
export type WidgetId = keyof typeof WIDGETS;
export interface Layout {
  left: WidgetId[];
  right: WidgetId[];
  hidden: WidgetId[];
}
export type Move = 'haut' | 'bas' | 'colonne' | 'masquer' | 'afficher';

const IDS = Object.keys(WIDGETS) as WidgetId[];
const KEY = 'hive-accueil';

export const defaultLayout = (): Layout => ({
  left: IDS.filter((id) => WIDGETS[id].column === 'left'),
  right: IDS.filter((id) => WIDGETS[id].column === 'right'),
  hidden: [],
});

/** A saved layout, repaired: an unknown or duplicate block is ignored, a block added since then goes to its place. */
export function parseLayout(raw: string | null): Layout {
  let saved: Partial<Record<keyof Layout, unknown>>;
  try {
    saved = JSON.parse(raw ?? '') as typeof saved;
  } catch {
    return defaultLayout();
  }
  if (!saved || typeof saved !== 'object') return defaultLayout();
  const seen = new Set<WidgetId>();
  const take = (list: unknown): WidgetId[] =>
    (Array.isArray(list) ? list : []).filter((id): id is WidgetId => {
      if (!IDS.includes(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  const layout: Layout = { left: take(saved.left), right: take(saved.right), hidden: take(saved.hidden) };
  for (const id of IDS) if (!seen.has(id)) layout[WIDGETS[id].column].push(id);
  return layout;
}

export function moveWidget(layout: Layout, id: WidgetId, move: Move): Layout {
  const next: Layout = { left: [...layout.left], right: [...layout.right], hidden: [...layout.hidden] };
  const from = (['left', 'right', 'hidden'] as const).find((column) => next[column].includes(id));
  if (!from) return layout;
  const list = next[from];
  const index = list.indexOf(id);
  if (move === 'haut' || move === 'bas') {
    const other = index + (move === 'haut' ? -1 : 1);
    if (other < 0 || other >= list.length) return layout;
    [list[index], list[other]] = [list[other]!, list[index]!];
    return next;
  }
  list.splice(index, 1);
  const to = move === 'masquer' ? 'hidden' : move === 'afficher' ? WIDGETS[id].column : from === 'left' ? 'right' : 'left';
  next[to].push(id);
  return next;
}

export function loadLayout(): Layout {
  try {
    return parseLayout(localStorage.getItem(KEY));
  } catch {
    return defaultLayout();
  }
}
export function saveLayout(layout: Layout): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(layout));
  } catch {
    // Storage unavailable: the layout lasts for this visit.
  }
}
