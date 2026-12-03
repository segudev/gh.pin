import type { Pin } from './db';
import type { SortKey } from './lib/sort';

export type View = 'wall' | 'map';

export interface AppState {
  view: View;
  pins: Pin[];
  filterTag: string | null;
  sortBy: SortKey;
  selectedId: string | null;
  sbView: 'readme' | 'detail';
  rateRemaining: number | null;
  rateLimit: number | null;
  tick: number;
}

let state: AppState = {
  view: 'wall',
  pins: [],
  filterTag: null,
  sortBy: 'manual',
  selectedId: null,
  sbView: 'readme',
  rateRemaining: null,
  rateLimit: null,
  tick: 0,
};

const listeners = new Set<(s: AppState) => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn: (s: AppState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
