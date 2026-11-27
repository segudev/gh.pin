// Generates docs/ghpin-demo.json: a gh.pin "Import JSON" seed for a demo wall.
//
// It pulls real current data for a curated set of repos from the GitHub API,
// then backfills ~4 weeks of synthetic daily snapshots so the card sparklines
// and growth % render with a believable upward shape. Import the result via
// the app's Settings > Import JSON. READMEs and card covers are fetched live
// by the app on load (it derives covers from the cached README).
//
// Usage:  node scripts/gen-demo-seed.mjs
//   Optional: set GITHUB_TOKEN to raise the API rate limit.

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, '..', 'docs', 'ghpin-demo.json');

const DAY = 24 * 60 * 60 * 1000;
const DAYS = 28; // four weeks of daily snapshots

// repo, the tags shown on its card, and a 28-day star-growth fraction used to
// synthesize the history that ends at the live star count.
const REPOS = [
  { owner: 'ollama', repo: 'ollama', tags: ['ai'], growth: 0.07 },
  { owner: 'zed-industries', repo: 'zed', tags: ['editor'], growth: 0.09 },
  { owner: 'nexu-io', repo: 'open-design', tags: ['design'], growth: 0.22 },
  { owner: 'tldraw', repo: 'tldraw', tags: ['design'], growth: 0.04 },
  { owner: 'remotion-dev', repo: 'remotion', tags: ['video'], growth: 0.035 },
  { owner: 'anthropics', repo: 'skills', tags: ['ai'], growth: 0.18 },
];

const GH = 'https://api.github.com';
const headers = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'gh.pin-demo-seed',
};
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function api(path) {
  const res = await fetch(`${GH}${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${res.statusText}`);
  return res;
}

function isoDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

// smooth, slightly accelerating curve from start -> end across n points
function curve(start, end, n, i) {
  const t = n > 1 ? i / (n - 1) : 1;
  const eased = Math.pow(t, 1.18);
  return Math.round(start + (end - start) * eased);
}

async function fetchOpenPRCount(owner, repo) {
  const res = await api(`/repos/${owner}/${repo}/pulls?state=open&per_page=1`);
  const link = res.headers.get('link');
  if (link) {
    const m = link.match(/<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/);
    if (m) return Number(m[1]);
  }
  return ((await res.json()) ?? []).length;
}

async function build(cfg) {
  const id = `${cfg.owner}/${cfg.repo}`;
  const info = await (await api(`/repos/${cfg.owner}/${cfg.repo}`)).json();
  const releases = await (await api(`/repos/${cfg.owner}/${cfg.repo}/releases?per_page=5`)).json();
  const since = new Date(Date.now() - 30 * DAY).toISOString();
  const commits = await (
    await api(`/repos/${cfg.owner}/${cfg.repo}/commits?since=${encodeURIComponent(since)}&per_page=100`)
  ).json();
  const openPRs = await fetchOpenPRCount(cfg.owner, cfg.repo);

  const lastCommitAt = commits[0]?.commit?.committer?.date
    ? new Date(commits[0].commit.committer.date).getTime()
    : commits[0]?.commit?.author?.date
      ? new Date(commits[0].commit.author.date).getTime()
      : Date.now() - 6 * 60 * 60 * 1000;

  const latestRelease = releases[0];
  const relTag = latestRelease?.tag_name;
  const relAt = latestRelease ? new Date(latestRelease.published_at).getTime() : undefined;

  const stars = info.stargazers_count;
  const forks = info.forks_count;
  const issuesTotal = Math.max(0, info.open_issues_count - openPRs);

  const startStars = Math.round(stars / (1 + cfg.growth));
  const startForks = Math.round(forks / (1 + cfg.growth * 0.6));

  const now = Date.now();
  const snapshots = [];
  for (let i = 0; i < DAYS; i++) {
    const takenAt = i === DAYS - 1 ? now : now - (DAYS - 1 - i) * DAY;
    const dayKey = isoDate(takenAt);
    snapshots.push({
      id: `${id}@${dayKey}`,
      repoId: id,
      takenAt,
      dayKey,
      stars: i === DAYS - 1 ? stars : curve(startStars, stars, DAYS, i),
      forks: i === DAYS - 1 ? forks : curve(startForks, forks, DAYS, i),
      openIssues: issuesTotal,
      openPRs,
      lastCommitAt,
      commitsLast30d: commits.length,
      latestReleaseTag: relTag,
      latestReleasePublishedAt: relAt,
    });
  }

  const pin = {
    id,
    owner: cfg.owner,
    repo: cfg.repo,
    addedAt: now - DAYS * DAY,
    order: REPOS.indexOf(cfg),
    tags: cfg.tags,
    description: info.description ?? undefined,
    homepage: info.homepage || undefined,
    avatarUrl: info.owner?.avatar_url,
  };

  const rels = (releases ?? []).map((r) => ({
    id: `${id}@${r.tag_name}`,
    repoId: id,
    tag: r.tag_name,
    name: r.name ?? r.tag_name,
    publishedAt: new Date(r.published_at).getTime(),
    bodyExcerpt: (r.body ?? '').trim().slice(0, 600),
  }));

  console.log(
    `  ${id.padEnd(26)} ${String(stars).padStart(7)} stars  ${snapshots.length} snaps  ${rels.length} releases`,
  );
  return { pin, snapshots, rels };
}

async function main() {
  console.log('fetching repo data from GitHub...');
  const pins = [];
  const snapshots = [];
  const releases = [];
  for (const cfg of REPOS) {
    const { pin, snapshots: s, rels } = await build(cfg);
    pins.push(pin);
    snapshots.push(...s);
    releases.push(...rels);
  }

  const out = {
    version: 1,
    exportedAt: new Date().toISOString(),
    pins,
    snapshots,
    releases,
  };
  await writeFile(OUT, JSON.stringify(out, null, 2));
  console.log(
    `\nwrote ${OUT}\n  ${pins.length} pins, ${snapshots.length} snapshots, ${releases.length} releases`,
  );
}

main().catch((err) => {
  console.error('\nfailed:', err.message);
  process.exit(1);
});
