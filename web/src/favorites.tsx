// Favorites: the agents kept at the top of the list and on the home page, the same on all your devices.
import { activityApi, type Favorite } from './api';
import { Icon, useData } from './lib';
import { t } from './language';

export interface Favorites {
  has: (agentId: string) => boolean;
  toggle: (agentId: string) => Promise<void>;
}

export function useFavorites(): Favorites {
  const { data, setData, reload } = useData(activityApi.favorites, []);
  const list = data ?? [];
  const has = (id: string) => list.some((f) => f.id === id);
  return {
    has,
    async toggle(id) {
      const on = !has(id);
      // The star changes right away; the server confirms afterwards.
      const next: Favorite[] = on ? [...list, { kind: 'agent', id }] : list.filter((f) => f.id !== id);
      setData(next);
      await activityApi.setFavorite(id, on).then(setData, reload);
    },
  };
}

/** Favorites first, without changing the order of the rest. */
export const favoritesFirst = <T extends { id: string }>(items: T[], favorites: Favorites): T[] => [
  ...items.filter((i) => favorites.has(i.id)),
  ...items.filter((i) => !favorites.has(i.id)),
];

export function Star({ id, name, favorites }: { id: string; name: string; favorites: Favorites }) {
  const on = favorites.has(id);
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
        void favorites.toggle(id);
      }}
    >
      <Icon name="star" size={17} />
    </button>
  );
}
