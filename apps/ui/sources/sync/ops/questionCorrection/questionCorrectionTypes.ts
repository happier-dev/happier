import type { buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionFormAnswers';
import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';

type EncodedAnswer = ReturnType<typeof buildQuestionFormAnswers>;
export type QuestionCorrectionDraft = Readonly<Pick<EncodedAnswer, 'answers'> & Partial<Pick<EncodedAnswer, 'answerDetails'>>>;
export type QuestionCorrectionRefusal = 'work_over' | 'write_forbidden' | 'source_unknown' | 'computer_unknown' | 'secret_answer';
export type QuestionCorrectionEligibility =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reason: QuestionCorrectionRefusal }>;
export type QuestionCorrectionFailureReason =
    | Readonly<{ kind: 'refusal'; code: QuestionCorrectionRefusal }>
    | Readonly<{ kind: 'unchanged'; code: 'answer_unchanged' }>
    | Readonly<{ kind: 'action' | 'admission' | 'delivery'; code: string }>;
export type QuestionCorrectionDelivery =
    | Readonly<{ status: 'sending' | 'waiting_for_computer' | 'arrived' | 'not_confirmed'; localId: string }>
    | Readonly<{ status: 'failed'; localId: string; reason: QuestionCorrectionFailureReason }>;
export type QuestionCorrection = QuestionCorrectionDelivery & Readonly<{ draft: QuestionCorrectionDraft; at: number }>;
export type QuestionCorrectionsResult = Readonly<{
    corrections: readonly QuestionCorrection[];
    eligibility: QuestionCorrectionEligibility;
    pending: boolean;
}>;
export type QuestionCorrectionTarget = Pick<DecisionHistoryRow,
    'occurrence' | 'source' | 'kind' | 'questions' | 'answer' | 'askingSession' | 'workflowReview' | 'currentCorrection'>;
export type RetainedSentenceCorrection = Readonly<{ factId: string; text: string }>;
export type SendQuestionCorrection = (row: QuestionCorrectionTarget, draft: QuestionCorrectionDraft,
    retainedSentence?: RetainedSentenceCorrection) => Promise<QuestionCorrectionDelivery>;
export type UseLatestQuestionCorrection = (row: DecisionHistoryRow) => QuestionCorrection | undefined;
