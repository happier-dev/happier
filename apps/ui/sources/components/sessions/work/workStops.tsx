import * as React from 'react';

import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, projectUnexpectedActionFailureV1, type SelectedTargetOutcome } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { useResumeCapabilityOptions } from '@/agents/hooks/useResumeCapabilityOptions';
import { resolveAgentIdFromFlavor } from '@/agents/registry/registryCore';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import { SESSION_ACTION_RESUME_ID } from '@/components/sessions/actions/sessionActionIds';
import { selectedTargetActionFailure } from '@/components/sessions/actions/selectedTargetOutcome';
import { useSessionReachableMachineTarget } from '@/components/sessions/model/useSessionMachineReachability';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { hasProjectedActiveTurn } from '@/sync/domains/session/attention/runtimePresentation';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { getStorage } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { useSettingsValues } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { readSessionRelationRecord } from './reportSubtree';
import {
    executeSelectedWorkStop,
    readSelectedWorkStopTarget,
    resolveCurrentWorkStopTarget,
    retrySelectedWorkStopTargets,
    type SelectedWorkStopLead,
    type SelectedWorkStopOutcome,
    type SelectedWorkStopTarget,
} from './selectedWorkStop';
import type { WorkItem } from './workProjection';

export type WorkStopRecord = SelectedWorkStopOutcome & Readonly<{
    atMs: number;
    stopTurnId?: string;
    continuation?: Readonly<{ localId: string; message: string }>;
    leadSessionId: string;
}>;

/** What a row says about a Stop the person asked for, until its own state shows the end. */
export type WorkStopView =
    | Readonly<{ kind: 'stopping' }>
    | Readonly<{ kind: 'waits_for_approval' }>
    | Readonly<{ kind: 'no_answer'; sinceMs: number }>
    | Readonly<{ kind: 'refused'; reason?: string }>;

export function readWorkStopView(item: WorkItem, record: WorkStopRecord | undefined): WorkStopView | null {
    if (!record || item.status.state === 'stopped' || item.status.bucket === 'finished') return null;
    switch (record.status) {
        case 'pending':
            return record.code === 'approval_request_created' ? { kind: 'waits_for_approval' } : { kind: 'stopping' };
        case 'unconfirmed':
            return { kind: 'no_answer', sinceMs: record.atMs };
        case 'refused':
            return { kind: 'refused', ...(record.reason ? {
                reason: resolveActionExecutionErrorMessage({ code: record.code, message: record.reason, failureCause: record.failureCause }, record.reason,
                    { targetUnavailableMessage: t('sessionInfo.stopSessionControlUnavailable') }),
            } : {}) };
        case 'done':
            return null;
    }
}

type WorkGoOnTarget = SelectedWorkStopTarget & Readonly<{ kind: 'session' }>;
export type WorkGoOnOutcome = SelectedTargetOutcome<WorkGoOnTarget>;
/** Why the helper's agent did not start, in the words every Resume control uses. */
function describeStartFailure(errorDetail: unknown): string {
    const failure = resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorDetail }, t('session.resumeFailed'));
    return 'message' in failure ? failure.message : t('session.resumeFailed');
}

function readGoOnSendOutcome(target: WorkGoOnTarget, result: unknown): WorkGoOnOutcome {
    const receipt = SessionMessageSendResultV1Schema.safeParse(result);
    if (!receipt.success) return { target, status: 'unconfirmed', code: 'invalid_action_output' };
    const sent = receipt.data;
    if (sent.status === 'accepted' || sent.status === 'alreadyAccepted') {
        if (!('startFailure' in sent)) return { target, status: 'done' };
        return { target, status: 'refused', code: 'resume_failed', reason: describeStartFailure(sent.startFailure) };
    }
    if (sent.status === 'replied') return { target, status: 'done' };
    if (sent.status === 'outcomeUnknown') return { target, status: 'unconfirmed', code: sent.code };
    return {
        target, status: 'refused', code: sent.code,
        ...(sent.code === 'resume_failed' ? { reason: describeStartFailure(sent.errorDetail) } : {}),
        ...('failureCause' in sent ? { failureCause: sent.failureCause } : {}),
    };
}

/** The Home settled this message without a start, so its identity can't be sent again: the next press is a new message. */
function isClosedMessage(result: unknown): boolean {
    const sent = SessionMessageSendResultV1Schema.safeParse(result);
    return sent.success && (sent.data.status === 'failed' || sent.data.status === 'cancelled');
}

export type StoppedWorkHelper = Readonly<{ key: string; stoppedAtMs: number }>;

export type WorkStops = Readonly<{
    lead: SelectedWorkStopLead | null;
    records: ReadonlyMap<string, WorkStopRecord>;
    stop: (targets: readonly SelectedWorkStopTarget[]) => void;
    retryable: (keys: readonly string[]) => readonly SelectedWorkStopTarget[];
    retry: (keys: readonly string[]) => void;
    stoppedHelpers: readonly StoppedWorkHelper[];
    goOnOutcomes: ReadonlyMap<string, WorkGoOnOutcome>;
    goOn: (keys: readonly string[]) => Promise<readonly WorkGoOnOutcome[]>;
}>;

const NO_STOPS: WorkStops = {
    lead: null, records: new Map(), stop: () => {}, retryable: () => [], retry: () => {},
    stoppedHelpers: [], goOnOutcomes: new Map(), goOn: async () => [],
};
const WorkStopsContext = React.createContext<WorkStops>(NO_STOPS);
const executeAction = createFrontDoorActionExecute();
const RESUME_SETTINGS = ['backendEnabledByTargetKey'] as const;

function readWorkSession(lead: SelectedWorkStopLead, item: WorkItem | undefined) {
    if (item?.kind !== 'session' || item.open.kind !== 'session') return null;
    const address = item.changeAddress;
    if (!address || address.leadSessionId !== lead.sessionId || address.expectedAccountId !== lead.expectedAccountId
        || address.target.serverId !== lead.serverId || address.target.sessionId !== item.open.sessionId) return null;
    const state = getStorage().getState();
    const input = readSessionRelationRecord(state.sessions, item.open.sessionId, lead.serverId, state.sessionListRowsByServerId);
    return input ? readSessionPresentationControl(input) : null;
}

export function readWorkSessionActionTarget(lead: SelectedWorkStopLead, item: WorkItem) {
    const session = readWorkSession(lead, item);
    return session ? createSessionActionTarget({ session, serverId: lead.serverId }) : null;
}

function readStoppedHelper(record: WorkStopRecord, lead: SelectedWorkStopLead, item: WorkItem | undefined, resumeCapabilityOptions: ResumeCapabilityOptions | undefined) {
    const target = record.target;
    if (record.status !== 'done' || record.leadSessionId !== lead.sessionId || target.kind !== 'session'
        || item?.status.state !== 'stopped' || item.open.kind !== 'session'
        || target.sessionId !== item.open.sessionId || target.serverId !== lead.serverId
        || target.expectedAccountId !== lead.expectedAccountId) return null;
    const current = readWorkSession(lead, item);
    if (!current || (record.stopTurnId && current.latestTurnId && record.stopTurnId !== current.latestTurnId)) return null;
    const hold = readSessionExplicitStopV1FromMetadata(readSessionOwnerMetadataView(current));
    if (hold && ('status' in hold || hold.managerSessionId)) return null;
    const session = createSessionActionTarget({ session: current, serverId: lead.serverId, resumeCapabilityOptions });
    return session.canResume && session.isOwnedByCurrentUser && !session.isArchived ? { target, session } : null;
}

/** What a stopped helper's agent can do on its computer now, from the owner every Resume control reads. */
function StoppedHelperResumeFacts(props: Readonly<{
    itemKey: string; sessionId: string; serverId: string; onFacts: (itemKey: string, facts: ResumeCapabilityOptions) => void;
}>) {
    const { itemKey, sessionId, serverId, onFacts } = props;
    const state = getStorage().getState();
    const input = readSessionRelationRecord(state.sessions, sessionId, serverId, state.sessionListRowsByServerId);
    const metadata = input ? readSessionOwnerMetadataView(readSessionPresentationControl(input)) : null;
    const { resumeCapabilityOptions } = useResumeCapabilityOptions({
        agentId: resolveAgentIdFromSessionMetadata(metadata) ?? resolveAgentIdFromFlavor(metadata?.flavor ?? null),
        machineId: useSessionReachableMachineTarget(sessionId, serverId)?.machineId ?? null,
        serverId, settings: useSettingsValues(RESUME_SETTINGS),
    });
    React.useEffect(() => onFacts(itemKey, resumeCapabilityOptions), [itemKey, onFacts, resumeCapabilityOptions]);
    return null;
}

/** Every Stop a person asks for in one Session's Work: from a row, its menu, or several at once. */
export function WorkStopsProvider(props: React.PropsWithChildren<Readonly<{
    sessionId?: string;
    binding?: ServerAccountScopeLifetime;
    rows: ReadonlyMap<string, WorkItem>;
}>>) {
    const { binding, rows, sessionId } = props;
    const lead = React.useMemo<SelectedWorkStopLead | null>(() => binding?.isCurrent() && sessionId
        ? { sessionId, serverId: binding.scope.serverId, expectedAccountId: binding.scope.accountId } : null, [binding, sessionId]);
    const [records, setRecords] = React.useState<ReadonlyMap<string, WorkStopRecord>>(NO_STOPS.records);
    const [goOnOutcomes, setGoOnOutcomes] = React.useState<ReadonlyMap<string, WorkGoOnOutcome>>(NO_STOPS.goOnOutcomes);
    const [resumeFacts, setResumeFacts] = React.useState<ReadonlyMap<string, ResumeCapabilityOptions>>(new Map());
    const onResumeFacts = React.useCallback((key: string, facts: ResumeCapabilityOptions) => {
        setResumeFacts(previous => previous.get(key) === facts ? previous : new Map(previous).set(key, facts));
    }, []);
    const currentRows = React.useRef(rows);
    currentRows.current = rows;
    const latest = React.useRef(records);
    const latestGoOn = React.useRef(goOnOutcomes);
    const readCurrent = React.useCallback((key: string) => {
        const row = currentRows.current.get(key);
        return binding?.isCurrent() && lead && row ? readSelectedWorkStopTarget(row, lead) : null;
    }, [binding, lead]);
    const stop = React.useCallback((targets: readonly SelectedWorkStopTarget[]) => {
        if (!lead) return;
        const asked = targets.flatMap(target => latest.current.get(target.key)?.status === 'pending'
            ? [] : resolveCurrentWorkStopTarget(target, readCurrent(target.key)) ?? []);
        if (asked.length === 0) return;
        const turns = new Map(asked.flatMap(target => {
            if (target.kind !== 'session') return [];
            const session = readWorkSession(lead, currentRows.current.get(target.key));
            const stopTurnId = session?.latestTurnId ?? undefined;
            // Keep the text and identity of this Stop's one message across an uncertain reply.
            const continuation = hasProjectedActiveTurn(session?.latestTurnStatus)
                ? { localId: randomUUID(), message: t('stepIn.goOnMessage') } : undefined;
            return [[target.key, { stopTurnId, continuation }]];
        }));
        const previousGoOn = new Map(latestGoOn.current);
        for (const target of asked) previousGoOn.delete(target.key);
        if (previousGoOn.size !== latestGoOn.current.size) {
            latestGoOn.current = previousGoOn;
            setGoOnOutcomes(previousGoOn);
        }
        fireAndForget(executeSelectedWorkStop({
            targets: asked,
            onOutcome: outcome => {
                if (!binding?.isCurrent()) return;
                latest.current = new Map(latest.current).set(outcome.target.key, {
                    ...outcome, ...turns.get(outcome.target.key), atMs: Date.now(), leadSessionId: lead.sessionId,
                });
                setRecords(latest.current);
            },
        }), { tag: 'WorkStopsProvider.stop' });
    }, [binding, lead, readCurrent]);
    const retryable = (keys: readonly string[]) => retrySelectedWorkStopTargets(
        keys.flatMap(key => latest.current.get(key) ?? []), target => readCurrent(target.key),
    );
    const stoppedHelpers = lead ? [...records.values()].flatMap(record => {
        const key = record.target.key;
        const outcome = goOnOutcomes.get(key);
        return outcome?.status !== 'pending' && outcome?.status !== 'done' && readStoppedHelper(record, lead, rows.get(key), resumeFacts.get(key))
            ? [{ key, stoppedAtMs: record.atMs }] : [];
    }) : [];
    const goOn = async (keys: readonly string[]) => {
        if (!binding?.isCurrent() || !lead) return [];
        const publish = (record: WorkStopRecord, outcome: WorkGoOnOutcome) => {
            if (!binding.isCurrent() || latest.current.get(outcome.target.key) !== record) return;
            latestGoOn.current = new Map(latestGoOn.current).set(outcome.target.key, outcome);
            setGoOnOutcomes(latestGoOn.current);
        };
        return await Promise.all([...new Set(keys)].flatMap(key => {
            const record = latest.current.get(key);
            const previous = latestGoOn.current.get(key);
            if (!record || previous?.status === 'pending' || previous?.status === 'done') return [];
            const helper = readStoppedHelper(record, lead, currentRows.current.get(key), resumeFacts.get(key));
            if (!helper) return [];
            const { target, session } = helper;
            publish(record, { target, status: 'pending' });
            return [(async (): Promise<WorkGoOnOutcome> => {
                let outcome: WorkGoOnOutcome = { target, status: 'unconfirmed', code: 'invalid_action_output' };
                let closed = false;
                try {
                    await executeSessionAction({ actionId: SESSION_ACTION_RESUME_ID, target: session, context: { operations: {
                        resumeSession: async sessionId => {
                            const { serverId, expectedAccountId } = target;
                            const actionContext = {
                                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId,
                            } satisfies NonNullable<Parameters<typeof executeAction>[2]>;
                            const continuation = record.continuation;
                            const response = continuation
                                ? await createFrontDoorActionExecute(undefined, {
                                    sessionMessageAuthoringInput: () => ({ sessionId, ...continuation }),
                                })(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, ...continuation }, {
                                    ...actionContext, actionRequestId: continuation.localId,
                                })
                                : await executeAction(SESSION_OPEN_ACTION_ID_V1, { sessionId, serverId, intent: 'resume' }, actionContext);
                            if (!response.ok) {
                                outcome = selectedTargetActionFailure(target, response);
                                return false;
                            }
                            const receipt = classifyHomeActionOutcome(response);
                            if (receipt.kind === 'approval_pending') outcome = { target, status: 'pending', code: 'approval_request_created' };
                            if (receipt.kind !== 'completed') return false;
                            if (continuation) {
                                outcome = readGoOnSendOutcome(target, receipt.result);
                                closed = isClosedMessage(receipt.result);
                                return outcome.status === 'done';
                            }
                            if (receipt.result && typeof receipt.result === 'object'
                                && 'status' in receipt.result && receipt.result.status === 'opened') {
                                outcome = { target, status: 'done' };
                                return true;
                            }
                            return false;
                        },
                    } } });
                } catch (error) {
                    outcome = selectedTargetActionFailure(target, parseActionExecuteFailure(error) ?? projectUnexpectedActionFailureV1(null));
                }
                publish(record, outcome);
                if (closed && record.continuation && latest.current.get(key) === record) {
                    latest.current = new Map(latest.current).set(key, {
                        ...record, continuation: { ...record.continuation, localId: randomUUID() },
                    });
                    setRecords(latest.current);
                }
                return outcome;
            })()];
        }));
    };
    return (
        <WorkStopsContext.Provider value={{ lead, records, stop, retryable, retry: keys => stop(retryable(keys)), stoppedHelpers, goOnOutcomes, goOn }}>
            {lead ? [...records.values()].map(({ status, target }) => status === 'done' && target.kind === 'session'
                && rows.get(target.key)?.status.state === 'stopped' ? (
                    <StoppedHelperResumeFacts key={target.key} itemKey={target.key} sessionId={target.sessionId} serverId={lead.serverId} onFacts={onResumeFacts} />
                ) : null) : null}
            {props.children}
        </WorkStopsContext.Provider>
    );
}

export function useWorkStops(): WorkStops {
    return React.useContext(WorkStopsContext);
}
