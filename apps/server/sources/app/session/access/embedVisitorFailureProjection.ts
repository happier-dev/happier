import type { FastifyRequest } from 'fastify';
import { normalizeLegacyAgentVocabularySessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, PERSISTED_TRANSCRIPT_READ_ACTION_IDS_V1, SESSION_STORED_CONVERSATION_READ_ACTION_IDS_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantActionAllowedV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ComposerOptionsInputV1Schema, projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed/embedSessionOptionsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { projectSessionSharedMetadataV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { SESSION_INPUT_AUTHORITY_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { isSessionReactionWakeAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import {
    classifyVisitorTranscriptEvent, isAlwaysHiddenVisitorTranscriptEventLocalId, isRawTranscriptEventRecord, readStoredRawTranscriptEvent, type AgentEvent,
} from '@happier-dev/session-core/raw';
import { readSessionStopTranscriptRecordV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { isPublicLinkOmittedSessionEventLocalId, isSessionAllowedActionEventLocalId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import {
    readSessionTransitionDivider, SESSION_AGENT_TRANSITION_DIVIDER_LOCAL_ID_PREFIX, SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE,
    SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY, SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE,
} from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readSessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import { classifyWorkerUpdateEventV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { projectSessionRuntimeIssueForVisitorV1 } from '@happier-dev/protocol/sessions/control/visitorRuntimeIssueV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/spawnSession';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { readStoredSessionInputAdmissionReceipt } from '../messages/storedSessionInputAdmissionReceipt';
import { readEmbedVisitorSender } from './sessionAccessAuthentication';

/**
 * The Session view that Home sends to an Embed visitor in HTTP answers and live updates.
 */
type Row = Readonly<Record<string, unknown>>;

function isRow(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Changes `row[key]` where the row has it. */
function at(row: Row, key: string, project: (value: unknown) => unknown): Row {
    return row[key] === undefined || row[key] === null ? row : { ...row, [key]: project(row[key]) };
}

const within = (project: (row: Row) => Row) => (value: unknown): unknown => isRow(value) ? project(value) : value;
const each = (project: (row: Row) => Row) => (value: unknown): unknown => Array.isArray(value) ? value.map(within(project)) : value;

/** A failure this Home can't read isn't shown to a visitor either. */
function projectIssue(value: unknown): unknown {
    const issue = SessionRuntimeIssueV1Schema.safeParse(value);
    return issue.success ? projectSessionRuntimeIssueForVisitorV1(issue.data) : undefined;
}

const projectTurn = (turn: Row): Row => at(turn, 'lastRuntimeIssue', projectIssue);

/** The model and permission choices leave Home only for a visitor who may change them, as the page itself keeps them. */
const projectOwnerMetadata = (grant: ApiTokenGrantV1) => within(envelope => envelope.t === 'plain' && isRow(envelope.v)
    ? { t: 'plain', v: { v: envelope.v.v, runtime: projectComposerOptionsInputV1(envelope.v.runtime, grant) } }
    : envelope);

const projectDisplay = within(display => {
    if (!isRow(display.owner) || display.owner.t !== 'plain') return display;
    const { owner: _owner, ...shared } = display;
    return shared;
});

/** A live document wraps its value and revision. An HTTP Session carries the value directly. */
function projectDocument(value: unknown, projectValue: (value: unknown) => unknown): unknown {
    return isRow(value) && 'value' in value ? { ...value, value: projectValue(value.value) } : projectValue(value);
}

/** Retained layout-0 plaintext documents are JSON objects. Ciphertext stays opaque. */
function projectLegacyPlainDocument(value: unknown, project: (row: Row) => Row): unknown {
    if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return value;
    let decoded: unknown;
    try {
        decoded = JSON.parse(value);
    } catch {
        return value;
    }
    return isRow(decoded) ? JSON.stringify(project(decoded)) : value;
}

const StoredComposerOptionsInputV1Schema = createStoredReadSchema(ComposerOptionsInputV1Schema);

const projectLegacyMetadata = (grant: ApiTokenGrantV1) => (row: Row): Row => {
    const metadata = normalizeLegacyAgentVocabularySessionMetadata(row);
    const composer = StoredComposerOptionsInputV1Schema.safeParse(metadata);
    return {
        ...projectSessionSharedMetadataV1({ metadata, sourceMetadataLayoutVersion: 0 }),
        ...projectComposerOptionsInputV1(composer.data, grant),
    };
};

function projectLegacyAgentState(row: Row): Row {
    const state = AgentStateSchema.safeParse(row);
    if (!state.success) return {};
    // The retained layout still uses its permission ledger and live composer state.
    const { requests, completedRequests, controlledByUser, localControl, capabilities, workStatus, nativeCatalogChangesV1 } = state.data;
    return { requests, completedRequests, controlledByUser, localControl, capabilities, workStatus, nativeCatalogChangesV1 };
}

/**
 * Also the body of a live Session or Pending update, which carries the same fields. `forWriter` keeps the stored documents
 * whole for the owner's computer: it writes them back changed, and Home compares them with what it stored.
 */
const projectSession = (grant: ApiTokenGrantV1, forWriter = false) => (session: Row): Row => {
    // Whom else the owner shares it with, and in which Team it is, is the owner's own.
    const { primaryTeamId: _team, ...visible } = session;
    const kept = at(at(at(visible, 'lastRuntimeIssue', projectIssue),
        'pendingActivationFailureDetails', within(({ reason }) => ({ reason }))),
        'effectiveAccess', within(({ audienceContext: _audience, primaryTeamId: _primaryTeam, ...access }) => access));
    if (forWriter) return kept;
    // Which shared model it runs on, and through which Team, is the owner's own too.
    const { acceptedTeamCredentialBinding: _binding, ...projected } = kept;
    if (session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
        const owner = at(projected, 'ownerMetadata', value => projectDocument(value, projectOwnerMetadata(grant)));
        const display = at(owner, 'displayProjectionV1', projectDisplay);
        // Current-layout Embed approvals come from shared metadata and the transcript.
        return at(display, 'agentState', value => projectDocument(value, () => null));
    }
    if (session.encryptionMode === 'e2ee' || (session.metadataLayoutVersion !== undefined && session.metadataLayoutVersion !== 0)) return projected;
    return at(at(projected, 'metadata', value => projectDocument(value, plain => projectLegacyPlainDocument(plain, projectLegacyMetadata(grant)))),
        'agentState', value => projectDocument(value, plain => projectLegacyPlainDocument(plain, projectLegacyAgentState)));
};

const projectReplyProgress = (progress: Row): Row => at(progress, 'outcome', within(outcome => at(outcome, 'runtimeIssueV1', projectIssue)));

/** The host's own row about a failed turn. An encrypted one is sealed with the key the visitor's page holds; Home can't read it. */
function projectFailureRow(record: Row): Row {
    const meta = record.meta;
    if (!isRow(meta) || meta.source !== 'runtime' || (meta.runtimeIssueCode === undefined && meta.runtimeIssueV1 === undefined)) return record;
    const {
        runtimeIssueV1, runtimeIssueCode: _code, runtimeIssueSource: _source, runtimeIssueProvider: _provider,
        runtimeIssueRequestErrorCode: _requestErrorCode, runtimeIssueProviderTurnId: _providerTurnId, runtimeRefusedToolV1: _refusedTool, ...rest
    } = meta;
    const issue = SessionRuntimeIssueV1Schema.safeParse(runtimeIssueV1);
    const reduced = issue.success ? projectSessionRuntimeIssueForVisitorV1(issue.data) : undefined;
    return {
        ...at(record, 'content', within(content => at(content, 'data', within(data =>
            data.type === 'message' && typeof data.message === 'string' ? { ...data, message: 'The answer failed.' } : data)))),
        meta: { ...rest, runtimeIssueCode: reduced?.code ?? 'answer_failed', ...(reduced ? { runtimeIssueV1: reduced } : {}) },
    };
}

/**
 * Keep a durable sequence position even when its event has no display. Catch-up and
 * older-page loading both stop on an empty page, and a revision must replace its old row.
 */
const emptyEvent = { type: 'message', message: '' } as const;
// Keep the stored position without inserting a conversational row.
const emptyUsageEvent: AgentEvent = {
    type: 'mcp-binding-usage',
    usage: {
        v: 1, evidenceId: 'visitor', sessionId: 'visitor', turnId: 'visitor',
        observedAtMs: 0, window: { startMs: 0, endMs: 0 }, coverage: 'partial', bindings: [],
    },
};

function projectVisibleEvent(event: AgentEvent, localId: string | null): AgentEvent {
    switch (event.type) {
        case 'message': {
            const stop = readSessionStopTranscriptRecordV1(event);
            if (stop) {
                const { v, status, rule, at } = stop;
                return { ...emptyEvent, sessionStopV1: { v, status, rule, at } };
            }
            const divider = readSessionTransitionDivider({ event, localId });
            if (divider?.v === 1) {
                return { type: 'message', message: SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE,
                    [SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY]: {
                        v: 1, fromAgentId: divider.fromAgentId, toAgentId: divider.toAgentId, sourceCutoffSeqInclusive: 0,
                    } };
            }
            if (divider?.v === 2) {
                const { v, kind, agentId, from, to } = divider;
                return { type: 'message', message: SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE,
                    [SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY]: { v, kind, agentId,
                        from: { source: 'native', agentTargetKey: agentId, modelId: from.modelId },
                        to: { source: 'native', agentTargetKey: agentId, modelId: to.modelId },
                    } };
            }
            if (event.message === SESSION_FOLLOW_WAKE_EVENT_MESSAGE) return { type: 'message', message: event.message };
            const invocation = readSessionMessageInvocationV1(event);
            return invocation ? { type: 'message', message: event.message, sessionMessageInvocationV1: invocation } : emptyEvent;
        }
        case 'runtime-config-outcome': {
            const { type, status, timing, changes } = event;
            return { type, status, timing, runtime: 'runtime', message: 'Runtime configuration changed.',
                changes: changes?.map(({ key, effective, requested }) => key === 'sessionMode'
                    ? { key, effective, requested } : { key, effective: effective ?? requested }) };
        }
        case 'context-compaction': {
            const { type, lifecycleId, phase, trigger, continuation, pauseReason, tokenCountSource, tokenCountBefore, tokenCountAfter } = event;
            return { type, lifecycleId, phase, trigger, continuation, pauseReason,
                ...(trigger === 'idle' && tokenCountSource === 'providerReported' ? { tokenCountSource, tokenCountBefore, tokenCountAfter } : {}) };
        }
        case 'switch': return { type: event.type, mode: event.mode };
        case 'task-lifecycle': return { type: event.type, event: event.event, cause: event.cause };
        case 'ready': return { type: event.type };
        case 'worker-report': return { type: event.type, summary: event.summary };
        case 'worker-update': {
            const { update } = event;
            const issue = update.runtimeIssueV1 && projectSessionRuntimeIssueForVisitorV1(update.runtimeIssueV1);
            const { followMatches, followInputLocalId, followWakeEventLocalId } = event;
            const { runtimeIssueV1: _issue, result, ...fields } = update;
            if ('directionReport' in fields) delete fields.directionReport;
            if ('meantFor' in fields) delete fields.meantFor;
            if ('executionRunOutcome' in fields) delete fields.executionRunOutcome;
            const pointer = fields.transcriptPointer;
            if (pointer?.kind === 'session') fields.transcriptPointer = { kind: pointer.kind, sessionId: pointer.sessionId };
            if (pointer?.kind === 'workflow_run') fields.transcriptPointer = { kind: pointer.kind, runId: pointer.runId };
            const visibleResult = !update.runtimeIssueV1 && classifyWorkerUpdateEventV1(update) !== 'failed_or_stopped';
            return { type: event.type, followMatches, followInputLocalId, followWakeEventLocalId,
                update: { ...fields, ...(visibleResult ? { result } : {}), ...(issue ? { runtimeIssueV1: issue } : {}) } };
        }
        case 'goal-changed': return { type: event.type };
        default: return emptyEvent;
    }
}

function readTranscriptEventProjection(raw: Parameters<typeof readStoredRawTranscriptEvent>[0] | null, localId: string | null) {
    const event = raw ? readStoredRawTranscriptEvent(raw) : null;
    const visibility = event ? classifyVisitorTranscriptEvent(event, localId) : 'hidden';
    const data = event?.type === 'mcp-binding-usage' || event?.type === 'prompt-composition' ? emptyUsageEvent
        : event && visibility === 'visible' ? projectVisibleEvent(event, localId)
        : visibility === 'waiting' || visibility === 'settled' ? { ...emptyEvent, visitorWaitV1: visibility } : emptyEvent;
    return { data, visibility, raw: { role: 'agent', content: { type: 'event', id: '', data } } };
}

function projectTranscriptEvent(message: Row, event: NonNullable<ReturnType<typeof readVisitorTranscriptEvent>>): Row {
    const { data, raw: projectedRaw } = readTranscriptEventProjection(event.raw, event.localId);
    const divider = SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY in data;
    const wake = data.type === 'message' && data.message === SESSION_FOLLOW_WAKE_EVENT_MESSAGE;
    return {
        ...keep('id', 'seq', 'messageRole', 'attentionImpact', 'createdAt', 'updatedAt')(message),
        localId: divider ? SESSION_AGENT_TRANSITION_DIVIDER_LOCAL_ID_PREFIX + (typeof message.id === 'string' ? message.id : '') : wake ? event.localId : null,
        ...(wake ? keep('followDeliveryProjection')(message) : {}),
        ...(message.accountActor === undefined ? {} : { accountActor: null }),
        content: { t: 'plain', v: projectedRaw },
    };
}

function readVisitorTranscriptEvent(message: Row) {
    const { content } = message;
    if (!isRow(content)) return null;
    const localId = typeof message.localId === 'string' ? message.localId : null;
    if (content.t === 'encrypted') {
        return message.messageRole === 'event'
            && (isSessionAllowedActionEventLocalId(localId) || isAlwaysHiddenVisitorTranscriptEventLocalId(localId))
            ? { raw: null, localId } : null;
    }
    if (content.t !== 'plain') return null;
    if (isRawTranscriptEventRecord(content.v)) return { raw: content.v, localId };
    // A recorded notice can still carry an older or unfamiliar body. For readable
    // events, use the visitor decision above so that waits and dividers still show.
    return message.messageRole === 'event' && isPublicLinkOmittedSessionEventLocalId(localId)
        ? { raw: null, localId } : null;
}

function projectVisitorRawMessage(message: Row): Row {
    return at(projectFailureRow(message), 'meta', within(meta => {
        const authority = meta[SESSION_INPUT_AUTHORITY_META_KEY];
        const provenance = meta[SESSION_MESSAGE_PROVENANCE_META_KEY];
        if (isRow(authority) && 'actionRequestAttributionV1' in authority) {
            // The frame shows protected presentation, such as a returned answer, without the Action requester.
            const { actionRequestAttributionV1: _requester, ...presentation } = authority;
            meta = { ...meta, [SESSION_INPUT_AUTHORITY_META_KEY]: presentation };
        }
        if (isRow(provenance) && provenance.kind === 'happierApp' && isRow(provenance.actor) && provenance.actor.kind === 'person') {
            const { [SESSION_MESSAGE_PROVENANCE_META_KEY]: _person, ...presentation } = meta;
            return presentation;
        }
        return meta;
    }));
}

function projectOrdinaryVisitorMessage(message: Row): Row {
    // An encrypted event can't be read here; like a readable one, it doesn't tell the visitor who sent it.
    const named = message.messageRole === 'event' && message.accountActor !== undefined ? { ...message, accountActor: null } : message;
    const projected = projectMessage(named, projectVisitorRawMessage);
    if (!('inputAdmissionReceipt' in projected)) return projected;
    const { inputAdmissionReceipt, ...shown } = projected;
    const receipt = readStoredSessionInputAdmissionReceipt(inputAdmissionReceipt);
    if (isSessionReactionWakeAdmissionV1(receipt)) {
        const { v, issuer, actorAccountId, sessionRelationship, eventKind } = receipt;
        return { ...shown, inputAdmissionReceipt: { v, issuer, actorAccountId, sessionRelationship, eventKind } };
    }
    const content = shown.content;
    const raw = isRow(content) && content.t === 'plain' && isRow(content.v) ? content.v : null;
    // A picture retry checks the admitted sender and exact uploads on the visitor's earlier input.
    if (receipt?.issuer === 'authenticatedAccount' && receipt.sentByEmbedVisitor
        && isRow(raw?.meta) && HOME_PICTURE_UPLOAD_IDS_META_KEY in raw.meta) {
        const { v, issuer, actorAccountId, sessionRelationship } = receipt;
        return { ...shown, inputAdmissionReceipt: { v, issuer, actorAccountId, sessionRelationship } };
    }
    return shown;
}

function projectVisitorMessage(message: Row): Row {
    const event = readVisitorTranscriptEvent(message);
    return event ? projectTranscriptEvent(message, event) : projectOrdinaryVisitorMessage(message);
}

export function needsFullVisitorTranscriptMessage(message: unknown): boolean {
    return isRow(message) && readVisitorTranscriptEvent(message) !== null;
}

function projectPlainMessageContent(row: Row, projectRaw: (record: Row) => Row): Row {
    return at(row, 'content', within(content => content.t === 'plain' ? at(content, 'v', within(projectRaw)) : content));
}

function projectMessage(message: Row, projectRaw = projectFailureRow): Row {
    const row = at(at(at(message, 'turn', within(projectTurn)), 'inputDeliveryIssue', projectIssue),
        'notDelivered', within(facts => at(facts, 'runtimeIssueV1', projectIssue)));
    return projectPlainMessageContent(row, projectRaw);
}

function projectPending(row: Row): Row {
    return at(at(row, 'deliveryStatus', within(status => at(status, 'runtimeIssueV1', projectIssue))),
        'failure', within(({ code }) => ({ code })));
}

function projectVisitorPending(row: Row): Row {
    const projected = projectPlainMessageContent(projectPending(row), projectVisitorRawMessage);
    // Limited input has its own queue and refusal state. The owner cannot be shown as its author.
    return projected.sentWithLimitedAccess === true ? { ...projected, authorAccountId: null, accountActor: null } : projected;
}

/** A Home answer for this request. Everybody but an Embed's visitor gets it as it is. */
export function projectHttpAnswerForRequester<T>(
    request: Partial<Pick<FastifyRequest, 'apiTokenPrincipal' | 'externalActionExecutionAuthorized'>>, answer: T): T {
    if (!request.apiTokenPrincipal || !readEmbedVisitorSender(request.apiTokenPrincipal) || !isRow(answer)) return answer;
    let projected: Row = answer;
    // Only the owner's computer signs a request; the visitor gets the result of its Action.
    const forWriter = request.externalActionExecutionAuthorized === true;
    projected = at(projected, 'session', within(projectSession(request.apiTokenPrincipal.grant, forWriter)));
    projected = at(projected, 'sessions', each(projectSession(request.apiTokenPrincipal.grant)));
    projected = at(projected, 'turns', each(projectTurn));
    projected = at(projected, 'externalShareableSnapshot', within(snapshot => at(snapshot, 'turns', each(projectTurn))));
    const projectTranscriptMessage = forWriter ? projectMessage : projectVisitorMessage;
    const projectPendingMessage = forWriter ? projectPending : projectVisitorPending;
    projected = at(projected, 'message', within(projectTranscriptMessage));
    projected = at(projected, 'messages', each(projectTranscriptMessage));
    projected = at(projected, 'pending', value => Array.isArray(value) ? each(projectPendingMessage)(value) : within(projectPendingMessage)(value));
    // A reply read, alone or as the end of a wait, and the list of open ones.
    projected = at(projected, 'progress', within(projectReplyProgress));
    projected = at(projected, 'reply', within(reply => at(reply, 'progress', within(projectReplyProgress))));
    projected = at(projected, 'entries', each(entry => at(entry, 'progress', within(projectReplyProgress))));
    return projected as T;
}

const keep = (...keys: readonly string[]) => (row: Row): Row =>
    Object.fromEntries(keys.flatMap(key => row[key] === undefined ? [] : [[key, row[key]]]));

/** Only the owner can go on from these. The frame decides that from the code, and the first two stand beside a more general one. */
const OWNER_CAUSES: readonly unknown[] = ['codex_continuation_unreachable', 'AGENT_RESUME_PROVIDER_STATE_MISSING',
    CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired];

/** Why a Session didn't start. The page explains the code; the rest names the owner's folders, computers and accounts. */
function projectStartFailure(value: unknown): Row {
    const detail = normalizeSpawnSessionErrorDetail(value);
    const launch = detail?.kind === 'launch_error' ? detail : undefined;
    const cause = detail?.kind === 'connected_service_resume_unreachable' ? detail.reason
        : launch?.code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT ? undefined : launch?.uxDiagnostic?.code;
    const reduced = { kind: 'launch_error', code: OWNER_CAUSES.includes(cause) ? cause : readSpawnSessionRefusalCode(detail),
        message: 'The Session could not start.', ...(launch?.policyPath === undefined ? {} : { policyPath: launch.policyPath }),
        // That no account in the owner's pool can run it, without naming one.
        ...(launch?.connectedAccountPool ? { connectedAccountPool: { serviceId: launch.connectedAccountPool.serviceId, excluded: [] } } : {}) };
    return SessionSpawnLaunchErrorV1Schema.safeParse(reduced).success ? reduced : { ...reduced, code: 'resume_failed' };
}

/** A refused new chat. Its launch keeps the producer's own code, which has to match the refusal's. */
const projectSpawnRefusal = (refusal: Row): Row => at(at(at(
    keep('type', 'code', 'reason', 'retryable', 'sessionId', 'effectAttempted', 'agentId', 'failureCause', 'details', 'launchError', 'providerError')(refusal),
    'details', within(keep('kind', 'operation', 'component', 'reason'))),
    'launchError', within(launch => ({ ...projectStartFailure(launch), code: launch.code }))),
    'providerError', within(keep('v', 'code', 'retryable', 'action')));

const projectStartDetails = (details: Row): Row => at(keep('errorDetail')(details), 'errorDetail', projectStartFailure);

/** The failure details a visitor keeps, by Action. Any other failure tells its code alone. */
const FAILURE_DETAILS: Readonly<Record<string, (details: Row) => Row>> = {
    [SESSION_OPEN_ACTION_ID_V1]: projectStartDetails,
    [SESSION_MESSAGE_SEND_ACTION_ID_V1]: projectStartDetails,
    [SESSION_SPAWN_NEW_ACTION_ID_V1]: details => details.type === 'error' ? projectSpawnRefusal(details) : {},
    // Which model runs and which one was asked for: the page offers the restart from it.
    [SESSION_MODEL_SET_ACTION_ID_V1]: keep('status', 'activeSelection', 'requestedSelection', 'unsavedIntent'),
    // The answer arrived and only its extra step failed: the page offers that step again, not the answer.
    [SESSION_PERMISSION_RESPOND_ACTION_ID_V1]: keep('answered', 'followUp', 'kind', 'artifactId', 'actionId'),
    'transcript.follow': keep('retryAfterMs'),
};

const projectTurnFailure = within(turn => at(turn.kind === 'failed' && typeof turn.message === 'string'
    ? { ...turn, message: 'The answer failed.' } : turn, 'runtimeIssueV1', projectIssue));

/** What the approved Action came to. */
const projectApproved = (row: Row): Row => at(row, 'execution', within(({ error, ...execution }) =>
    error === undefined || execution.errorCode === undefined ? execution : { ...execution, error: execution.errorCode }));

const TRANSCRIPT_READ_ACTIONS: ReadonlySet<string> = new Set([
    ...SESSION_STORED_CONVERSATION_READ_ACTION_IDS_V1, ...PERSISTED_TRANSCRIPT_READ_ACTION_IDS_V1,
]);

function projectTranscriptReadItems(items: unknown): unknown {
    if (!Array.isArray(items)) return items;
    return items.flatMap(item => {
        if (!isRow(item)) return [item];
        const event = readVisitorTranscriptEvent(item);
        if (event) return [projectTranscriptEvent(item, event)];
        if (isRawTranscriptEventRecord(item.raw)) {
            const projected = readTranscriptEventProjection(item.raw, null);
            if (projected.visibility === 'hidden') return [];
            return [{ ...keep('id', 'seq', 'createdAt', 'storedMessageRole', 'semanticRole', 'role', 'kind')(item),
                raw: projected.raw }];
        }
        // A compact read has discarded the event subtype and may have copied the event's prose.
        return item.kind === 'event' ? [] : [projectOrdinaryVisitorMessage(at(item, 'raw', within(projectVisitorRawMessage)))];
    });
}

export function projectTranscriptReadResultForEmbedVisitor<T>(actionId: string, result: T): T {
    return TRANSCRIPT_READ_ACTIONS.has(actionId) && isRow(result)
        ? at(at(result, 'items', projectTranscriptReadItems), 'messages', projectTranscriptReadItems) as T
        : result;
}

function projectResult(actionId: string, result: Row): Row {
    result = projectTranscriptReadResultForEmbedVisitor(actionId, result);
    if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) return result.type === 'error' ? projectSpawnRefusal(result) : result;
    if (actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1) return projectApproved(result);
    if (actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1) return at(result, 'request', within(projectApproved));
    let projected = at(at(at(result, 'startFailure', projectStartFailure), 'errorDetail', projectStartFailure), 'runtimeIssueV1', projectIssue);
    for (const key of ['outcome', 'settlementResult', 'result']) projected = at(projected, key, projectTurnFailure);
    projected = at(projected, 'reply', within(reply => at(reply, 'progress', within(projectReplyProgress))));
    // One answer for each Session it was sent to.
    return at(projected, 'results', each(entry => at(entry, 'result', within(projectExecution(actionId)))));
}

const projectExecution = (actionId: string) => (execution: Row): Row => {
    if (execution.ok !== false) return at(execution, 'result', within(result => projectResult(actionId, result)));
    const details = isRow(execution.details) && Object.hasOwn(FAILURE_DETAILS, actionId) ? FAILURE_DETAILS[actionId](execution.details) : {};
    return { ...keep('ok', 'errorCode', 'effectAttempted', 'requestId', 'failureCause')(execution), error: execution.errorCode,
        ...(Object.keys(details).length > 0 ? { details } : {}) };
};

/** What the owner's computer answered to an Action. Its words can hold a program's own output, so a visitor gets the codes. */
export function projectActionAnswerForRequester<T extends Row & Readonly<{ actionId: string }>>(
    request: Partial<Pick<FastifyRequest, 'apiTokenPrincipal' | 'externalActionExecutionAuthorized'>>, answer: T): T {
    return readEmbedVisitorSender(request.apiTokenPrincipal) && request.externalActionExecutionAuthorized !== true
        ? at(answer, 'execution', within(projectExecution(answer.actionId))) as T : answer;
}

/** A live Run in the Session, without the owner's accounts, limits and profile. Its error's own code can name a limit too. */
export function projectExecutionRunUpdateForVisitor(payload: Row): Row {
    return at(payload, 'run', within(({ resolvedSelection: _selection, requestedConfiguration: _requested, requestedSpeed: _speed, sideQuestionEffectiveModelId: _sideModel,
        connectedServicesDefaultWarning: _warning, startContentOmissions: _startContent, usageLimitRecovery: _limit,
        profileId: _profile, profileSourceCustody: _custody, launchOrigin: _origin, ...run }) => at(run, 'error', within(error => {
        const issue = SessionRuntimeIssueV1Schema.safeParse(error.runtimeIssueV1);
        const reduced = issue.success ? projectSessionRuntimeIssueForVisitorV1(issue.data) : undefined;
        return { code: reduced?.code ?? 'answer_failed', ...(reduced ? { runtimeIssueV1: reduced } : {}) };
    }))));
}

/** Visitors with the same choices read the same live update. */
export const readVisitorChoicesKey = (grant: ApiTokenGrantV1): string => JSON.stringify(
    [SESSION_MODEL_SET_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1].map(action => isApiTokenGrantActionAllowedV1(grant, action)));

/** The body of a live Session update for an Embed's visitor. */
export function projectSessionUpdateBodyForVisitor(body: Row, grant: ApiTokenGrantV1): Row {
    switch (body.t) {
        case 'update-session':
        case 'pending-changed':
            return projectSession(grant)(body);
        case 'new-message':
        case 'message-updated':
            return at(body, 'message', within(projectVisitorMessage));
        default:
            return body;
    }
}
