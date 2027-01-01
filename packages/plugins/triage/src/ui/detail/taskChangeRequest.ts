import { isPluginError } from '@happier-dev/plugin-sdk';
import { createCoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import type { PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { derivePluginSessionInputLocalIdV1 } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageEntrySessionDeliveryFailureV1 } from '../../actions/entrySessionProtocol.js';
import type { TriageTaskClaimReceiptV1 } from '../../actions/taskTakeProtocol.js';
import type { InternalTaskEarlierResultV1 } from '../../internalTasks/detailData.js';
import { mintTriageOpaqueIdV1 } from '../../opaqueId.js';
import { planTriageEntryTaskTakeV1 } from '../../sessions/entrySessionStartController.js';
import { requestTriageNewSessionAuthoringV1 } from '../../sessions/newSessionAuthoring.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1, type TriageNewSessionSeedHostV1 } from '../header/newSessionSeedCommand.js';
import { submitTriageEntrySessionStart, TRIAGE_START_ENTRY_SESSION_ACTION_REF, type TriageSessionStartHostV1 } from '../header/startEntrySessionCommand.js';

export type TriageTaskChangeRequestOfferV1 = Readonly<{
    kind: 'returned' | 'finished';
    recipient: 'agent' | 'person';
    attempt?: InternalTaskEarlierResultV1['by'];
    version: number;
    taskId?: string;
    ownerAccountId?: string;
    completedAt?: number;
}>;
type TriageTaskChangeRequestEditionV1 = Readonly<{
    kind?: 'returned' | 'finished';
    recipient?: 'agent' | 'person';
    attempt?: InternalTaskEarlierResultV1['by'];
    version: number;
    taskId?: string;
    ownerAccountId?: string;
    completedAt?: number;
}>;
type ChangeRequestHost = TriageSessionStartHostV1
    & TriageNewSessionSeedHostV1 & Pick<PluginUiHostApi, 'selectActionInput' | 'watchSession'>
    & Readonly<{ readSession(...args: Parameters<PluginUiHostApi['readSession']>): Promise<
        Pick<NonNullable<Awaited<ReturnType<PluginUiHostApi['readSession']>>>, 'lifecycle' | 'serverId' | 'workspace'> | null>; }>;

export type TriageTaskChangeRequestEntryV1 = Parameters<typeof requestTriageNewSessionAuthoringV1>[1]['entries'][number]
    & NonNullable<Parameters<typeof requestTriageNewSessionAuthoringV1>[1]['linkEntry']>;

type SentChangeRequest = Readonly<{
    kind: 'sent'; activityFailure?: TriageNewSessionFailureV1; undo?: () => Promise<TriageTaskChangeRequestUndoResultV1>;
}>;

export type TriageUnconfirmedTaskSendV1 = Readonly<{
    kind: 'uncertain';
    opened?: true;
    failure?: TriageNewSessionFailureV1;
    confirm: (signal: AbortSignal) => Promise<SentChangeRequest | undefined>;
    retry: (words: string, signal: AbortSignal) => Promise<TriageTaskChangeRequestResultV1>;
    discard: () => void;
}>;

export type TriageTaskChangeRequestResultV1 =
    | SentChangeRequest
    | Readonly<{ kind: 'changed'; reason: 'task_version_conflict' }>
    | Readonly<{ kind: 'refused'; reason: string; machineId?: string; /** The finished Task is open by now. */ opened?: true;
        /** Only this version, the last one this press itself wrote, may be sent on again. */ retryVersion?: number; /** The host's own sentence for it. */ message?: string; failure?: TriageNewSessionFailureV1; cause?: TriageEntrySessionDeliveryFailureV1['failureCause']; giveBackFailure?: TriageNewSessionFailureV1 }>
    | TriageUnconfirmedTaskSendV1
    | Readonly<{ kind: 'uncertain'; opened?: true; failure?: TriageNewSessionFailureV1; confirm?: undefined }>
    | Readonly<{ kind: 'composerOpened' }>;

export type TriageTaskChangeRequestUndoResultV1 =
    | Readonly<{ kind: 'undone' }>
    | Readonly<{ kind: 'too_late' }>
    | Readonly<{ kind: 'refused'; reason: string }>
    | Readonly<{ kind: 'uncertain'; failure?: TriageNewSessionFailureV1 }>;

export type TriageTaskChangeRequestControlV1 =
    /** `moved`: the Task was read and has nothing to answer or to open again. */
    | Readonly<{ offered: false; moved?: true }>
    | Readonly<{
        offered: true;
        /** The returned result this answers, or a finished Task opened again. */
        kind: 'returned' | 'finished';
        /** The person who receives the words, or the agent Session that receives them. */
        recipient: 'agent' | 'person';
        edition: string;
        sessionId?: string;
        discardRetry?: () => void;
        send(words: string): Promise<TriageTaskChangeRequestResultV1>;
    }>;

export function readTriageTaskChangeRequestOfferV1(
    canWrite: boolean,
    isCurrentReturn: boolean,
    returned: Pick<InternalTaskEarlierResultV1, 'by'> | undefined,
    shownVersion: number | undefined,
    finished?: Readonly<{ taskId: string; ownerAccountId?: string; completedAt?: number }>,
    assignee?: Readonly<{ person: boolean; sessionId?: string }>,
): TriageTaskChangeRequestOfferV1 | null {
    if (!canWrite || shownVersion === undefined) return null;
    if (isCurrentReturn && returned !== undefined) {
        return { kind: 'returned', recipient: 'agent', attempt: returned.by, version: shownVersion, ...finished };
    }
    if (finished !== undefined) {
        const sessionId = assignee?.sessionId;
        const attempt = assignee?.person === true ? undefined
            : sessionId === undefined || returned?.by.sessionId === sessionId ? returned?.by : { sessionId };
        return { kind: 'finished', recipient: attempt === undefined ? 'person' : 'agent',
            ...(attempt === undefined ? {} : { attempt }), version: shownVersion, ...finished };
    }
    return null;
}

const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
const unavailableRecipient = new Set([
    'session_input_archived',
    'session_input_target_unavailable',
    'session_input_unauthorized',
    'session_access_forbidden',
    'session_access_session_not_found',
    'session_not_found',
]);

function actionStatus(value: unknown): string | undefined {
    if (value === null || typeof value !== 'object' || !('status' in value)) return undefined;
    const status = value.status;
    return typeof status === 'string' ? status : undefined;
}
function actionVersion(value: unknown): number | undefined {
    if (value === null || typeof value !== 'object') return undefined;
    if ('version' in value && typeof value.version === 'number') return value.version;
    if ('todo' in value && value.todo !== null && typeof value.todo === 'object'
        && 'version' in value.todo && typeof value.todo.version === 'number') return value.todo.version;
    return undefined;
}
function withdrawalOutcome(value: unknown): string | undefined {
    if (value === null || typeof value !== 'object' || !('outcome' in value)) return undefined;
    const outcome = value.outcome;
    return typeof outcome === 'string' ? outcome : undefined;
}

type OpenTaskInput = PluginActionInputById['tasks.internal.transition'] & Readonly<{ state: 'unstarted' }>;
export function createTriageTaskChangeRequestV1(
    host: ChangeRequestHost,
    edition: TriageTaskChangeRequestEditionV1 & Readonly<{ entry: TriageTaskChangeRequestEntryV1; anchorTask: TriageEntryRefV1 }>,
    alreadyOpened = false,
    commitOpen?: (input: OpenTaskInput) => Promise<unknown>,
): (words: string, version?: number) => Promise<TriageTaskChangeRequestResultV1> {
    let press: Promise<TriageTaskChangeRequestResultV1> | undefined;
    let returnedDelivery: { words: string; key: string } | undefined;

    function createAgentUndo(
        sessionId: string,
        serverId: string | undefined,
        localId: string,
        taskClaim: TriageTaskClaimReceiptV1 | undefined,
    ): (() => Promise<TriageTaskChangeRequestUndoResultV1>) | undefined {
        const recipient = edition.recipient ?? 'agent';
        if (edition.kind !== 'finished' || recipient === 'person' || taskClaim?.beforeTake === undefined) return undefined;
        const taskId = edition.taskId ?? edition.anchorTask.entryId;
        let withdrawnConfirmed = false;
        let final: Promise<TriageTaskChangeRequestUndoResultV1> | undefined;
        return async () => {
            if (final !== undefined) return final;
            if (!withdrawnConfirmed) {
                let withdrawn: unknown;
                try {
                    withdrawn = await host.executeAction('session.pending.withdraw', {
                        sessionId, localId, ...(serverId === undefined ? {} : { serverId }),
                    });
                } catch (error) {
                    return { kind: 'uncertain', failure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
                }
                const outcome = withdrawalOutcome(withdrawn);
                if (outcome === 'already_delivered') return { kind: 'too_late' };
                if (outcome !== 'removed') return { kind: 'uncertain' };
                withdrawnConfirmed = true;
            }
            let released: unknown;
            try {
                released = await host.executeAction('tasks.internal.transition', projectNativeJsonValueForTransport({
                    taskId, ...(edition.ownerAccountId === undefined ? {} : { ownerAccountId: edition.ownerAccountId }),
                    expectedVersion: taskClaim.version, state: 'unstarted',
                    claim: { kind: 'release', attemptBinding: taskClaim.attempt, beforeTake: taskClaim.beforeTake },
                }));
            } catch (error) {
                return { kind: 'uncertain', failure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
            }
            const status = actionStatus(released);
            if (status === 'applied') {
                final = Promise.resolve({ kind: 'undone' });
                return final;
            }
            if (status === 'refused') {
                const reason = released !== null && typeof released === 'object' && 'reason' in released
                    && typeof released.reason === 'string' ? released.reason : 'task_changed';
                final = Promise.resolve({ kind: 'refused', reason });
                return final;
            }
            return { kind: 'uncertain' };
        };
    }

    function createPersonUndo(openedVersion: number): () => Promise<TriageTaskChangeRequestUndoResultV1> {
        let final: Promise<TriageTaskChangeRequestUndoResultV1> | undefined;
        return async () => {
            if (final !== undefined) return final;
            let result: unknown;
            try {
                result = await host.executeAction('tasks.internal.transition', projectNativeJsonValueForTransport({
                    taskId: edition.taskId, ...(edition.ownerAccountId === undefined ? {} : { ownerAccountId: edition.ownerAccountId }),
                    expectedVersion: openedVersion, state: 'completed',
                }));
            } catch (error) {
                return { kind: 'uncertain', failure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
            }
            const status = actionStatus(result);
            if (status === 'applied') {
                final = Promise.resolve({ kind: 'undone' });
                return final;
            }
            if (status === 'refused') {
                const reason = result !== null && typeof result === 'object' && 'reason' in result
                    && typeof result.reason === 'string' ? result.reason : 'task_changed';
                final = Promise.resolve({ kind: 'refused', reason });
                return final;
            }
            return { kind: 'uncertain' };
        };
    }

    async function openFinishedTask(): Promise<
        | Readonly<{ kind: 'opened'; version: number | undefined }>
        | Extract<TriageTaskChangeRequestResultV1, { kind: 'changed' | 'uncertain' | 'refused' }>
    > {
        let opened: unknown;
        try {
            const input: OpenTaskInput = {
                taskId: edition.taskId ?? edition.anchorTask.entryId,
                ...(edition.ownerAccountId === undefined ? {} : { ownerAccountId: edition.ownerAccountId }),
                expectedVersion: edition.version, state: 'unstarted', requestChanges: true,
            };
            opened = await (commitOpen === undefined
                ? host.executeAction('tasks.internal.transition', projectNativeJsonValueForTransport(input))
                : commitOpen(input));
        } catch (error) {
            return { kind: 'uncertain', failure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
        }
        const status = actionStatus(opened);
        if (status === 'refused') {
            const reason = opened !== null && typeof opened === 'object' && 'reason' in opened
                && typeof opened.reason === 'string' ? opened.reason : 'task_version_conflict';
            return reason === 'task_version_conflict' ? { kind: 'changed', reason } : { kind: 'refused', reason };
        }
        if (status !== 'applied') return { kind: 'uncertain' };
        return { kind: 'opened', version: actionVersion(opened) };
    }

    async function send(words: string, version: number): Promise<TriageTaskChangeRequestResultV1> {
        if (words.trim().length === 0) return { kind: 'refused', reason: 'invalid_input' };
        if (edition.kind !== 'finished') return sendToAgent(words, version);
        const opened = alreadyOpened ? { kind: 'opened' as const, version: edition.version } : await openFinishedTask();
        if (opened.kind !== 'opened') return opened;
        if (edition.recipient === 'person') {
            const openedVersion = opened.version ?? edition.version + 1;
            const localId = mintTriageOpaqueIdV1();
            try {
                await host.executeAction('discussion.post', { anchorTask: edition.anchorTask, localId, content: {
                    v: 1, parts: [{ t: 'text', text: words.normalize('NFC') }], taskChangeRequest: true,
                } });
            } catch (error) {
                return { kind: 'sent', activityFailure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] },
                    undo: createPersonUndo(openedVersion) };
            }
            return { kind: 'sent', undo: createPersonUndo(openedVersion) };
        }

        if (opened.version === undefined) return { kind: 'uncertain' };
        const result = await sendToAgent(words, opened.version);
        return result.kind === 'refused' || result.kind === 'uncertain' ? { ...result, opened: true } : result;
    }

    async function sendToAgent(words: string, version: number): Promise<TriageTaskChangeRequestResultV1> {
        if (edition.attempt === undefined) return { kind: 'refused', reason: 'invalid_input' };
        const take = planTriageEntryTaskTakeV1(fix, { ...edition.entry, take: {
            expectedVersion: version,
            ...(edition.kind === 'finished' ? {} : { replaceAttempt: edition.attempt, requestChanges: true }),
        } });
        if (take == null || !('expectedVersion' in take)) return { kind: 'refused', reason: 'invalid_input' };
        const internalTake = take;
        const retryAt = (retryVersion: number | undefined) => edition.kind !== 'finished' || retryVersion === undefined ? {} : { retryVersion };
        const compose = async (expectedVersion: number): Promise<TriageTaskChangeRequestResultV1> => {
            const result = await requestTriageNewSessionAuthoringV1(host, {
                entries: [edition.entry], linkEntry: edition.entry, take: { ...take, expectedVersion },
                promptText: words, taskComposer: 'instructions', profileId: null, checkoutIntent: 'none', placement: null,
            });
            if (result.status === 'seeded') return { kind: 'composerOpened' };
            if (result.status === 'refused') return { kind: 'refused', reason: result.reason, ...retryAt(expectedVersion) };
            return result.status === 'unavailable'
                ? { kind: 'refused', reason: result.failure?.codes[0] ?? result.status, failure: result.failure, ...retryAt(expectedVersion) }
                : { kind: 'refused', reason: result.status, ...retryAt(expectedVersion) };
        };
        if (edition.attempt.runId !== undefined) return compose(version);

        let session;
        try {
            session = await host.readSession(edition.attempt.sessionId, { includeActivity: false });
        } catch (error) {
            const failure = projectTriageNewSessionFailureV1(error);
            if (failure?.codes.some(code => unavailableRecipient.has(code))) return compose(version);
            return { kind: 'refused', reason: failure?.codes[0] ?? 'unavailable', failure, ...retryAt(version) };
        }
        if (session === null || session.lifecycle === 'archived') return compose(version);

        const machineId = session.workspace?.machineId;
        const sessionId = edition.attempt.sessionId;
        const sessionServerId = session.serverId;
        const takeKey = returnedDelivery?.words === words ? returnedDelivery.key : mintTriageOpaqueIdV1();
        if (edition.kind === 'returned') returnedDelivery = { words, key: takeKey };
        return sendMessage(words, takeKey);

        function sendMessage(words: string, localId: string, retrySignal?: AbortSignal): Promise<TriageTaskChangeRequestResultV1> {
            const postAccepted = async (undo?: SentChangeRequest['undo']): Promise<SentChangeRequest> => {
                const sent = { kind: 'sent' as const, ...(undo === undefined ? {} : { undo }) };
                try {
                    await host.executeAction('discussion.post', { anchorTask: edition.anchorTask, localId, content: {
                        v: 1, parts: [{ t: 'text', text: words.normalize('NFC') }], taskChangeRequest: true,
                    } });
                    return sent;
                } catch (error) {
                    return { ...sent, activityFailure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
                }
            };
            const originalInputId = () => derivePluginSessionInputLocalIdV1({
                caller: { pluginId: TRIAGE_START_ENTRY_SESSION_ACTION_REF.pluginId,
                    contributionLocalId: TRIAGE_START_ENTRY_SESSION_ACTION_REF.localId },
                sessionId, idempotencyKey: localId,
            });
            let activity: Promise<SentChangeRequest> | undefined;
            const recordAccepted = (undo?: SentChangeRequest['undo']) => activity ??= postAccepted(undo);

            const observeOriginal = (failure?: TriageNewSessionFailureV1, inputLocalId = originalInputId()): TriageUnconfirmedTaskSendV1 => ({
                kind: 'uncertain', failure,
                async confirm(signal) {
                    const accepted = await watchInputAcceptance(host, sessionId, inputLocalId, sessionServerId, signal);
                    if (accepted && !signal.aborted) return await recordAccepted();
                },
                retry: (next, signal) => edition.kind !== 'finished' || next === words
                    ? submit(signal) : sendMessage(next, mintTriageOpaqueIdV1(), signal),
                discard: () => { press = undefined; returnedDelivery = undefined; },
            });
            return submit(retrySignal);

            async function submit(signal?: AbortSignal): Promise<TriageTaskChangeRequestResultV1> {
                let result;
                try {
                    result = await submitTriageEntrySessionStart(host, {
                        v: 1, entryRef: edition.entry.entryRef, display: edition.entry.display, sourceInstanceId: edition.entry.sourceInstance.sourceInstanceId,
                        workspaceMode: 'reference_only', finalOpen: 'suppressed',
                        destination: { kind: 'existing', sessionId,
                            ...(sessionServerId === undefined ? {} : { serverId: sessionServerId }) },
                        take: internalTake,
                        ...(signal === undefined ? {} : { takeKey }),
                        delivery: { kind: 'send', text: words, idempotencyKey: localId, returnResult: true,
                            attachments: [{ entryRef: edition.entry.entryRef, display: edition.entry.display,
                                sourceInstanceId: edition.entry.sourceInstance.sourceInstanceId, title: edition.entry.presentation.label }],
                        },
                    });
                } catch (error) {
                    const failure = projectTriageNewSessionFailureV1(error);
                    if (!isPluginError(error) || (error.data.effectAttempted !== false && !isPluginActionHandlerInvocationNotStartedAdvisory(error))) {
                        return observeOriginal(failure);
                    }
                    if (signal === undefined && failure?.codes.some(code => unavailableRecipient.has(code))) return compose(version);
                    return { kind: 'refused', reason: error.code, machineId, message: error.message, failure, cause: error.data.failureCause, ...retryAt(version) };
                }
                if ('type' in result && result.type === 'linkPending') {
                    if (result.takeRefusal === 'task_version_conflict') return { kind: 'changed', reason: result.takeRefusal };
                    return { kind: 'refused', reason: result.takeRefusal ?? result.failure?.codes[0] ?? 'linkPending', machineId, failure: result.failure, ...retryAt(version) };
                }
                if (!('type' in result)) return { kind: 'refused', reason: 'approval_required', machineId };
                if (result.type !== 'opened' && result.type !== 'linked' && result.type !== 'openPending') {
                    return { kind: 'refused', reason: result.type, machineId };
                }
                if (result.delivery === 'accepted' || result.delivery === 'alreadyAccepted') {
                    if (signal?.aborted) return { kind: 'sent' };
                    return recordAccepted(createAgentUndo(sessionId, sessionServerId,
                        deliveryLocalId(result.deliveryResult) ?? originalInputId(), result.taskClaim));
                }
                const { deliveryFailure, deliveryResult } = result;
                const failure = deliveryFailure?.diagnostic;
                if (result.delivery !== 'rejected') return observeOriginal(failure, deliveryLocalId(deliveryResult) ?? originalInputId());
                const code = deliveryResult && 'code' in deliveryResult && typeof deliveryResult.code === 'string' ? deliveryResult.code : undefined;
                if (signal === undefined && result.type === 'openPending' && result.takeExpectedVersion !== undefined
                    && (unavailableRecipient.has(code ?? '') || failure?.codes.some(item => unavailableRecipient.has(item)))) {
                    return compose(result.takeExpectedVersion);
                }
                const giveBackFailure = result.type === 'openPending' ? result.failure : undefined;
                return { kind: 'refused', reason: code ?? failure?.codes[0] ?? result.delivery, machineId, failure,
                    cause: deliveryFailure?.failureCause, giveBackFailure,
                    ...retryAt(result.type === 'openPending' ? result.takeExpectedVersion : undefined) };
            }
        }
    }

    return (words, version = edition.version) => {
        press ??= send(words, version).then(result => {
            if (result.kind === 'refused' || result.kind === 'composerOpened'
                || (result.kind === 'changed' && edition.kind === 'returned')) press = undefined;
            return result;
        });
        return press;
    };
}

function deliveryLocalId(value: unknown): string | undefined {
    if (value !== null && typeof value === 'object' && 'localId' in value && typeof value.localId === 'string') return value.localId;
}

/** Read the original input on Session invalidation, including one snapshot after watch establishment. */
async function watchInputAcceptance(
    host: Pick<ChangeRequestHost, 'executeAction' | 'watchSession'>,
    sessionId: string,
    localId: string,
    serverId: string | undefined,
    signal: AbortSignal,
): Promise<boolean> {
    if (signal.aborted) return false;
    let settle!: (accepted: boolean) => void;
    const completion = new Promise<boolean>(resolve => { settle = resolve; });
    const cancel = () => settle(false);
    signal.addEventListener('abort', cancel, { once: true });
    let watchEnded = false;
    const refresh = createCoalescedScheduler({
        async drain() {
            if (signal.aborted) return;
            const result = await host.executeAction('session.input.result.get', {
                sessionId, localId,
            }, { signal, ...(serverId === undefined ? {} : { sessionAddress: { serverId, sessionId } }) }).catch(() => undefined);
            if (result !== null && typeof result === 'object' && 'acceptedTurnId' in result
                && typeof result.acceptedTurnId === 'string') settle(true);
            else if (watchEnded) settle(false);
        },
    });
    const watch = await host.watchSession(sessionId, event => {
        if (event.kind === 'error') watchEnded = true;
        refresh.trigger();
    }, { signal }).catch(() => {
        watchEnded = true;
        return undefined;
    });
    try {
        refresh.trigger();
        return await completion;
    } finally {
        signal.removeEventListener('abort', cancel);
        refresh.dispose();
        watch?.dispose();
    }
}
