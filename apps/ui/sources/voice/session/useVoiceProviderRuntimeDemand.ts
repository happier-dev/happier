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
const readSelectedProvider = () => storage.getState().settings.voiceSettingsV1.providerId;
const subscribeSelectedProvider = (listener: () => void) => storage.subscribe(listener, { settings: ['voiceSettingsV1'] });

/** Admitted attempts and Settings operations share the one executable demand. */
export function useVoiceProviderRuntimeDemand(options?: Readonly<{ enabled?: boolean }>): ReadonlySet<string> {
  const enabled = options?.enabled !== false;
  const settings = useSyncExternalStore(enabled ? subscribeVoiceProviderSettingsRuntimeDemand : subscribeNothing,
    enabled ? getVoiceProviderSettingsRuntimeDemand : readNoDemand, readNoDemand);
  const active = useSyncExternalStore(enabled ? useVoiceSessionStore.subscribe : subscribeNothing, readActiveAdapter, readActiveAdapter);
  const canStop = useSyncExternalStore(enabled ? useVoiceSessionStore.subscribe : subscribeNothing, readCanStop, readCanStop);
  const selected = useSyncExternalStore(enabled ? subscribeSelectedProvider : subscribeNothing, readSelectedProvider, readSelectedProvider);
  const handoff = active && canStop ? resolveStoredVoiceProviderId(selected) : null;
  return useMemo(() => enabled ? new Set([
    ...settings,
    ...(active ? [active] : []),
    ...(handoff ? [handoff] : []),
  ]) : EMPTY_DEMAND, [enabled, active, handoff, settings]);
}
