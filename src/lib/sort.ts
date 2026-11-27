import type { Pin, Snapshot } from '../db';

export type SortKey =
  | 'manual'
  | 'added'
  | 'release'
  | 'commit'
  | 'stars'
  | 'growth'
  | 'newest'
  | 'oldest'
  | 'name';

export const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'manual', label: 'custom order' },
  { key: 'added', label: 'recently added' },
  { key: 'release', label: 'latest release' },
  { key: 'commit', label: 'last commit' },
  { key: 'stars', label: 'most stars' },
  { key: 'growth', label: 'star growth' },
  { key: 'newest', label: 'newest repo' },
  { key: 'oldest', label: 'oldest repo' },
  { key: 'name', label: 'name a-z' },
];

export function isSortKey(v: unknown): v is SortKey {
  return SORT_OPTIONS.some((o) => o.key === v);
}

// snapshots arrive newest first, same window as the card sparkline
function starGrowth(snaps: Snapshot[]): number | undefined {
  if (snaps.length < 2) return undefined;
  const first = snaps[snaps.length - 1].stars;
  if (first === 0) return undefined;
  return (snaps[0].stars - first) / first;
}

// higher value sorts first; undefined (no data yet) sorts last
const VALUE: Partial<Record<SortKey, (pin: Pin, snaps: Snapshot[]) => number | undefined>> = {
  added: (p) => p.addedAt,
  release: (_, s) => s[0]?.latestReleasePublishedAt,
  commit: (_, s) => s[0]?.lastCommitAt,
  stars: (_, s) => s[0]?.stars,
  growth: (_, s) => starGrowth(s),
  newest: (p) => p.createdAt,
  oldest: (p) => (p.createdAt === undefined ? undefined : -p.createdAt),
};

// pins come in custom order and Array.sort is stable, so ties keep it
export function sortPins(
  pins: Pin[],
  key: SortKey,
  snapsOf: (id: string) => Snapshot[],
): Pin[] {
  if (key === 'name') {
    return [...pins].sort(
      (a, b) =>
        a.repo.localeCompare(b.repo, undefined, { sensitivity: 'base' }) ||
        a.owner.localeCompare(b.owner, undefined, { sensitivity: 'base' }),
    );
  }
  const value = VALUE[key];
  if (!value) return pins;
  const vals = new Map(pins.map((p) => [p.id, value(p, snapsOf(p.id))]));
  return [...pins].sort((a, b) => {
    const va = vals.get(a.id);
    const vb = vals.get(b.id);
    if (va === undefined) return vb === undefined ? 0 : 1;
    if (vb === undefined) return -1;
    return vb - va;
  });
}
