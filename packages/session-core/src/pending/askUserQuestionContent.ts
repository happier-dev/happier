import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { formatStructuredQuestionAnswer, StructuredQuestionAnswerDetailsV1Schema } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import { QuestionProjectSecretV1Schema, type QuestionProjectSecretV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { TaskResourceAddressV1Schema, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import { InteractionTransientQuestionArtifactReferenceV1Schema, type InteractionTransientQuestionArtifactReferenceV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';

/** A kept file an agent put into its question: a picture, or the small page it made. */
export type QuestionArtifactReference = InteractionTransientQuestionArtifactReferenceV1;

export interface QuestionOption {
    answerValue: string;
    label: string;
    description: string;
    settingMutation?: unknown;
    picture?: QuestionArtifactReference;
}

interface QuestionFreeform {
    placeholder?: string;
    description?: string;
    inputMode: 'singleLine' | 'multiLine';
    initialValue?: string;
    whitespace: 'preserve' | 'trim';
    allowEmpty: boolean;
}

export interface Question {
    canonical: boolean;
    answerKey: string;
    question: string;
    header?: string;
    description?: string;
    options: QuestionOption[];
    multiSelect: boolean;
    required: boolean;
    selection: 'text' | 'single' | 'multiple';
    minSelections?: number;
    maxSelections?: number;
    allowNote?: boolean;
    isSecret?: boolean;
    freeform?: QuestionFreeform;
    /** The thing the question is about. */
    picture?: QuestionArtifactReference;
    /** A small page that suggests an answer to this question; it never sends one. */
    page?: QuestionArtifactReference;
}

export interface AskUserQuestionInput {
    title?: string;
    questions: Question[];
    happierDialog?: unknown;
    /** The Task the question is about, always with its owner. */
    task?: TaskResourceAddressV1;
    /** The choice where the person gives the asking Session's Project the secret for one variable. */
    projectSecret?: QuestionProjectSecretV1;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function readArtifactReference(value: unknown): QuestionArtifactReference | undefined {
    const reference = InteractionTransientQuestionArtifactReferenceV1Schema.safeParse(value);
    return reference.success ? reference.data : undefined;
}

/** What a question is about, stored beside its questions. */
export function readQuestionTask(value: unknown): TaskResourceAddressV1 | undefined {
    return isRecord(value) ? TaskResourceAddressV1Schema.safeParse(value.task).data : undefined;
}

function normalizeQuestionOption(value: unknown, canonical: boolean): QuestionOption | null {
    if (!isRecord(value) || typeof value.label !== 'string') return null;
    const answerValue = canonical
        ? readOptionalString(value.id)
        : (readOptionalString(value.choice) ?? value.label);
    if (!answerValue) return null;
    const picture = canonical ? readArtifactReference(value.picture) : undefined;
    return {
        answerValue,
        label: value.label,
        description: readOptionalString(value.description) ?? '',
        ...('settingMutation' in value ? { settingMutation: value.settingMutation } : {}),
        ...(picture ? { picture } : {}),
    };
}

function normalizeCanonicalQuestion(value: Record<string, unknown>): Question | null {
    if (
        typeof value.id !== 'string'
        || value.id.trim().length === 0
        || typeof value.question !== 'string'
        || (value.selection !== 'text' && value.selection !== 'single' && value.selection !== 'multiple')
    ) {
        return null;
    }

    const header = readOptionalString(value.header);
    const picture = readArtifactReference(value.picture);
    const page = readArtifactReference(value.page);
    const common = {
        canonical: true,
        answerKey: value.id,
        question: value.question,
        ...(header ? { header } : {}),
        description: readOptionalString(value.description),
        ...(value.isSecret === true ? { isSecret: true } : {}),
        ...(picture ? { picture } : {}),
        ...(page ? { page } : {}),
    };
    if (value.selection === 'text') {
        const presentation = isRecord(value.presentation) ? value.presentation : {};
        return {
            ...common,
            ...(value.allowNote === true ? { allowNote: true } : {}),
            options: [],
            multiSelect: false,
            required: value.required === true,
            selection: 'text',
            freeform: {
                // What a page proposes can be a whole sentence: the field shows all of it.
                inputMode: presentation.inputMode === 'multiLine' || page ? 'multiLine' : 'singleLine',
                ...(typeof presentation.placeholder === 'string' ? { placeholder: presentation.placeholder } : {}),
                ...(typeof presentation.initialValue === 'string' ? { initialValue: presentation.initialValue } : {}),
                whitespace: presentation.whitespace === 'preserve' ? 'preserve' : 'trim',
                allowEmpty: presentation.allowEmpty === true,
            },
        };
    }

    const options = Array.isArray(value.options)
        ? value.options.map((option) => normalizeQuestionOption(option, true))
        : [];
    if (options.some((option) => option === null)) return null;
    const summary = buildAgentRequestSemanticSummary({
        kind: 'user_action', toolName: 'AskUserQuestion', toolInput: { questions: [value] },
    }).questions[0];
    if (!summary || (summary.minSelections !== undefined && summary.minSelections > options.length)) return null;
    return {
        ...common,
        options: options as QuestionOption[],
        multiSelect: value.selection === 'multiple',
        required: value.required === true,
        selection: value.selection,
        ...(summary.minSelections === undefined ? {} : { minSelections: summary.minSelections }),
        ...(summary.maxSelections === undefined ? {} : { maxSelections: summary.maxSelections }),
        ...(summary.allowNote === undefined ? {} : { allowNote: summary.allowNote }),
        ...(value.allowCustom === true
            ? {
                freeform: {
                    inputMode: 'singleLine' as const,
                    whitespace: 'trim' as const,
                    allowEmpty: false,
                },
            }
            : {}),
    };
}

function normalizeLegacyQuestion(value: Record<string, unknown>): Question | null {
    if (typeof value.question !== 'string') return null;
    const header = readOptionalString(value.header);
    const answerKey = buildAgentRequestSemanticSummary({
        kind: 'user_action', toolName: 'AskUserQuestion', toolInput: { questions: [value] },
    }).questions[0]?.answerKey;
    if (!answerKey) return null;
    const options = Array.isArray(value.options)
        ? value.options.map((option) => normalizeQuestionOption(option, false))
        : [];
    if (options.some((option) => option === null)) return null;
    const freeform = isRecord(value.freeform) ? value.freeform : null;
    return {
        canonical: false,
        answerKey,
        question: value.question,
        ...(header ? { header } : {}),
        options: options as QuestionOption[],
        multiSelect: value.multiSelect === true,
        required: value.required !== false,
        ...(value.isSecret === true ? { isSecret: true } : {}),
        selection: value.multiSelect === true ? 'multiple' : (options.length === 0 ? 'text' : 'single'),
        ...(freeform || options.length === 0
            ? {
                freeform: {
                    inputMode: 'singleLine' as const,
                    ...(typeof freeform?.placeholder === 'string' ? { placeholder: freeform.placeholder } : {}),
                    ...(typeof freeform?.description === 'string' ? { description: freeform.description } : {}),
                    whitespace: 'trim' as const,
                    allowEmpty: false,
                },
            }
            : {}),
    };
}

export function normalizeAskUserQuestionInput(value: unknown): AskUserQuestionInput | null {
    if (!isRecord(value) || !Array.isArray(value.questions) || value.questions.length === 0) return null;
    const questions = value.questions.map((question) => {
        if (!isRecord(question)) return null;
        return 'selection' in question
            ? normalizeCanonicalQuestion(question)
            : normalizeLegacyQuestion(question);
    });
    if (questions.some((question) => question === null)) return null;
    const title = readOptionalString(value.title);
    const task = readQuestionTask(value);
    const secret = QuestionProjectSecretV1Schema.safeParse(value.projectSecret).data;
    const projectSecret = secret && questions.length === 1 && questions[0]?.selection === 'single'
        && questions[0].options.some(option => option.answerValue === secret.choiceId) ? secret : undefined;
    return {
        // An agent often gives its only question as the title too: say it once.
        ...(title?.trim() && !questions.some((question) => question?.question.trim() === title.trim()) ? { title } : {}),
        questions: questions as Question[],
        ...('happierDialog' in value ? { happierDialog: value.happierDialog } : {}),
        ...(task ? { task } : {}),
        ...(projectSecret ? { projectSecret } : {}),
    };
}

export function readAskUserQuestionResult(result: unknown): Record<string, unknown> | null {
    let parsedResult = result;
    if (typeof parsedResult === 'string') {
        try {
            parsedResult = JSON.parse(parsedResult) as unknown;
        } catch {
            return null;
        }
    }
    return isRecord(parsedResult) ? parsedResult : null;
}

export function describeRecordedAnswers(
    questions: readonly Question[],
    answer: Readonly<{ answers?: unknown; answerDetails?: unknown }> | null,
): Record<string, string> | null {
    if (!isRecord(answer?.answers)) return null;
    const answers = answer.answers;
    const details = readRecordedAnswerDetails(answer);
    return Object.fromEntries(questions.map((question) => {
        const raw = answers[question.answerKey];
        const values = typeof raw === 'string' ? [raw]
            : Array.isArray(raw) && raw.every((value): value is string => typeof value === 'string') ? raw : [];
        const chosen = values.map((value) =>
            question.options.find((option) => option.answerValue === value)?.label ?? value);
        return [question.answerKey, formatStructuredQuestionAnswer(chosen, details?.[question.answerKey])];
    }));
}

/** What the chosen choices mean, in the asker's own words; several each keep their name. */
export function describeChosenMeaning(question: Question, chosenValues: readonly string[]): string | null {
    const chosen = question.options.filter((option) => chosenValues.includes(option.answerValue) && option.description.trim());
    if (chosenValues.length === 1) return chosen[0]?.description.trim() ?? null;
    return chosen.map((option) => `${option.label}: ${option.description.trim()}`).join('\n') || null;
}

/** The values a kept answer chose for one question. */
export function readRecordedChoiceValues(question: Question, answer: Readonly<{ answers?: unknown }> | null): readonly string[] {
    const raw = isRecord(answer?.answers) ? answer.answers[question.answerKey] : undefined;
    return typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string') : [];
}

export function readRecordedAnswerDetails(answer: Readonly<{ answerDetails?: unknown }> | null) {
    return StructuredQuestionAnswerDetailsV1Schema.safeParse(answer?.answerDetails).data;
}
