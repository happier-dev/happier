import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    ActionOperationAcceptedResultSchema,
    createActionExecuteFailureError,
    isActionOutcomeUnknownErrorCodeV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import {
    readActionOperationTerminalResultV1,
    type ActionOperationSnapshotV1,
} from '@happier-dev/protocol/actions/operations/v1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import {
    OFFICE_EDITOR_OPEN,
    OFFICE_EDITOR_AWAITING_READ_PHASE,
    OFFICE_EDITOR_HOLDER_READ_PHASE,
    OFFICE_EDITOR_HOLDER_UNREACHABLE,
    OFFICE_EDITOR_REVIEW_PHASE,
    officeEditorLaunch,
    officeEditorOutcome,
    type OfficeEditorLaunch,
    type OfficeEditorOpenInput,
    type OfficeEditorOutcome,
} from '@happier-dev/plugins-office-editor';

import { requestActionOperationStop } from '@/components/inbox/actionOperations/requestActionOperationStop';
import { randomUUID } from '@/platform/randomUUID';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { observeActionOperationByRequestId } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import { isMachineRequestReachabilityFailure } from '@/sync/domains/machines/reachability/machineReachability';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { listRequesterActionOperations } from '@/sync/ops/actionOperations';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

export type ConnectedOfficeEditorInput = Readonly<{
    serverId: string;
    accountId: string;
    machineId: string;
}> & Pick<OfficeEditorOpenInput, 'parentOrigin' | 'source' | 'edition' | 'authorName' | 'canDownload'>;

export type ConnectedOfficeEditorSelection = Pick<OfficeEditorOpenInput, 'selection' | 'destination' | 'title'>;
type Review = OfficeEditorOutcome['review'];
type WithoutReview<Outcome> = Outcome extends { review: Review } ? Omit<Outcome, 'review'> : never;
type Outcome = WithoutReview<OfficeEditorOutcome>;
type FrameEvent = Readonly<{ kind: 'loaded' | 'failed'; origin: string }>;

export type ConnectedOfficeEditorState =
    | Readonly<{ kind: 'idle' | 'opening' | 'cancelling' }>
    | Readonly<{ kind: 'unreachable'; wasOpen?: true }>
    | Readonly<{ kind: 'open'; launch: OfficeEditorLaunch }>
    | Readonly<{ kind: 'openElsewhere' | 'closing'; review: Review }>
    | Readonly<{ kind: 'ended'; review: Review; neverOpened?: true; cause?: ActionFailureCauseV1; outcome: Outcome }>;

type Mount = Readonly<{ key: string; lifetime: ServerAccountScopeLifetime }>;

type Attempt = {
    mount: Mount;
    requestId: string;
    controller: AbortController;
    state: ConnectedOfficeEditorState;
    review: Review;
    operation: ActionOperationSnapshotV1 | null;
    editorOrigin: string | null;
    frameLoaded: boolean;
    checkingClose: boolean;
    stopReason: 'close' | 'frameFailed' | null;
    stopRequested: boolean;
    watching: boolean;
    observe(waitForPublication?: boolean): void;
};

const idle = { kind: 'idle' } as const;
const actionId = buildQualifiedPluginContributionKey(OFFICE_EDITOR_OPEN);
const execute = createFrontDoorActionExecute();

function editorProgress(operation: ActionOperationSnapshotV1 | null) {
    const progress = operation?.progress;
    if (progress?.kind !== 'phase') return undefined;
    if (progress.phase === OFFICE_EDITOR_REVIEW_PHASE || progress.phase === OFFICE_EDITOR_AWAITING_READ_PHASE
        || progress.phase === OFFICE_EDITOR_HOLDER_READ_PHASE) return progress;
}

function mountedKey(input: ConnectedOfficeEditorInput | null): string {
    if (!input) return '';
    const { source } = input;
    const sourceIdentity = source.kind === 'workspaceFile'
        ? [source.kind, source.workspaceId, source.machineId, source.path]
        : [source.kind, source.artifactId];
    // The Workspace or the Home can report a new edition after the holder saves and before it releases the lock.
    return JSON.stringify([input.machineId, input.parentOrigin, sourceIdentity]);
}

export function useConnectedOfficeEditor(input: ConnectedOfficeEditorInput | null) {
    const active = useActiveServerAccountScopeLifetime(input !== null);
    const lifetime = input && active && areServerAccountScopesEqual(input, active.scope) ? active : null;
    const key = mountedKey(input);
    const mount = useMemo<Mount | null>(() => lifetime ? { key, lifetime } : null, [key, lifetime]);
    const mounted = useRef<Mount | null>(null);
    const attempt = useRef<Attempt | null>(null);
    const [view, setView] = useState<{ mount: Mount; state: ConnectedOfficeEditorState } | null>(null);

    // A suspended App tab runs layout cleanups but keeps passive effects: only a real end may let go.
    useEffect(() => {
        mounted.current = mount;
        setView(previous => previous?.mount === mount ? previous : null);
        if (!mount) return;
        const discard = () => {
            mounted.current = null;
            const current = attempt.current;
            if (current?.mount !== mount) return;
            attempt.current = null;
            // Owning this view's delivery does not own the admitted daemon operation.
            current.controller.abort();
            current.state = idle;
        };
        const retirement = mount.lifetime.onRetire(discard);
        return () => {
            retirement.dispose();
            discard();
        };
    }, [mount]);

    const isCurrent = (current: Attempt) => attempt.current === current && mounted.current === current.mount
        && current.mount.lifetime.isCurrent();
    const publish = (current: Attempt, state: ConnectedOfficeEditorState) => {
        if (!isCurrent(current)) return;
        current.state = state;
        setView({ mount: current.mount, state });
    };

    const stop = (current: Attempt) => {
        const { operation } = current;
        if (!current.stopReason || current.stopRequested || !operation || isActionOperationTerminal(operation.state)) return;
        current.stopRequested = true;
        const { serverId, accountId } = current.mount.lifetime.scope;
        // Only the admitted operation settles the original request.
        void requestActionOperationStop({ serverId, snapshot: operation }, {
            expectedAccountId: accountId, signal: current.controller.signal, confirmed: true,
        }).catch(() => {
            // The keyed observer remains the owner of the finished result if the stop reply is lost.
        });
    };

    const cancelOpening = (current: Attempt, reason: 'close' | 'frameFailed') => {
        const stillOpening = current.state.kind === 'opening';
        current.stopReason = reason;
        publish(current, { kind: 'cancelling' });
        if (stillOpening) return;
        current.observe(false);
        stop(current);
    };

    /** `asked` is the file as the person was shown it when they were asked. */
    const open = async ({ title, destination, selection }: ConnectedOfficeEditorSelection,
        asked: Pick<ConnectedOfficeEditorInput, 'source' | 'edition'> | null = input) => {
        if (!input || !asked || !mount || mounted.current !== mount || !mount.lifetime.isCurrent()
            || mountedKey({ ...input, ...asked }) !== mount.key) return;
        const previous = attempt.current;
        // An opening that its computer never recorded may be asked for again; a recorded one is still being followed.
        if (previous && ((previous.watching && previous.operation)
            || (previous.state.kind !== 'ended' && previous.state.kind !== 'unreachable'))) return;
        previous?.controller.abort();

        const review = { title, destination };
        const requestId = randomUUID();
        const current: Attempt = {
            mount, requestId, review, controller: new AbortController(), state: { kind: 'opening' },
            operation: null, editorOrigin: null, frameLoaded: false, checkingClose: false,
            stopReason: null, stopRequested: false, watching: false, observe: waitForPublication => observe(waitForPublication),
        };
        attempt.current = current;
        publish(current, current.state);

        const { serverId, accountId } = mount.lifetime.scope;
        const { machineId, parentOrigin, authorName, canDownload } = input;
        const { source, edition } = asked;
        const signal = current.controller.signal;
        // Only an admitted opening is observed; every refusal before that is a document that never opened.
        let observed = false;
        const conclude = (outcome: Outcome, cause?: ActionFailureCauseV1) => publish(current, { kind: 'ended', review: current.review,
            ...(!observed && outcome.kind === 'refused' && { neverOpened: true as const }), ...(cause && { cause }), outcome });
        const refuse = (code: string, cause?: ActionFailureCauseV1) => conclude({ kind: 'refused', code, edition }, cause);
        const finishWithoutSave = (opened: OfficeEditorOpenInput['edition']) => {
            if (current.stopReason === 'close') {
                conclude({ kind: 'unchanged', edition: opened });
                return;
            }
            const phase = editorProgress(current.operation)?.phase;
            conclude({ kind: 'refused', edition: opened, code: phase === OFFICE_EDITOR_AWAITING_READ_PHASE
                ? OFFICE_EDITOR_HOLDER_UNREACHABLE : 'office_editor_load_failed' });
        };
        const finish = (outcome: OfficeEditorOutcome) => {
            const { review: recordedReview, ...settled } = outcome;
            current.review = recordedReview;
            if (current.stopReason && (
                settled.kind === 'unchanged' || (settled.kind === 'stopped' && settled.lastSave === 'none' && !settled.recovery)
            )) {
                finishWithoutSave(settled.edition);
            } else {
                conclude(settled);
            }
        };
        const observe = (waitForPublication = true) => {
            if (current.watching) return;
            current.watching = true;
            observed = true;
            void observeActionOperationByRequestId({
                serverId, accountId, machineId, requestIdentity: { actionId, requestId },
                requesterScopedLookup: true, waitForPublication, signal,
                onUpdate(operation) {
                    if (!isCurrent(current)) return;
                    current.operation = operation;
                    const recorded = editorProgress(operation)?.review;
                    const reviewChanged = recorded && (recorded.title !== current.review.title || recorded.destination !== current.review.destination);
                    if (reviewChanged) current.review = recorded;
                    if (!isActionOperationTerminal(operation.state)) {
                        if (current.state.kind === 'unreachable' || (current.state.kind === 'openElsewhere' && reviewChanged)) {
                            publish(current, { kind: 'openElsewhere', review: current.review });
                        }
                        if (current.state.kind === 'closing' && reviewChanged) publish(current, { kind: 'closing', review: current.review });
                        stop(current);
                    }
                },
                onUnavailable(code) {
                    // Once the editor has opened, a read that can't be made is no result of the editing.
                    if (current.editorOrigin !== null) return;
                    refuse(code);
                },
            }).then(operation => {
                if (!isCurrent(current)) return;
                current.watching = false;
                if (!operation) {
                    if (current.state.kind !== 'open' && current.state.kind !== 'ended') {
                        publish(current, { kind: 'unreachable', ...(current.editorOrigin !== null && { wasOpen: true as const }) });
                    }
                    return;
                }
                const outcome = officeEditorOutcome.safeParse(operation.result);
                if (outcome.success) {
                    finish(outcome.data);
                    return;
                }
                const result = readActionOperationTerminalResultV1(operation);
                const code = result?.ok === false ? result.errorCode : 'invalid_action_output';
                if (current.stopReason && code === 'cancelled') finishWithoutSave(edition);
                else refuse(code);
            });
        };

        const result = await execute.confirmed(ACTION_INVOKE_ACTION_ID_V1, {
            action: OFFICE_EDITOR_OPEN, input: { source, edition, parentOrigin, selection, ...review, ...(authorName ? { authorName } : {}), ...(canDownload ? { canDownload } : {}) },
        }, {
            serverId, expectedAccountId: accountId, actionRequestId: requestId, actionCaller: { kind: 'host' },
            externalActionTarget: { kind: 'machine', machineId }, surface: 'ui', authority: 'present_user', signal,
        });
        if (!isCurrent(current) || current.state.kind === 'ended'
            || (current.operation && isActionOperationTerminal(current.operation.state))) return;
        if (!result.ok) {
            const outcomeUnknown = isActionOutcomeUnknownErrorCodeV1(result.errorCode);
            const unreachable = result.errorCode === SERVER_UNREACHABLE_ERROR_CODE
                || result.errorCode === MACHINE_RPC_UNREACHABLE_ERROR_CODE
                || result.errorCode === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE
                || isMachineRequestReachabilityFailure(createActionExecuteFailureError(result));
            if (outcomeUnknown) {
                if (!current.stopReason) publish(current, { kind: 'unreachable' });
                observe(!current.stopReason);
            } else if (unreachable) {
                if (current.stopReason === 'close') finishWithoutSave(edition);
                else publish(current, { kind: 'unreachable' });
            } else {
                if (current.stopReason && result.errorCode === 'cancelled') finishWithoutSave(edition);
                else refuse(result.errorCode, result.failureCause);
                current.controller.abort();
            }
            return;
        }

        const outcome = officeEditorOutcome.safeParse(result.result);
        if (outcome.success) {
            finish(outcome.data);
            current.controller.abort();
            return;
        }
        if (current.stopReason) {
            observe(false);
            return;
        }

        const launch = officeEditorLaunch.safeParse(result.result);
        if (launch.success) {
            try { current.editorOrigin = new URL(launch.data.editorUrl).origin; }
            catch { refuse('invalid_action_output'); return; }
            // This operation answered, so its record exists: a missing one is gone, not late.
            observe(false);
            if (!current.operation || !isActionOperationTerminal(current.operation.state)) {
                publish(current, { kind: 'open', launch: launch.data });
            }
            return;
        }
        const receipt = ActionOperationAcceptedResultSchema.safeParse(result.result);
        if (receipt.success && receipt.data.machineId === machineId) {
            observe();
            if (!current.operation || !isActionOperationTerminal(current.operation.state)) {
                publish(current, { kind: 'openElsewhere', review: current.review });
            }
            return;
        }
        refuse('invalid_action_output');
    };

    const mountedAttempt = () => {
        const current = attempt.current;
        return current && current.mount === mount && isCurrent(current) ? current : null;
    };

    return {
        state: mount && view?.mount === mount && mount.lifetime.isCurrent() ? view.state : idle,
        open,
        async close() {
            const current = mountedAttempt();
            if (current?.state.kind === 'opening') {
                cancelOpening(current, 'close');
                return;
            }
            if (!input || current?.state.kind !== 'open' || current.checkingClose) return;
            const startClosing = () => {
                publish(current, { kind: 'closing', review: current.review });
                current.observe(false);
            };
            if (Platform.OS === 'web') {
                if (!current.frameLoaded) cancelOpening(current, 'close');
                else startClosing();
                return;
            }
            // Native reports only load errors. Guest operations have no progress push.
            current.checkingClose = true;
            const { serverId, accountId } = current.mount.lifetime.scope;
            const page = await listRequesterActionOperations({
                serverId, accountId, machineId: input.machineId,
                requestIdentity: { actionId, requestId: current.requestId },
                signal: current.controller.signal,
            }).catch(() => null);
            if (!isCurrent(current) || current.state.kind !== 'open') return;
            const operation = page?.items[0];
            if (operation && !isActionOperationTerminal(operation.state)
                && editorProgress(operation)?.phase === OFFICE_EDITOR_AWAITING_READ_PHASE) {
                current.operation = operation;
                cancelOpening(current, 'close');
            } else {
                startClosing();
            }
        },
        reportFrameEvent(event: FrameEvent) {
            const current = mountedAttempt();
            if (current?.state.kind !== 'open' || event.origin !== current.editorOrigin) return;
            if (event.kind === 'loaded') current.frameLoaded = true;
            else cancelOpening(current, 'frameFailed');
        },
    };
}
