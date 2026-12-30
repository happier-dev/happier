import { useMemo, useSyncExternalStore } from 'react';

import { storage } from '@/sync/domains/state/storage';
import { resolveStoredVoiceProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { useVoiceSessionStore } from './voiceSessionStore';
import { getVoiceProviderSettingsRuntimeDemand, subscribeVoiceProviderSettingsRuntimeDemand } from './voiceProviderRuntimeDemand';

const subscribeNothing = () => () => {};
const readNoDemand = (): ReadonlySet<string> => EMPTY_DEMAND;
const EMPTY_DEMAND: ReadonlySet<string> = new Set();
const readActiveAdapter = () => useVoiceSessionStore.getState().adapterId;
const readCanStop = () => useVoiceSessionStore.getState().canStop;
const readStoppableAdapter = () => readCanStop() ? readActiveAdapter() : null;
const readSelectedProvider = () => storage.getState().settings.voiceSettingsV1.providerId;
const readNoSelectedProvider = () => null;
const subscribeSelectedProvider = (listener: () => void) => storage.subscribe(listener, { settings: ['voiceSettingsV1'] });

/** Admitted attempts and Settings operations share the one executable demand. */
export function useVoiceProviderRuntimeDemand(options?: Readonly<{
  enabled?: boolean;
  includeRetainedAdapter?: boolean;
}>): ReadonlySet<string> {
  const enabled = options?.enabled !== false;
  const settings = useSyncExternalStore(enabled ? subscribeVoiceProviderSettingsRuntimeDemand : subscribeNothing,
    enabled ? getVoiceProviderSettingsRuntimeDemand : readNoDemand, readNoDemand);
  const readAdapter = options?.includeRetainedAdapter === false ? readStoppableAdapter : readActiveAdapter;
  const active = useSyncExternalStore(enabled ? useVoiceSessionStore.subscribe : subscribeNothing, readAdapter, readAdapter);
  const canStop = useSyncExternalStore(enabled ? useVoiceSessionStore.subscribe : subscribeNothing, readCanStop, readCanStop);
  const observeSelected = enabled && Boolean(active && canStop);
  const selected = useSyncExternalStore(
    observeSelected ? subscribeSelectedProvider : subscribeNothing,
    observeSelected ? readSelectedProvider : readNoSelectedProvider,
    readNoSelectedProvider,
  );
  const handoff = observeSelected ? resolveStoredVoiceProviderId(selected) : null;
  return useMemo(() => {
    if (!enabled) return EMPTY_DEMAND;
    if (settings.size === 0 && !active && !handoff) return EMPTY_DEMAND;
    return new Set([
      ...settings,
      ...(active ? [active] : []),
      ...(handoff ? [handoff] : []),
    ]);
  }, [enabled, active, handoff, settings]);
}
