// Favorites: agents and scenarios kept at the top of the list and on the home page, the same on all your devices.
import { activityApi, type Favorite, type FavoriteKind } from './api';
import { Icon, useData } from './lib';
import { t } from './language';

export interface Favorites {
  has: (kind: FavoriteKind, id: string) => boolean;
  toggle: (kind: FavoriteKind, id: string) => Promise<void>;
}

export function useFavorites(): Favorites {
  const { data, setData, reload } = useData(activityApi.favorites, []);
  const list = data ?? [];
  const has = (kind: FavoriteKind, id: string) => list.some((f) => f.kind === kind && f.id === id);
  return {
    has,
    async toggle(kind, id) {
      const on = !has(kind, id);
      // The star changes right away; the server confirms afterwards.
      const next: Favorite[] = on ? [...list, { kind, id }] : list.filter((f) => f.kind !== kind || f.id !== id);
      setData(next);
      await activityApi.setFavorite(kind, id, on).then(setData, reload);
    },
  };
}

/** Favorites first, without changing the order of the rest. */
export const favoritesFirst = <T extends { id: string | number }>(items: T[], kind: FavoriteKind, favorites: Favorites): T[] => [
  ...items.filter((i) => favorites.has(kind, String(i.id))),
  ...items.filter((i) => !favorites.has(kind, String(i.id))),
];

export function Star({ kind, id, name, favorites }: { kind: FavoriteKind; id: string; name: string; favorites: Favorites }) {
  const on = favorites.has(kind, id);
  const label = on ? t('Remove {name} from favorites', { name }) : t('Add {name} to favorites', { name });
  return (
    <button
      type="button"
      className="star"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={(event) => {
        // The star sits on a row that is itself a link.
        event.preventDefault();
        event.stopPropagation();
        void favorites.toggle(kind, id);
      }}
    >
      <Icon name="star" size={17} />
    </button>
  );
}
