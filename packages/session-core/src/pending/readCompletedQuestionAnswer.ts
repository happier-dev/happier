import type { SessionAnswerConsentOutcomeV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';

import { describeRecordedAnswers, isRecord, normalizeAskUserQuestionInput, readAskUserQuestionResult } from './askUserQuestionContent.js';

type Completion = Readonly<{
    status?: string;
    answerConsentOutcome?: SessionAnswerConsentOutcomeV1;
    arguments?: unknown;
    result?: unknown;
    structuredAnswersV1?: unknown;
    answers?: unknown;
    answerDetails?: unknown;
    secretAnsweredQuestionIds?: readonly string[];
}>;

/** What was answered to a completed question, in the choices' own words; nothing that was typed as a secret. */
export function readCompletedQuestionAnswer(completion: Completion, isQuestion = true) {
    const legacyResult = readAskUserQuestionResult(completion.result);
    const questionInput = isQuestion ? normalizeAskUserQuestionInput(completion.arguments) : null;
    const secretKeys = new Set([
        ...questionInput?.questions.filter(question => question.isSecret).map(question => question.answerKey) ?? [],
        ...completion.secretAnsweredQuestionIds ?? [],
    ]);
    // Older records can still hold what was typed as a secret; it goes no further than here.
    const withoutSecrets = <T,>(record: T): T => (secretKeys.size === 0 || !isRecord(record) ? record
        : Object.fromEntries(Object.entries(record).filter(([key]) => !secretKeys.has(key))) as T);
    const values = isQuestion && !questionInput ? null
        : withoutSecrets(readAskUserQuestionResult(completion.structuredAnswersV1 ?? completion.answers ?? legacyResult?.answers));
    const details = isQuestion && !questionInput ? undefined : withoutSecrets(completion.answerDetails ?? legacyResult?.answerDetails);
    const recordedQuestions = questionInput?.questions.filter(question =>
        (values && Object.hasOwn(values, question.answerKey)) || (isRecord(details) && Object.hasOwn(details, question.answerKey)));
    const described = recordedQuestions?.length ? describeRecordedAnswers(recordedQuestions, { answers: values ?? {}, answerDetails: details }) : null;
    const answerConsentOutcome = isQuestion && completion.status === 'approved' ? completion.answerConsentOutcome : undefined;
    return { questionInput, values, details, described, answerConsentOutcome };
}
