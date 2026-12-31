import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { buildAgentRequestSemanticSummary, isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';

import {
    normalizeAskUserQuestionInput,
    resolveAskUserQuestionRecommendation,
    type AskUserQuestionRecommendation,
    type Question,
} from '@/components/tools/renderers/workflow/askUserQuestionContent';

export type QuestionSummary = Readonly<{
    requestId: string;
    turnId?: string;
    createdAt: number | null;
    prompt: string;
    questionCount: number;
    state: Readonly<{ kind: 'waiting' } | { kind: 'continuing'; assumption: string } | { kind: 'unknown' }>;
    reason: string | null;
    recommendation: AskUserQuestionRecommendation | null;
    quickChoices: readonly Readonly<{ optionIndex: number; label: string; effect: string; recommended: boolean }>[] | null;
}>;

function readQuickChoiceQuestion(input: ReturnType<typeof normalizeAskUserQuestionInput>): Question | null {
    if (!input || input.questions.length !== 1 || input.happierDialog !== undefined || input.projectSecret) return null;
    const [question] = input.questions;
    if (question.selection !== 'single' || question.freeform || question.isSecret || question.allowNote) return null;
    if (question.options.length < 1 || question.options.length > 2
        || question.options.some(option => !option.description.trim() || option.settingMutation !== undefined)) return null;
    return question;
}

export function readQuickQuestion(request: SessionPendingRequest): Question | null {
    return readQuickChoiceQuestion(normalizeAskUserQuestionInput(request.arguments));
}

/** Whether the request waits for this person: nobody else, such as their lead, a Bot or a colleague, holds it now. */
export function isRequestHeldByPerson({ currentHandler }: Pick<SessionPendingRequest, 'currentHandler'>, accountId: string): boolean {
    return !currentHandler || currentHandler.kind === 'person' && (!currentHandler.accountId || currentHandler.accountId === accountId);
}

export function isQuestionForPerson(request: SessionPendingRequest, accountId: string): boolean {
    return request.kind === 'user_action' && request.questionV1?.type !== 'blocked'
        && isStructuredAgentQuestion({ toolName: request.tool, requestKind: request.kind, questionV1: request.questionV1 })
        && isRequestHeldByPerson(request, accountId);
}

export function summarizeQuestion(request: SessionPendingRequest): QuestionSummary {
    const input = normalizeAskUserQuestionInput(request.arguments);
    const context = request.questionV1;
    const semantic = buildAgentRequestSemanticSummary({
        kind: request.kind, toolName: request.tool, toolInput: request.arguments, questionV1: context,
    });
    const questions = input?.questions ?? [];
    const recommendation = resolveAskUserQuestionRecommendation({ recommendation: context?.recommendation, questions });
    const state: QuestionSummary['state'] = context?.mode === 'wait'
        ? { kind: 'waiting' }
        : context?.mode === 'continue' && context.assumption
            ? { kind: 'continuing', assumption: context.assumption }
            : { kind: 'unknown' };
    const choiceQuestion = readQuickChoiceQuestion(input);
    return {
        requestId: request.id,
        ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
        createdAt: request.createdAt,
        prompt: semantic.firstQuestionText ?? '',
        questionCount: semantic.questionCount,
        state,
        reason: context?.reason ?? null,
        recommendation,
        quickChoices: choiceQuestion?.options.map((option, optionIndex) => ({
            optionIndex,
            label: option.label,
            effect: option.description,
            recommended: recommendation?.kind === 'choice' && recommendation.optionIndex === optionIndex,
        })) ?? null,
    };
}
