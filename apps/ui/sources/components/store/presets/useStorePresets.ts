import { isOpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import * as React from 'react';
import { describeManagedPresetUnopened } from '@/components/settings/machines/managed/managedNativeFailurePresentation';
import { t } from '@/text';
import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';

/** A held collection projection; native pagination, Account scope and push recovery stay with P20. */
export function useStorePresets(serverIds: readonly string[], options?: Readonly<{ paged?: boolean }>) {
    const collection = useMachinePresets(serverIds, undefined, options);
    const rows = React.useMemo(() => Object.entries(collection.presetsByServerId).flatMap(([serverId, presets]) =>
        presets.filter(preset => preset.archivedAt == null).map(preset => {
            const opened = isOpenedManagedMachinePresetV1(preset);
            const openedPreset = opened ? preset : null;
            const unopened = opened ? null : describeManagedPresetUnopened(preset.reason);
            return {
                serverId,
                preset,
                openedPreset,
                title: openedPreset?.name ?? unopened?.title ?? t('common.unavailable'),
                unavailableReason: openedPreset ? null : (unopened?.reason ?? t('machinePresets.loadFailed')),
                counts: {
                    apps: preset.setup?.items?.filter(item => item.kind === 'app').length ?? 0,
                    software: preset.setup?.items?.filter(item => item.kind === 'softwareRecipe').length ?? 0,
                    setupRecipes: preset.setup?.items?.filter(item => item.kind === 'setupRecipe').length ?? 0,
                    scripts: preset.setup?.scripts?.length ?? 0,
                },
            };
        })), [collection.presetsByServerId]);
    return { ...collection, rows };
}
