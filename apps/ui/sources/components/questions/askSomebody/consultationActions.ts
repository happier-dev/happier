import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { prepareSecondOpinionQuestionV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { matchesPendingRequestOccurrence, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { randomUUID } from '@/platform/randomUUID';
import { createDiscussionClient, type DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';
import { createSessionAccessClient, SessionAccessApiError, SessionAccessApprovalPendingError } from '@/sync/api/session/sessionAccessApi';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { hasPublishedQuestionSource, projectPublishedQuestionOccurrences, readPublishedQuestionOccurrences } from '@/sync/domains/session/pending/publishedQuestionOccurrences';
import { admitSessionSideQuestion, stopSessionSideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import { readPendingNavigationDetailsBySessionId } from '@/sync/ops/sessionPendingNavigationDetails';

import { t } from '@/text';

import { writeAskedRequest } from './askedRequest';
import type { AskConsultationInput, AskSomebodyItem, ConsultationActions, ConsultationAdviser, ConsultationFailure, ConsultationRecipient, ConsultationResult, ConsultationRoute } from './askSomebodyTypes';
import {
    consultationOccurrenceKey, consultationSourceSessionIds, openConsultationDraft, prepareConsultationDraftSeal, projectConsultation, readConsultationRecord,
    readPersistedConsultationRecord, saveConsultationRecord, trackConsultationOccurrences, trackNewConsultationDraft, type ConsultationDraft, type ConsultationRecord,
} from './consultationState';

type Draft = Omit<ConsultationDraft, 'id'>;
const failure = (errorCode: string) => ({ kind: 'failed' as const, errorCode });
const refused = (errorCode: string): ConsultationResult => ({ ok: false, failure: failure(errorCode) });
const inFlight = new Map<string, Promise<ConsultationResult>>();
const activeKey = (scope: ServerAccountScope, id: string) => serverAccountScopedResourceKey(scope, id);

export function isConsultationInFlight(scope: ServerAccountScope, id: string): boolean {
    return inFlight.has(activeKey(scope, id));
}

function authorDraft(scope: ServerAccountScope, input: AskConsultationInput): Draft {
    return {
        title: input.title, line: input.line, picked: [...input.picked], sources: [...input.sources ?? []],
        questions: input.items.map(item => ({ key: consultationOccurrenceKey(scope, item.occurrence), ...describeItem(item) })),
    };
}

const describeItem = ({ questions }: Pick<AskSomebodyItem, 'questions'>) => ({
    asked: questions.map(({ question, description, options }) => ({
        question, description, options: options.map(option => ({ label: option.label, description: option.description })),
    })),
    lines: questions.map(question => [
        question.question, question.description,
        ...question.options.map((option, index) => '   ' + (index + 1) + '. ' + option.label
            + (option.description ? ' — ' + option.description : '')),
    ].filter(Boolean).join('\n')),
});

/** The same words for a question that is given away: as parts for a person, as text for an agent. */
export function describeAsked(items: readonly Pick<AskSomebodyItem, 'questions'>[], line: string, picked: readonly string[]) {
    const questions = items.map(describeItem);
    return { asked: questions.flatMap(item => item.asked), text: questionText({ questions, line, picked }) };
}

function questionText(draft: Readonly<{ questions: readonly Pick<Draft['questions'][number], 'lines'>[]; line: string; picked: readonly string[] }>): string {
    const questions = draft.questions.flatMap(item => item.lines);
    return [
        questions.length === 1 ? questions[0]! : questions.map((question, index) => (index + 1) + '. ' + question).join('\n\n'),
        draft.line,
        ...draft.picked,
    ].filter(part => part.trim()).join('\n\n').normalize('NFC');
}

function adviserHome(adviser: ConsultationAdviser): string | undefined {
    if (adviser.kind === 'session' || adviser.kind === 'bot') return adviser.selection.session.serverId;
    if (adviser.kind !== 'agent') return undefined;
    const selection = adviser.selection;
    return selection.kind === 'agent' ? selection.placement.executionTarget.serverId : selection.launch.executionTarget.serverId;
}

async function admitQuestions(scope: ServerAccountScope, occurrences: readonly PendingRequestOccurrence[]): Promise<readonly PendingRequestOccurrence[]> {
    const sessionIds = [...new Set(occurrences.flatMap(occurrence => 'sessionId' in occurrence ? [occurrence.sessionId] : []))];
    const published = new Map<string, readonly PendingRequestOccurrence[] | null>();
    const cold = new Set(sessionIds.filter(id => !hasPublishedQuestionSource(scope, id)));
    if (cold.size) {
        const details = await readPendingNavigationDetailsBySessionId(scope.serverId, [...cold], scope);
        for (const [id, result] of details) {
            if (result.kind === 'available') published.set(id, projectPublishedQuestionOccurrences(scope, id, result.requests));
        }
    }
    for (const id of sessionIds) if (!cold.has(id)) published.set(id, readPublishedQuestionOccurrences(scope, id));
    // Only a question known to be settled stays behind. A Run's, or one of a Session this device can't read, goes
    // out: a late answer to it is refused where it is given.
    return occurrences.filter(occurrence => {
        const known = 'sessionId' in occurrence ? published.get(occurrence.sessionId) : null;
        return known == null || known.some(actual => matchesPendingRequestOccurrence(occurrence, actual));
    });
}

function discussionFailure(outcome: Exclude<DiscussionClientOutcome<unknown>, { kind: 'succeeded' }> | Readonly<{ kind: 'checking' }>): ConsultationFailure {
    if (outcome.kind === 'failed') return outcome;
    if (outcome.kind === 'checking') return failure('outcome_unknown');
    return { ok: false, errorCode: 'approval_required', error: 'approval_required', details: { artifactId: outcome.artifactId } };
}

/** The Home's own refusal about access to a Session, whole: its code and, when the Home names one, its cause. */
const accessFailure = (error: SessionAccessApiError): ConsultationFailure => ({
    ok: false, errorCode: error.code, error: error.code,
    ...(error.failureCause ? { failureCause: error.failureCause } : {}),
});

type Dispatch = { route: ConsultationRoute } | { failure: ConsultationFailure; route?: ConsultationRoute };

async function readSessionOwner(scope: ServerAccountScope, sessionId: string): Promise<{ accountId: string } | { failure: ConsultationFailure }> {
    try {
        const { owner } = await createSessionAccessClient({ scope, sessionId, availability: 'available' }).list();
        return owner;
    } catch (error) {
        return { failure: error instanceof SessionAccessApiError ? accessFailure(error) : failure('request_failed') };
    }
}

/** The chats behind the questions, each with the questions it asked: with several, the person reads which is whose. */
function sourcesWithQuestions(record: ConsultationRecord, draft: ConsultationDraft) {
    const sessions = new Map(record.occurrences.flatMap(occurrence =>
        'sessionId' in occurrence ? [[consultationOccurrenceKey(record.scope, occurrence), occurrence.sessionId]] as const : []));
    const asking = draft.questions.flatMap(item => (item.asked ?? item.lines).map(() => sessions.get(item.key)));
    return (draft.sources ?? []).map(source => ({ ...source, questions: asking.flatMap((sessionId, index) => sessionId === source.sessionId ? [index] : []) }));
}

async function dispatch(record: ConsultationRecord, draft: ConsultationDraft): Promise<Dispatch> {
    const { adviser, scope, id } = record;
    const stillAsking = () => readConsultationRecord(scope, id)?.state === 'asking';
    const text = questionText(draft);
    if (adviser.kind === 'asker') {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        if (!stillAsking()) return { failure: failure('canceled') };
        const target = { scope, sessionId: adviser.sessionId };
        const started = await admitSessionSideQuestion(target, text, createDefaultActionExecutor());
        if (!started.ok) return { failure: started };
        const { runId, sidechainId, machineId } = started.run;
        return { route: { kind: 'run', serverId: scope.serverId, sessionId: adviser.sessionId, runId, sidechainId, machineId } };
    }

    if (!stillAsking()) return { failure: failure('canceled') };

    const client = createDiscussionClient({ scope, availability: 'available' });
    const target: DiscussionParticipantRefV1 | null = adviser.kind === 'person' ? { kind: 'account', accountId: adviser.accountId }
        : adviser.kind === 'agent' ? null : { kind: 'session', sessionId: adviser.selection.session.sessionId };
    const owner = target?.kind === 'session' ? await readSessionOwner(scope, target.sessionId) : null;
    if (owner && 'failure' in owner) return owner;
    if (!stillAsking()) return { failure: failure('canceled') };
    // Who owns a borrowed Session reads whatever it reads: the owner joins with a key first, then the Session.
    const borrowedFrom = owner && owner.accountId !== scope.accountId ? owner.accountId : null;
    const addressed = borrowedFrom ? null : target;
    const created = await client.create({
        creationLocalId: id,
        messageLocalId: id + (addressed ? ':question' : ':root'),
        title: draft.title,
        content: { v: 1, parts: addressed ? [{ t: 'mention', participant: addressed }, ...(adviser.kind === 'person' ? writeAskedRequest({
            questions: draft.questions.flatMap(item => item.asked ?? item.lines.map(question => ({ question, options: [] }))),
            line: draft.line, picked: draft.picked, sources: sourcesWithQuestions(record, draft),
        }, t('askSomebody.sourceLink')) : [{ t: 'text' as const, text: ' ' + text }])]
            : [{ t: 'text', text: draft.title }] },
        ...(borrowedFrom ? { participants: [{ kind: 'account', accountId: borrowedFrom }] }
            : target ? { participants: [target.kind === 'session' ? { ...target, answerPolicy: 'when_mentioned' } : target] } : {}),
    });
    if (created.kind !== 'succeeded') return { failure: discussionFailure(created) };
    const route = {
        kind: 'discussion' as const, serverId: scope.serverId, discussionId: created.value.discussion.id,
        messageId: created.value.firstMessage.id,
        ...(target?.kind === 'session' ? { adviserSessionId: target.sessionId } : {}),
    };
    if (adviser.kind === 'person' || (target && !borrowedFrom)) return { route };
    if (!stillAsking()) return { failure: failure('canceled'), route };
    const invited = await client.inviteExecutableParticipant({
        discussionId: route.discussionId, selection: adviser.selection,
        ...(target ? { answerPolicy: 'when_mentioned' } : { participantSlotId: id, answerPolicy: 'when_addressed' }),
    });
    if (invited.kind !== 'succeeded') return { failure: discussionFailure(invited), route };
    const sessionId = target?.kind === 'session' ? target.sessionId : invited.value.sessionStart?.type === 'success' ? invited.value.sessionStart.sessionId
        : invited.value.modelParticipant?.sessionId;
    if (!sessionId) return { failure: failure('outcome_unknown'), route };
    if (!stillAsking()) return { failure: failure('canceled'), route };
    const { localId, content, replyTarget } = prepareSecondOpinionQuestionV1({
        discussionId: route.discussionId, sessionIds: [sessionId], question: text, questionLocalId: id + ':question', quoteMessageId: route.messageId,
    });
    const post = await client.post({ discussionId: route.discussionId, localId, content, replyTarget });
    if (post.kind !== 'succeeded') return { failure: discussionFailure(post), route };
    return { route: { ...route, adviserSessionId: sessionId, messageId: post.value.message.id } };
}

function sameConsultationOccurrences(admitted: ConsultationRecord, current: ConsultationRecord): boolean {
    const { scope } = admitted;
    return current.occurrences.length === admitted.occurrences.length
        && admitted.occurrences.every((occurrence, index) => {
            const actual = current.occurrences[index];
            return actual !== undefined && consultationOccurrenceKey(scope, occurrence) === consultationOccurrenceKey(scope, actual);
        });
}

function intersectConsultationOccurrences(local: ConsultationRecord, persisted: ConsultationRecord): ConsultationRecord['occurrences'] {
    if (sameConsultationOccurrences(local, persisted)) return local.occurrences;
    const keys = new Set(persisted.occurrences.map(occurrence => consultationOccurrenceKey(local.scope, occurrence)));
    return local.occurrences.filter(occurrence => keys.has(consultationOccurrenceKey(local.scope, occurrence)));
}

async function shareConsultationSources(
    record: ConsultationRecord,
    lifetime: ServerAccountScopeLifetime,
    acknowledged: Map<string, 'shared' | 'unchanged'>,
): Promise<ConsultationFailure | null> {
    const { scope, id, adviser } = record;
    if (!record.share || adviser.kind !== 'person') return null;
    const sessionIds = consultationSourceSessionIds(record.occurrences);
    const readAsking = () => {
        if (!lifetime.isCurrent()) return undefined;
        const current = readConsultationRecord(scope, id);
        return current?.state === 'asking' ? current : undefined;
    };
    for (const sessionId of sessionIds) {
        const active = readAsking();
        if (!active) return failure('canceled');
        if (!sameConsultationOccurrences(record, active)) return failure('consultation_changed');
        if (record.completedSourceGrants && Object.hasOwn(record.completedSourceGrants, sessionId)) continue;
        try {
            // Let this admitted grant finish. Occurrence retirement only blocks the next grant or the post.
            const grant = await createSessionAccessClient({
                scope, sessionId, availability: 'available', isCurrent: lifetime.isCurrent,
            }).set({
                subject: { kind: 'account', accountId: adviser.accountId },
                accessLevel: 'view', canApprovePermissions: false, atLeastView: true,
            });
            if ('grant' in grant && grant.canOpen === undefined) return failure('invalid_response');
            const grantOutcome = grant.changed ? 'shared' : 'unchanged';
            acknowledged.set(sessionId, grantOutcome);
            const latest = readAsking();
            if (!latest) return failure('canceled');
            const persisted = readPersistedConsultationRecord(scope, id);
            if (persisted === undefined) return failure('consultation_not_found');
            if (persisted && persisted.state !== 'asking') return failure('canceled');
            // Either view may have observed a retirement the other has yet to see.
            const occurrences = persisted ? intersectConsultationOccurrences(latest, persisted) : latest.occurrences;
            if (!occurrences.length) return failure('consultation_not_found');
            const current = { ...(persisted ?? latest), occurrences };
            const withGrant: ConsultationRecord = { ...current, completedSourceGrants: {
                ...current.completedSourceGrants, [sessionId]: grantOutcome,
            } };
            // Keep the Home's result in memory when the strict read fails. Posting still waits for a durable save.
            if (!saveConsultationRecord(withGrant, persisted !== null)) return failure('consultation_storage_unavailable');
            if (!sameConsultationOccurrences(record, current)) return failure('consultation_changed');
        } catch (error) {
            if (error instanceof SessionAccessApiError) return accessFailure(error);
            if (error instanceof SessionAccessApprovalPendingError) return {
                ok: false, errorCode: 'approval_required', error: 'approval_required', details: { artifactId: error.artifactId },
            };
            throw error;
        }
    }
    return null;
}

async function stopRoute(scope: ServerAccountScope, route: ConsultationRoute | null): Promise<ConsultationFailure | null> {
    if (!route) return null;
    try {
        if (route.kind === 'discussion') {
            const result = await createDiscussionClient({ scope, availability: 'available' }).archive(route.discussionId);
            return result.kind === 'succeeded' ? null : discussionFailure(result);
        }
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const result = await stopSessionSideQuestion({ scope, sessionId: route.sessionId }, route, createDefaultActionExecutor());
        if (!result.ok) return result;
        return ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success ? failure('approval_required') : null;
    } catch {
        return failure('outcome_unknown');
    }
}

export function createConsultationActions(scope: ServerAccountScope): ConsultationActions {
    const submit = (record: ConsultationRecord, draft: ConsultationDraft, lifetime: ServerAccountScopeLifetime): Promise<ConsultationResult> => {
        const key = activeKey(scope, record.id);
        const running = inFlight.get(key);
        if (running) return running;
        let admitted = false;
        const task = Promise.resolve().then(async (): Promise<ConsultationResult> => {
            if (!admitted) return refused('consultation_storage_unavailable');
            if (!lifetime.isCurrent()) return refused('consultation_not_found');
            const persisted = readPersistedConsultationRecord(scope, record.id);
            if (!persisted) return refused(persisted === null ? 'consultation_storage_unavailable' : 'consultation_not_found');
            const acknowledged = new Map<string, 'shared' | 'unchanged'>();
            const shareFailure = await shareConsultationSources(persisted, lifetime, acknowledged).catch(() => failure('outcome_unknown'));
            const afterSharing = persisted.share && !shareFailure ? readConsultationRecord(scope, record.id) : undefined;
            const blocked = shareFailure ?? (persisted.share && (!afterSharing || !sameConsultationOccurrences(record, afterSharing))
                ? failure('consultation_changed') : null);
            const outcome: Dispatch = blocked ? { failure: blocked }
                : await dispatch(record, draft).catch(() => ({ failure: failure('outcome_unknown') }));
            if (!lifetime.isCurrent()) return refused('consultation_not_found');

            const cause = 'failure' in outcome ? outcome.failure : null;
            const uncertain = cause?.errorCode === 'outcome_unknown' || cause?.errorCode === 'invalid_response'
                || cause?.errorCode === 'approval_required';
            const retiredResult = (cause: ConsultationFailure): ConsultationResult => {
                if ('failure' in outcome && acknowledged.size) {
                    // Show what Home confirmed without saving or offering to retry the retired consultation.
                    const consultation = projectConsultation({
                        ...persisted, occurrences: [], state: uncertain && !blocked ? 'notConfirmed' : 'failed', completedSourceGrants: {
                            ...persisted.completedSourceGrants, ...Object.fromEntries(acknowledged),
                        },
                    }, draft);
                    if (consultation.sourceSharing) return { ok: false, failure: cause, consultation: { ...consultation, failure: cause } };
                }
                return { ok: false, failure: cause };
            };
            if (persisted.share && cause?.errorCode === 'consultation_not_found') return retiredResult(cause);
            const latest = readPersistedConsultationRecord(scope, record.id);
            const local = readConsultationRecord(scope, record.id);
            if (latest === undefined || !local) return retiredResult(cause ?? failure('consultation_not_found'));
            const projected = local.state === 'stopped' ? local : latest ?? local;
            const occurrences = persisted.share && latest ? intersectConsultationOccurrences(local, latest) : projected.occurrences;
            if (!occurrences.length) return retiredResult(cause ?? failure('consultation_not_found'));
            const current = { ...projected, occurrences };
            const route = ('route' in outcome ? outcome.route : undefined) ?? current.route;
            if (current.state === 'stopped') {
                const cause = route === current.route ? null : await stopRoute(scope, route);
                const stopped = { ...current, route, errorCode: cause?.errorCode ?? current.errorCode };
                if (latest !== null && lifetime.isCurrent() && readConsultationRecord(scope, record.id)?.state === 'stopped'
                    && readPersistedConsultationRecord(scope, record.id)) saveConsultationRecord(stopped);
                return { ok: false, failure: cause ?? failure('canceled'), consultation: projectConsultation(stopped, draft) };
            }
            const completedSourceGrants = local.completedSourceGrants ?? current.completedSourceGrants;
            const settled: ConsultationRecord = {
                ...current, route, state: cause ? uncertain ? 'notConfirmed' : 'failed' : 'sent', errorCode: cause?.errorCode,
                completedSourceGrants,
            };
            const saved = saveConsultationRecord(settled, latest !== null);
            const consultation = projectConsultation(settled, draft);
            if (cause) return { ok: false, failure: cause, consultation: { ...consultation, failure: cause } };
            return saved ? { ok: true, consultation } : { ok: false, failure: failure('consultation_storage_unavailable'), consultation };
        }).finally(() => inFlight.delete(key));
        inFlight.set(key, task);
        try {
            admitted = saveConsultationRecord({ ...record, state: 'asking', errorCode: undefined });
        } catch {
            // The request is never dispatched when its local identity could not be saved.
        }
        return task;
    };

    const start = async (input: ConsultationRecipient, occurrences: ConsultationRecord['occurrences'],
        authored: Draft): Promise<ConsultationResult> => {
        const home = adviserHome(input.adviser);
        if (home && !areServerProfileIdentifiersEquivalent(scope.serverId, home)) return refused('server_target_mismatch');
        if (input.adviser.kind === 'asker') {
            const sessionId = input.adviser.sessionId;
            if (!occurrences.every(occurrence => 'sessionId' in occurrence && occurrence.sessionId === sessionId)) {
                return refused('consultation_asker_mismatch');
            }
        }
        const admission = trackNewConsultationDraft(scope);
        try {
            const credential = await resolveServerCredentialAccountScope(scope.serverId);
            if (credential.kind !== 'bound' || !areServerAccountScopesEqual(credential.scope, scope)) return refused('consultation_not_found');
            const lifetime = captureServerCredentialAccountScopeLifetime(credential);
            const seal = await prepareConsultationDraftSeal(scope).catch(() => null);
            if (!admission.isCurrent() || !lifetime.isCurrent()) return refused('consultation_not_found');
            if (!seal) return refused('consultation_storage_unavailable');
            const waiting = await admitQuestions(scope, occurrences);
            const keys = new Set(waiting.map(occurrence => consultationOccurrenceKey(scope, occurrence)));
            const leftOut = authored.questions.filter(item => !keys.has(item.key)).flatMap(item => item.lines.map(line => line.split('\n', 1)[0]!));
            if (!waiting.length) return { ...refused('consultation_questions_settled'), leftOut };
            const id = randomUUID();
            const draft = { ...authored, id, questions: authored.questions.filter(item => keys.has(item.key)) };
            if (!admission.isCurrent() || !lifetime.isCurrent()) return refused('consultation_not_found');
            let sealed: ConsultationRecord['sealed'];
            try { sealed = seal(draft); } catch { return refused('consultation_storage_unavailable'); }
            let offset = 1;
            const positions = Object.fromEntries(draft.questions.map(item => {
                const position = offset;
                offset += item.lines.length;
                return [item.key, position];
            }));
            const posting = submit({ id, scope, askedAt: Date.now(), occurrences: [...waiting], positions, questionCount: offset - 1,
                adviser: input.adviser, route: null, share: input.share === true,
                ...(input.share ? { sourceSessionCount: consultationSourceSessionIds(waiting).size } : {}),
                state: 'asking', sealed }, draft, lifetime);
            trackConsultationOccurrences(lifetime);
            return { ...await posting, leftOut };
        } finally { admission.dispose(); }
    };
    return {
        async ask(input) {
            if (!input.items.length || input.items.some(item => !item.questions.length)) return refused('invalid_parameters');
            if (input.items.some(item => item.questions.some(question => question.isSecret))) return refused('consultation_secret_question');
            const occurrences = input.items.map(item => item.occurrence);
            if (occurrences.some(occurrence => (occurrence.serverId != null && occurrence.serverId !== scope.serverId)
                || (occurrence.accountId != null && occurrence.accountId !== scope.accountId))) return refused('server_target_mismatch');
            if (new Set(occurrences.map(occurrence => consultationOccurrenceKey(scope, occurrence))).size !== occurrences.length) {
                return refused('invalid_parameters');
            }
            return start(input, occurrences.map(occurrence => ({ ...occurrence, ...scope })), authorDraft(scope, input));
        },
        async stop(id) {
            const record = readConsultationRecord(scope, id);
            if (!record) return refused('consultation_not_found');
            if (record.state === 'stopped') return { ok: true, consultation: projectConsultation(record) };
            const stopped = { ...record, state: 'stopped' as const, errorCode: undefined };
            const saved = saveConsultationRecord(stopped);
            const cause = await stopRoute(scope, record.route);
            const current = readPersistedConsultationRecord(scope, id);
            if (cause && current?.state === 'stopped') saveConsultationRecord({ ...current, errorCode: cause.errorCode });
            const consultation = projectConsultation(stopped, await openConsultationDraft(stopped));
            if (cause) return { ok: false, failure: cause, consultation: { ...consultation, failure: cause } };
            return saved ? { ok: true, consultation } : { ok: false, failure: failure('consultation_storage_unavailable'), consultation };
        },
        async askAgain(id, changes) {
            const record = readConsultationRecord(scope, id);
            if (!record) return refused('consultation_not_found');
            const draft = await openConsultationDraft(record);
            if (!draft) return refused('consultation_storage_unavailable');
            const current = readConsultationRecord(scope, id);
            if (!current) return refused('consultation_not_found');
            const keys = new Set(current.occurrences.map(item => consultationOccurrenceKey(scope, item)));
            const adviser = changes?.adviser ?? current.adviser;
            const recipient: ConsultationRecipient = adviser.kind === 'person'
                ? { adviser, share: changes?.share ?? false } : { adviser, share: false };
            return start(recipient, current.occurrences, {
                title: changes?.title ?? draft.title, line: changes?.line ?? draft.line,
                picked: [...(changes?.picked ?? draft.picked)], sources: [...changes?.sources ?? []], questions: draft.questions.filter(item => keys.has(item.key)),
            });
        },
        async retry(id) {
            const active = inFlight.get(activeKey(scope, id));
            if (active) return active;
            const record = readConsultationRecord(scope, id);
            if (!record) return refused('consultation_not_found');
            if (record.state === 'sent' || record.state === 'stopped') return { ok: true, consultation: projectConsultation(record) };
            if (record.adviser.kind === 'asker' && record.state !== 'failed') return refused('outcome_unknown');
            const draft = await openConsultationDraft(record);
            if (!draft) return refused('consultation_storage_unavailable');
            const credential = await resolveServerCredentialAccountScope(scope.serverId);
            if (credential.kind !== 'bound' || !areServerAccountScopesEqual(credential.scope, scope)) return refused('consultation_not_found');
            const lifetime = captureServerCredentialAccountScopeLifetime(credential);
            if (!lifetime.isCurrent()) return refused('consultation_not_found');
            const persisted = readPersistedConsultationRecord(scope, id);
            if (!persisted) return refused(persisted === null ? 'consultation_storage_unavailable' : 'consultation_not_found');
            if (readConsultationRecord(scope, id) !== record || draft.questions.length !== record.occurrences.length
                || (record.share && !sameConsultationOccurrences(record, persisted))) {
                return refused('consultation_changed');
            }
            return submit(record, draft, lifetime);
        },
    };
}
