import * as React from 'react';

import { useAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/useMachineInventorySnapshots';
import {
    classifyUnavailablePluginRelease,
    useActivePluginAccountAvailabilityReader,
} from '@/sync/domains/plugins/availability/projection';
import type { PluginMachineMaterializationAdmission } from '@/sync/domains/plugins/availability/reader';

import { buildPluginMachineMatrix, type PluginMachineMatrixV1 } from './pluginMachineMatrix';

const UNLOADED: PluginMachineMaterializationAdmission = Object.freeze({
    kind: 'unavailable',
    code: 'account_availability_not_loaded',
});

/**
 * Reads the Account-wide plugin/machine matrix from the owners that already
 * hold its facts: the Account Availability projection and the all-profile
 * machine inventory. It adds no fetch, refresh, or cache of its own.
 */
export function usePluginMachineMatrix(params: Readonly<{
    enabled?: boolean;
    pluginId?: string;
    /** Plugins that ship inside Happier (see `buildPluginMachineMatrix`). */
    includedWithHappierPluginIds?: ReadonlySet<string>;
}> = {}): PluginMachineMatrixV1 {
    const { enabled = true, pluginId, includedWithHappierPluginIds } = params;
    const reader = useActivePluginAccountAvailabilityReader(pluginId, { enabled, exact: pluginId !== undefined });
    const machineSnapshots = useAllProfileMachineInventorySnapshots(enabled);
    const classifyRelease = reader?.classifyRelease ?? classifyUnavailablePluginRelease;
    const admission = React.useMemo(
        () => reader?.readMaterializations() ?? UNLOADED,
        [reader],
    );
    return React.useMemo(() => buildPluginMachineMatrix({
        admission,
        machineSnapshots,
        classifyRelease,
        ...(pluginId === undefined ? {} : { pluginId }),
        ...(includedWithHappierPluginIds === undefined ? {} : { includedWithHappierPluginIds }),
    }), [admission, classifyRelease, includedWithHappierPluginIds, machineSnapshots, pluginId]);
}
