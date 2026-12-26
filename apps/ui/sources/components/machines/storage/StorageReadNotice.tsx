import * as React from 'react';
import type { StorageReadIssueV1 } from '@happier-dev/protocol/storage/storageV1';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { MachineStorageItemsHookResult } from '@/sync/domains/machines/storage/useMachineStorageItems';
import { t } from '@/text';
import { StoragePolicyNotice } from './StoragePolicyNotice';
import { describeStorageFailure } from './storageViewModel';
import { storageCategoryTitle } from './storageReasonPresentation';

/**
 * A successful partial read keeps its data and explains the owner's incomplete categories. Its one
 * action is the owner's remedy (admin access lives in the Security tab); trying again only follows it.
 */
export function StorageReadNotice(props: Readonly<{
    issues: readonly StorageReadIssueV1[] | undefined;
    onRetry: () => void;
    /** Opens the Security tab's admin access; absent for someone who cannot change it. */
    onOpenRemedy?: () => void;
}>) {
    if (!props.issues?.length) return null;
    const categories = [...new Set(props.issues.map(issue => issue.categoryId))].map(storageCategoryTitle).join(', ');
    return (
        <ItemGroup header="none">
            <SurfaceStateCard testID="machine-storage-incomplete" kind="warning" size="line"
                title={t('machineStorage.states.incomplete', { categories })}
                reason={`${t('machineStorage.states.permissionDeniedReason')} ${t('machineStorage.states.incompletePermissionRemedy')}`}
                {...(props.onOpenRemedy && props.issues.some(issue => issue.remedy === 'grant_admin_access_or_run_as_machine_owner') ? {
                    action: { label: t('machineStorage.states.openAdminAccess'), onPress: props.onOpenRemedy, testID: 'machine-storage-incomplete-remedy' },
                    secondaryAction: { label: t('machineStorage.tryAgain'), onPress: props.onRetry, testID: 'machine-storage-incomplete-retry' },
                } : {
                    action: { label: t('machineStorage.tryAgain'), onPress: props.onRetry, testID: 'machine-storage-incomplete-retry' },
                })} />
        </ItemGroup>
    );
}

/** The list has no page yet. A retained page stays visible during a refresh. */
export function renderStorageListState(list: MachineStorageItemsHookResult, machine: string, testID: string) {
    if (list.offline) {
        return (
            <ItemGroup>
                <SurfaceStateCard testID={`${testID}-offline`} kind="unavailable" size="line"
                    title={t('machineStorage.states.offlineTitle', { machine })}
                    reason={t('machineStorage.states.offlineReason')} />
            </ItemGroup>
        );
    }
    if (list.status === 'policy_unavailable') return <StoragePolicyNotice onRetry={list.retry} />;
    const failed = list.status === 'error';
    const unavailable = list.status === 'not_reported';
    return (
        <ItemGroup>
            <SurfaceStateCard testID={`${testID}-state`} size="line"
                kind={failed ? 'error' : unavailable ? 'unavailable' : 'loading'}
                title={failed ? t('machineStorage.page.error') : unavailable
                    ? t('machineStorage.states.notReported', { machine }) : t('machineStorage.page.loading')}
                {...describeStorageFailure(list.failure)}
                action={failed ? { label: t('machineStorage.tryAgain'), onPress: list.retry, testID: `${testID}-retry` } : undefined} />
        </ItemGroup>
    );
}
