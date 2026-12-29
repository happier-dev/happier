import * as React from 'react';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { acknowledgeActionOperationPresented } from '@/sync/domains/actionOperations/acknowledgeActionOperationPresented';
import { observeActionOperation } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationAddressKey } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import {
    findLatestBrowserOpenOperation,
    needsBrowserOpenResult,
    projectBrowserOpenOperation,
    projectBrowserOpenFirstUse,
    readBrowserOpenTargetUrl,
    type BrowserOpenFirstUse,
    type BrowserOpenFirstUseScope,
    type BrowserOpenOperationState,
} from '@/sync/domains/browser/firstUse/browserFirstUse';
import { useArtifacts } from '@/sync/domains/state/storage';

const noopSubscribe = () => () => {};

/** Home, Account and Machine an open operation is read in; its Session and id narrow it further. */
type BrowserOpenAddress = Readonly<{ serverId: string; accountId: string; machineId: string }>;

/**
 * The exact settled open, fetched when the store only holds its list entry. Lists omit a settled
 * operation's result by design, so after a reload the typed outcome (sandbox unavailable) comes
 * from `get` on the bound operation, never from a guess.
 */
function useCompleteBrowserOpen(snapshot: ActionOperationSnapshotV1 | null, address: BrowserOpenAddress | null): void {
    const operationId = address && needsBrowserOpenResult(snapshot) ? snapshot?.operationId ?? null : null;
    const serverId = address?.serverId;
    const accountId = address?.accountId;
    const machineId = address?.machineId;
    React.useEffect(() => {
        if (!operationId || !serverId || !accountId || !machineId) return;
        const controller = new AbortController();
        void observeActionOperation({ machineId, serverId, accountId, operationId,
            actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, signal: controller.signal });
        return () => controller.abort();
    }, [operationId, serverId, accountId, machineId]);
}

type FirstUseFailureKind = Extract<BrowserOpenFirstUse['kind'], 'installFailed' | 'sandboxUnavailable' | 'rootUnsupported'>;
type AcknowledgeBrowserFirstUseFailure = (kind: FirstUseFailureKind) => void;

export const BrowserFirstUseFailurePresentationContext = React.createContext<AcknowledgeBrowserFirstUseFailure | null>(null);

/** The Session's first-use state of the agent's browser, from the incumbent Action operation owner. */
export function useBrowserOpenFirstUse(scope: BrowserOpenFirstUseScope | null): (BrowserOpenFirstUse & Readonly<{
    acknowledgeFailure?: AcknowledgeBrowserFirstUseFailure;
}>) | null {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const machineId = scope?.machineId;
    const sessionId = scope?.sessionId;
    const bound = serverId && accountId && machineId && sessionId ? { serverId, accountId, machineId, sessionId } : null;
    const readLatest = React.useCallback(
        () => (bound ? findLatestBrowserOpenOperation(actionOperationStore.getSnapshot(), bound) : null),
        [serverId, accountId, machineId, sessionId],
    );
    const latest = React.useSyncExternalStore(bound ? actionOperationStore.subscribe : noopSubscribe, readLatest, readLatest);
    useCompleteBrowserOpen(latest, bound);
    // The page the agent asked for is named by the open's approval receipt, which links to this operation.
    // With no open in flight there is nothing to name, so Artifact writes are not this surface's input.
    const operationId = latest?.operationId ?? null;
    const artifacts = useArtifacts(operationId ? undefined : 'none');
    const targetUrl = React.useMemo(
        () => (operationId ? readBrowserOpenTargetUrl(artifacts, operationId) : null),
        [artifacts, operationId],
    );
    const firstUse = React.useMemo(() => projectBrowserOpenFirstUse(latest), [latest]);
    return React.useMemo(() => {
        if (!firstUse) return null;
        const failure = firstUse.kind === 'installFailed' || firstUse.kind === 'sandboxUnavailable' || firstUse.kind === 'rootUnsupported' ? firstUse.kind : null;
        const acknowledgeFailure: AcknowledgeBrowserFirstUseFailure | undefined = failure && latest && serverId
            ? kind => { if (kind === failure) acknowledgeActionOperationPresented(latest, serverId); }
            : undefined;
        return targetUrl || acknowledgeFailure ? {
            ...firstUse,
            ...(targetUrl ? { targetUrl } : {}),
            ...(acknowledgeFailure ? { acknowledgeFailure } : {}),
        } : firstUse;
    }, [firstUse, latest, serverId, targetUrl]);
}

/**
 * The live state of one open operation bound to its original Home, Account and Machine, for an
 * approval that carries the open's provisioning acceptance.
 */
export function useBoundBrowserOpenOperation(binding: (BrowserOpenAddress & Readonly<{ operationId: string }>) | null): BrowserOpenOperationState | null {
    const serverId = binding?.serverId;
    const accountId = binding?.accountId;
    const machineId = binding?.machineId;
    const operationId = binding?.operationId;
    const read = React.useCallback((): ActionOperationSnapshotV1 | null => {
        if (!serverId || !accountId || !machineId || !operationId) return null;
        const snapshot = actionOperationStore.getSnapshot().operationsByKey
            .get(actionOperationAddressKey({ serverId, operationId }))?.snapshot;
        return snapshot && snapshot.actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1 && snapshot.scope.accountId === accountId
            && snapshot.scope.machineId === machineId ? snapshot : null;
    }, [serverId, accountId, machineId, operationId]);
    const snapshot = React.useSyncExternalStore(binding ? actionOperationStore.subscribe : noopSubscribe, read, read);
    useCompleteBrowserOpen(snapshot, binding);
    return React.useMemo(() => snapshot ? projectBrowserOpenOperation(snapshot) : null, [snapshot]);
}
