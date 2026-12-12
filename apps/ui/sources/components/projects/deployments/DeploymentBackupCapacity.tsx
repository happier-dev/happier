import * as React from 'react';
import type { StoragePathCapacityV1 } from '@happier-dev/protocol/storage/storageV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { fetchMachineStoragePathCapacityViaAction } from '@/sync/domains/machines/storage/machineRpc';
import { createAdvancedDebounce } from '@/utils/timing/debounce';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** Same pause as other typed Machine-backed reads (e.g. useProjectSourceAddress, 300 ms). */
const TYPED_PATH_PAUSE_MS = 300;

/** Observe the selected destination filesystem through the existing capacity Action. */
export function useBackupPathCapacity(serverId: string, machineId: string | undefined, path: unknown,
  lifetime: ServerAccountScopeLifetime | undefined, enabled: boolean) {
  const machineIds = React.useMemo(() => [machineId], [machineId]);
  const names = useMachineDisplayNamesById(machineIds, { serverId });
  const machineName = machineId ? names[machineId] ?? machineId : '';
  const selectedPath = typeof path === 'string' ? path : '';
  const accountId = lifetime?.scope.accountId;
  const [observation, setObservation] = React.useState<Readonly<{
    serverId: string; machineId: string; path: string; accountId: string; capacity: StoragePathCapacityV1;
  }> | null>(null);
  const requestRef = React.useRef<AbortController | null>(null);
  const readCapacity = React.useCallback((nextPath: string) => {
    requestRef.current?.abort();
    if (!enabled || !nextPath || !machineId || !accountId || !lifetime?.isCurrent()) {
      requestRef.current = null;
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    void fetchMachineStoragePathCapacityViaAction({ serverId, machineId, path: nextPath,
      expectedAccountId: accountId, signal: controller.signal }).then(result => {
      if (controller.signal.aborted || requestRef.current !== controller || !lifetime.isCurrent()) return;
      requestRef.current = null;
      setObservation({ serverId, machineId, path: nextPath, accountId,
        capacity: result.ok ? result.value : { status: 'unknown', path: nextPath, reason: result.errorCode ?? result.reason } });
    });
  }, [enabled, machineId, serverId, accountId, lifetime]);
  // Keep initial mount and Machine/scope switches immediate (immediateCount: 1); debounce subsequent path edits.
  const scheduledRead = React.useMemo(
    () => createAdvancedDebounce<string>(readCapacity, { delay: TYPED_PATH_PAUSE_MS, immediateCount: 1 }),
    [readCapacity],
  );
  React.useEffect(() => () => {
    scheduledRead.cancel();
    requestRef.current?.abort();
    requestRef.current = null;
  }, [scheduledRead]);
  React.useEffect(() => {
    if (!enabled || !selectedPath || !machineId || !accountId || !lifetime?.isCurrent()) {
      scheduledRead.cancel();
      requestRef.current?.abort();
      requestRef.current = null;
      return;
    }
    scheduledRead.debounced(selectedPath);
  }, [enabled, selectedPath, machineId, accountId, lifetime, scheduledRead]);
  const capacity = enabled && observation?.serverId === serverId && observation.machineId === machineId
    && observation.path === selectedPath && observation.accountId === accountId ? observation.capacity : undefined;
  return { capacity, machineName };
}

export function BackupPathCapacityReview(props: Readonly<{ capacity?: StoragePathCapacityV1; machine: string; testID: string }>) {
  const { capacity } = props;
  // What can't be said is a state line, never a row that reads like another setting.
  if (!capacity) return <SurfaceStateCard testID={`${props.testID}.capacityReview`} size="line" kind="unavailable"
    title={t('projects.deployments.settingsSections.setupCapacityUnknown')}
    reason={t('projects.deployments.settingsSections.setupCapacityAtBackupMachine')} />;
  // A read that couldn't say goes through the page's failure line: the sentence names where, the code stays behind Details.
  if (capacity.status !== 'known') return <SurfaceStateCard testID={`${props.testID}.capacity`} size="line" kind="unavailable"
    title={t('projects.deployments.settingsSections.setupCapacityUnknown')}
    // The directory is the field right above; the line names only the Machine whose disk it is.
    reason={props.machine} diagnosticCode={capacity.reason} />;
  return <Item testID={`${props.testID}.capacity`} mode="info"
    title={t('projects.deployments.settingsSections.setupCapacityKnown')}
    detail={formatMachineBytes(capacity.freeBytes, 'storage')}
    // Which disk: the Machine, then the volume's own name or a mount other than the root one ("/" says nothing, R15-D9).
    subtitle={[...new Set([props.machine, capacity.volume?.label, capacity.volume?.mountPath, formatAsOfTime(capacity.observedAt)]
      .filter(name => name && name !== '/'))].join(' · ')} />;
}
