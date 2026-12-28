import type { InteractionTransientAuthorQuestionV1 } from '@happier-dev/plugin-sdk/interactions';
import type { OpenCodeToolPart } from './foregroundToolTracker.js';
import { asRecord, normalizeString } from './openCodeParsing.js';

type OpenCodeRecord = Readonly<Record<string, unknown>>;

const readRecords = (value: unknown): OpenCodeRecord[] => (Array.isArray(value) ? value : [])
  .map(asRecord).filter((record): record is OpenCodeRecord => record !== null);

/**
 * One OpenCode question form as the person gets it. `formId` names the tool call that asks where OpenCode names it,
 * so that the open request, its answer and the tool call in the transcript speak about the same questions.
 */
export function buildOpenCodeHostQuestions(formId: string, rawQuestions: unknown) {
  return readRecords(rawQuestions).map((question, questionIndex) => {
    const id = `${formId}:${questionIndex}`;
    const prompt = normalizeString(question.question) || normalizeString(question.header);
    const options = readRecords(question.options).flatMap(({ label, description }) =>
      typeof label === 'string' && label.trim() ? [{ label, description: normalizeString(description) }] : [],
    );
    if (options.length === 0) return { id, prompt, type: 'text' as const, required: true };
    return {
      id,
      prompt,
      type: question.multiple === true ? 'multipleChoice' as const : 'singleChoice' as const,
      required: true,
      choices: options.map((option, optionIndex) => ({
        id: `${id}:choice:${optionIndex}`,
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
      })),
      allowCustom: typeof question.allowCustom === 'boolean' ? question.allowCustom : question.multiple !== true,
    };
  }) satisfies InteractionTransientAuthorQuestionV1[];
}

/** OpenCode's own question tool as the transcript's question row; null for any other tool, or before its questions are known. */
export function projectOpenCodeQuestionTool(part: OpenCodeToolPart) {
  if (part.tool !== 'question') return null;
  const questions = buildOpenCodeHostQuestions(part.callID, asRecord(part.state.input)?.questions);
  if (questions.length === 0) return null;
  const answers = asRecord(part.state.metadata)?.answers;
  return {
    toolName: 'AskUserQuestion',
    // The form in which the host keeps the open request of this call.
    toolInput: { questions: questions.map(question => ({
      id: question.id,
      question: question.prompt,
      required: question.required,
      ...(question.type === 'text' ? { selection: 'text' } : {
        selection: question.type === 'multipleChoice' ? 'multiple' : 'single',
        options: question.choices,
        ...(question.allowCustom ? { allowCustom: true } : {}),
      }),
    })) },
    ...(Array.isArray(answers) ? { answers: Object.fromEntries(questions.map(({ id }, index) => [id, answers[index] ?? []])) } : {}),
  };
}
