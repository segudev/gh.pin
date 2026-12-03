import type { Release, Signals, Snapshot } from '../db';

// Scores behind the hotness map. Momentum (y) is stars per day over 30 days;
// durability (x) is a 0..1 blend led by track record (age) and bus factor,
// then how steadily and recently the repo is worked on and whether releases
// are on schedule. Being busy alone can't max it out: a feverish three-month
// solo project is a rocket, not a pillar. Every score can be computed at a
// past time t, which is what the trails draw.

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const WINDOW = 30 * DAY;
const MONTH = 30.44 * DAY;
const AGE_FULL_MONTHS = 60; // five years of history counts as a full track record
const BUS_FULL = 6; // six people covering half the commits counts as fully shared

export const MOMENTUM_MAX = 400; // stars/day pinned to the top edge
export const TRAIL_DAYS = [90, 60, 30]; // past positions, oldest first

export interface RepoInputs {
  snaps: Snapshot[]; // ascending
  releases: Release[];
  createdAt?: number;
  signals?: Signals;
}

export interface Momentum {
  perDay: number;
  gained: number;
  spanDays: number;
}

export interface Durability {
  score: number;
  archived: boolean;
  age?: { score: number; months: number };
  consistency?: { score: number; activeWeeks: number };
  spread?: { score: number; busFactor: number; topShare: number; authors: number };
  recency?: { score: number; lastActive: number };
  rhythm?: { score: number; since: number; medianGap: number };
}

export interface Point {
  t: number;
  momentum: Momentum;
  durability: Durability;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

// (time, star total) pairs from our own snapshots, oldest first
function starPoints(inputs: RepoInputs): [number, number][] {
  return inputs.snaps.map((s) => [s.takenAt, s.stars]);
}

function starsAt(pts: [number, number][], t: number): number {
  let i = pts.findIndex((p) => p[0] >= t);
  if (i === -1) return pts[pts.length - 1][1];
  if (i === 0) return pts[0][1];
  const [t0, s0] = pts[i - 1];
  const [t1, s1] = pts[i];
  return t1 === t0 ? s1 : s0 + ((s1 - s0) * (t - t0)) / (t1 - t0);
}

function momentumAt(pts: [number, number][], t: number): Momentum | undefined {
  if (pts.length < 2) return undefined;
  const end = Math.min(t, pts[pts.length - 1][0]);
  const start = Math.max(end - WINDOW, pts[0][0]);
  const spanDays = (end - start) / DAY;
  if (spanDays < 0.25) return undefined;
  const gained = Math.round(starsAt(pts, end) - starsAt(pts, start));
  return { perDay: gained / spanDays, gained, spanDays };
}

function durabilityAt(inputs: RepoInputs, t: number, now: number): Durability | undefined {
  const sig = inputs.signals;
  const weeks = sig?.weeks;
  const rows = sig?.authorCommits;
  // without contributor stats the score would rest on recency alone and pin
  // every active repo to the right edge, so wait for them
  if (!weeks?.length || !rows || !sig?.activityAt || t > sig.activityAt + WEEK) return undefined;
  if (inputs.createdAt && t < inputs.createdAt) return undefined;

  const d: Durability = { score: 0, archived: !!sig.archived && now - t < DAY };

  if (inputs.createdAt) {
    const months = (t - inputs.createdAt) / MONTH;
    d.age = { score: clamp01(Math.log(1 + months) / Math.log(1 + AGE_FULL_MONTHS)), months };
  }

  const idx = weeks.flatMap((w, i) => (w <= t ? [i] : []));
  const commitsIn = (i: number) => rows.reduce((sum, row) => sum + row[i], 0);

  const year = idx.filter((i) => weeks[i] > t - 52 * WEEK);
  const activeWeeks = year.filter((i) => commitsIn(i) > 0).length;
  d.consistency = { score: activeWeeks / 52, activeWeeks };

  // bus factor: fewest people who wrote half of the last six months' commits
  const half = new Set(idx.filter((i) => weeks[i] > t - 26 * WEEK));
  const perAuthor = rows
    .map((row) => row.reduce((s, c, i) => s + (half.has(i) ? c : 0), 0))
    .sort((x, y) => y - x);
  const total = perAuthor.reduce((x, y) => x + y, 0);
  if (total > 0) {
    let busFactor = 0;
    for (let acc = 0; acc < total / 2; busFactor++) acc += perAuthor[busFactor];
    d.spread = {
      score: clamp01(Math.log(busFactor) / Math.log(BUS_FULL)),
      busFactor,
      topShare: perAuthor[0] / total,
      authors: perAuthor.filter((c) => c > 0).length,
    };
  }

  const lastIdx = [...idx].reverse().find((i) => commitsIn(i) > 0);
  if (lastIdx !== undefined) {
    const lastActive = Math.min(weeks[lastIdx] + WEEK / 2, t);
    const ageDays = (t - lastActive) / DAY;
    d.recency = { score: clamp01(1 - (ageDays - 14) / 166), lastActive };
  }

  const rel = inputs.releases
    .map((r) => r.publishedAt)
    .filter((p) => p <= t)
    .sort((a, b) => a - b);
  if (rel.length >= 3) {
    const gaps = rel.slice(1).map((p, i) => p - rel[i]).sort((a, b) => a - b);
    const medianGap = Math.max(DAY, gaps[Math.floor(gaps.length / 2)]);
    const since = t - rel[rel.length - 1];
    const ratio = since / medianGap;
    d.rhythm = { score: ratio <= 1.5 ? 1 : clamp01(1 - (ratio - 1.5) / 2.5), since, medianGap };
  }

  const parts: [number | undefined, number][] = [
    [d.age?.score, 0.3],
    [d.spread?.score, 0.3],
    [d.consistency?.score, 0.15],
    [d.recency?.score, 0.15],
    [d.rhythm?.score, 0.1],
  ];
  const known = parts.filter((p): p is [number, number] => p[0] !== undefined);
  if (!known.length) return undefined;
  const weight = known.reduce((s, p) => s + p[1], 0);
  d.score = d.archived ? 0 : known.reduce((s, p) => s + p[0] * p[1], 0) / weight;
  return d;
}

// current position first, then the trail from oldest to newest
export function positions(inputs: RepoInputs, now = Date.now()): { now?: Point; trail: Point[] } {
  const pts = starPoints(inputs);
  const at = (t: number): Point | undefined => {
    const momentum = momentumAt(pts, t);
    const durability = durabilityAt(inputs, t, now);
    return momentum && durability ? { t, momentum, durability } : undefined;
  };
  const trail = TRAIL_DAYS.map((d) => at(now - d * DAY)).filter((p): p is Point => !!p);
  return { now: at(now), trail };
}

// 0..1 from the bottom of the map, log scale so niche and giant repos both read
export function momentumY(perDay: number): number {
  return clamp01(Math.log10(1 + Math.max(0, perDay)) / Math.log10(1 + MOMENTUM_MAX));
}

// releases in the last 30 days, bucketed into glow levels 0..3
export function shipping(releases: Release[], now = Date.now()): { count: number; level: number } {
  const count = releases.filter((r) => now - r.publishedAt <= WINDOW).length;
  return { count, level: count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : 3 };
}
