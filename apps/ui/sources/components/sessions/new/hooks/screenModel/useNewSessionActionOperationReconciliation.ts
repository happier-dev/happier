import * as React from 'react';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import type { NewSessionRecoverySurface } from '@/components/inbox/actionOperations/actionOperationPresentationCoordinator';
import {
    readActionOperationDestinationServerId,
    readActionOperationDestinationSessionId,
    readActionOperationSessionSpawnNewInitialInput,
} from '@/components/inbox/actionOperations/actionOperationPresentation';
import { useNewSessionEmbeddedHost } from '@/components/sessions/new/navigation/newSessionHost';
import { createNewSessionActionOperationOrigin } from '@/components/sessions/new/navigation/newSessionActionOperationOrigin';
import {
    confirmNewSessionFirstTurn,
    hasManualNewSessionFirstTurnArrived,
    presentCreatedNewSession,
    projectSettledNewSessionFirstTurn,
} from '@/components/sessions/new/navigation/presentCreatedNewSession';
import {
    clearCapturedNewSessionDraftAfterLaunch,
    preserveRecoveredNewSessionFirstTurnDraft,
    readCapturedNewSessionFirstTurnText,
    releaseNewSessionDraftLaunchAttempt,
} from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { buildManualSessionCreationKey, readManualSessionSpawnOperation, readManualSessionSpawnOperationDetails } from '@/sync/domains/session/spawn/manualSessionSpawnOperation';
import { qualifyActionOperationSnapshot } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { settleSpawnAttemptCustodyFromActionOperation } from '@/sync/domains/session/spawn/spawnAttemptNonceStore';
import type { SessionSpawnNewInitialInputDispositionV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { NewSessionLaunchApprovalNoticeState } from '@/components/sessions/new/components/NewSessionLaunchApprovalNotice';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { persistCreatedSessionAuthoringOrigin } from '@/components/sessions/new/modules/newSessionAuthoringOrigin';
import { readSpawnAttemptCustodyState } from '@/sync/domains/session/spawn/spawnAttemptNonceStore';
import { sync } from '@/sync/sync';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { matchesManagedCreationRequest, readManagedHomeCreationProgress, usesManagedHomeCreationRow } from '@/components/settings/machines/managed/managedMachineCreation';
import { isManagedMachineCreationEnded } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { settleStartedWorkSuggestion } from '@/sync/ops/actions/workSuggestionStart';
import { findManualPreparedBotStart, findManualSessionCreation } from '@/sync/ops/actions/sessionSpawnNewAction';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { areSessionDraftCurrentnessCapturesEqual, captureSessionDraftCurrentness, readSessionDraftLaunchCapture } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

export { usePreparedBotStartReceipt } from '@/components/sessions/bots/draft/usePreparedBotStartReceipt';

type NewSessionReentryRouter = Readonly<{
    replace(path: unknown, options?: unknown): void;
}>;

export type NewSessionLaunchApproval = Readonly<{
    /** The launch waiting on an approval, or null. */
    pending: Readonly<{ artifactId: string; serverId: string }> | null;
    notice: NewSessionLaunchApprovalNoticeState | null;
    /** The launch's front door deferred to an approval; this owner waits on it and settles the launch. */
    request: (approval: ActionApprovalContinuation) => void;
}>;

/**
 * A durable Action operation rejoined without its mounted creation completion: consume the
 * submitted draft on success, then present the Session and retire launch custody.
 * The composer may present the Session while later edits remain in its draft.
 */
async function settleCreatedNewSessionLaunch(input: Readonly<{
    sessionId: string;
    destinationServerId: string;
    draftScope: ServerAccountScope;
    draftId: string;
    requestId: string;
    initialInput: SessionSpawnNewInitialInputDispositionV1 | null;
    capturedFirstTurnText: string | null;
    firstTurnArrived?: boolean;
    isStillActive: () => boolean;
    isAccountCurrent: () => boolean;
    operation?: QualifiedActionOperation;
    readSurface: () => NewSessionRecoverySurface | null;
    settlementRequestId: React.RefObject<string | null>;
}>): Promise<boolean> {
    const { sessionId, destinationServerId, draftScope, requestId, capturedFirstTurnText, settlementRequestId } = input;
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    const readSubmission = () => {
        const capture = readSessionDraftLaunchCapture({ scope: draftScope, address, userAttemptId: requestId });
        // A Start with pictures or a prepared prerequisite settles its own capture against the exact first input.
        const retained = capture?.homePictureStart;
        return retained && (retained.sourceIds.length > 0 || retained.taskStart || retained.privateStart)
            ? null : capture?.currentness;
    };
    if (!input.isStillActive() || !readSubmission()) return false;
    const draft = readNewSessionDraftFromRepository({ scope: draftScope, draftId: input.draftId });
    const sourceOriginAccount = draft?.authoringOrigin ? await captureLazyActionAccountContext(draftScope.serverId) : null;
    const isStillActive = () => input.isStillActive() && sourceOriginAccount?.accountLifetime.isCurrent() !== false;
    try {
        if (!isStillActive()) return false;
        const destinationAccountId = input.operation?.snapshot.scope.accountId ?? draftScope.accountId;
        const custodyState = readSpawnAttemptCustodyState({ serverId: destinationServerId, accountId: destinationAccountId });
        const matching = custodyState.status === 'valid' ? Object.values(custodyState.attempts).filter(
            attempt => attempt.userAttemptId === requestId && attempt.machineId === input.operation?.snapshot.scope.machineId,
        ) : [];
        const custody = matching.length === 1 ? matching[0] : null;
        if (draft?.authoringOrigin) {
            sourceOriginAccount?.assertCurrent();
            if (draft.authoringOrigin.accountId !== draftScope.accountId || sourceOriginAccount?.accountId !== draftScope.accountId) throw Object.assign(new Error('Authoring origin Account retired'), {
                code: 'authoring_origin_scope_changed', phase: 'authoring_origin',
            });
            await persistCreatedSessionAuthoringOrigin({ sessionId, serverId: destinationServerId,
                origin: draft.authoringOrigin,
                originPersistence: custody?.authoringOriginPersistence ?? 'unknown',
                shouldContinue: isStillActive, updateSessionMetadataWithRetry: sync.patchSessionMetadataWithRetry,
            });
        }
        if (!isStillActive()) return false;
        const initialInput = input.initialInput && await confirmNewSessionFirstTurn({ sessionId, text: capturedFirstTurnText,
            authorScope: { serverId: destinationServerId, accountId: destinationAccountId } }, input.initialInput);
        if (!isStillActive()) return false;
        const accepted = initialInput?.status === 'accepted' || initialInput?.status === 'alreadyAccepted';
        const firstTurnLocalId = initialInput && 'localId' in initialInput ? initialInput.localId : custody?.firstTurnLocalId;
        if (capturedFirstTurnText && !accepted) {
            await preserveRecoveredNewSessionFirstTurnDraft({
                sourceScope: draftScope, draftId: input.draftId,
                destinationScope: { serverId: destinationServerId, accountId: destinationAccountId },
                sessionId,
                text: capturedFirstTurnText,
            });
        }
        const submitted = readSubmission();
        if (!submitted || !isStillActive() || settlementRequestId.current === requestId) return false;
        const surface = input.readSurface();
        const unchanged = areSessionDraftCurrentnessCapturesEqual(submitted, captureSessionDraftCurrentness({ scope: draftScope, address }));
        const shouldPresent = surface?.isPresented();
        // The Home and guest can both report success while draft cleanup waits for storage.
        settlementRequestId.current = requestId;
        if (draft?.workSuggestion && (accepted || input.firstTurnArrived)) {
            void settleStartedWorkSuggestion(draft.workSuggestion, { serverId: destinationServerId, sessionId });
        }
        try {
            if (unchanged) surface?.disableDraftPersistence();
            // Clear the composer's copy before authoring autosave can put it back on a draft with newer text.
            surface?.retireManagedAcquisition(requestId);
            await clearCapturedNewSessionDraftAfterLaunch({
                scope: draftScope,
                draftId: input.draftId,
                launchUserAttemptId: requestId,
            });
        } catch (error) {
            if (settlementRequestId.current === requestId) settlementRequestId.current = null;
            throw error;
        }
        if (surface && shouldPresent && input.isAccountCurrent()) await presentCreatedNewSession({
            sessionId,
            serverId: destinationServerId,
            accountId: destinationAccountId,
            requestId: input.operation?.snapshot.requestId ?? requestId,
            router: surface,
            opensDestination: surface.isDocked,
            isStillActive: () => input.isAccountCurrent() && surface.isPresented(),
            ...(input.operation ? { operation: input.operation } : {}),
            prepareDestination: capturedFirstTurnText && firstTurnLocalId
                ? () => projectSettledNewSessionFirstTurn({
                    authorScope: { serverId: destinationServerId, accountId: destinationAccountId },
                    sessionId,
                    localId: firstTurnLocalId,
                    text: capturedFirstTurnText,
                }, initialInput)
                : undefined,
        }).catch(error => captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'present_recovered_launch' } }));
        if (!input.isAccountCurrent()) return true;
        await settleSpawnAttemptCustodyFromActionOperation({
            scope: {
                serverId: destinationServerId,
                accountId: destinationAccountId,
            },
            userAttemptId: requestId,
            createdSessionId: sessionId,
        });
        return true;
    } finally { sourceOriginAccount?.dispose(); }
}

type NewSessionRecoveryParams = Readonly<{
    draftId: string;
    requestId: string | null;
    /** The computer this draft's Send asked for; whoever makes it also starts the Session there. */
    managedMachineAcquisition?: ManagedMachineAcquisitionDraft | null;
    draftScope: ServerAccountScope | null;
    localCreationInFlight?: boolean;
    disableDraftPersistence?: () => void;
    retireManagedAcquisition?: (requestId: string) => void;
    resetLaunchRequestId?: (requestId: null) => void;
    onOperationFailure?: (operation: ActionOperationSnapshotV1) => void;
    router?: NewSessionReentryRouter;
    isPresented?: () => boolean;
    recoveryRole?: 'surface' | 'runtime';
}>;

export function useNewSessionLaunchRecovery(params: NewSessionRecoveryParams): boolean {
    const draft = params.draftScope ? readNewSessionDraftFromRepository({ scope: params.draftScope, draftId: params.draftId }) : null;
    const executionServerId = draft?.executionTarget?.kind === 'machine' ? draft.executionTarget.target.serverId
        : draft?.targetServerId ?? params.draftScope?.serverId;
    const crossHome = Boolean(executionServerId && params.draftScope
        && !areServerProfileIdentifiersEquivalent(executionServerId, params.draftScope.serverId));
    // A linked Start settles only after the Task Take and first message. The birth operation cannot settle it.
    const requestId = draft?.reviewHandover ? null : params.requestId;
    const acquisition = draft?.reviewHandover ? null : params.managedMachineAcquisition ?? null;
    const attemptId = requestId ?? acquisition?.requestId ?? null;
    const [targetAccount, setTargetAccount] = React.useState<LazyActionAccountContext | null>(null);
    React.useEffect(() => {
        if (!crossHome || !executionServerId || !attemptId || params.localCreationInFlight) { setTargetAccount(null); return; }
        const cancellation = new AbortController();
        let captured: LazyActionAccountContext | null = null;
        void captureLazyActionAccountContext(executionServerId, cancellation.signal).then(account => {
            captured = account;
            if (cancellation.signal.aborted) { account.dispose(); return; }
            account.assertCurrent();
            setTargetAccount(account);
        }).catch(error => {
            if (!cancellation.signal.aborted) captureExceptionIfEnabled(error, {
                tags: { area: 'new_session', action: 'reconcile_target_account' },
            });
        });
        return () => { cancellation.abort(); captured?.dispose(); };
    }, [crossHome, executionServerId, params.draftScope?.accountId, params.draftScope?.serverId, attemptId, params.localCreationInFlight]);
    const executionScope = crossHome ? targetAccount?.accountLifetime.isCurrent()
        && areServerProfileIdentifiersEquivalent(targetAccount.serverId, executionServerId ?? '')
        ? targetAccount.accountLifetime.scope : null : params.draftScope;
    const ownsRecovery = params.recoveryRole !== 'surface';
    const runtime = params.recoveryRole === 'runtime';
    const isDocked = useNewSessionEmbeddedHost()?.kind === 'docked';
    const surfaceState = React.useRef(params);
    surfaceState.current = params;
    const surfaceMounted = React.useRef(false);
    React.useLayoutEffect(() => {
        surfaceMounted.current = true;
        return () => { surfaceMounted.current = false; };
    }, []);
    const readSurface = React.useCallback((scope: ServerAccountScope, requestId: string): NewSessionRecoverySurface | null => {
        if (runtime) {
            const surface = actionOperationPresentationCoordinator.readNewSessionRecoverySurface({ ...scope, requestId });
            const draftScope = surfaceState.current.draftScope;
            return surface ?? (crossHome && draftScope
                ? actionOperationPresentationCoordinator.readNewSessionRecoverySurface({ ...draftScope, requestId })
                : null);
        }
        if (!surfaceMounted.current || !surfaceState.current.router) return null;
        return {
            isDocked,
            isLaunching: () => surfaceState.current.localCreationInFlight === true,
            isPresented: () => surfaceMounted.current
                && (!surfaceState.current.requestId || surfaceState.current.requestId === requestId)
                && (surfaceState.current.isPresented?.() ?? true),
            replace: (path, options) => surfaceState.current.router?.replace(path, options),
            disableDraftPersistence: () => surfaceState.current.disableDraftPersistence?.(),
            retireManagedAcquisition: id => surfaceState.current.retireManagedAcquisition?.(id),
        };
    }, [crossHome, isDocked, runtime]);
    const readOperation = () => executionScope && requestId
        ? readManualSessionSpawnOperation(executionScope, requestId)
        : null;
    const operation = React.useSyncExternalStore(actionOperationStore.subscribe, readOperation, readOperation);
    const handledTerminalOperationIdRef = React.useRef<string | null>(null);
    // A start this launcher ran itself already said why it failed, in its own place.
    const startedHereRequestIdRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (params.localCreationInFlight && params.requestId) startedHereRequestIdRef.current = params.requestId;
    }, [params.localCreationInFlight, params.requestId]);
    const readAcquired = () => {
        const acquired = executionScope && acquisition ? actionOperationSelectors.selectSnapshotByRequestId(actionOperationStore.getSnapshot(),
            acquisition.requestId, executionScope.serverId, executionScope.accountId, 'machines.managed.acquire') : null;
        return acquired?.state === 'succeeded'
            && acquired.domainRef?.kind === 'managedMachine' && acquired.domainRef.childSessionId ? acquired : null;
    };
    const acquired = React.useSyncExternalStore(actionOperationStore.subscribe, readAcquired, readAcquired);
    const acquiredId = acquired?.domainRef?.kind === 'managedMachine' ? acquired.domainRef.id : undefined;
    // A computer the Home makes itself has no operation: its row says when the Home is done. For both, the row says
    // whether the person gave the computer up, and then nothing opens its Session from here.
    const madeId = params.localCreationInFlight ? undefined : acquiredId ?? (acquisition && !acquisition.operation ? acquisition.managedId : undefined);
    const followsHome = !params.localCreationInFlight && !madeId && usesManagedHomeCreationRow(acquisition);
    const madeRows = useManagedMachineInventory(ownsRecovery && (followsHome || madeId) && executionScope ? [executionScope.serverId] : NO_SERVERS, madeId);
    const inventoryServerId = executionScope ? resolveServerProfileScopeIdForIdentifier(executionScope.serverId) || executionScope.serverId : '';
    const entry = madeRows.entries[inventoryServerId];
    const made = entry?.accountId === executionScope?.accountId
        ? entry?.machines.find(machine => followsHome ? matchesManagedCreationRequest(machine, acquisition) : machine.id === madeId) : undefined;
    const makerIsDone = acquired ? Boolean(made && !isManagedMachineCreationEnded(made)) : readManagedHomeCreationProgress(made)?.kind === 'ready';
    // A start on a computer that exists tells its outcome itself. Without that word, such as after a reload, the Home is asked.
    // A draft that still has a computer to make gave the one of this request up.
    const askedRequestId = acquisition ? makerIsDone ? acquisition.requestId : null
        : operation || draft?.managedMachineSelection ? null : requestId;
    const settlementRequestId = React.useRef<string | null>(null);
    const recoversTemplateFirstTurn = Boolean(draft?.botTemplate);

    React.useEffect(() => {
        const draftScope = params.draftScope;
        const requestId = askedRequestId;
        if (!ownsRecovery || params.localCreationInFlight || !requestId || !draftScope || !executionScope
            || settlementRequestId.current === requestId) return;
        const retired = new AbortController();
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const isAccountCurrent = () => accountCurrentness.isCurrent();
        const surface = () => readSurface(executionScope, requestId);
        const isStillActive = () => !retired.signal.aborted && isAccountCurrent()
            && (!crossHome || targetAccount?.accountLifetime.isCurrent() === true) && surface()?.isLaunching() !== true;
        let running = false;
        let wakeReceived = false;
        let sessionId = acquired?.domainRef?.kind === 'managedMachine' ? acquired.domainRef.childSessionId : undefined;
        let preparedFirstInput = false;
        const reconcile = async () => {
            if (!isStillActive() || settlementRequestId.current === requestId) return;
            if (running) { wakeReceived = true; return; }
            running = true;
            let account: LazyActionAccountContext | null = null;
            try {
                if (!sessionId || (recoversTemplateFirstTurn && !preparedFirstInput && !acquisition)) {
                    account = await captureLazyActionAccountContext(executionScope.serverId, retired.signal);
                    if (!isStillActive() || account.accountId !== executionScope.accountId) return;
                    if (recoversTemplateFirstTurn) {
                        const found = await findManualPreparedBotStart(account, requestId);
                        if (!found || found.archived || found.resendRequired) return;
                        sessionId = found.sessionId;
                        preparedFirstInput = found.admitted;
                    } else {
                        sessionId = await findManualSessionCreation(account, requestId) ?? undefined;
                    }
                    if (!isStillActive()) return;
                }
                if (!sessionId) return;
                // A created Session doesn't say whether it got the message, so its Home is asked.
                const text = readCapturedNewSessionFirstTurnText({ scope: draftScope, draftId: params.draftId, launchUserAttemptId: requestId });
                const arrived = await hasManualNewSessionFirstTurnArrived({ sessionId, authorScope: executionScope, requestId,
                    ...(preparedFirstInput ? { deliveredOnly: true } : {}) });
                if (!isStillActive()) return;
                // That computer may still be handing it over, so what it has not said stays on the draft.
                if ((!acquisition || runtime && !acquired) && !arrived) return;
                await settleCreatedNewSessionLaunch({ sessionId, destinationServerId: executionScope.serverId, draftScope,
                    draftId: params.draftId, requestId,
                    initialInput: null, firstTurnArrived: arrived, capturedFirstTurnText: arrived ? null : text,
                    isStillActive, isAccountCurrent, readSurface: surface, settlementRequestId,
                    ...(acquired ? { operation: qualifyActionOperationSnapshot(executionScope.serverId, acquired) } : {}),
                });
            } catch (error) {
                if (!retired.signal.aborted) captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'reconcile_managed_start' } });
            } finally {
                account?.dispose();
                running = false;
                if (wakeReceived) { wakeReceived = false; void reconcile(); }
            }
        };
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.changeKinds && !event.changeKinds.includes('session')) return;
            if (sessionId && event.entityIds && !event.entityIds.includes(sessionId)) return;
            void reconcile();
        }, { serverIds: [executionScope.serverId], reconnect: 'refresh' });
        void reconcile();
        return () => {
            unsubscribe();
            retired.abort();
        };
    }, [acquired, acquisition?.requestId, askedRequestId, params.draftId, params.draftScope,
        params.localCreationInFlight, executionScope, targetAccount, crossHome, ownsRecovery, readSurface, runtime, recoversTemplateFirstTurn]);

    React.useLayoutEffect(() => {
        const attempt = attemptId;
        if (runtime || !attempt || !params.draftScope || !executionScope) return;
        for (const requestId of [attempt, buildManualSessionCreationKey(attempt)]) {
            actionOperationPresentationCoordinator.register({
                serverId: executionScope.serverId,
                accountId: executionScope.accountId,
                requestId,
                onStart: 'current',
                origin: createNewSessionActionOperationOrigin(params.draftScope, params.draftId),
                ...(params.recoveryRole === 'surface' ? { readNewSessionRecoverySurface: () => readSurface(executionScope, attempt) } : {}),
            });
        }
    }, [params.draftId, params.draftScope, attemptId, params.recoveryRole, executionScope, readSurface, runtime]);

    React.useEffect(() => {
        if (
            runtime || params.localCreationInFlight
            || !params.requestId
            || !executionScope
            || !operation
            || operation.actionId !== 'session.spawn_new'
            || (operation.state !== 'failed' && operation.state !== 'cancelled')
            || handledTerminalOperationIdRef.current === operation.operationId
        ) {
            return;
        }
        handledTerminalOperationIdRef.current = operation.operationId;
        // The saved draft lets go of the ended attempt too, or its next Send would only repeat this refusal.
        if (params.draftScope) releaseNewSessionDraftLaunchAttempt({
            scope: params.draftScope, draftId: params.draftId, launchUserAttemptId: params.requestId });
        params.resetLaunchRequestId?.(null);
        if (operation.state === 'failed' && operation.error && startedHereRequestIdRef.current !== params.requestId) {
            params.onOperationFailure?.(operation);
        }
        void settleSpawnAttemptCustodyFromActionOperation({ scope: executionScope,
            userAttemptId: params.requestId, failedMachineId: operation.scope.machineId }).catch(error => {
            captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'settle_reconciled_launch' } });
        });
    }, [executionScope, operation, params.draftId, params.draftScope, params.localCreationInFlight, params.onOperationFailure, params.requestId, params.resetLaunchRequestId, runtime]);

    React.useEffect(() => {
        if (
            !ownsRecovery || params.localCreationInFlight
            || !params.requestId
            || !params.draftScope
            || !executionScope
            || !operation
            || operation.actionId !== 'session.spawn_new'
            || operation.state !== 'succeeded'
            // The controller's own answer names the same Session.
            || acquired
            || handledTerminalOperationIdRef.current === operation.operationId
        ) {
            return;
        }
        const requestId = params.requestId;
        const draftScope = params.draftScope;
        const capturedFirstTurnText = readCapturedNewSessionFirstTurnText({
            scope: draftScope,
            draftId: params.draftId,
            launchUserAttemptId: requestId,
        });
        handledTerminalOperationIdRef.current = operation.operationId;
        let cancelled = false;
        let completed = false;
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const isAccountCurrent = () => accountCurrentness.isCurrent();
        const surface = () => readSurface(executionScope, requestId);
        const isStillActive = () => !cancelled && isAccountCurrent()
            && (!crossHome || targetAccount?.accountLifetime.isCurrent() === true) && surface()?.isLaunching() !== true;

        void (async () => {
            try {
                if (!isStillActive()) return;
                const settled = await readManualSessionSpawnOperationDetails(executionScope, operation, isStillActive);
                if (!settled) return;
                const sessionId = readActionOperationDestinationSessionId(settled);
                if (!sessionId) return;
                const destinationServerId = readActionOperationDestinationServerId(settled, executionScope.serverId)
                    ?? executionScope.serverId;
                completed = await settleCreatedNewSessionLaunch({
                    sessionId,
                    destinationServerId,
                    draftScope,
                    draftId: params.draftId,
                    requestId,
                    initialInput: readActionOperationSessionSpawnNewInitialInput(settled),
                    capturedFirstTurnText,
                    isStillActive, isAccountCurrent, readSurface: surface,
                    operation: qualifyActionOperationSnapshot(executionScope.serverId, settled),
                    settlementRequestId,
                });
            } catch (error) {
                handledTerminalOperationIdRef.current = null;
                captureExceptionIfEnabled(error, {
                    tags: {
                        area: 'new_session',
                        action: 'reconcile_action_operation_success',
                    },
                    extra: {
                        operationId: operation.operationId,
                        sessionId: readActionOperationDestinationSessionId(operation),
                    },
                });
            }
        })();

        return () => {
            cancelled = true;
            if (!completed && handledTerminalOperationIdRef.current === operation.operationId) {
                handledTerminalOperationIdRef.current = null;
            }
        };
    }, [
        operation,
        acquired,
        params.draftId,
        params.draftScope,
        params.localCreationInFlight,
        executionScope,
        targetAccount,
        crossHome,
        ownsRecovery,
        readSurface,
    ]);

    return operation?.actionId === 'session.spawn_new' && (operation.state === 'accepted' || operation.state === 'running');
}

export function useNewSessionActionOperationReconciliation(params: NewSessionRecoveryParams): Readonly<{
    isCreatingFromOperation: boolean;
    launchApproval: NewSessionLaunchApproval;
}> {
    const isCreating = useNewSessionLaunchRecovery(params);
    // Retain the originating creation owner's continuation. Its result resumes that same
    // attachment/first-turn completion; this projection only observes the approval and shows it.
    const { pendingApproval, approvalSummary, openApproval, requestApproval } = useActionApprovalContinuation({
        scopeKey: `new-session-launch:${params.draftScope?.serverId ?? ''}:${params.draftScope?.accountId ?? ''}:${params.draftId}`,
        serverId: params.draftScope?.serverId ?? '',
        onExecuted: noop,
    });
    const notice = React.useMemo<NewSessionLaunchApprovalNoticeState | null>(() => (
        pendingApproval ? { summary: approvalSummary, onOpen: openApproval } : null
    ), [approvalSummary, openApproval, pendingApproval]);
    const launchApproval = React.useMemo<NewSessionLaunchApproval>(() => ({
        pending: pendingApproval,
        notice,
        request: requestApproval,
    }), [notice, pendingApproval, requestApproval]);

    return {
        isCreatingFromOperation: isCreating || pendingApproval !== null,
        launchApproval,
    };
}

const NO_SERVERS: readonly string[] = [];

function noop(): void {}
