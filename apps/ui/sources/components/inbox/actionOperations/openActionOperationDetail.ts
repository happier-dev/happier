import * as React from 'react';
import { router } from 'expo-router';

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { acknowledgeActionOperationPresented } from '@/sync/domains/actionOperations/acknowledgeActionOperationPresented';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { refreshActionOperationSnapshot } from '@/sync/domains/actionOperations/consumeActionOperationSnapshotPush';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { ActionOperationAddress, QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';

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

function ActionOperationDetail(props: React.ComponentProps<typeof DetailContent>) {
    return React.createElement(React.Suspense, { fallback: React.createElement(PaneLoadingFallback) },
        React.createElement(DetailContent, props));
}

/** Canonical imperative entrypoint for launcher receipt binding and Inbox row reopen. */
export function openActionOperationDetail(target: ActionOperationAddress | Pick<QualifiedActionOperation, 'serverId' | 'snapshot'>): void {
    const hasOwnerSnapshot = 'snapshot' in target;
    const address = hasOwnerSnapshot ? { serverId: target.serverId, operationId: target.snapshot.operationId } : target;
    if (!address.serverId?.trim()) return;
    actionOperationPresentationCoordinator.markDetailPresented(address);
    if (hasOwnerSnapshot) {
        actionOperationStore.mergeSnapshots({ serverId: address.serverId, snapshots: [target.snapshot], snapshotComplete: true });
    }
    Modal.show({
        component: ActionOperationDetail,
        props: address,
        closeOnBackdrop: true,
        accessibilityLabel: t('inbox.actionOperations.detailAccessibilityLabel'),
    });
    actionOperationStore.markTerminalSeen(address);
    if (hasOwnerSnapshot) return;
    const operation = actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), address);
    if (operation) {
        // Activity keeps a result-free summary; Details reads the retained owner result.
        void refreshActionOperationSnapshot({
            operation,
            readSnapshot: async operationId => {
                const { getActionOperation } = await import('@/sync/ops/actionOperations');
                return getActionOperation({
                    serverId: operation.serverId,
                    accountId: operation.snapshot.scope.accountId,
                    machineId: operation.snapshot.scope.machineId,
                    operationId,
                });
            },
        });
    }
}
