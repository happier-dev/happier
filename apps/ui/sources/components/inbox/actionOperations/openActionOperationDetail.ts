import * as React from 'react';
import { router } from 'expo-router';

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { acknowledgeActionOperationPresented } from '@/sync/domains/actionOperations/acknowledgeActionOperationPresented';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { refreshActionOperationSnapshot } from '@/sync/domains/actionOperations/consumeActionOperationSnapshotPush';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { ActionOperationAddress, ActionOperationControllerAddress, QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';

import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import { createActionOperationPresentationCoordinator } from './actionOperationPresentationCoordinator';
import { readActionOperationDestinationServerId } from './actionOperationPresentation';

export const actionOperationPresentationCoordinator = createActionOperationPresentationCoordinator({
    openDetail: openActionOperationDetail,
    openDestination: (sessionId, operation) => {
        router.push(buildScopedSessionRouteHref({
            sessionId,
            serverId: readActionOperationDestinationServerId(operation.snapshot, operation.serverId),
        }) as never);
    },
    markPresented: (operation) => {
        acknowledgeActionOperationPresented(operation.snapshot, operation.serverId);
    },
});

const DetailContent = retryableLazy(async () => ({
    default: (await import('./ActionOperationDetailModal')).ActionOperationDetailModal,
}));

type DetailProps = React.ComponentProps<typeof DetailContent> & { load?: Promise<void> };

function LoadedActionOperationDetail({ load, ...props }: DetailProps) {
    if (load) React.use(load);
    return React.createElement(DetailContent, props);
}

function ActionOperationDetail(props: DetailProps) {
    return React.createElement(React.Suspense, { fallback: React.createElement(PaneLoadingFallback) },
        React.createElement(LoadedActionOperationDetail, props));
}

/** Canonical imperative entrypoint for launcher receipt binding and Inbox row reopen. */
export function openActionOperationDetail(target: ActionOperationAddress | ActionOperationControllerAddress | Pick<QualifiedActionOperation, 'serverId' | 'snapshot'>): void {
    const hasOwnerSnapshot = 'snapshot' in target;
    const address = { serverId: target.serverId, operationId: hasOwnerSnapshot ? target.snapshot.operationId : target.operationId };
    if (!address.serverId?.trim()) return;
    actionOperationPresentationCoordinator.markDetailPresented(address);
    if (hasOwnerSnapshot) {
        actionOperationStore.mergeSnapshots({ serverId: address.serverId, snapshots: [target.snapshot], snapshotComplete: true });
    }
    const retained = actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), address);
    const source = 'machineId' in target ? target : retained;
    // Activity keeps a result-free summary. A Deployment can link to the same owner before Activity has a row.
    const load = !hasOwnerSnapshot && source ? refreshActionOperationSnapshot({
        operation: source,
        readSnapshot: async operationId => {
            const { getActionOperation } = await import('@/sync/ops/actionOperations');
            const { accountId, machineId } = 'snapshot' in source ? source.snapshot.scope : source;
            return getActionOperation({ serverId: source.serverId, accountId, machineId, operationId });
        },
    }) : undefined;
    Modal.show({
        component: ActionOperationDetail,
        props: load && !retained ? { ...address, load } : address,
        closeOnBackdrop: true,
        accessibilityLabel: t('inbox.actionOperations.detailAccessibilityLabel'),
    });
    actionOperationStore.markTerminalSeen(address);
}
