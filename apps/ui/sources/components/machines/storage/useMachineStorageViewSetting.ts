import * as React from 'react';

import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import {
    machineStorageViewKey, useStoredMachineStorageView, type MachineStorageViewSettingChange,
} from '@/sync/domains/machines/storage/machineStorageViewState';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Device-local Whole disk preferences; phones render List without replacing the desktop choice. */
export function useMachineStorageViewSetting(serverId: string, machineId: string, compact: boolean) {
    const key = machineStorageViewKey(serverId, machineId);
    const own = useStoredMachineStorageView(key);
    const { setSetting } = useSettingActionFeedback();
    const remember = React.useCallback((patch: MachineStorageViewSettingChange) => {
        fireAndForget(setSetting({ anchor: 'machines.storage.view', key }, patch));
    }, [key, setSetting]);
    return { shape: compact ? 'list' as const : own.shape, sort: own.sort, remember };
}
