import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { VoiceQuestionReviewInputSchema, type VoiceQuestionReviewInput } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import { filterInboxQuestionsToFirstHome, projectInboxQuestions } from '@/components/inbox/questions/inboxQuestions';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readHeldAccountSettings } from '@/sync/domains/settings/actionsSettings';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { areSessionAddressesEqual } from '@/sync/domains/session/sessionAddress';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readMountedInboxSnapshot } from '@/sync/ops/actions/mountedWorkReadAction';
import { resolveVoiceSpokenDecisionRequestKey, type VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { readRetainedSessionAnswer } from '@/sync/ops/sessions';
import { formatVoiceQuestionForReview } from '@/voice/context/contextFormatters';
import { resolveVoiceSessionLabel } from '@/voice/context/resolveVoiceSessionLabel';
import { getVoiceContextFormatterPrefs } from '@/voice/context/voiceContextPrefs';

import { executeSpokenAction } from './executeSpokenAction';
import type { VoiceToolInvocationContext } from './handlers';

type Answers = Extract<VoiceQuestionReviewInput, { operation: 'propose' }>['answers'];
type Question = Readonly<{
    member: QuestionSetMember;
    key: string;
    scope: ServerAccountScope;
    text: string | null;
    /** The Session's name as far as the person shares it with Voice; empty when they don't. */
    session: string;
}>;
type Review = {
    scope: ServerAccountScope;
    current?: Readonly<{ question: Question; readTurn: number }>;
    proposal?: Answers;
    settling?: true;
    visited: Set<string>;
    sent: Set<string>;
    waiting: Set<string>;
    /** Every readable question of this review, so one that was just answered still counts as heard. */
    asked: Map<string, Question>;
};

// The conversation ledger survives transport reconnects and is retired when the call ends.
const reviews = new WeakMap<VoiceSpokenDecisionLedger, Review>();

export function isVoiceQuestionInReview(ledger: VoiceSpokenDecisionLedger, key: string): boolean {
    return reviews.get(ledger)?.current?.question.key === key;
}

const ok = (result: unknown): ActionExecuteResult => ({ ok: true, result });
const fail = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** Names the Session only when another one asks in the same words. */
function whoAsks(review: Review, { text, session, member }: Question): Readonly<{ session?: string }> {
    return session && [...review.asked.values()].some(other =>
        other.text === text && !areSessionAddressesEqual(other.member.address, member.address)) ? { session } : {};
}

function answerTarget(member: QuestionSetMember) {
    return { sessionId: member.address.sessionId, requestId: member.request.id, ...pendingRequestOccurrenceFacts(member.request) };
}

function holdDraft(question: Question, answers: Answers): void {
    const { member, scope } = question;
    const input = normalizeAskUserQuestionInput(member.request.arguments);
    if (!input) return;
    const form = retainQuestionForm(scope, member.address.sessionId, member.request);
    try {
        form.update(current => {
            if (current.busy || current.outcome) return current;
            const selections = new Map(current.selections);
            const freeformAnswers = new Map(current.freeformAnswers);
            const notes = new Map(current.notes);
            for (const answer of answers) {
                const index = input.questions.findIndex(question => question.answerKey === answer.question || question.question === answer.question);
                const question = input.questions[index];
                if (!question) continue;
                const values = answer.values ?? (answer.answer === undefined ? [] : [answer.answer]);
                const selected = question.options.flatMap((option, index) =>
                    values.includes(option.answerValue) || values.includes(option.label) ? [index] : []);
                if (selected.length > 0) selections.set(index, new Set(selected));
                else selections.delete(index);
                if (answer.freeText !== undefined) freeformAnswers.set(index, answer.freeText);
                else freeformAnswers.delete(index);
                if (answer.note !== undefined) notes.set(index, answer.note);
                else notes.delete(index);
            }
            return { ...current, selections, freeformAnswers, notes };
        });
    } finally {
        form.dispose();
    }
}

export async function reviewVoiceQuestions({
    parameters, context, ledger, scope, execute, actionRequestId,
}: Readonly<{
    parameters: unknown;
    context?: VoiceToolInvocationContext;
    ledger: VoiceSpokenDecisionLedger;
    scope: ServerAccountScope | null;
    execute: FrontDoorActionExecute;
    actionRequestId?: string;
}>): Promise<ActionExecuteResult> {
    const parsed = VoiceQuestionReviewInputSchema.safeParse(parameters);
    if (!parsed.success) return fail('invalid_parameters');
    const { data: input } = parsed;
    const turn = context?.personTurnSeq;
    if (context?.turnOrigin !== 'person' || !turn || turn !== ledger.currentPersonTurnSeq()) return fail('present_user_required');
    if (!scope) return fail('action_account_scope_changed');
    if (context.signal?.aborted || context.stopSignal?.aborted) return fail('tool_cancelled');
    const admitted = await readMountedInboxSnapshot(scope, context.signal);
    if (!admitted) return fail('action_unavailable');
    const { model, liveItemsIncomplete } = admitted.snapshot;
    if (!model.hasContent && (!model.showCaughtUp || liveItemsIncomplete)) return fail('action_unavailable');
    if (context.signal?.aborted || context.stopSignal?.aborted || turn !== ledger.currentPersonTurnSeq()) return fail('tool_cancelled');

    let review = reviews.get(ledger);
    if (review && !areServerAccountScopesEqual(scope, review.scope)) return fail('action_account_scope_changed');
    if (!review) {
        if (input.operation !== 'start') return fail('action_unavailable');
        review = { scope, visited: new Set(), sent: new Set(), waiting: new Set(), asked: new Map() };
        reviews.set(ledger, review);
    }
    if (review.settling) return fail('spoken_decision_required');
    const { visited, sent, waiting } = review;
    const state = getStorage().getState();
    const projected = projectInboxQuestions(model.items, model).filter(question => !question.heldElsewhere);
    const questions = projected.flatMap(({ member }): Question[] => {
        const admittedScope = areServerProfileIdentifiersEquivalent(member.address.serverId, scope.serverId)
            ? scope : model.source.audienceScopes?.get(member.address.serverId);
        if (!admittedScope) return [];
        const key = resolveVoiceSpokenDecisionRequestKey(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, answerTarget(member), member.address.serverId);
        if (!key || sent.has(key) || waiting.has(key)) return [];
        const source = areServerAccountScopesEqual(scope, admittedScope)
            ? state.settings
            : areServerAccountScopesEqual(readCurrentServerCredentialAccountScopeLifetime(member.address.serverId)?.scope, admittedScope)
                ? readHeldAccountSettings(admittedScope) : null;
        // The person asked for these, so the Account's sharing switches decide, not the level of unasked Session updates.
        const prefs = source && getVoiceContextFormatterPrefs({ settings: source });
        const text = prefs && formatVoiceQuestionForReview(member.request.tool, member.request.arguments, prefs);
        const session = prefs ? resolveVoiceSessionLabel(member.address, prefs, { fallbackLabel: '' }) : '';
        return [{ member, key, scope: admittedScope, text, session }];
    });
    for (const question of questions) if (question.text) review.asked.set(question.key, question);
    const privateCount = questions.filter(question => question.text === null).length;
    const personTurn = turn;

    function presentReadout(review: Review, question: Question | undefined): void {
        review.current = question ? { question, readTurn: personTurn } : undefined;
        if (question) ledger.recordRequestObserved(question.key, { created: true, requiresCompletion: true });
    }

    function advance(review: Review, replaced = false, first?: Question): ActionExecuteResult {
        const next = first ?? questions.find(question => question.text && !visited.has(question.key));
        review.proposal = undefined;
        presentReadout(review, next);
        if (!next) return ok({ status: 'finished', sent: sent.size, waiting: waiting.size,
            open: questions.filter(question => !sent.has(question.key) && !waiting.has(question.key)).length, privateCount,
            ...(replaced ? { replaced: true } : {}) });
        return ok({ status: 'question', question: next.text, ...whoAsks(review, next), privateCount, ...(replaced ? { replaced: true } : {}) });
    }

    if (input.operation === 'check') {
        if (!admitted.isCurrent()) return fail('action_account_scope_changed');
        const [{ questionSet }, { openQuestionSet }] = await Promise.all([
            import('@/components/tools/renderers/workflow/questionSet'), import('@/components/inbox/questions/openQuestionSet'),
        ]);
        if (!admitted.isCurrent() || context.signal?.aborted || context.stopSignal?.aborted) return fail('tool_cancelled');
        const remaining = new Set(questions.map(question => question.member));
        const rest = projected.filter(({ member }) => remaining.has(member));
        const firstHome = filterInboxQuestionsToFirstHome(rest);
        if (firstHome.length === 0) return ok({ status: 'finished', sent: sent.size, waiting: waiting.size, open: questions.length, privateCount });
        questionSet.start(firstHome.map(({ member }) => member), review.current?.question.member.key);
        if (review.current) visited.add(review.current.question.key);
        review.current = undefined;
        review.proposal = undefined;
        openQuestionSet({ view: 'check', results: 'here' });
        context.stopFurtherEffects?.();
        return ok({ status: 'check', open: firstHome.length, otherHomes: rest.length - firstHome.length });
    }
    const current = review.current;
    if (!current) return input.operation === 'start'
        ? advance(review) : fail('action_unavailable');
    if (turn <= current.readTurn) return fail('spoken_decision_required');

    const question = questions.find(question => question.key === current.question.key);
    if (!question?.text) {
        const previous = current.question.member;
        const replacement = questions.find(({ member, text }) =>
            text && areSessionAddressesEqual(member.address, previous.address) && member.request.id === previous.request.id);
        return advance(review, !question, replacement);
    }

    if ((input.operation === 'propose' || input.operation === 'confirm')
        && !ledger.canDecide(question.key, context.turnOrigin, turn)) {
        review.proposal = undefined;
        presentReadout(review, question);
        return { ...fail('spoken_decision_required'), details: { nextStep: question.text, ...whoAsks(review, question) } };
    }
    if (input.operation === 'start' && !review.proposal) return advance(review, false, question);
    if (input.operation === 'start' || input.operation === 'propose') {
        if (input.operation === 'propose') {
            holdDraft(question, input.answers);
            review.proposal = input.answers;
        }
        presentReadout(review, question);
        return ok({ status: 'confirmation', ...whoAsks(review, question) });
    }
    if (input.operation === 'confirm') {
        const answers = review.proposal;
        if (!answers) return fail('spoken_decision_required');
        review.proposal = undefined;
        review.settling = true;
        try {
            const result = await executeSpokenAction(execute, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
                { ...answerTarget(question.member), answers }, {
                    surface: 'voice', serverId: question.member.address.serverId, expectedAccountId: question.scope.accountId,
                    defaultSessionId: question.member.address.sessionId, actionRequestId, signal: context.signal,
                }, context.turnOrigin, undefined, { ledger, personTurnSeq: turn });
            if (!result.ok || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return result;
            (readRetainedSessionAnswer(result.result) ? waiting : sent).add(question.key);
        } finally {
            review.settling = undefined;
        }
    }
    if (input.operation === 'later') {
        if (input.remindAt === undefined) return ok({ status: 'ask_when' });
        if (!question.member.session) return fail('action_unavailable');
        try {
            await model.setReminder(question.member.session, input.remindAt, context.signal);
        } catch (error) {
            return parseActionExecuteFailure(error) ?? fail('action_failed');
        }
    }
    visited.add(question.key);
    if (turn !== ledger.currentPersonTurnSeq() || context.signal?.aborted || context.stopSignal?.aborted) {
        review.current = undefined;
        review.proposal = undefined;
        return fail('tool_cancelled');
    }
    return advance(review);
}
