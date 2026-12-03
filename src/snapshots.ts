import { db, type Pin, type Signals, type Snapshot, latestSnapshots } from './db';
import {
  RateLimitError,
  fetchContributorStats,
  fetchRepo,
  fetchReleases,
  fetchRecentCommits,
  fetchOpenPRCount,
  fetchReadme,
} from './github';
import { isoDate } from './lib/time';
import { extractCoverCandidates } from './lib/cover';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const THIRTY_DAYS = 30 * DAY;
const ACTIVITY_WEEKS = 70; // 52-week window, read up to 90 days back for trails

export async function refreshPin(pin: Pin, opts: { force?: boolean } = {}): Promise<Snapshot> {
  const recent = await latestSnapshots(pin.id, 1);
  // pins from before the map existed have no signals yet: refresh them once
  const fresh = recent[0] && Date.now() - recent[0].takenAt < SIX_HOURS;
  if (!opts.force && fresh) {
    const sig = await db.signals.get(pin.id);
    if (sig?.activityAt) return recent[0];
    if (sig) {
      // github was still computing contributor stats last time: ask again
      // without redoing the whole snapshot
      await safeRefreshSignals(pin);
      return recent[0];
    }
  }

  const sinceMs = Date.now() - THIRTY_DAYS;
  const [info, releases, commits, openPRs] = await Promise.all([
    fetchRepo(pin.owner, pin.repo),
    fetchReleases(pin.owner, pin.repo),
    fetchRecentCommits(pin.owner, pin.repo, sinceMs),
    fetchOpenPRCount(pin.owner, pin.repo),
  ]);

  const lastCommitAt =
    commits[0]?.commit.committer?.date || commits[0]?.commit.author?.date
      ? new Date(
          (commits[0].commit.committer?.date ?? commits[0].commit.author?.date)!,
        ).getTime()
      : undefined;

  const latestRelease = releases[0];

  const takenAt = Date.now();
  const dayKey = isoDate(takenAt);
  const id = `${pin.id}@${dayKey}`;

  const snapshot: Snapshot = {
    id,
    repoId: pin.id,
    takenAt,
    dayKey,
    stars: info.stargazers_count,
    forks: info.forks_count,
    openIssues: info.open_issues_count - openPRs,
    openPRs,
    lastCommitAt,
    commitsLast30d: commits.length,
    latestReleaseTag: latestRelease?.tag_name,
    latestReleasePublishedAt: latestRelease
      ? new Date(latestRelease.published_at).getTime()
      : undefined,
  };

  await db.transaction('rw', db.pins, db.snapshots, db.releases, async () => {
    await db.snapshots.put(snapshot);
    await db.pins.update(pin.id, {
      description: info.description ?? undefined,
      homepage: info.homepage ?? undefined,
      avatarUrl: info.owner.avatar_url,
      createdAt: new Date(info.created_at).getTime(),
    });
    if (releases.length) {
      await db.releases.bulkPut(
        releases.map((r) => ({
          id: `${pin.id}@${r.tag_name}`,
          repoId: pin.id,
          tag: r.tag_name,
          name: r.name ?? r.tag_name,
          publishedAt: new Date(r.published_at).getTime(),
          bodyExcerpt: (r.body ?? '').trim(),
        })),
      );
    }
  });

  await safeRefreshSignals(pin, info.archived);
  return snapshot;
}

async function safeRefreshSignals(pin: Pin, archived?: boolean): Promise<void> {
  try {
    await refreshSignals(pin, archived);
  } catch (err) {
    if (err instanceof RateLimitError) throw err;
    console.error(`signals ${pin.id}`, err);
  }
}

// map inputs: contributor stats, refetched at most once a day. (star history
// can't be backfilled: github only lists stargazers to a repo's owner.)
async function refreshSignals(pin: Pin, archived?: boolean): Promise<void> {
  const prev = (await db.signals.get(pin.id)) ?? { repoId: pin.id };
  const next: Signals = { ...prev, ...(archived === undefined ? {} : { archived }) };
  const now = Date.now();

  const wantActivity = !prev.activityAt || now - prev.activityAt > DAY;
  const stats = wantActivity ? await fetchContributorStats(pin.owner, pin.repo) : null;

  if (stats) {
    // bots (dependabot, renovate...) keep dead repos looking busy
    const humans = stats.filter((s) => !s.author?.login.endsWith('[bot]'));
    const weekSet = new Set<number>();
    for (const s of humans) for (const w of s.weeks) weekSet.add(w.w);
    const weeks = [...weekSet].sort((a, b) => a - b).slice(-ACTIVITY_WEEKS);
    const authorCommits = humans
      .map((s) => {
        const byWeek = new Map(s.weeks.map((w) => [w.w, w.c]));
        return weeks.map((w) => byWeek.get(w) ?? 0);
      })
      .filter((row) => row.some((c) => c > 0));
    next.activityAt = now;
    next.weeks = weeks.map((w) => w * 1000);
    next.authorCommits = authorCommits;
  }
  await db.signals.put(next);
}

export async function loadOrFetchReadme(pin: Pin): Promise<string | null> {
  const cached = await db.readmes.get(pin.id);
  if (cached) {
    if (pin.coverCandidates === undefined) await storeCoverCandidates(pin, cached.markdown);
    return cached.markdown;
  }
  const fresh = await fetchReadme(pin.owner, pin.repo);
  if (!fresh) {
    await db.pins.update(pin.id, { coverCandidates: [] });
    return null;
  }
  await db.readmes.put({
    repoId: pin.id,
    sha: fresh.sha,
    markdown: fresh.markdown,
    fetchedAt: Date.now(),
  });
  await storeCoverCandidates(pin, fresh.markdown);
  return fresh.markdown;
}

async function storeCoverCandidates(pin: Pin, markdown: string): Promise<void> {
  const coverCandidates = extractCoverCandidates(markdown, pin.owner, pin.repo);
  await db.pins.update(pin.id, { coverCandidates });
}
