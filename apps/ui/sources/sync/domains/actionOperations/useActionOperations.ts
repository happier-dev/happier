import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useShallow } from 'zustand/react/shallow';

import { managedMachineReceiptKeys } from './managedMachineReceipts';
import { actionOperationSelectors, createActionOperationSelectors, readActionOperationSudoPrompt, selectTerminalActionOperationState, type ActionOperationProjection, type DeploymentTargetLinkOperationQuery, type RunsWithOwnNotice, type TerminalActionOperationQuery } from './actionOperationSelectors';
import { actionOperationStore, isActionOperationTerminal, type ActionOperationReadOwner } from './actionOperationStore';
import type { ActionOperationAddress, ActionOperationSessionAddress, ActionOperationProjectScriptQuery, ActionOperationProjectWorkspaceQuery, ActionOperationManagedMachineQuery, ActionOperationProjectServicesQuery } from './qualifiedActionOperation';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '../scope/serverAccountScope';
import { isExpectedHealthOperationCandidate, readDeploymentServiceInterruption } from '../artifacts/projectExpectedHealthNotice';
import type { ActionOperationProjectSourceQuery } from './qualifiedActionOperation';
import type { ActionOperationMachineSetupRunQuery, ActionOperationMachineSetupQuery } from './qualifiedActionOperation';

function useActionOperationSelector<T>(selector: () => T, enabled = true): T {
    return React.useSyncExternalStore(
        enabled ? actionOperationStore.subscribe : subscribeToNothing,
        selector,
        selector,
    );
}

const subscribeToNothing = () => () => {};

/** Only a mounted borrowed terminal subscribes, and it observes a stable scalar outcome. */
export function useTerminalActionOperationState(query: TerminalActionOperationQuery) {
    const read = () => selectTerminalActionOperationState(actionOperationStore.getSnapshot(), query);
    return React.useSyncExternalStore(query.terminalId ? actionOperationStore.subscribe : subscribeToNothing, read, read);
}

/** Imperative read for decision points that must not rely on a render snapshot. */
export function readAllActionOperations() {
    return actionOperationSelectors.selectAll(actionOperationStore.getSnapshot());
}

export function useAllActionOperations() {
    return useActionOperationSelector(readAllActionOperations);
}

export function useInboxActionOperations(runsWithOwnNotice: RunsWithOwnNotice) {
    return useActionOperationSelector(() => actionOperationSelectors.selectInbox(actionOperationStore.getSnapshot(), runsWithOwnNotice));
}

const NO_ATTEMPTS: ReturnType<typeof actionOperationSelectors.selectFailedAttempts> = Object.freeze([]);

/** Every failed attempt of a failed operation's work item, newest first (`selectFailedAttempts`). */
export function useFailedActionOperationAttempts(address: ActionOperationAddress | null) {
    return useActionOperationSelector(() => address
        ? actionOperationSelectors.selectFailedAttempts(actionOperationStore.getSnapshot(), address) : NO_ATTEMPTS);
}

export type AcceptedActionOperationRead = Readonly<{
    machineId: string;
    actionId: string;
    lifetime: ServerAccountScopeLifetime | null;
    /** Follow this admitted invocation before its first operation snapshot arrives. */
    requestId?: string;
}>;

/** A definitive owner absence can precede the first snapshot of an admitted operation. */
export function useActionOperationUnavailable(address: ActionOperationAddress | null, owner: ActionOperationReadOwner | undefined): boolean {
    return useActionOperationSelector(() => address !== null && owner !== undefined && actionOperationStore.isOperationUnavailable(address, owner));
}

export function useActionOperation(address: ActionOperationAddress | null, acceptedRead?: AcceptedActionOperationRead) {
    const serverId = address?.serverId ?? acceptedRead?.lifetime?.scope.serverId;
    const operationId = address?.operationId;
    const machineId = acceptedRead?.machineId;
    const actionId = acceptedRead?.actionId;
    const lifetime = acceptedRead?.lifetime;
    const requestId = acceptedRead?.requestId;
    const operation = useActionOperationSelector(() => {
        const state = actionOperationStore.getSnapshot();
        if (address) return actionOperationSelectors.selectById(state, address);
        if (!requestId || !serverId || !machineId || !actionId || !lifetime?.isCurrent()) return null;
        const snapshot = actionOperationSelectors.selectSnapshotByRequestId(state, requestId, serverId, lifetime.scope.accountId, actionId);
        if (snapshot?.scope.machineId !== machineId) return null;
        return actionOperationSelectors.selectById(state, { serverId, operationId: snapshot.operationId });
    }, address !== null || requestId !== undefined);
    const terminalComplete = operation?.snapshotComplete === true && isActionOperationTerminal(operation.snapshot.state);
    React.useEffect(() => {
        if (!serverId || !machineId || !actionId || !lifetime || terminalComplete || !lifetime.isCurrent()) return;
        const identity = requestId ? { requestIdentity: { actionId, requestId } } : operationId ? { operationId, actionId } : null;
        if (!identity) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const current = () => !controller.signal.aborted && lifetime.isCurrent();
        const unavailable = () => {
            if (current()) actionOperationStore.setMachineObservation({ serverId, machineId }, 'unavailable');
        };
        // A shared requester has no custodian Account push. The existing observer
        // joins its finite runner and retains demand through transport recovery.
        void (async () => {
            try {
                const { observeActionOperation } = await import('./observeActionOperationByRequestId');
                if (!current()) return;
                await observeActionOperation({ serverId, machineId, accountId: lifetime.scope.accountId,
                    ...identity, signal: controller.signal, onUnavailable: unavailable,
                    onUpdate: snapshot => {
                        if (current()) actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot] });
                    } });
            } catch { unavailable(); }
            finally { retirement.dispose(); }
        })();
        return () => { controller.abort(); retirement.dispose(); };
    }, [serverId, requestId ? undefined : operationId, requestId, machineId, actionId, lifetime, terminalComplete]);
    return operation;
}

export function useActionOperationByRequestId(
    requestId: string | null,
    serverId: string | null,
    accountId?: string | null,
    options?: Readonly<{ includeUnavailable?: boolean }>,
) {
    const normalizedRequestId = typeof requestId === 'string' ? requestId.trim() : '';
    const normalizedServerId = typeof serverId === 'string' ? serverId.trim() : '';
    const normalizedAccountId = typeof accountId === 'string' ? accountId.trim() : '';
    const subscribe = React.useCallback((listener: () => void) => {
        if (!normalizedRequestId) return () => {};
        if (normalizedServerId && normalizedAccountId) {
            return actionOperationStore.subscribeRequest(
                { serverId: normalizedServerId, accountId: normalizedAccountId, requestId: normalizedRequestId },
                listener,
            );
        }
        return actionOperationStore.subscribe(listener);
    }, [normalizedAccountId, normalizedRequestId, normalizedServerId]);
    const read = () => {
        if (!normalizedRequestId) return null;
        const operation = actionOperationSelectors.selectSnapshotByRequestId(
            actionOperationStore.getSnapshot(), normalizedRequestId, serverId, accountId,
        );
        if (options?.includeUnavailable === false && normalizedServerId && operation && actionOperationStore.isOperationUnavailable(
            { serverId: normalizedServerId, operationId: operation.operationId },
            { ...operation.scope, actionId: operation.actionId },
        )) return null;
        return operation;
    };
    return React.useSyncExternalStore(subscribe, read, read);
}

/** A finite invocation can settle through its exact owner record while the original reply is still pending. */
export function useIssuedMachineActionOperation(input: Readonly<{
    requestId: string | null;
    machineId: string | undefined;
    actionId: string;
    lifetime: ServerAccountScopeLifetime | null;
    onSettled: (result: ActionExecuteResult, requestId: string) => void;
}>) {
    const { actionId, lifetime, machineId, onSettled } = input;
    const requestId = machineId ? input.requestId : null;
    const operation = useActionOperation(null, machineId && requestId ? { machineId, actionId, lifetime, requestId } : undefined);
    const complete = operation?.snapshotComplete ? operation.snapshot : null;
    React.useEffect(() => {
        if (!requestId || !complete || !lifetime?.isCurrent()) return;
        const terminal = readActionOperationTerminalResultV1(complete);
        if (terminal) onSettled(terminal, requestId);
    }, [complete, lifetime, onSettled, requestId]);
    return operation;
}

export function useActiveActionOperations() {
    return useActionOperationSelector(() => actionOperationSelectors.selectActive(actionOperationStore.getSnapshot()));
}

/** The Inbox badge only subscribes to readable operations that can explain downtime. */
export function useExpectedHealthActionOperations(scope: ServerAccountScope | null) {
    const select = useShallow(() => scope
        ? actionOperationSelectors.selectActive(actionOperationStore.getSnapshot())
            .filter(operation => isExpectedHealthOperationCandidate(operation, scope))
        : []);
    return useActionOperationSelector(() => select(undefined));
}

export function useMachineRebootActionOperations(scope: Readonly<{ serverId: string; accountId: string }> | null) {
    const read = React.useMemo(() => {
        const selectors = createActionOperationSelectors();
        return () => selectors.selectMachineReboots(actionOperationStore.getSnapshot(), scope);
    }, [scope]);
    return useActionOperationSelector(read);
}

/** Read only the published interruption for this serving generation. Unrelated Activity cannot redraw Checks. */
export function useDeploymentServiceInterruptions(scope: ServerAccountScope | null, environmentId: string,
    targetLinkId: string | undefined, deploymentId: string | undefined) {
    const enabled = Boolean(scope && targetLinkId && deploymentId);
    const select = useShallow<void, NonNullable<ReturnType<typeof readDeploymentServiceInterruption>>[]>(() => scope && targetLinkId && deploymentId
        ? actionOperationSelectors.selectActive(actionOperationStore.getSnapshot()).flatMap(operation => {
            const interruption = readDeploymentServiceInterruption(operation, scope, environmentId, targetLinkId, deploymentId);
            return interruption ? [interruption] : [];
        }) : []);
    return React.useSyncExternalStore(enabled ? actionOperationStore.subscribe : subscribeToNothing, select, select);
}

export function useDeploymentTargetLinkOperations(query: DeploymentTargetLinkOperationQuery) {
    const { serverId, accountId, machineId, environmentId } = query;
    const read = React.useMemo(() => {
        const selectors = createActionOperationSelectors();
        const scope = { serverId, accountId, machineId, environmentId };
        return () => selectors.selectDeploymentTargetLinks(actionOperationStore.getSnapshot(), scope);
    }, [serverId, accountId, machineId, environmentId]);
    return useActionOperationSelector(read);
}

export function useSessionActionOperations(address: ActionOperationSessionAddress) {
    return useActionOperationSelector(() => (
        actionOperationSelectors.selectForSession(actionOperationStore.getSnapshot(), address)
    ));
}

export function useLatestUnseenSessionHandoffFailure(address: ActionOperationSessionAddress & { accountId: string }) {
    return useActionOperationSelector(() => actionOperationSelectors.selectLatestUnseenSessionHandoffFailure(actionOperationStore.getSnapshot(), address));
}

/** One creation record, observed over the same store channel as Session work. */
export function useSessionCreationActionOperation(address: ActionOperationSessionAddress, phase: 'all' | 'settled' = 'all') {
    return useActionOperationSelector(() => actionOperationSelectors.selectForSession(actionOperationStore.getSnapshot(), address)
        .find(operation => operation.snapshot.actionId === 'session.spawn_new'
            && operation.snapshot.domainRef?.kind === 'spawnAttempt'
            && operation.snapshot.domainRef.destinationSessionId === address.sessionId
            && (phase === 'all' || isActionOperationTerminal(operation.snapshot.state))) ?? null);
}

export function useProjectScriptActionOperation(query: ActionOperationProjectScriptQuery) {
    return useActionOperationSelector(() => actionOperationSelectors.selectForProjectScript(actionOperationStore.getSnapshot(), query));
}

export function useLatestProjectScriptActionOperation(query: ActionOperationProjectWorkspaceQuery | null) {
    const read = () => query ? actionOperationSelectors.selectLatestProjectScript(actionOperationStore.getSnapshot(), query) : null;
    return React.useSyncExternalStore(query ? actionOperationStore.subscribe : subscribeToNothing, read, read);
}

export function useProjectOpenActionOperation(query: ActionOperationProjectSourceQuery) {
    return useActionOperationSelector(() => actionOperationSelectors.selectForProjectOpen(actionOperationStore.getSnapshot(), query));
}

export function useProjectSetupActionOperation(query: ActionOperationProjectWorkspaceQuery | null) {
    return useActionOperationSelector(() => query ? actionOperationSelectors.selectForProjectSetup(actionOperationStore.getSnapshot(), query) : null);
}

export function useProjectHeldSetupReviewOperation(query: ActionOperationProjectWorkspaceQuery) {
    return useActionOperationSelector(() => actionOperationSelectors.selectHeldProjectSetupReview(actionOperationStore.getSnapshot(), query));
}

export function useProjectHeldSetupReviewOperations(accountId: string, workspaces: readonly WorkspaceAddressV1[]) {
    const select = useShallow(() =>
        actionOperationSelectors.selectHeldProjectSetupReviews(actionOperationStore.getSnapshot(), accountId, workspaces));
    return useActionOperationSelector(() => select(undefined));
}

export function useProjectServiceActionOperations(query: ActionOperationProjectServicesQuery) {
    return useActionOperationSelector(() => actionOperationSelectors.selectForProjectServices(actionOperationStore.getSnapshot(), query));
}

export function useManagedMachineActionOperation(query: ActionOperationManagedMachineQuery) {
    const subscribe = React.useCallback((listener: () => void) =>
        actionOperationStore.subscribeManagedMachineReceipts(managedMachineReceiptKeys(query), listener), [query]);
    const read = () => actionOperationSelectors.selectForManagedMachine(actionOperationStore.getSnapshot(), query);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useManagedMachineActionOperations(queries: ReadonlyMap<string, ActionOperationManagedMachineQuery>) {
    const source = React.useMemo(() => {
        const rowsByReceiptKey = new Map<string, string[]>();
        for (const [row, query] of queries) {
            for (const key of managedMachineReceiptKeys(query)) {
                const rows = rowsByReceiptKey.get(key);
                if (rows) rows.push(row);
                else rowsByReceiptKey.set(key, [row]);
            }
        }

        let current: ReadonlyMap<string, ActionOperationProjection> = new Map();
        const refresh = (rows: Iterable<string>) => {
            const state = actionOperationStore.getSnapshot();
            let next: Map<string, ActionOperationProjection> | undefined;
            for (const row of rows) {
                const operation = actionOperationSelectors.selectForManagedMachine(state, queries.get(row)!);
                if (operation === (current.get(row) ?? null)) continue;
                next ??= new Map(current);
                if (operation) next.set(row, operation);
                else next.delete(row);
            }
            if (!next) return false;
            current = next;
            return true;
        };
        refresh(queries.keys());

        return {
            read: () => current,
            subscribe(listener: () => void) {
                const unsubscribe = actionOperationStore.subscribeManagedMachineReceipts([...rowsByReceiptKey.keys()], keys => {
                    const rows = new Set(keys.flatMap(key => rowsByReceiptKey.get(key) ?? []));
                    if (refresh(rows)) listener();
                });
                // Catch receipts delivered between creating this read source and installing its listener.
                if (refresh(queries.keys())) listener();
                return unsubscribe;
            },
        };
    }, [queries]);
    return React.useSyncExternalStore(source.subscribe, source.read, source.read);
}

/** The retained root owns Setup lifecycle when its surface reopens. */
export function useMachineSetupActionOperation(query: ActionOperationMachineSetupQuery | null) {
    return useActionOperationSelector(() => query
        ? actionOperationSelectors.selectForMachineSetup(actionOperationStore.getSnapshot(), query) : null);
}

export function useMachineSetupRunActionOperation(query: ActionOperationMachineSetupRunQuery | null) {
    return useActionOperationSelector(() => query
        ? actionOperationSelectors.selectForMachineSetupRun(actionOperationStore.getSnapshot(), query) : null);
}

/** The change on this Machine that waits for its administrator password, or null. */
export function useMachinePasswordOperationId(serverId: string, machineId: string | null): string | null {
    return useActionOperationSelector(() => machineId === null ? null
        : actionOperationSelectors.selectActive(actionOperationStore.getSnapshot()).find(({ serverId: owner, snapshot }) => owner === serverId
            && snapshot.scope.machineId === machineId && readActionOperationSudoPrompt(snapshot) !== null)?.snapshot.operationId ?? null);
}

/** Which of these Runs hold a setup question for this person to answer, as one text that changes when the answer does. */
export function useRunIdsHeldForSetupAnswer(serverId: string | null | undefined, runIds: readonly string[]): string {
    return useActionOperationSelector(() => {
        const state = actionOperationStore.getSnapshot();
        return !serverId ? '' : runIds.filter(operationId => {
            const snapshot = actionOperationSelectors.selectById(state, { serverId, operationId })?.snapshot;
            return snapshot?.setupReview !== undefined && !isActionOperationTerminal(snapshot.state);
        }).join(' ');
    });
}

export function useActionOperationsHaveAttention(): boolean {
    return useActionOperationSelector(() => (
        actionOperationSelectors.selectHasAttention(actionOperationStore.getSnapshot())
    ));
}

export function useActionOperationActivitySummary() {
    return useActionOperationSelector(() => (
        actionOperationSelectors.selectActivitySummary(actionOperationStore.getSnapshot())
    ));
}

export function useInboxActionOperationSummary(runsWithOwnNotice: RunsWithOwnNotice) {
    return useActionOperationSelector(() => (
        actionOperationSelectors.selectInboxSummary(actionOperationStore.getSnapshot(), runsWithOwnNotice)
    ));
}

export function useActionOperationsHaveUnseenTerminal(): boolean {
    return useActionOperationSelector(() => (
        actionOperationSelectors.selectHasUnseenTerminal(actionOperationStore.getSnapshot())
    ));
}
