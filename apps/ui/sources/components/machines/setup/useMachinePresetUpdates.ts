import * as React from 'react';

import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { readMachinePresetRevisionsSnapshot, retainMachinePresets, subscribeMachinePresets } from '@/sync/engine/machines/machinePresetsResource';
import { useMachineFieldPage } from '@/sync/store/useMachineFieldPage';

export type MachineSetupPresetUpdateV1 =
  | Readonly<{ kind: 'changed'; presetId: string; presetRevision: number; setupRevision: number }>
  | Readonly<{ kind: 'unavailable'; presetId: string; reason: 'preset_not_found' | 'preset_archived' }>;

type ChangedPreset = Extract<MachineSetupPresetUpdateV1, { kind: 'changed' }>;
export type MachinePresetUpdateFacts = Readonly<{
  updates: readonly ChangedPreset[];
  partial: boolean;
}>;

const EMPTY_NOTICES: readonly MachineSetupPresetUpdateV1[] = [];
const UNKNOWN: MachinePresetUpdateFacts = { updates: [], partial: true };

/** One Home revision read for the attached presets of the requested Machines. */
export function useMachinePresetUpdatePage(input: Readonly<{
  serverId: string;
  machineIds: readonly string[];
  active: boolean;
  accountBinding?: ServerCredentialAccountScopeBinding | null;
}>) {
  const { serverId, machineIds, active } = input;
  const observations = useMachineFieldPage(machineIds, 'daemonState', 'setup', { serverId, enabled: active });
  const { binding: ownBinding } = useServerCredentialAccountScopeBinding(input.accountBinding === undefined ? serverId : null);
  const binding = input.accountBinding === undefined ? ownBinding : input.accountBinding;
  const homeId = getServerProfileById(serverId)?.serverIdentityId ?? null;
  const presetKey = JSON.stringify([...new Set(observations.flatMap(observation =>
    (observation?.attachedPresets ?? []).flatMap(source => source.kind === 'accountPreset' ? [source.presetId] : []),
  ))].sort());
  const presetIds = React.useMemo(() => JSON.parse(presetKey) as string[], [presetKey]);
  const filter = React.useMemo(() => ({ presetIds }), [presetIds]);
  const hasAttachedPresets = presetIds.length > 0;
  React.useEffect(() => active && homeId && binding && hasAttachedPresets
    ? retainMachinePresets(binding, homeId, undefined, { ...filter, projection: 'revisions' }) : undefined,
  [active, homeId, binding, hasAttachedPresets, filter]);
  const subscribeRevisions = React.useCallback((listener: () => void) =>
    active && hasAttachedPresets ? subscribeMachinePresets([serverId], listener) : () => {},
  [active, hasAttachedPresets, serverId]);
  const readRevisions = React.useCallback(() => readMachinePresetRevisionsSnapshot(serverId, homeId ?? '', binding?.accountId, filter),
    [serverId, homeId, binding?.accountId, filter]);
  const revisions = React.useSyncExternalStore(subscribeRevisions, readRevisions, readRevisions);
  return React.useMemo(() => machineIds.map((_, index) => {
    const observation = observations[index];
    const sources = observation?.attachedPresets ?? [];
    const notices: MachineSetupPresetUpdateV1[] = [];
    const updates: ChangedPreset[] = [];
    let partial = !observation;
    for (const source of active ? sources : []) {
      if (source.kind !== 'accountPreset') continue;
      if (revisions.value === null) { partial = true; continue; }
      const header = revisions.value[source.presetId];
      if (!header || header.archivedAt !== undefined) notices.push({ kind: 'unavailable', presetId: source.presetId,
        reason: header ? 'preset_archived' : 'preset_not_found' });
      else if (source.setupRevision === undefined) partial = true;
      else if (header.setupRevision > source.setupRevision) {
        const update: ChangedPreset = { kind: 'changed', presetId: source.presetId,
          presetRevision: header.revision, setupRevision: header.setupRevision };
        notices.push(update);
        updates.push(update);
      }
    }
    return { notices, facts: observation ? { updates, partial } : UNKNOWN };
  }), [active, machineIds, observations, revisions.value]);
}

/** The Setup tab and Team setup also show attachments whose preset was removed or archived. */
export function useMachinePresetUpdates(input: Readonly<{ serverId: string; machineId: string; active: boolean }>):
  readonly MachineSetupPresetUpdateV1[] {
  const machineIds = React.useMemo(() => [input.machineId], [input.machineId]);
  const page = useMachinePresetUpdatePage({ ...input, machineIds });
  const previous = React.useRef(EMPTY_NOTICES);
  return previous.current = retainKeyedRows(previous.current, page[0]?.notices ?? EMPTY_NOTICES, notice => notice.presetId);
}
