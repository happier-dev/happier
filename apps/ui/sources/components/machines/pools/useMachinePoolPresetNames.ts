import * as React from 'react';
import { isMachinePoolPresetMemberV1, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { isOpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

/** Names of the presets these Pools start machines from. A Home whose Pools hold none is not read. */
export function useMachinePoolPresetNames(
    homes: ReadonlyArray<Readonly<{ serverId: string; pools: readonly MachinePoolViewV1[] }>>,
): ReadonlyMap<string, string> {
    const serverIds = homes.flatMap(({ serverId, pools }) =>
        pools.some((view) => view.pool.members.some(isMachinePoolPresetMemberV1)) ? [serverId] : []);
    const { presetsByServerId } = useMachinePresets(serverIds);
    return React.useMemo(() => new Map(Object.values(presetsByServerId).flatMap((presets) => (presets ?? [])
        .flatMap((preset) => isOpenedManagedMachinePresetV1(preset) ? [[preset.id, preset.name] as const] : []))), [presetsByServerId]);
}
