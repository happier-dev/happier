import type { FastifyRequest } from 'fastify';
import { normalizeLegacyAgentVocabularySessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantActionAllowedV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ComposerOptionsInputV1Schema, projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed/embedSessionOptionsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { projectSessionSharedMetadataV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { projectSessionRuntimeIssueForVisitorV1 } from '@happier-dev/protocol/sessions/control/visitorRuntimeIssueV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/spawnSession';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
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

function projectMessage(message: Row): Row {
    const row = at(at(at(message, 'turn', within(projectTurn)), 'inputDeliveryIssue', projectIssue),
        'notDelivered', within(facts => at(facts, 'runtimeIssueV1', projectIssue)));
    return at(row, 'content', within(content => content.t === 'plain' ? at(content, 'v', within(projectFailureRow)) : content));
}

function projectPending(row: Row): Row {
    return at(at(row, 'deliveryStatus', within(status => at(status, 'runtimeIssueV1', projectIssue))),
        'failure', within(({ code }) => ({ code })));
}

/** A Home answer for this request. Everybody but an Embed's visitor gets it as it is. */
export function projectHttpAnswerForRequester<T>(
    request: Partial<Pick<FastifyRequest, 'apiTokenPrincipal' | 'externalActionExecutionAuthorized'>>, answer: T): T {
    if (!request.apiTokenPrincipal || !readEmbedVisitorSender(request.apiTokenPrincipal) || !isRow(answer)) return answer;
    let projected: Row = answer;
    // Only the owner's computer signs a request; the visitor gets the result of its Action.
    projected = at(projected, 'session', within(projectSession(request.apiTokenPrincipal.grant, request.externalActionExecutionAuthorized === true)));
    projected = at(projected, 'sessions', each(projectSession(request.apiTokenPrincipal.grant)));
    projected = at(projected, 'turns', each(projectTurn));
    projected = at(projected, 'externalShareableSnapshot', within(snapshot => at(snapshot, 'turns', each(projectTurn))));
    projected = at(projected, 'message', within(projectMessage));
    projected = at(projected, 'messages', each(projectMessage));
    projected = at(projected, 'pending', value => Array.isArray(value) ? each(projectPending)(value) : within(projectPending)(value));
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

function projectResult(actionId: string, result: Row): Row {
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
    return at(payload, 'run', within(({ resolvedSelection: _selection, requestedConfiguration: _requested, sideQuestionEffectiveModelId: _sideModel,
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
            return at(body, 'message', within(projectMessage));
        default:
            return body;
    }
}
