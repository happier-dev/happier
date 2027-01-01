import * as React from 'react';

import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, projectUnexpectedActionFailureV1, type SelectedTargetOutcome } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { projectPersonExplicitStopAtMs, readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { buildResumeCapabilityOptions, RESUME_AGENT_PROJECTION_SECTIONS } from '@/agents/runtime/buildResumeCapabilityOptions';
import { useResumeCapabilityOptions } from '@/agents/hooks/useResumeCapabilityOptions';
import { resolveAgentIdFromFlavor } from '@/agents/registry/registryCore';
import { resolveConfiguredAcpBackendId, type ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import { createSessionActionTarget, readSessionCanStop } from '@/components/sessions/actions/sessionActionContext';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import { SESSION_ACTION_RESUME_ID } from '@/components/sessions/actions/sessionActionIds';
import { selectedTargetActionFailure } from '@/components/sessions/actions/selectedTargetOutcome';
import { useSessionReachableMachineTarget } from '@/components/sessions/model/useSessionMachineReachability';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { isSessionHeldByPersonStop } from '@/sync/domains/session/control/sessionStopHold';
import { hasProjectedActiveTurn } from '@/sync/domains/session/attention/runtimePresentation';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationControl, readSessionPresentationPersonStopAtMs } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { getStorage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { refreshAcpCatalog } from '@/sync/engine/settings/acpCatalogEngine';
import { useSessionSelector } from '@/sync/store/hooks';
import { createScopedAccountSettingSource, useSettingsValues } from '@/sync/store/settingsReadHooks';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';
import { sessionNameInCrew } from '@/utils/sessions/sessionCrewNames';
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
import type { SessionReportsMembership } from './useSessionArchivedReports';
import { readSessionRestart } from './readSessionWorkflowStepRunId';
import { readWorkItemGroupInput } from './workBoardProjection';
import { readWorkSessionKey, type WorkItem } from './workProjection';

type PendingStopLine = Readonly<{ all: boolean; keys: Set<string> }>;

export type WorkStopRecord = SelectedWorkStopOutcome & Readonly<{
    atMs: number;
    /** When it first gave no answer, kept while it is asked again. */
    unansweredSinceMs?: number;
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
    if ('startFailure' in sent) return { target, status: 'refused', code: 'resume_failed', reason: describeStartFailure(sent.startFailure) };
    if (!('code' in sent)) return { target, status: 'done' };
    if (sent.status === 'outcomeUnknown') return { target, status: 'unconfirmed', code: sent.code };
    return {
        target, status: 'refused', code: sent.code,
        ...(sent.status === 'failed' && sent.code === 'resume_failed' ? { reason: describeStartFailure(sent.errorDetail) } : {}),
        ...('failureCause' in sent ? { failureCause: sent.failureCause } : {}),
    };
}

/** The Home settled this message without a start, so its identity can't be sent again: the next press is a new message. */
function isClosedMessage(result: unknown): boolean {
    const sent = SessionMessageSendResultV1Schema.safeParse(result);
    return sent.success && (sent.data.status === 'failed' || sent.data.status === 'cancelled');
}

/** The one way a helper that stands still goes on: its message, or its start where no message is owed. */
async function sendGoOn(
    target: WorkGoOnTarget, session: ReturnType<typeof createSessionActionTarget>, continuation: WorkStopRecord['continuation'],
): Promise<Readonly<{ outcome: WorkGoOnOutcome; closed: boolean }>> {
    let outcome: WorkGoOnOutcome = { target, status: 'unconfirmed', code: 'invalid_action_output' };
    let closed = false;
    try {
        await executeSessionAction({ actionId: SESSION_ACTION_RESUME_ID, target: session, context: { operations: {
            resumeSession: async sessionId => {
                const { serverId, expectedAccountId } = target;
                const actionContext = {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId,
                } satisfies NonNullable<Parameters<typeof executeAction>[2]>;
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
    return { outcome, closed };
}

/** Why the last Go on did not reach this agent, or null. */
export function describeGoOnFailure(outcome: WorkGoOnOutcome | undefined): string | null {
    if (outcome?.status === 'unconfirmed') return t('stepIn.noAnswer');
    return outcome?.status === 'refused' ? resolveActionExecutionErrorMessage(
        { code: outcome.code, message: outcome.reason, failureCause: outcome.failureCause },
        outcome.reason && outcome.reason !== outcome.code ? outcome.reason : t('session.resumeFailed'),
    ) : null;
}

/** One agent of a Stop all that never confirmed it. While it is asked again, `asking` holds. */
export type SilentWorkAgent = Readonly<{ key: string; name: string; sessionId?: string; sinceMs: number; asking: boolean }>;

/** What a Stop all left behind, from its own answers, until everyone of it goes on again. */
export type WorkStandstill = Readonly<{
    stoppedAtMs: number;
    /** The lead and every known helper stand still, so nothing starts until the person says so. */
    standsStill: boolean;
    keys: ReadonlySet<string>;
    stoppedCount: number;
    silent: readonly SilentWorkAgent[];
    /** Those a Go on reaches now. */
    waiting: readonly Readonly<{ key: string; name: string }>[];
    failures: readonly string[];
    /** Everything stands still only when every helper is known. */
    helpers: SessionReportsMembership;
}>;

/** A helper whose last turn failed and that a new message reaches. `outcome` is of this failure's own Try again. */
export type FailedWorkHelper = Readonly<{ key: string; outcome?: WorkGoOnOutcome }>;

/** One Try again for one failed turn. */
type FailedAttempt = Readonly<{ turnId: string | null; localId: string; outcome: WorkGoOnOutcome }>;

export type StoppedWorkHelper = Readonly<{ key: string; stoppedAtMs: number }>;

export type WorkStops = Readonly<{
    lead: SelectedWorkStopLead | null;
    /** Whether every helper of the lead is known here. */
    helpers: SessionReportsMembership;
    records: ReadonlyMap<string, WorkStopRecord>;
    stop: (targets: readonly SelectedWorkStopTarget[]) => void;
    /** Stops the lead with those under it, as one act: `keys` name helpers, the lead is its own. */
    stopAll: (keys: readonly string[]) => void;
    /** A Stop all is still being answered. */
    stoppingAll: boolean;
    standstill: WorkStandstill | null;
    retryable: (keys: readonly string[]) => readonly SelectedWorkStopTarget[];
    retry: (keys: readonly string[]) => void;
    stoppedHelpers: readonly StoppedWorkHelper[];
    goOnOutcomes: ReadonlyMap<string, WorkGoOnOutcome>;
    goOn: (keys: readonly string[]) => Promise<readonly WorkGoOnOutcome[]>;
    failedHelpers: ReadonlyMap<string, FailedWorkHelper>;
    /** Goes on with helpers that failed, the way Go on does after a Stop. */
    tryAgain: (keys: readonly string[]) => Promise<readonly WorkGoOnOutcome[]>;
}>;

const NO_STOPS: WorkStops = {
    lead: null, helpers: 'known', records: new Map(), stop: () => {}, stopAll: () => {}, stoppingAll: false, standstill: null, retryable: () => [], retry: () => {},
    stoppedHelpers: [], goOnOutcomes: new Map(), goOn: async () => [], failedHelpers: new Map(), tryAgain: async () => [],
};
const WorkStopsContext = React.createContext<WorkStops>(NO_STOPS);
const WorkStandstillContext = React.createContext<WorkStandstill | null>(null);
const executeAction = createFrontDoorActionExecute();
const RESUME_SETTINGS = ['backendEnabledByTargetKey'] as const;

function readWorkSessionRecord(lead: SelectedWorkStopLead, item: WorkItem | undefined) {
    if (item?.kind !== 'session' || item.open.kind !== 'session') return null;
    const address = item.changeAddress;
    if (!address || address.leadSessionId !== lead.sessionId || address.expectedAccountId !== lead.expectedAccountId
        || address.target.serverId !== lead.serverId || address.target.sessionId !== item.open.sessionId) return null;
    const state = getStorage().getState();
    return readSessionRelationRecord(state.sessions, item.open.sessionId, lead.serverId, state.sessionListRowsByServerId) ?? null;
}

function readWorkSession(lead: SelectedWorkStopLead, item: WorkItem | undefined) {
    const input = readWorkSessionRecord(lead, item);
    return input ? readSessionPresentationControl(input) : null;
}

/** How the Crew and the chat name this agent. */
function readWorkAgentName(lead: SelectedWorkStopLead, item: WorkItem): string {
    const session = readWorkSession(lead, item);
    return session ? sessionNameInCrew(session, readSessionRolesV1(readSessionOwnerMetadataView(session)), lead.serverId) : item.title;
}

/** The lead has no row of its own; for a Stop it is one agent like its helpers. */
function leadWorkItem(lead: SelectedWorkStopLead, status: WorkStatusPresentation, canStop: boolean): WorkItem {
    const key = readWorkSessionKey(lead.sessionId);
    const { sessionId, serverId, expectedAccountId } = lead;
    return {
        key, kind: 'session', title: t('crews.lead'), agentId: null, facts: [], parentKey: null, level: 0, status, progress: null,
        open: { kind: 'session', sessionId },
        changeAddress: { leadSessionId: sessionId, expectedAccountId, target: { serverId, sessionId } },
        ...(canStop ? { stopAddress: { leadSessionId: sessionId, target: { key, serverId, expectedAccountId, kind: 'session', sessionId } } } : {}),
    };
}

export function readWorkSessionActionTarget(lead: SelectedWorkStopLead, item: WorkItem) {
    const session = readWorkSession(lead, item);
    return session ? createSessionActionTarget({ session, serverId: lead.serverId }) : null;
}

/** The Stop by a person its Session keeps until it goes on: what stands here again after a reload. */
function readStoredStop(lead: SelectedWorkStopLead, item: WorkItem | undefined): WorkStopRecord | null {
    if (item?.status.state !== 'stopped' || item.open.kind !== 'session') return null;
    const input = readWorkSessionRecord(lead, item);
    if (!input) return null;
    const atMs = readSessionPresentationPersonStopAtMs(input);
    if (atMs === undefined) return null;
    const { serverId, expectedAccountId } = lead;
    return {
        target: { key: item.key, kind: 'session', sessionId: item.open.sessionId, serverId, expectedAccountId }, status: 'done',
        atMs, leadSessionId: lead.sessionId,
    };
}

/** A row may show the Stop before its full Session is available for continuation. */
function isHeldByListName(lead: SelectedWorkStopLead, item: WorkItem | undefined): boolean {
    const input = readWorkSessionRecord(lead, item);
    return input !== null && 'record' in input && !input.baseSession?.metadata;
}

const readHelpers = (targets: readonly WorkGoOnTarget[]) => Promise.allSettled(targets.map(target =>
    sync.ensureSessionVisibleForMessageRoute(target.sessionId, { serverId: target.serverId, hydrateMessages: false })));

function readStoppedTarget(
    record: WorkStopRecord,
    lead: SelectedWorkStopLead,
    item: WorkItem | undefined,
    current?: ReturnType<typeof readWorkSession>,
): WorkGoOnTarget | null {
    const target = record.target;
    if (record.status === 'pending' || record.leadSessionId !== lead.sessionId || target.kind !== 'session'
        || item?.status.state !== 'stopped' || item.open.kind !== 'session'
        || target.sessionId !== item.open.sessionId || target.serverId !== lead.serverId
        || target.expectedAccountId !== lead.expectedAccountId) return null;
    const session = current === undefined ? readWorkSession(lead, item) : current;
    if (readSessionRestart(session) === 'unavailable') return null;
    const latestTurnId = session?.latestTurnId;
    if (record.stopTurnId && latestTurnId && record.stopTurnId !== latestTurnId) return null;
    return target;
}

function readFailedHelper(lead: SelectedWorkStopLead, item: WorkItem | undefined, resumeCapabilityOptions: ResumeCapabilityOptions | undefined) {
    if (item?.open.kind !== 'session' || readWorkItemGroupInput(item).lastAttempt !== 'failed') return null;
    const current = readWorkSession(lead, item);
    if (!current || readSessionRestart(current) === 'unavailable') return null;
    const session = createSessionActionTarget({ session: current, serverId: lead.serverId, resumeCapabilityOptions });
    // A failed turn leaves its agent running, where the message is enough. Once it ended for being idle, its list
    // name doesn't say whether it can go on: the press reads that first.
    const unread = !session.isActive && isHeldByListName(lead, item);
    if (!session.isOwnedByCurrentUser || session.isArchived || !(session.isActive || session.canResume || unread)) return null;
    const { serverId, expectedAccountId } = lead;
    const target: WorkGoOnTarget = { key: item.key, kind: 'session', sessionId: item.open.sessionId, serverId, expectedAccountId };
    return { target, session, unread, turnId: current.latestTurnId ?? null };
}

/** Asked and not answered yet; a Stop that waits for an approval stands in its row. */
function isBeingStopped(record: WorkStopRecord | undefined): boolean {
    return record?.status === 'pending' && record.code !== 'approval_request_created';
}

/** Confirmed, while its Session still runs with the Stop on it. The Stop goes from the Session once it is started again. */
function isStillEnding(lead: SelectedWorkStopLead, item: WorkItem | undefined, record: WorkStopRecord | undefined, goOn: WorkGoOnOutcome | undefined): boolean {
    if (record?.status !== 'done' || isGoingOn(goOn)) return false;
    const session = readWorkSession(lead, item);
    return session?.active === true && isSessionHeldByPersonStop(session);
}

/** Asked to go on, or gone on already: nothing more to press for it. */
function isGoingOn(outcome: WorkGoOnOutcome | undefined): boolean {
    return outcome?.status === 'pending' || outcome?.status === 'done';
}

function hasWorkingHelper(rows: ReadonlyMap<string, WorkItem>, except: ReadonlySet<string>): boolean {
    return [...rows.values()].some(item => !except.has(item.key)
        && (item.status.bucket === 'working' || item.status.bucket === 'needs_you'));
}

/** A pushed end settles a pending or lost reply only for the work originally asked to stop. */
function observeWorkStop(lead: SelectedWorkStopLead, item: WorkItem | undefined, record: WorkStopRecord): WorkStopRecord {
    if (!isBeingStopped(record) && record.status !== 'unconfirmed') return record;
    if (!item) return record;
    const { target } = record;
    if (target.kind === 'session') {
        const session = readWorkSession(lead, item);
        if (!session || session.id !== target.sessionId) return record;
        if (record.stopTurnId && session.latestTurnId && record.stopTurnId !== session.latestTurnId) {
            return record.status === 'unconfirmed' ? record : { ...record, status: 'unconfirmed' };
        }
        if (item.status.state !== 'stopped') return record;
    } else {
        if ((item.open.kind !== 'agent_activity' && item.open.kind !== 'workflow_run')
            || item.open.runId !== target.runId || item.status.bucket !== 'finished') return record;
    }
    return { ...record, status: 'done' };
}

/**
 * Once every agent of a Stop all has answered or is known not to. An agent that has not is named until it does, also
 * after the others went on.
 */
function readWorkStandstill(input: Readonly<{
    lead: SelectedWorkStopLead; keys: readonly string[];
    records: ReadonlyMap<string, WorkStopRecord>; rows: ReadonlyMap<string, WorkItem>;
    stoppedHelpers: readonly StoppedWorkHelper[]; goOnOutcomes: ReadonlyMap<string, WorkGoOnOutcome>; helpers: SessionReportsMembership;
}>): WorkStandstill | null {
    const { goOnOutcomes, keys, lead, records, rows } = input;
    const leadKey = readWorkSessionKey(lead.sessionId);
    const members = keys.flatMap(key => {
        const record = records.get(key);
        const item = rows.get(key);
        return record && item ? [{ key, item, record, view: readWorkStopView(item, record) }] : [];
    });
    if (!members.some(({ key }) => key === leadKey)) return null;
    const silent = members.flatMap(({ key, item, record, view }): SilentWorkAgent[] => {
        const asking = record.unansweredSinceMs !== undefined && isBeingStopped(record);
        return view?.kind === 'no_answer' || (view && asking)
            ? [{ key, name: readWorkAgentName(lead, item), ...(item.open.kind === 'session' ? { sessionId: item.open.sessionId } : {}), sinceMs: record.unansweredSinceMs ?? record.atMs, asking }] : [];
    });
    if (members.some(({ key, item, record }) => isStillEnding(lead, item, record, goOnOutcomes.get(key))
        || (isBeingStopped(record) && !silent.some(agent => agent.key === key)))) return null;
    const leadRecord = records.get(leadKey);
    const leadGoesOn = goOnOutcomes.get(leadKey)?.status;
    const standsStill = leadRecord !== undefined && rows.get(leadKey)?.status.state === 'stopped'
        && leadGoesOn !== 'pending' && leadGoesOn !== 'done'
        && !hasWorkingHelper(rows, new Set([leadKey, ...silent.map(({ key }) => key)]));
    const waiting = input.stoppedHelpers.flatMap(({ key }) => {
        const item = keys.includes(key) ? rows.get(key) : undefined;
        return item ? [{ key, name: readWorkAgentName(lead, item) }] : [];
    });
    if (!standsStill && silent.length === 0 && waiting.length === 0) return null;
    return {
        stoppedAtMs: leadRecord ? leadRecord.unansweredSinceMs ?? leadRecord.atMs : Math.min(...members.map(({ record }) => record.atMs)), standsStill, keys: new Set(keys),
        stoppedCount: members.filter(({ item }) => item.status.state === 'stopped').length,
        silent, waiting, helpers: input.helpers, failures: [...new Set(waiting.flatMap(({ key }) => describeGoOnFailure(goOnOutcomes.get(key)) ?? []))],
    };
}

/** What a failed helper's agent can do on its computer now, from the owner every Resume control reads. */
function FailedHelperResumeFacts(props: Readonly<{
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
    leadStatus?: WorkStatusPresentation | null;
    helpers?: SessionReportsMembership;
}>>) {
    const { binding, helpers = 'known', leadStatus, sessionId } = props;
    const lead = React.useMemo<SelectedWorkStopLead | null>(() => binding?.isCurrent() && sessionId
        ? { sessionId, serverId: binding.scope.serverId, expectedAccountId: binding.scope.accountId } : null, [binding, sessionId]);
    const leadCanStop = useSessionSelector(sessionId ?? '', binding?.scope.serverId,
        session => session !== null && readSessionCanStop(session));
    const rows = React.useMemo(() => {
        const row = lead && leadStatus ? leadWorkItem(lead, leadStatus, leadCanStop) : null;
        return row ? new Map(props.rows).set(row.key, row) : props.rows;
    }, [lead, leadCanStop, leadStatus, props.rows]);
    const [stoppedTogether, setStoppedTogether] = React.useState<readonly string[]>([]);
    const [ownRecords, setRecords] = React.useState<ReadonlyMap<string, WorkStopRecord>>(NO_STOPS.records);
    const [goOnOutcomes, setGoOnOutcomes] = React.useState<ReadonlyMap<string, WorkGoOnOutcome>>(NO_STOPS.goOnOutcomes);
    const [attempts, setAttempts] = React.useState<ReadonlyMap<string, FailedAttempt>>(new Map());
    const [resumeFacts, setResumeFacts] = React.useState<ReadonlyMap<string, ResumeCapabilityOptions>>(new Map());
    const onResumeFacts = React.useCallback((key: string, facts: ResumeCapabilityOptions) => {
        setResumeFacts(previous => previous.get(key) === facts ? previous : new Map(previous).set(key, facts));
    }, []);
    const currentRows = React.useRef(rows);
    currentRows.current = rows;
    const stopLines = React.useRef(new Set<PendingStopLine>());
    /** Who was known when a Stop all was pressed before all helpers were; null once it reached them all. */
    const knownAtStopAll = React.useRef<Readonly<{ known: Set<string>; line: PendingStopLine }> | null>(null);
    const latest = React.useRef(ownRecords);
    const latestGoOn = React.useRef(goOnOutcomes);
    const latestAttempts = React.useRef(attempts);
    const readCurrent = React.useCallback((key: string) => {
        const row = currentRows.current.get(key);
        return binding?.isCurrent() && lead && row ? readSelectedWorkStopTarget(row, lead) : null;
    }, [binding, lead]);
    /** One line in the lead's chat about what took effect. The lead itself is no helper of it. */
    const record = React.useCallback((kind: 'stopped' | 'stopped_all' | 'went_on' | 'went_on_all', keys: readonly string[]) => {
        if (!binding || !lead) return;
        const helpers = keys.flatMap(key => {
            const item = key === readWorkSessionKey(lead.sessionId) ? undefined : currentRows.current.get(key);
            return item ? [{ name: readWorkAgentName(lead, item), ...(item.open.kind === 'session' ? { sessionId: item.open.sessionId } : {}) }] : [];
        });
        if (helpers.length > 0 || kind === 'stopped_all' || kind === 'went_on_all') recordSessionWorkEvent({ lifetime: binding, leadSessionId: lead.sessionId, kind, helpers });
    }, [binding, lead]);
    const stop = React.useCallback((targets: readonly SelectedWorkStopTarget[], line: PendingStopLine = { all: false, keys: new Set() }) => {
        if (!lead) return;
        const asked = targets.flatMap(target => latest.current.get(target.key)?.status === 'pending'
            ? [] : resolveCurrentWorkStopTarget(target, readCurrent(target.key)) ?? []);
        if (asked.length === 0) return;
        for (const { key } of asked) line.keys.add(key);
        stopLines.current.add(line);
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
        let starting = true;
        fireAndForget(executeSelectedWorkStop({
            targets: asked,
            onOutcome: outcome => {
                if (!binding?.isCurrent()) return;
                const { key } = outcome.target;
                const previous = latest.current.get(key);
                // A pushed end or a newer turn can settle the record before the reply arrives.
                if (!starting && (previous?.status !== 'pending' || previous.target !== outcome.target)) return;
                const atMs = Date.now();
                const unansweredSinceMs = previous?.unansweredSinceMs ?? (outcome.status === 'unconfirmed' ? atMs : undefined);
                const next = new Map(latest.current);
                next.set(key, {
                    ...outcome, ...turns.get(outcome.target.key), atMs, leadSessionId: lead.sessionId,
                    ...(unansweredSinceMs === undefined || outcome.status === 'done' ? {} : { unansweredSinceMs }),
                });
                latest.current = next;
                setRecords(next);
            },
        }), { tag: 'WorkStopsProvider.stop' });
        starting = false;
    }, [binding, lead, readCurrent]);
    const stopAll = (keys: readonly string[]) => {
        if (!lead) return;
        const targets = [readWorkSessionKey(lead.sessionId), ...keys].flatMap(key => readCurrent(key) ?? []);
        setStoppedTogether(targets.map(target => target.key));
        const line: PendingStopLine = { all: true, keys: new Set() };
        knownAtStopAll.current = helpers === 'reading' ? { known: new Set(currentRows.current.keys()), line } : null;
        stop(targets, line);
    };
    // The same press reaches each helper that a later page brings in.
    React.useEffect(() => {
        const reading = knownAtStopAll.current;
        if (!reading) return;
        const { known, line } = reading;
        const late = [...rows.keys()].flatMap(key => known.has(key) ? [] : readCurrent(key) ?? []);
        for (const { key } of late) known.add(key);
        if (helpers !== 'reading') knownAtStopAll.current = null;
        if (late.length === 0) return;
        setStoppedTogether(previous => [...previous, ...late.map(({ key }) => key)]);
        stop(late, line);
    }, [helpers, readCurrent, rows, stop]);
    React.useEffect(() => {
        if (!lead || !binding?.isCurrent()) return;
        let observed: Map<string, WorkStopRecord> | undefined;
        for (const [key, result] of latest.current) {
            const next = observeWorkStop(lead, rows.get(key), result);
            if (next === result) continue;
            observed ??= new Map(latest.current);
            observed.set(key, next);
        }
        if (observed) {
            latest.current = observed;
            setRecords(observed);
        }
        for (const line of stopLines.current) {
            if (knownAtStopAll.current?.line === line) continue;
            const outcomes = [...line.keys].map(key => latest.current.get(key));
            if (outcomes.some(isBeingStopped)) continue;
            stopLines.current.delete(line);
            const stopped = outcomes.flatMap(result => result?.status === 'done' ? [result.target.key] : []);
            if (stopped.length === 0) continue;
            const everything = line.all && helpers === 'known' && stopped.length === line.keys.size
                && stopped.includes(readWorkSessionKey(lead.sessionId)) && !hasWorkingHelper(rows, line.keys);
            record(everything ? 'stopped_all' : 'stopped', everything ? [] : stopped);
        }
    }, [binding, helpers, lead, ownRecords, record, rows]);
    // What was answered here comes first; a Stop from before a reload is read from the Session it stopped.
    const storedStops = lead ? [...rows.values()].flatMap(item => ownRecords.has(item.key) ? [] : readStoredStop(lead, item) ?? []) : [];
    const records = storedStops.length === 0 ? ownRecords : new Map([...storedStops.map(record => [record.target.key, record] as const), ...ownRecords]);
    const leadKey = lead ? readWorkSessionKey(lead.sessionId) : null;
    const standing = [...records.keys()].filter(key => rows.get(key)?.status.state === 'stopped');
    // A lead that was stopped alone is its own chat's matter; with all its helpers it is a Stop all.
    const stoppedKeys = leadKey !== null && standing.includes(leadKey) && standing.length > 1
        && !hasWorkingHelper(rows, new Set([leadKey]))
        ? [...new Set([...stoppedTogether, ...standing])] : stoppedTogether;
    const retryable = (keys: readonly string[]) => retrySelectedWorkStopTargets(
        keys.flatMap(key => latest.current.get(key) ?? []),
        target => {
            const current = readCurrent(target.key);
            if (current?.kind !== 'session') return current;
            const session = lead && readWorkSession(lead, currentRows.current.get(target.key));
            const stopTurnId = latest.current.get(target.key)?.stopTurnId;
            return session && (session.latestTurnId ?? undefined) === stopTurnId ? current : null;
        },
    );
    const stoppedHelpers = lead ? [...records.values()].flatMap(record => {
        const key = record.target.key;
        const outcome = goOnOutcomes.get(key);
        return !isGoingOn(outcome) && readStoppedTarget(record, lead, rows.get(key))
            ? [{ key, stoppedAtMs: record.atMs }] : [];
    }) : [];
    const standstill = lead ? readWorkStandstill({ lead, keys: stoppedKeys, records, rows, stoppedHelpers, goOnOutcomes, helpers }) : null;
    const stoppingAll = standstill === null && stoppedTogether.some(key => isBeingStopped(records.get(key))
        || (lead !== null && isStillEnding(lead, rows.get(key), records.get(key), goOnOutcomes.get(key))));
    const goOn = async (keys: readonly string[]) => {
        if (!binding?.isCurrent() || !lead) return [];
        if (leadKey !== null && keys.includes(leadKey)) knownAtStopAll.current = null;
        const publish = (record: WorkStopRecord | undefined, outcome: WorkGoOnOutcome) => {
            if (!binding.isCurrent() || latest.current.get(outcome.target.key) !== record) return;
            latestGoOn.current = new Map(latestGoOn.current).set(outcome.target.key, outcome);
            setGoOnOutcomes(latestGoOn.current);
        };
        // Whoever does not go on stays named here, also when the Stop was read from before a reload.
        if (leadKey !== null && keys.includes(leadKey)) setStoppedTogether(stoppedKeys);
        const selected = [...new Set(keys)].flatMap(key => {
            const item = currentRows.current.get(key);
            const local = latest.current.get(key);
            const record = local ?? readStoredStop(lead, item);
            if (!record || isGoingOn(latestGoOn.current.get(key))) return [];
            const session = readWorkSession(lead, item);
            const target = readStoppedTarget(record, lead, item, session);
            if (!target) return [];
            return [{ record, target, local, unread: !session || session.metadataProjection === 'displayOnly' }];
        });
        if (selected.length === 0) return [];
        const pending = new Map(latestGoOn.current);
        for (const { target } of selected) pending.set(target.key, { target, status: 'pending' });
        latestGoOn.current = pending;
        setGoOnOutcomes(pending);
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const outcomes = await (async () => {
            const ids = selected.flatMap(({ target, unread }) => unread ? [target.sessionId] : []);
            const snapshots = ids.length > 0
                ? await sync.readSessionSnapshots(ids, binding, controller.signal).catch(() => null) : null;
            if (!binding.isCurrent()) return [];
            const resumeSettings = { backendEnabledByTargetKey: createScopedAccountSettingSource(binding.scope, 'backendEnabledByTargetKey').read() };
            let catalogRead: Promise<void> | undefined;
            return Promise.all(selected.map(async ({ record, target, local, unread }): Promise<WorkGoOnOutcome> => {
                const { key } = target;
                const item = currentRows.current.get(key);
                const settle = (outcome: WorkGoOnOutcome) => {
                    publish(local, outcome);
                    return outcome;
                };
                const current = unread ? snapshots?.get(target.sessionId) : readWorkSession(lead, item);
                if (unread && !current) return settle({ target, status: 'unconfirmed', code: 'session_unreadable' });
                const metadata = current ? readSessionOwnerMetadataView(current) : null;
                const hold = readSessionExplicitStopV1FromMetadata(metadata);
                const stoppedAt = projectPersonExplicitStopAtMs(hold);
                const cannotResume: WorkGoOnOutcome = { target, status: 'refused', code: 'resume_failed',
                    reason: t('session.participants.bulk.reasonCannotResume') };
                if (!current || !readStoppedTarget(record, lead, item, current)
                    || (!local ? stoppedAt !== record.atMs : hold !== null && stoppedAt === undefined)) {
                    return settle(cannotResume);
                }
                const agentId = resolveAgentIdFromSessionMetadata(metadata) ?? resolveAgentIdFromFlavor(metadata?.flavor ?? null);
                const machineId = resolveSessionMachineId(metadata);
                if (resolveConfiguredAcpBackendId({ metadata }) !== null && getAcpCatalogSnapshot(binding.scope)?.stale !== false) {
                    catalogRead ??= refreshAcpCatalog(binding.scope).catch(() => {});
                }
                const projection = agentId && machineId ? await loadDaemonMergedProjectionInputs({
                    machineId, serverId: target.serverId, accountLifetime: binding,
                    sections: RESUME_AGENT_PROJECTION_SECTIONS, signal: controller.signal,
                }).catch(() => null) : null;
                if (catalogRead) await catalogRead;
                if (!binding.isCurrent() || latest.current.get(key) !== local) return cannotResume;
                const session = createSessionActionTarget({ session: current, serverId: target.serverId,
                    resumeCapabilityOptions: buildResumeCapabilityOptions({ agentId, settings: resumeSettings,
                        acpCatalog: getAcpCatalogSnapshot(binding.scope), projection: projection?.pluginProjectionV2 }) });
                if (!session.canResume || !session.isOwnedByCurrentUser || session.isArchived) return settle(cannotResume);
                const continuation = record.continuation ?? (!local && current.latestTurnStatus === 'cancelled'
                    ? { localId: randomUUID(), message: t('stepIn.goOnMessage') } : undefined);
                const { outcome, closed } = await sendGoOn(target, session, continuation);
                publish(local, outcome);
                if (binding.isCurrent() && latest.current.get(key) === local && continuation && (!local || closed)) {
                    latest.current = new Map(latest.current).set(key, {
                        ...record, stopTurnId: current.latestTurnId ?? undefined,
                        continuation: closed ? { ...continuation, localId: randomUUID() } : continuation,
                    });
                    setRecords(latest.current);
                }
                return outcome;
            }));
        })().finally(() => retirement.dispose());
        const wentOn = outcomes.filter(({ status }) => status === 'done').map(({ target }) => target.key);
        if (wentOn.includes(readWorkSessionKey(lead.sessionId))) {
            // Everybody but those that never confirmed the Stop, or that did not start.
            record('went_on_all', [...new Set([...(standstill?.silent.map(({ key }) => key) ?? []), ...outcomes.filter(({ status }) => status !== 'done').map(({ target }) => target.key)])]);
        } else record('went_on', wentOn);
        return outcomes;
    };
    const failedHelpers = lead ? new Map([...rows.values()].flatMap(item => {
        const failed = readFailedHelper(lead, item, resumeFacts.get(item.key));
        const attempt = attempts.get(item.key);
        return failed ? [[item.key, { key: item.key, ...(attempt?.turnId === failed.turnId ? { outcome: attempt.outcome } : {}) }] as const] : [];
    })) : NO_STOPS.failedHelpers;
    const tryAgain = async (keys: readonly string[]) => {
        if (!binding?.isCurrent() || !lead) return [];
        const wentOn: string[] = [];
        const outcomes = await Promise.all([...new Set(keys)].map(async key => {
            const failed = readFailedHelper(lead, currentRows.current.get(key), resumeFacts.get(key));
            if (!failed) return [];
            const { target, turnId } = failed;
            const previous = latestAttempts.current.get(key);
            const same = previous?.turnId === turnId ? previous : undefined;
            if (same?.outcome.status === 'pending' || same?.outcome.status === 'done') return [same.outcome];
            // One failure is answered by one message, also when its first reply was lost.
            const localId = same?.localId ?? randomUUID();
            const publish = (outcome: WorkGoOnOutcome, nextId = localId) => {
                if (!binding.isCurrent()) return;
                latestAttempts.current = new Map(latestAttempts.current).set(key, { turnId, localId: nextId, outcome });
                setAttempts(latestAttempts.current);
            };
            publish({ target, status: 'pending' });
            let { session } = failed;
            if (failed.unread) {
                await readHelpers([target]);
                if (!binding.isCurrent()) return [];
                const item = currentRows.current.get(key);
                const read = item && !isHeldByListName(lead, item) ? readWorkSessionActionTarget(lead, item) : null;
                if (!read) {
                    const outcome: WorkGoOnOutcome = { target, status: 'unconfirmed', code: 'session_unreadable' };
                    publish(outcome);
                    return [outcome];
                }
                session = read;
            }
            const { outcome, closed } = await sendGoOn(target, session, { localId, message: t('stepIn.goOnMessage') });
            publish(outcome, closed ? randomUUID() : localId);
            if (outcome.status === 'done') wentOn.push(key);
            return [outcome];
        }));
        record('went_on', wentOn);
        return outcomes.flat();
    };
    return (
        <WorkStopsContext.Provider value={{ lead, helpers, records, stop, stopAll, stoppingAll, standstill, retryable, retry: keys => stop(retryable(keys)), stoppedHelpers, goOnOutcomes, goOn, failedHelpers, tryAgain }}>
            {lead ? [...rows.values()].map(item => item.open.kind === 'session' && readWorkItemGroupInput(item).lastAttempt === 'failed' ? (
                <FailedHelperResumeFacts key={`failed:${item.key}`} itemKey={item.key} sessionId={item.open.sessionId} serverId={lead.serverId} onFacts={onResumeFacts} />
            ) : null) : null}
            <WorkStandstillContext.Provider value={standstill}>
                {props.children}
            </WorkStandstillContext.Provider>
        </WorkStopsContext.Provider>
    );
}

export function useWorkStandstill(): WorkStandstill | null {
    return React.useContext(WorkStandstillContext);
}

export function useWorkStops(): WorkStops {
    return React.useContext(WorkStopsContext);
}
