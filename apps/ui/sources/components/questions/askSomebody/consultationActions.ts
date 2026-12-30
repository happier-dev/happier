import { prepareSecondOpinionQuestionV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { matchesPendingRequestOccurrence, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { randomUUID } from '@/platform/randomUUID';
import { createSessionAccessClient, SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { createDiscussionClient, type DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { hasPublishedQuestionSource, projectPublishedQuestionOccurrences, readPublishedQuestionOccurrences } from '@/sync/domains/session/pending/publishedQuestionOccurrences';
import { admitSessionSideQuestion, stopSessionSideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import { readPendingNavigationDetailsBySessionId } from '@/sync/ops/sessionPendingNavigationDetails';

import type { AskConsultationInput, ConsultationActions, ConsultationAdviser, ConsultationFailure, ConsultationRecipient, ConsultationResult, ConsultationRoute } from './askSomebodyTypes';
import {
    consultationOccurrenceKey, openConsultationDraft, prepareConsultationDraftSeal, projectConsultation, readConsultationRecord,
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
        title: input.title, line: input.line, picked: [...input.picked],
        questions: input.items.map(item => ({
            key: consultationOccurrenceKey(scope, item.occurrence),
            lines: item.questions.map(question => [
                question.question, question.description,
                ...question.options.map((option, index) => '   ' + (index + 1) + '. ' + option.label
                    + (option.description ? ' — ' + option.description : '')),
            ].filter(Boolean).join('\n')),
        })),
    };
}

function questionText(draft: Draft): string {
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

function discussionFailure(outcome: Exclude<DiscussionClientOutcome<unknown>, { kind: 'succeeded' }>): ConsultationFailure {
    if (outcome.kind === 'failed') return outcome;
    return { ok: false, errorCode: 'approval_required', error: 'approval_required', details: { artifactId: outcome.artifactId } };
}

type Dispatch = { route: ConsultationRoute } | { failure: ConsultationFailure; route?: ConsultationRoute };

async function readSessionOwner(scope: ServerAccountScope, sessionId: string): Promise<{ accountId: string } | { failure: ConsultationFailure }> {
    try {
        const { owner } = await createSessionAccessClient({ scope, sessionId, availability: 'available' }).list();
        return owner;
    } catch (error) {
        return { failure: failure(error instanceof SessionAccessApiError ? error.code : 'request_failed') };
    }
}

async function dispatch(record: ConsultationRecord, draft: ConsultationDraft): Promise<Dispatch> {
    const { adviser, scope, id } = record;
    const stillAsking = () => readConsultationRecord(scope, id)?.state === 'asking';
    if (record.share) return { failure: failure('consultation_source_access_unavailable') };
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
        content: { v: 1, parts: addressed ? [{ t: 'mention', participant: addressed }, { t: 'text', text: ' ' + text }]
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
    if (adviser.kind === 'asker' || adviser.kind === 'person' || (target && !borrowedFrom)) return { route };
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
    const post = await client.post(prepareSecondOpinionQuestionV1({
        discussionId: route.discussionId, sessionId, question: text, questionLocalId: id + ':question', quoteMessageId: route.messageId,
    }));
    if (post.kind !== 'succeeded') return { failure: discussionFailure(post), route };
    return { route: { ...route, adviserSessionId: sessionId, messageId: post.value.message.id } };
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
        return ActionApprovalRequestCreatedResultSchema.safeParse(result.result).success ? failure('approval_required') : null;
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
            const outcome = await dispatch(record, draft).catch(() => ({ failure: failure('outcome_unknown') }));
            if (!lifetime.isCurrent()) return refused('consultation_not_found');
            const latest = readPersistedConsultationRecord(scope, record.id);
            const local = readConsultationRecord(scope, record.id);
            if (latest === undefined || !local) return refused('consultation_not_found');
            const current = local.state === 'stopped' ? local : latest ?? local;
            const route = ('route' in outcome ? outcome.route : undefined) ?? current.route;
            if (current.state === 'stopped') {
                const cause = route === current.route ? null : await stopRoute(scope, route);
                const stopped = { ...current, route, errorCode: cause?.errorCode ?? current.errorCode };
                if (latest !== null && lifetime.isCurrent() && readConsultationRecord(scope, record.id)?.state === 'stopped'
                    && readPersistedConsultationRecord(scope, record.id)) saveConsultationRecord(stopped);
                return { ok: false, failure: cause ?? failure('canceled'), consultation: projectConsultation(stopped, draft) };
            }
            const cause = 'failure' in outcome ? outcome.failure : null;
            const uncertain = cause?.errorCode === 'outcome_unknown' || cause?.errorCode === 'invalid_response'
                || cause?.errorCode === 'approval_required';
            const settled: ConsultationRecord = {
                ...current, route, state: cause ? uncertain ? 'notConfirmed' : 'failed' : 'sent', errorCode: cause?.errorCode,
            };
            const saved = latest !== null && saveConsultationRecord(settled);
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
            const posting = submit({ id, scope, askedAt: Date.now(), occurrences: waiting, positions, questionCount: offset - 1,
                adviser: input.adviser, route: null, share: input.share, canOpenAlready: false, state: 'asking', sealed }, draft, lifetime);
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
            const samePerson = current.adviser.kind === 'person' && adviser.kind === 'person'
                && current.adviser.accountId === adviser.accountId;
            const recipient: ConsultationRecipient = adviser.kind === 'person'
                ? { adviser, share: changes?.share ?? (samePerson && current.share) } : { adviser, share: false };
            return start(recipient, current.occurrences, {
                title: changes?.title ?? draft.title, line: changes?.line ?? draft.line,
                picked: [...(changes?.picked ?? draft.picked)], questions: draft.questions.filter(item => keys.has(item.key)),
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
            if (readConsultationRecord(scope, id) !== record || draft.questions.length !== record.occurrences.length) {
                return refused('consultation_changed');
            }
            return submit(record, draft, lifetime);
        },
    };
}
