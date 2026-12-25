import type { FastifyRequest } from 'fastify';
import { projectSessionRuntimeIssueForVisitorV1 } from '@happier-dev/protocol/sessions/control/visitorRuntimeIssueV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readEmbedVisitorSender } from './sessionAccessAuthentication';

/**
 * What an Embed's visitor reads about a failure. A visitor's credential reads the owner's Session as its owner, so
 * the two places where an answer or a live update leaves Home reduce the failure in it. Only the shapes below carry one.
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

/** Also the body of a live Session or Pending update, which carries the same fields. */
const projectSession = (session: Row): Row => at(at(session, 'lastRuntimeIssue', projectIssue),
    'pendingActivationFailureDetails', within(({ reason }) => ({ reason })));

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
export function projectHttpAnswerForRequester<T>(request: Partial<Pick<FastifyRequest, 'apiTokenPrincipal'>>, answer: T): T {
    if (!request.apiTokenPrincipal || !readEmbedVisitorSender(request.apiTokenPrincipal) || !isRow(answer)) return answer;
    let projected: Row = answer;
    projected = at(projected, 'session', within(projectSession));
    projected = at(projected, 'sessions', each(projectSession));
    projected = at(projected, 'turns', each(projectTurn));
    projected = at(projected, 'message', within(projectMessage));
    projected = at(projected, 'messages', each(projectMessage));
    projected = at(projected, 'pending', value => Array.isArray(value) ? each(projectPending)(value) : within(projectPending)(value));
    // A reply read, alone or as the end of a wait, and the list of open ones.
    projected = at(projected, 'progress', within(projectReplyProgress));
    projected = at(projected, 'reply', within(reply => at(reply, 'progress', within(projectReplyProgress))));
    projected = at(projected, 'entries', each(entry => at(entry, 'progress', within(projectReplyProgress))));
    return projected as T;
}

/** A live Run in the Session. Its error's own code can name the owner's limit too. */
export function projectExecutionRunUpdateForVisitor(payload: Row): Row {
    return at(payload, 'run', within(run => at(run, 'error', within(error => {
        const issue = SessionRuntimeIssueV1Schema.safeParse(error.runtimeIssueV1);
        const reduced = issue.success ? projectSessionRuntimeIssueForVisitorV1(issue.data) : undefined;
        return { code: reduced?.code ?? 'answer_failed', ...(reduced ? { runtimeIssueV1: reduced } : {}) };
    }))));
}

/** The body of a live Session update for an Embed's visitor. */
export function projectSessionUpdateBodyForVisitor(body: Row): Row {
    switch (body.t) {
        case 'update-session':
        case 'pending-changed':
            return projectSession(body);
        case 'new-message':
        case 'message-updated':
            return at(body, 'message', within(projectMessage));
        default:
            return body;
    }
}
