import * as React from 'react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';

import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HomeSettingDraft, HomeSettingDraftValue } from '../../governance/homeSettingDraft';
import type { HomeCertificateSectionId } from './homeCertificateSettings';

type HomeCertificateDraftBaseline = Pick<HomeSettingsProjectionV1, 'entries' | 'revision'>;

/**
 * The one unsaved copy of a Home's certificate settings (Plan 2 U1 "One draft per platform"): the wide card's open
 * rows and a phone's pushed setting pages stage into it, so Back between them keeps every edit, and one Save or
 * Cancel ends it. It lives while Sign-in providers or one of its certificate pages is mounted and is never
 * persisted; leaving with changes goes through the page's unsaved-draft guard first.
 */
export type HomeCertificateDraftState = Readonly<{
  values: HomeSettingDraft;
  /** The Home settings against which the first edit was made. */
  baseline: HomeCertificateDraftBaseline | null;
  /** Most recent revision rejected while saving this draft. */
  rejectedRevision: number | null;
  /** The refusal a key's last write or check gave, said beside its field. */
  errors: Readonly<Record<string, string>>;
  /** A refusal that names no field (governance notice, conflict), said under the card. */
  failure: string | null;
  /** The wide card's open row (one at a time); phones push instead. */
  open: HomeCertificateSectionId | null;
}>;

const EMPTY: HomeCertificateDraftState = Object.freeze({
  values: Object.freeze({}),
  baseline: null,
  rejectedRevision: null,
  errors: Object.freeze({}),
  failure: null,
  open: null,
});

type Entry = { store: StoreApi<HomeCertificateDraftState>; owners: number };
const drafts = new Map<string, Entry>();

function scopeKey(scope: ServerAccountScope): string {
  return serverAccountScopeKeySuffix(scope);
}

/** Whether leaving one editor still leaves this draft in a mounted editor. */
export function hasOtherHomeCertificateDraftOwner(scope: ServerAccountScope): boolean {
  return (drafts.get(scopeKey(scope))?.owners ?? 0) > 1;
}

/** The Home's draft, held while the calling page is mounted. */
export function useHomeCertificateDraftStore(scope: ServerAccountScope): StoreApi<HomeCertificateDraftState> {
  const key = scopeKey(scope);
  const entry = React.useMemo(() => {
    const existing = drafts.get(key);
    if (existing) return existing;
    const created: Entry = { store: createStore<HomeCertificateDraftState>(() => EMPTY), owners: 0 };
    drafts.set(key, created);
    return created;
  }, [key]);
  React.useEffect(() => {
    entry.owners += 1;
    if (drafts.get(key) !== entry) drafts.set(key, entry);
    return () => {
      entry.owners -= 1;
      if (entry.owners === 0 && drafts.get(key) === entry) drafts.delete(key);
    };
  }, [entry, key]);
  return entry.store;
}

export function useHomeCertificateDraft<T>(
  store: StoreApi<HomeCertificateDraftState>,
  select: (state: HomeCertificateDraftState) => T,
): T {
  return useStore(store, select);
}

function omit<V>(record: Readonly<Record<string, V>>, key: string): Readonly<Record<string, V>> {
  if (!(key in record)) return record;
  const next: Record<string, V> = { ...record };
  delete next[key];
  return next;
}

function updateValues(
  state: HomeCertificateDraftState,
  values: HomeSettingDraft,
  settings: HomeCertificateDraftBaseline,
  errors = state.errors,
): HomeCertificateDraftState {
  return {
    ...state,
    values,
    baseline: Object.keys(values).length > 0 ? state.baseline ?? settings : null,
    rejectedRevision: Object.keys(values).length > 0 ? state.rejectedRevision : null,
    errors,
    failure: null,
  };
}

/** The draft's edits; each keeps the store's previous state when nothing changes. */
export const homeCertificateDraftActions = Object.freeze({
  stage(store: StoreApi<HomeCertificateDraftState>, key: string, value: HomeSettingDraftValue | null, settings: HomeCertificateDraftBaseline): void {
    store.setState((state) => {
      const current = state.values[key];
      if (value === null && current === undefined && state.errors[key] === undefined) return state;
      const values = value === null ? omit(state.values, key) : { ...state.values, [key]: value };
      return updateValues(state, values, settings, omit(state.errors, key));
    });
  },
  replaceValues(store: StoreApi<HomeCertificateDraftState>, values: HomeSettingDraft, settings: HomeCertificateDraftBaseline): void {
    store.setState((state) => (state.values === values ? state : updateValues(state, values, settings)));
  },
  setError(store: StoreApi<HomeCertificateDraftState>, key: string, message: string | null): void {
    store.setState((state) => {
      if ((state.errors[key] ?? null) === message) return state;
      return { ...state, errors: message === null ? omit(state.errors, key) : { ...state.errors, [key]: message } };
    });
  },
  setFailure(store: StoreApi<HomeCertificateDraftState>, failure: string | null): void {
    store.setState((state) => (state.failure === failure ? state : { ...state, failure }));
  },
  rejectRevision(store: StoreApi<HomeCertificateDraftState>, revision: number): void {
    store.setState({ rejectedRevision: revision });
  },
  toggleOpen(store: StoreApi<HomeCertificateDraftState>, section: HomeCertificateSectionId): void {
    store.setState((state) => ({ ...state, open: state.open === section ? null : section }));
  },
  /** Cancel, Discard, or a successful Save: every edit and refusal goes; the open row stays where it is. */
  clear(store: StoreApi<HomeCertificateDraftState>): void {
    store.setState((state) =>
      state.values === EMPTY.values && state.errors === EMPTY.errors && state.failure === null
        ? state
        : { ...EMPTY, open: state.open },
    );
  },
});
