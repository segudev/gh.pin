import { db, listPins, getSetting, setSetting } from '../db';
import { parseRepoUrl, repoId } from '../lib/parseRepoUrl';
import { refreshPin, loadOrFetchReadme } from '../snapshots';
import { RateLimitError } from '../github';
import { setState, getState } from '../state';

const TOKEN_THRESHOLD = 10;

const PROMPT_PINS =
  'You have 11 or more pinned repos. The unauthenticated GitHub API limit (60/hr) will not be enough. Paste a personal access token (no scopes required for public repos). The token stays in your browser.';
const PROMPT_RATELIMIT =
  'GitHub rate limit hit (60/hr unauthenticated). Paste a personal access token to raise it to 5,000/hr (no scopes required for public repos). The token stays in your browser.';

export type AddResult = 'added' | 'duplicate' | 'invalid';

export async function addFromText(value: string): Promise<{ result: AddResult; id?: string }> {
  const ref = parseRepoUrl(value);
  if (!ref) return { result: 'invalid' };
  const id = repoId(ref);

  const existing = await db.pins.get(id);
  if (existing) {
    setState({ selectedId: id });
    return { result: 'duplicate', id };
  }

  const pinCount = await db.pins.count();
  if (pinCount >= TOKEN_THRESHOLD) {
    const token = await getSetting<string>('githubToken');
    if (!token) {
      const entered = await promptForToken(PROMPT_PINS);
      if (entered) await setSetting('githubToken', entered);
    }
  }

  const minOrder = (await listPins()).reduce((m, p) => Math.min(m, p.order ?? 0), 0);
  await db.pins.put({
    id,
    owner: ref.owner,
    repo: ref.repo,
    addedAt: Date.now(),
    order: minOrder - 1,
    tags: [],
  });

  setState({ pins: await listPins(), selectedId: id });

  refreshPin((await db.pins.get(id))!, { force: true })
    .then(async () => {
      // readme is needed anyway for reading mode; fetching now also
      // extracts the cover-image candidates for the card hero
      await loadOrFetchReadme((await db.pins.get(id))!).catch(() => null);
      setState({ pins: await listPins(), tick: getState().tick + 1 });
    })
    .catch(async (err) => {
      console.error('refresh failed', err);
      // a token added here lets the just-pinned repo refresh immediately
      if (await maybePromptForToken(err)) {
        await refreshPin((await db.pins.get(id))!, { force: true }).catch(() => {});
        await loadOrFetchReadme((await db.pins.get(id))!).catch(() => null);
        setState({ pins: await listPins(), tick: getState().tick + 1 });
      }
    });

  return { result: 'added', id };
}

export function initAddPin(): void {
  const form = document.getElementById('addForm') as HTMLFormElement | null;
  const input = document.getElementById('addInput') as HTMLInputElement | null;
  if (!form || !input) return;

  // clicking anywhere on the pill, the "+" included, focuses the input
  form.addEventListener('click', () => input.focus());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = input.value;
    const { result } = await addFromText(value);
    if (result === 'invalid') {
      input.style.color = 'var(--bad)';
      setTimeout(() => (input.style.color = ''), 600);
      return;
    }
    input.value = '';
  });
}

export function initGlobalPaste(): void {
  document.addEventListener('paste', async (e) => {
    const target = e.target as HTMLElement | null;
    if (target && isEditable(target)) return;
    const text = e.clipboardData?.getData('text/plain');
    if (!text) return;
    const { result } = await addFromText(text);
    if (result === 'invalid') {
      flash('not a github url', true);
      return;
    }
    if (result === 'duplicate') {
      flash('already pinned');
      return;
    }
    flash('pinned');
  });
}

function isEditable(el: HTMLElement): boolean {
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return false;
}

let flashTimer: number | undefined;
function flash(msg: string, bad = false): void {
  let el = document.querySelector<HTMLElement>('.paste-flash');
  if (!el) {
    el = document.createElement('div');
    el.className = 'paste-flash';
    document.body.append(el);
  }
  el.textContent = msg;
  el.classList.toggle('bad', bad);
  el.classList.add('on');
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => el!.classList.remove('on'), 1400);
}

// Fires the token dialog in response to a rate-limit error so the user sees a
// fix instead of a stalled grid. Returns true when a new token was saved (the
// caller can then retry). Guarded so parallel failures open only one dialog.
let tokenPromptOpen = false;
const SKIP_KEY = 'ghpin.tokenPromptSkipped';

// sessionStorage can throw (privacy modes); treat that as "not set"
function sessionFlag(key: string, set?: true): boolean {
  try {
    if (set) sessionStorage.setItem(key, '1');
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
export async function maybePromptForToken(err: unknown): Promise<boolean> {
  if (!(err instanceof RateLimitError)) return false;
  // already authenticated; a token cannot raise the limit further, just inform
  if (err.hasToken) {
    flash(err.message, true);
    return false;
  }
  if (tokenPromptOpen) return false;
  // a skip holds for the tab session: reloads while still limited shouldn't
  // re-ask (principle: no nagging). settings stays one click away.
  if (sessionFlag(SKIP_KEY)) {
    flash('rate limited - add a token in settings', true);
    return false;
  }
  tokenPromptOpen = true;
  try {
    if (await getSetting<string>('githubToken')) return false;
    const entered = await promptForToken(PROMPT_RATELIMIT);
    if (!entered) {
      sessionFlag(SKIP_KEY, true);
      flash('rate limited - add a token in settings', true);
      return false;
    }
    await setSetting('githubToken', entered);
    flash('token saved');
    return true;
  } finally {
    tokenPromptOpen = false;
  }
}

// native modal: the browser supplies the focus trap, Escape, the inert
// background and the backdrop. focus returns to whatever opened it.
function openModal(label: string, html: string): HTMLDialogElement {
  const opener = document.activeElement as HTMLElement | null;
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog-shell';
  dlg.setAttribute('aria-label', label);
  dlg.innerHTML = `<div class="dialog">${html}</div>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => {
    dlg.remove();
    // the footer re-renders on state changes, so its settings button may be
    // a fresh node by now; fall back to the current one
    const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-settings]');
    target?.focus();
  });
  // the shell has no padding, so a click landing on it is a backdrop click
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.showModal();
  return dlg;
}

function promptForToken(message: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dlg = openModal(
      'github token',
      `
        <h2>github token</h2>
        <p>${message}</p>
        <input type="password" id="patInput" aria-label="github personal access token" placeholder="ghp_..." autocomplete="off">
        <div class="row-actions">
          <button type="button" class="muted" data-cancel>skip</button>
          <button type="button" data-save>save</button>
        </div>
      `,
    );
    const inp = dlg.querySelector<HTMLInputElement>('#patInput')!;
    inp.focus();
    // Escape and backdrop clicks close with an empty returnValue = skip
    dlg.addEventListener('close', () => resolve(dlg.returnValue || null));
    const save = () => dlg.close(inp.value.trim());
    dlg.querySelector('[data-cancel]')!.addEventListener('click', () => dlg.close(''));
    dlg.querySelector('[data-save]')!.addEventListener('click', save);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
    });
  });
}

export async function openSettingsDialog(): Promise<void> {
  const current = (await getSetting<string>('githubToken')) ?? '';
  const dlg = openModal(
    'settings',
    `
      <h2>settings</h2>
      <p>GitHub personal access token (optional below 11 pins, recommended above). Stored locally in IndexedDB.</p>
      <input type="password" id="patInput" aria-label="github personal access token" placeholder="ghp_..." autocomplete="off" value="${escapeHtml(current)}">
      <h2>backup</h2>
      <p>Pins, tags and history live only in this browser. Export a JSON file to back up or move to another machine.</p>
      <div class="row-actions backup-row">
        <button type="button" data-export>export json</button>
        <button type="button" data-import>import json</button>
        <input type="file" accept="application/json,.json" data-import-file hidden>
      </div>
      <div class="row-actions">
        <button type="button" class="muted" data-cancel>cancel</button>
        <button type="button" data-clear>clear</button>
        <button type="button" data-save>save</button>
      </div>
    `,
  );
  const inp = dlg.querySelector<HTMLInputElement>('#patInput')!;
  inp.focus();
  const close = () => dlg.close();

  dlg.querySelector('[data-export]')!.addEventListener('click', async () => {
    const [pins, snapshots, releases] = await Promise.all([
      db.pins.toArray(),
      db.snapshots.toArray(),
      db.releases.toArray(),
    ]);
    const blob = new Blob(
      [JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), pins, snapshots, releases }, null, 2)],
      { type: 'application/json' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ghpin-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const fileInput = dlg.querySelector<HTMLInputElement>('[data-import-file]')!;
  dlg.querySelector('[data-import]')!.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.pins)) throw new Error('no pins array');
      await db.transaction('rw', db.pins, db.snapshots, db.releases, async () => {
        await db.pins.bulkPut(data.pins);
        if (Array.isArray(data.snapshots)) await db.snapshots.bulkPut(data.snapshots);
        if (Array.isArray(data.releases)) await db.releases.bulkPut(data.releases);
      });
      setState({ pins: await listPins(), tick: getState().tick + 1 });
      close();
    } catch (err) {
      alert(`import failed: ${(err as Error).message}`);
    }
  });
  dlg.querySelector('[data-cancel]')!.addEventListener('click', close);
  dlg.querySelector('[data-clear]')!.addEventListener('click', async () => {
    await setSetting('githubToken', '');
    close();
  });
  dlg.querySelector('[data-save]')!.addEventListener('click', async () => {
    await setSetting('githubToken', inp.value.trim());
    close();
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
