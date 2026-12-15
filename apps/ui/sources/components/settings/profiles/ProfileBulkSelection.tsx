import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { useListMultiSelectionController, useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { Modal } from '@/modal';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import type { ProfilesCollection } from './useProfilesCollection';

export function useProfileBulkSelection() {
    const scope = useAccountSettingsScope();
    return useListMultiSelectionController({ scopeKey: JSON.stringify(['profiles', scope?.serverId, scope?.accountId]), rows: 'collection' });
}

/** The toggle as a plain element, for a page header: a phone folds it into its "⋯" and never mounts it. */
export function profileSelectionToggle(store: ListMultiSelectionStore, selection: ReturnType<ListMultiSelectionStore['getSnapshot']>): React.ReactElement | null {
    if (selection.eligibleKeys.size === 0) return null;
    const label = selection.isSelectionMode ? t('common.done') : t('sessionsList.selectionSelect');
    return <IconButton testID="settings.profiles.selection.toggle" variant="plain"
        iconName={selection.isSelectionMode ? 'x' : 'check-square'} accessibilityLabel={label} tooltip={label}
        onPress={() => { if (selection.isSelectionMode) store.exit(); else store.enter(); }} />;
}

/** The rail's toggle, which follows the selection without re-rendering the rail. */
export function ProfileSelectionToggle({ store }: Readonly<{ store: ListMultiSelectionStore }>) {
    return profileSelectionToggle(store, useListMultiSelectionStoreSnapshot(store));
}

/** The collection's ordinary delete owner retains approvals, mutation semantics and per-profile failure causes. */
export function ProfileBulkSelection({ store, collection }: Readonly<{
    store: ListMultiSelectionStore; collection: ProfilesCollection;
}>) {
    const selection = useListMultiSelectionStoreSnapshot(store);
    useListSelectionBarPresence(store);
    const [running, setRunning] = React.useState(false);
    const remove = async () => {
        const admitted = store.getSnapshot();
        const profiles = collection.profiles.filter(profile => admitted.selectedKeys.has(profile.id));
        if (running || profiles.length === 0) return;
        setRunning(true);
        try {
            if (!await Modal.confirm(t('profiles.deleteSelectedTitle', { count: profiles.length }),
                t('profiles.deleteSelectedConfirm', { count: profiles.length }), { confirmText: t('common.delete'), destructive: true })) return;
            for (const profile of profiles) {
                if (await collection.requestDelete(profile, { confirmed: true }) && store.getSnapshot().scopeKey === admitted.scopeKey) {
                    store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => key !== profile.id));
                }
            }
        } finally { setRunning(false); }
    };
    return <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.profiles} testID="settings.profiles.selection" visible={selection.count > 0}
        label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
        actions={[{ id: 'delete', label: t('common.delete'), testID: 'settings.profiles.selection.delete', emphasis: 'destructive',
            renderIcon: (color: string, size: number) => <Icon name="trash" size={size} color={color} />,
            disabled: running, busy: running, onPress: remove }]}
        dismiss={{ label: t('common.cancel'), disabled: running, onPress: () => store.exit() }} />;
}
