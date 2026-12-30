import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/shallow';
import { useStoreWithEqualityFn } from 'zustand/traditional';

import type { LocalSettings } from '../domains/settings/localSettings';
import { settingsDefaults, type Settings } from '../domains/settings/settings';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '../domains/settings/scope/accountSettingsScope';
import { readAccountSettingsPersistenceMutationToken, readPersistedAccountSettingsForScope } from '../domains/state/accountSettingsPersistence';
import { subscribeAccountSettingsPersistenceMutations } from '../domains/state/accountSettingsPersistenceSubscriptions';
import { retainDeep } from '../domains/state/structuralSharing';
import { getStorage, useStorage } from '../domains/state/storageStore';
import type { StorageSubscriptionScope } from '../domains/state/storageSubscriptions';
import type { StorageState } from './types';
import { projectSettingsWithPreview, readSettingWithPreview, settingsPreviewScopeMatches, useLocalSettingPreviewValue, useSettingsPreviewStore } from './settingsPreview';

// Shared presentation reads the existing store without importing command hooks.
export function useSettings(): Settings {
  return useStorage(useShallow((state) => state.settings ?? settingsDefaults));
}

type SharedSettingsSubscription = { listeners: Set<() => void>; stop: () => void };
const sharedSettingsSubscriptions = new WeakMap<ReturnType<typeof getStorage>, Map<string, SharedSettingsSubscription>>();

/** A mounted table and its menu share upstream demand; every selector keeps its own equality check. */
function subscribeSettingsProjection(
  storage: ReturnType<typeof getStorage>,
  keys: readonly string[] | true,
  sharedId: string | undefined,
  listener: () => void,
  subscribe: (notify: () => void) => () => void,
): () => void {
  if (sharedId === undefined) return subscribe(listener);
  let subscriptions = sharedSettingsSubscriptions.get(storage);
  if (!subscriptions) {
    subscriptions = new Map();
    sharedSettingsSubscriptions.set(storage, subscriptions);
  }
  const key = JSON.stringify([sharedId, keys]);
  let entry = subscriptions.get(key);
  if (!entry) {
    const listeners = new Set<() => void>();
    entry = { listeners, stop: subscribe(() => { for (const notify of listeners) notify(); }) };
    subscriptions.set(key, entry);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size !== 0) return;
    entry.stop();
    subscriptions.delete(key);
    if (subscriptions.size === 0) sharedSettingsSubscriptions.delete(storage);
  };
}

/** Explicit consumed keys route demand before projection; true opts dynamic callbacks into the whole snapshot. */
export function useSettingsSelector<T>(
  selector: (settings: Settings) => T,
  keys: readonly string[] | true,
  sharedSubscription?: string,
  isEqual: (previous: T, incoming: T) => boolean = shallow,
): T {
  const stableKeys = useShallow((value: readonly string[] | true) => value)(keys);
  const source = React.useMemo(() => {
    const storage = getStorage();
    const read = () => {
      const state = storage.getState();
      return [state.settings ?? settingsDefaults, state.settingsScope, useSettingsPreviewStore.getState()] as const;
    };
    let snapshot = read();
    const getState = () => {
      const next = read();
      if (next[0] !== snapshot[0] || next[1] !== snapshot[1] || next[2] !== snapshot[2]) snapshot = next;
      return snapshot;
    };
    return {
      getState,
      getInitialState: getState,
      subscribe(listener: (state: typeof snapshot, previous: typeof snapshot) => void) {
        const notify = () => { const previous = snapshot; listener(getState(), previous); };
        return subscribeSettingsProjection(storage, stableKeys, sharedSubscription, notify, publish => {
          const stopStorage = storage.subscribe(publish, { settings: stableKeys, settingsScope: true });
          const stopPreview = useSettingsPreviewStore.subscribe((state, previous) => {
            const scope = storage.getState().settingsScope;
            const account = settingsPreviewScopeMatches(scope, state.scope) ? state.account : undefined;
            const previousAccount = settingsPreviewScopeMatches(scope, previous.scope) ? previous.account : undefined;
            if (stableKeys !== true
              ? stableKeys.some(key => account?.[key as keyof Settings] !== previousAccount?.[key as keyof Settings])
              : !shallow(account ?? {}, previousAccount ?? {})) publish();
          });
          return () => { stopStorage(); stopPreview(); };
        });
      },
    };
  }, [stableKeys, sharedSubscription]);
  const select = React.useCallback(([settings, scope, preview]: ReturnType<typeof source.getState>) => {
    const account = settingsPreviewScopeMatches(scope, preview.scope) ? preview.account : undefined;
    return selector(projectSettingsWithPreview(settings, account));
  }, [selector]);
  return useStoreWithEqualityFn(source, select, isEqual);
}

type AccountSettingsValues<K extends string> =
  Readonly<Pick<Settings, K & keyof Settings>> & Readonly<Record<string, unknown>>;

function selectAccountSettingsValues<K extends string>(settings: Settings, keys: readonly K[]): AccountSettingsValues<K> {
  const values: Readonly<Record<string, unknown>> = settings;
  return Object.fromEntries(keys.map(key => [key, values[key]])) as AccountSettingsValues<K>;
}

/** A consumed-key view, including opaque released plugin-owned Account carriers. */
export function useSettingsValues<K extends string>(keys: readonly K[]): AccountSettingsValues<K> {
  const stableKeys = useShallow((value: readonly K[]) => value)(keys);
  const select = React.useCallback((settings: Settings) => selectAccountSettingsValues(settings, stableKeys), [stableKeys]);
  return useSettingsSelector(select, stableKeys);
}

function createPersistedAccountSettingsSource<K extends string>(
  scope: AccountSettingsScope | null,
  keys: readonly K[],
  requireAccepted: boolean,
) {
  let token: string | null | undefined;
  let selected: AccountSettingsValues<K> | null | undefined;
  return {
    subscribe(listener: () => void) {
      return scope ? subscribeAccountSettingsPersistenceMutations(listener, { scope, keys }) : () => {};
    },
    read() {
      if (!scope) return null;
      const nextToken = readAccountSettingsPersistenceMutationToken(scope);
      if (nextToken !== token || selected === undefined) {
        const settings = readPersistedAccountSettingsForScope(scope, requireAccepted);
        if (settings === null) {
          selected = null;
        } else {
          const next = selectAccountSettingsValues(settings, keys);
          selected = retainDeep(selected ?? undefined, next);
        }
        token = nextToken;
      }
      return selected;
    },
  };
}

/** Exact-Home preference reads from the persisted copy when that Home is in the background. */
export function usePersistedAccountSettingsValues<K extends string>(
  scope: AccountSettingsScope | null,
  keys: readonly K[],
  options?: Readonly<{ requireAccepted?: boolean }>,
): AccountSettingsValues<K> | null {
  const requireAccepted = options?.requireAccepted === true;
  const stableScope = useShallow((value: AccountSettingsScope | null) => value)(scope);
  const stableKeys = useShallow((value: readonly K[]) => value)(keys);
  const source = React.useMemo(() => createPersistedAccountSettingsSource(stableScope, stableKeys, requireAccepted),
    [stableScope, stableKeys, requireAccepted]);
  return React.useSyncExternalStore(source.subscribe, source.read, source.read);
}

function usesFocusedAccountSettings(
  scope: AccountSettingsScope | null | undefined,
  focusedScope: AccountSettingsScope | null,
): boolean {
  return scope === undefined || areAccountSettingsScopesEqual(focusedScope, scope);
}

/** A bound reader consumes only its Account. Omit the scope to follow the focused Account. */
export function useScopedAccountSettingsValues<K extends string>(
  scope: AccountSettingsScope | null | undefined,
  keys: readonly K[],
  options?: Readonly<{ requireAccepted?: boolean }>,
) {
  const focusedScope = useAccountSettingsScope(scope != null);
  const usesFocusedSettings = usesFocusedAccountSettings(scope, focusedScope);
  const focusedReady = useStorage(usesFocusedSettings && options?.requireAccepted ? selectSettingsReady : selectAlwaysReady);
  const focused = useSettingsValues(usesFocusedSettings ? keys : []);
  const retained = usePersistedAccountSettingsValues(usesFocusedSettings ? null : scope ?? null, keys, options);
  if (usesFocusedSettings && !focusedReady) return { usesFocusedSettings, settings: null };
  return { usesFocusedSettings, settings: usesFocusedSettings ? focused : retained };
}

/** One addressed key for consumers that read through either React or the host resource bridge. */
export function createScopedAccountSettingSource<K extends keyof Settings>(
  scope: AccountSettingsScope | null | undefined,
  name: K,
): Readonly<{ read(): Settings[K]; subscribe(listener: () => void): () => void }> {
  const storage = getStorage();
  const keys = [name];
  const persisted = createPersistedAccountSettingsSource<keyof Settings>(scope ?? null, keys, false);
  const read = () => {
    if (scope === null) return settingsDefaults[name];
    if (usesFocusedAccountSettings(scope, storage.getState().settingsScope)) return readSettingWithPreview(name);
    const settings = persisted.read();
    return settings ? settings[name] : settingsDefaults[name];
  };
  return {
    read,
    subscribe(listener) {
      if (scope === null) return () => {};
      let previous = read();
      const onChange = () => {
        const value = read();
        if (Object.is(previous, value)) return;
        previous = value;
        listener();
      };
      const stopStorage = storage.subscribe(onChange, { settings: keys, settingsScope: true });
      const stopPreview = useSettingsPreviewStore.subscribe((next, prev) => {
        if (next.account[name] !== prev.account[name] || next.scope !== prev.scope) onChange();
      });
      const stopPersisted = persisted.subscribe(onChange);
      return () => { stopStorage(); stopPreview(); stopPersisted(); };
    },
  };
}

export function useScopedAccountSetting<K extends keyof Settings>(
  scope: AccountSettingsScope | null | undefined,
  name: K,
): Settings[K] {
  const stableScope = useShallow((value: typeof scope) => value)(scope);
  const source = React.useMemo(() => createScopedAccountSettingSource(stableScope, name), [stableScope, name]);
  return React.useSyncExternalStore(source.subscribe, source.read, source.read);
}

export function useSettingsVersion(): number | null {
  return useStorage((state) => state.settingsVersion);
}

const selectSettingsReady = (state: StorageState) => state.settingsVersion !== null;
const selectAlwaysReady = () => true;

/** Readiness consumers do not need every accepted Account settings revision. */
export function useSettingsReady(): boolean {
  return useStorage(selectSettingsReady);
}

const selectSettingsScope = (state: StorageState) => state.settingsScope;
const selectNullSettingsScope = () => null;

export function useAccountSettingsScope(enabled = true): AccountSettingsScope | null {
  return useStorage(enabled ? selectSettingsScope : selectNullSettingsScope);
}

type SettingRead = Readonly<{
  select: (state: StorageState) => unknown;
  scope: StorageSubscriptionScope;
}>;

const settingReads = new Map<keyof Settings, SettingRead>();

/**
 * One selector and demand scope per Setting name, so a consumer's rerender over an unchanged store reuses its
 * selection instead of re-running the tracked store read (the selector and scope are store-read cache inputs).
 */
function settingRead(name: keyof Settings): SettingRead {
  let read = settingReads.get(name);
  if (!read) {
    read = Object.freeze({
      select: (state: StorageState) => state.settings?.[name] ?? settingsDefaults[name],
      scope: Object.freeze({ settings: Object.freeze([name]) }),
    });
    settingReads.set(name, read);
  }
  return read;
}

export function useSetting<K extends keyof Settings>(name: K): Settings[K] {
  const scope = useStorage(selectSettingsScope);
  const preview = useSettingsPreviewStore(state => settingsPreviewScopeMatches(scope, state.scope) ? state.account[name] : undefined);
  const read = settingRead(name);
  const value = useStorage(read.select, read.scope, shallow) as Settings[K];
  return preview ? preview.value : value;
}

export function useLocalSettings(): LocalSettings {
  return useStorage(useShallow((state) => state.localSettings));
}

export function useLocalSetting<K extends keyof LocalSettings>(name: K, select?: undefined, enabled?: boolean): LocalSettings[K];
export function useLocalSetting<K extends keyof LocalSettings, T>(name: K, select: (value: LocalSettings[K]) => T, enabled?: boolean): T;
export function useLocalSetting<K extends keyof LocalSettings, T>(name: K, select?: (value: LocalSettings[K]) => T, enabled = true): LocalSettings[K] | T {
  const preview = useLocalSettingPreviewValue(name, enabled);
  // Identity-stable unless the name, held preview or caller's projection changes (see `settingRead`).
  const read = React.useCallback((state: StorageState) => {
    const value = preview === undefined ? state.localSettings[name] : preview;
    return select ? select(value) : value;
  }, [name, preview, select]);
  return useStorage(read, enabled ? localSettingScope(name) : inactiveLocalSettingScope, shallow);
}

const inactiveLocalSettingScope = Object.freeze({ localSettings: Object.freeze([]) }) satisfies StorageSubscriptionScope;
const localSettingScopes = new Map<keyof LocalSettings, StorageSubscriptionScope>();

function localSettingScope(name: keyof LocalSettings): StorageSubscriptionScope {
  let scope = localSettingScopes.get(name);
  if (!scope) {
    scope = Object.freeze({ localSettings: Object.freeze([name]) });
    localSettingScopes.set(name, scope);
  }
  return scope;
}
