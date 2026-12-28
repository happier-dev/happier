import * as React from 'react';

import { MachineFreshnessChip, type MachineFreshness } from '@/components/machines/page/MachineFreshnessChip';
import type { MachinePageTabBarAccessoryProps } from '@/components/machines/page/machinePageTabQuery';
import type { useMachineProcesses } from '@/sync/domains/machines/processes/useMachineProcesses';
import { t } from '@/text';

const LIVE = { kind: 'live' } as const;
const PAUSED = { kind: 'paused' } as const;

// The active Processes page supplies the same freshness to the wide tab bar or its own compact header.
const PUBLISHED_FRESHNESS = new Map<string, MachineFreshness>();
const PUBLISHED_FRESHNESS_LISTENERS = new Set<() => void>();
const NO_FRESHNESS: MachineFreshness = { kind: 'none' };
const freshnessKeyOf = (serverId: string, machineId: string) => `${serverId}\u0000${machineId}`;
function publishProcessesFreshness(key: string, freshness: MachineFreshness | null) {
  if (freshness === null) PUBLISHED_FRESHNESS.delete(key);
  else PUBLISHED_FRESHNESS.set(key, freshness);
  for (const listener of PUBLISHED_FRESHNESS_LISTENERS) listener();
}
function subscribeProcessesFreshness(listener: () => void) {
  PUBLISHED_FRESHNESS_LISTENERS.add(listener);
  return () => {
    PUBLISHED_FRESHNESS_LISTENERS.delete(listener);
  };
}

export function useProcessesFreshness({ processes, online, serverId, machineId, barAccessoryShown }: Readonly<{
  processes: ReturnType<typeof useMachineProcesses>;
  online: boolean | null;
  serverId: string;
  machineId: string;
  barAccessoryShown?: boolean;
}>): MachineFreshness {
  const { heldCaptureAtMs } = processes;
  const capturedAtMs = processes.answer?.state === 'live' ? processes.answer.capturedAtMs : null;
  const retryProcesses = processes.retry;
  const freshness = React.useMemo((): MachineFreshness => {
    if (online === null) return { kind: 'none' };
    if (online === false) return capturedAtMs !== null ? { kind: 'offline', at: capturedAtMs } : { kind: 'none' };
    if (heldCaptureAtMs !== null) return { kind: 'stale', at: heldCaptureAtMs, onRetry: retryProcesses };
    if (capturedAtMs === null) return processes.status === 'loading' && !processes.paused
      ? { kind: 'checking', at: null } : { kind: 'none' };
    return processes.paused ? PAUSED : LIVE;
  }, [capturedAtMs, heldCaptureAtMs, online, processes.paused, processes.status, retryProcesses]);
  const freshnessKey = freshnessKeyOf(serverId, machineId);
  React.useLayoutEffect(() => {
    if (!barAccessoryShown) return;
    publishProcessesFreshness(freshnessKey, freshness);
    return () => publishProcessesFreshness(freshnessKey, null);
  }, [freshness, barAccessoryShown, freshnessKey]);
  return freshness;
}

export function ProcessesFreshnessChip({ freshness }: Readonly<{ freshness: MachineFreshness }>) {
  return (
    <MachineFreshnessChip
      testID={`machine-processes-${freshness.kind}`}
      lead={t('machineProcesses.sampledWhileLooking')}
      freshness={freshness}
    />
  );
}

export const ProcessesBarAccessory = React.memo(function ProcessesBarAccessory(props: MachinePageTabBarAccessoryProps) {
  const key = freshnessKeyOf(props.serverId, props.machineId);
  const read = React.useCallback(() => PUBLISHED_FRESHNESS.get(key) ?? NO_FRESHNESS, [key]);
  const freshness = React.useSyncExternalStore(subscribeProcessesFreshness, read, read);
  return <ProcessesFreshnessChip freshness={freshness} />;
});
