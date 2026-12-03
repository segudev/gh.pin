import { allSnapshots, db, getSetting, setSetting, type Pin } from '../db';
import { momentumY, positions, shipping, type Point } from '../lib/hotness';
import { relativeTime } from '../lib/time';
import { getState, setState, type View } from '../state';
import { selectPin } from './drawer';

interface Entry {
  pin: Pin;
  now?: Point;
  trail: Point[];
  ship: { count: number; level: number };
  snapCount: number;
  x: number; // laid-out pixel position inside the field
  y: number;
  pts?: number[][]; // trail in svg units (0..1000), oldest first, ending at the dot
}

const Y_TICKS = [1, 5, 20, 100, 400];
// min spacing between dot centers, px. taller than wide because each dot
// carries its name underneath; checked as an ellipse
const GAP_X = 50;
const GAP_Y = 54;

let entries: Entry[] = [];
let tipId: string | null = null;
let observed = false;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export async function initViewToggle(): Promise<void> {
  const group = $('viewToggle');
  const saved = await getSetting<View>('view');
  if (saved === 'map' || saved === 'wall') setState({ view: saved });
  syncToggle();
  group.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-view]');
    const view = btn?.dataset.view as View | undefined;
    if (!view || view === getState().view) return;
    setState({ view });
    syncToggle();
    // the map is shorter than a long wall: start from the top so it is in view
    window.scrollTo(0, 0);
    void setSetting('view', view);
  });
}

function syncToggle(): void {
  for (const btn of $('viewToggle').querySelectorAll<HTMLButtonElement>('[data-view]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.view === getState().view));
  }
}

export async function renderMap(pins: Pin[]): Promise<void> {
  entries = await Promise.all(
    pins.map(async (pin) => {
      const [snaps, releases, signals] = await Promise.all([
        allSnapshots(pin.id),
        db.releases.where('repoId').equals(pin.id).toArray(),
        db.signals.get(pin.id),
      ]);
      const pos = positions({ snaps, releases, signals, createdAt: pin.createdAt });
      return {
        pin,
        ...pos,
        ship: shipping(releases),
        snapCount: snaps.length,
        x: 0,
        y: 0,
      };
    }),
  );
  const field = $('mapField');
  if (!observed) {
    observed = true;
    new ResizeObserver(() => draw()).observe(field);
    field.addEventListener('pointerleave', () => hideTip());
  }
  drawTicks();
  draw();
  drawPending();
}

export function markMapSelection(id: string | null): void {
  for (const dot of $('mapDots').querySelectorAll<HTMLElement>('.qdot')) {
    dot.classList.toggle('selected', dot.dataset.id === id);
  }
}

function hueOf(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

function avatarOf(pin: Pin): string {
  if (pin.avatarUrl) return `${pin.avatarUrl}${pin.avatarUrl.includes('?') ? '&' : '?'}s=64`;
  return `https://github.com/${encodeURIComponent(pin.owner)}.png?size=64`;
}

function drawTicks(): void {
  const wrap = $('mapTicks');
  wrap.replaceChildren(
    ...Y_TICKS.map((n) => {
      const el = document.createElement('span');
      el.className = 'map-tick';
      el.style.bottom = `${momentumY(n) * 100}%`;
      el.textContent = `${n}/d`;
      return el;
    }),
  );
}

// place dots at their true scores, then nudge overlapping ones apart so every
// avatar stays clickable. trails end at the drawn dot, not the raw score.
function layout(w: number, h: number): Entry[] {
  const placed = entries.filter((e) => e.now);
  for (const e of placed) {
    e.x = e.now!.durability.score * w;
    e.y = (1 - momentumY(e.now!.momentum.perDay)) * h;
  }
  for (let iter = 0; iter < 60; iter++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const k = GAP_X / GAP_Y; // squash y so the ellipse becomes a circle
        let dx = b.x - a.x;
        let dy = (b.y - a.y) * k;
        let dist = Math.hypot(dx, dy);
        if (dist >= GAP_X) continue;
        if (dist < 0.01) {
          // identical scores: split along a stable angle
          const ang = (i * 2.399) % (2 * Math.PI);
          dx = Math.cos(ang);
          dy = Math.sin(ang);
          dist = 1;
        }
        const push = (GAP_X - dist) / 2 / dist;
        a.x -= dx * push;
        a.y -= (dy * push) / k;
        b.x += dx * push;
        b.y += (dy * push) / k;
        moved = true;
      }
    }
    for (const e of placed) {
      e.x = Math.min(w, Math.max(0, e.x));
      e.y = Math.min(h, Math.max(0, e.y));
    }
    if (!moved) break;
  }
  return placed;
}

function draw(): void {
  const area = $('mapDots');
  const w = area.clientWidth;
  const h = area.clientHeight;
  if (!w || !h) return;
  const placed = layout(w, h);

  // trails: faint where the repo was 90 days ago, firmer toward today
  const sx = (x: number) => (x / w) * 1000;
  const sy = (y: number) => (y / h) * 1000;
  const trailSvg: string[] = [];
  for (const e of placed) {
    e.pts = undefined;
    if (!e.trail.length) continue;
    const hue = hueOf(e.pin.id);
    const pts = e.trail.map((p) => [
      p.durability.score * 1000,
      (1 - momentumY(p.momentum.perDay)) * 1000,
    ]);
    pts.push([sx(e.x), sy(e.y)]);
    e.pts = pts;
    const color = `oklch(60% 0.13 ${hue})`;
    const parts: string[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const op = 0.18 + (0.5 * (i + 1)) / pts.length;
      parts.push(
        `<line x1="${pts[i][0]}" y1="${pts[i][1]}" x2="${pts[i + 1][0]}" y2="${pts[i + 1][1]}" stroke="${color}" stroke-opacity="${op.toFixed(2)}" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`,
      );
    }
    // the comet: the whole trajectory redrawn on hover, oldest point first
    parts.push(
      `<polyline class="trail-comet" points="${pts.map((p) => p.join(',')).join(' ')}" pathLength="1" fill="none" stroke="oklch(58% 0.17 ${hue})" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`,
    );
    for (let i = 0; i < pts.length - 1; i++) {
      const op = 0.25 + (0.5 * (i + 1)) / pts.length;
      parts.push(
        `<path class="trail-pt" style="--i:${i}" d="M${pts[i][0]} ${pts[i][1]}h0" stroke="${color}" stroke-opacity="${op.toFixed(2)}" stroke-width="6" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`,
      );
    }
    trailSvg.push(`<g class="trail" data-id="${esc(e.pin.id)}">${parts.join('')}</g>`);
  }
  $('mapTrails').innerHTML = trailSvg.join('');
  delete $('mapMarks').dataset.id; // positions changed: rebuild tags on the next focus

  // reuse dot elements so focus and hover survive a redraw
  const dots = $('mapDots');
  const existing = new Map(
    [...dots.querySelectorAll<HTMLElement>('.qdot')].map((d) => [d.dataset.id!, d]),
  );
  const next = placed.map((e) => {
    const dot = existing.get(e.pin.id) ?? createDot(e.pin);
    existing.delete(e.pin.id);
    dot.style.left = `${(e.x / w) * 100}%`;
    dot.style.top = `${(e.y / h) * 100}%`;
    dot.className = `qdot ship-${e.ship.level}`;
    dot.setAttribute('aria-label', ariaFor(e));
    return dot;
  });
  for (const stale of existing.values()) stale.remove();
  dots.replaceChildren(...next);
  markMapSelection(getState().selectedId);
  if (tipId) showTip(tipId);
}

function createDot(pin: Pin): HTMLElement {
  const dot = document.createElement('button');
  dot.type = 'button';
  dot.dataset.id = pin.id;
  dot.style.setProperty('--ring', `oklch(60% 0.13 ${hueOf(pin.id)})`);
  dot.setAttribute('aria-describedby', 'mapTip');
  const img = document.createElement('img');
  img.src = avatarOf(pin);
  img.alt = '';
  img.width = 32;
  img.height = 32;
  img.loading = 'lazy';
  img.draggable = false;
  const label = document.createElement('span');
  label.className = 'qlabel';
  label.textContent = pin.repo;
  dot.append(img, label);

  dot.addEventListener('pointerenter', () => showTip(pin.id));
  dot.addEventListener('pointerleave', () => {
    if (document.activeElement !== dot) hideTip();
  });
  dot.addEventListener('focus', () => showTip(pin.id));
  dot.addEventListener('blur', () => hideTip());
  dot.addEventListener('click', (e) => {
    // touch has no hover: the first tap shows the breakdown, the second opens the readme
    if (e.detail !== 0 && matchMedia('(hover: none)').matches && tipId !== pin.id) {
      showTip(pin.id);
      return;
    }
    selectPin(pin.id);
  });
  return dot;
}

function drawPending(): void {
  const wrap = $('mapPending');
  const waiting = entries.filter((e) => !e.now);
  wrap.hidden = waiting.length === 0;
  if (!waiting.length) return;
  const head = document.createElement('span');
  head.className = 'k';
  head.textContent = 'not on the map yet';
  const items = waiting.map((e) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pending-item';
    btn.dataset.tip = pendingReason(e);
    btn.setAttribute('aria-label', `${e.pin.owner}/${e.pin.repo}: ${pendingReason(e)}`);
    const img = document.createElement('img');
    img.src = avatarOf(e.pin);
    img.alt = '';
    img.width = 16;
    img.height = 16;
    const name = document.createElement('span');
    name.textContent = e.pin.repo;
    btn.append(img, name);
    btn.addEventListener('click', () => selectPin(e.pin.id));
    return btn;
  });
  wrap.replaceChildren(head, ...items);
}

function pendingReason(e: Entry): string {
  if (e.snapCount === 0) return 'no snapshot yet';
  if (e.snapCount === 1) return 'momentum needs a second day of snapshots; check back tomorrow';
  return 'github is still computing contributor stats; check back in a minute';
}

function perDayText(n: number): string {
  if (n >= 10) return `${Math.round(n)}/day`;
  if (n >= 1) return `${n.toFixed(1)}/day`;
  return n > 0 ? `${Math.round(n * 30)}/month` : 'none';
}

function ariaFor(e: Entry): string {
  const p = e.now!;
  const ship = e.ship.count ? `, ${e.ship.count} releases in 30 days` : '';
  return `${e.pin.owner}/${e.pin.repo}: ${perDayText(p.momentum.perDay)} new stars, durability ${Math.round(p.durability.score * 100)} of 100${ship}`;
}

function meter(label: string, score: number | undefined, text: string): string {
  const pct = score === undefined ? 0 : Math.round(score * 100);
  return `<div class="tip-row${score === undefined ? ' na' : ''}"><span class="tip-k">${label}</span><span class="tip-bar"><i style="width:${pct}%"></i></span><span class="tip-v">${text}</span></div>`;
}

function ageText(months: number): string {
  if (months < 1) return 'under a month';
  if (months < 24) return `${Math.round(months)} month${Math.round(months) === 1 ? '' : 's'}`;
  return `${Math.round(months / 12)} years`;
}

function days(ms: number): string {
  return `${Math.max(1, Math.round(ms / 864e5))}d`;
}

function tipHtml(e: Entry): string {
  const p = e.now!;
  const d = p.durability;
  const m = p.momentum;
  const window = m.spanDays >= 29 ? 'in 30d' : `in ${Math.max(1, Math.round(m.spanDays))}d`;
  const rows: string[] = [];
  rows.push(
    `<div class="tip-title"><span>${esc(e.pin.owner)}/</span><b>${esc(e.pin.repo)}</b></div>`,
    `<div class="tip-line"><span class="tip-k">momentum</span> +${m.gained.toLocaleString('en-US')} stars ${window} . ${perDayText(m.perDay)}</div>`,
    `<div class="tip-line"><span class="tip-k">durability</span> <b>${Math.round(d.score * 100)}</b>/100${d.archived ? ' . archived' : ''}</div>`,
    meter(
      'age',
      d.age?.score,
      d.age ? `${ageText(d.age.months)} old` : 'creation date unknown',
    ),
    meter(
      'steady',
      d.consistency?.score,
      d.consistency ? `${d.consistency.activeWeeks} of 52 weeks with commits` : 'stats computing',
    ),
    meter(
      'shared',
      d.spread?.score,
      d.spread
        ? `${d.spread.busFactor === 1 ? '1 person writes' : `${d.spread.busFactor} people write`} half the 6mo commits . ${d.spread.authors} ${d.spread.authors === 1 ? 'author' : 'authors'}`
        : 'no commits in 6mo',
    ),
    meter(
      'recent',
      d.recency?.score,
      d.recency ? `last commit ${relativeTime(d.recency.lastActive)} ago` : 'unknown',
    ),
    meter(
      'rhythm',
      d.rhythm?.score,
      d.rhythm
        ? `last release ${days(d.rhythm.since)} ago, usually every ${days(d.rhythm.medianGap)}`
        : 'not enough releases',
    ),
  );
  if (e.ship.count) {
    rows.push(
      `<div class="tip-line ship"><span class="tip-k">shipping</span> ${e.ship.count}${e.ship.count >= 10 ? '+' : ''} release${e.ship.count === 1 ? '' : 's'} in 30d</div>`,
    );
  }
  if (e.trail.length) {
    const first = e.trail[0];
    const back = Math.round((Date.now() - first.t) / 864e5);
    rows.push(
      `<div class="tip-line trail"><span class="tip-k">${back}d ago</span> ${perDayText(first.momentum.perDay)} . durability ${Math.round(first.durability.score * 100)}</div>`,
    );
  }
  return rows.join('');
}

function showTip(id: string): void {
  const e = entries.find((x) => x.pin.id === id && x.now);
  const dot = $('mapDots').querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  if (!e || !dot) return;
  tipId = id;
  const tip = $('mapTip');
  tip.innerHTML = tipHtml(e);
  tip.hidden = false;
  for (const d of $('mapDots').querySelectorAll('.qdot')) d.classList.toggle('lifted', d === dot);
  focusTrail(e);

  // dot coordinates are relative to the plotted area; the tip lives in the field
  const field = $('mapField');
  const area = $('mapDots');
  const fw = field.clientWidth;
  const fh = field.clientHeight;
  const x = e.x + area.offsetLeft;
  const y = e.y + area.offsetTop;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const right = x + 26 + tw <= fw;
  const left = right ? x + 26 : Math.max(-20, x - 26 - tw);
  const top = Math.min(Math.max(-20, y - th / 2), fh - th + 20);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideTip(): void {
  tipId = null;
  $('mapTip').hidden = true;
  for (const d of $('mapDots').querySelectorAll('.qdot.lifted')) d.classList.remove('lifted');
  focusTrail(null);
}

// spotlight one repo: everything else dims, its trail redraws from 90 days
// ago to today and each past position gets a small "90d" tag
function focusTrail(e: Entry | null): void {
  const field = $('mapField');
  const trails = $('mapTrails');
  const id = e?.pin.id;
  field.classList.toggle('focusing', !!e);
  let on: SVGGElement | undefined;
  for (const g of trails.querySelectorAll<SVGGElement>('.trail')) {
    const match = g.dataset.id === id;
    if (match && !g.classList.contains('on')) on = g;
    if (!match) g.classList.remove('on');
  }
  if (on) {
    trails.appendChild(on); // paint above the other trails
    on.getBoundingClientRect(); // commit the resting state so the draw-in plays
    on.classList.add('on');
  }

  const marks = $('mapMarks');
  if (!e?.pts || marks.dataset.id === id) {
    if (!e?.pts) {
      marks.replaceChildren();
      delete marks.dataset.id;
    }
    return;
  }
  marks.dataset.id = id;
  const now = Date.now();
  const pts = e.pts;
  const { width: w, height: h } = marks.getBoundingClientRect();
  const [dx, dy] = pts[pts.length - 1];
  marks.replaceChildren(
    ...e.trail.flatMap((p, i) => {
      // a tag sitting on the dot itself would hide behind it
      if (Math.hypot(((pts[i][0] - dx) * w) / 1000, ((pts[i][1] - dy) * h) / 1000) < 34) return [];
      const tag = document.createElement('span');
      tag.className = 'trail-mark';
      tag.style.left = `${pts[i][0] / 10}%`;
      tag.style.top = `${pts[i][1] / 10}%`;
      tag.style.setProperty('--i', String(i));
      tag.textContent = `${Math.round((now - p.t) / 864e5)}d`;
      return [tag];
    }),
  );
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
