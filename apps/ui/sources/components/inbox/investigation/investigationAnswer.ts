import { numberedSection, readAdviceChoice } from '@/components/questions/askSomebody/readAdviceForQuestion';
import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { areAllQuestionsAnswered } from '@/components/tools/renderers/workflow/questionAnswers';
import type { QuestionFormState } from '@/components/tools/renderers/workflow/useQuestionForm';

type InvestigationAnswer = Readonly<{ form: QuestionFormState }>
    | Readonly<{ refusal: 'incomplete_question_answer' | 'unnumbered_question_answer' }>;

const plain = (text: string) => text.replace(/\*\*/gu, '').trim().normalize('NFC').toLowerCase();

/** The choice these words name themselves. A number, or a second choice on any line, leaves open which one is meant. */
function readChoice(words: string, question: Question): Readonly<{ index: number; alone: boolean }> | null {
    const index = readAdviceChoice(words.trim().replace(/\s*\n\s*/gu, ' — '), question);
    if (index === null) return null;
    const said = plain(words);
    const label = plain(question.options[index]!.label);
    if (!said.startsWith(label)) return null;
    return { index, alone: /^[.!]?$/u.test(said.slice(label.length)) };
}

/** The numbered parts of a reply to several questions; words above the first belong to it. Null when a number is missing its question. */
function readParts(words: string, count: number): ReadonlyMap<number, Readonly<{ part: string; above: string }>> | null {
    const sections = [...words.matchAll(numberedSection)];
    const parts = new Map<number, Readonly<{ part: string; above: string }>>();
    let last = 0;
    for (const [index, section] of sections.entries()) {
        const position = Number(section[1]);
        if (position <= last || position > count) return null;
        last = position;
        parts.set(position - 1, { part: words.slice(section.index + section[0].length, sections[index + 1]?.index).trim(),
            above: index === 0 ? words.slice(0, section.index).trim() : '' });
    }
    return parts.size > 0 ? parts : null;
}

/**
 * The answer a reply's words give to its question. Every word goes along: as the answer, as the note beside a choice, or
 * as the answer in the person's own words. Where the question has no place for them, nothing is sent.
 */
export function readInvestigationAnswer(questions: readonly Question[], words: string): InvestigationAnswer {
    const selections = new Map<number, ReadonlySet<number>>();
    const freeformAnswers = new Map<number, string>();
    const notes = new Map<number, string>();
    const parts = questions.length === 1 ? new Map([[0, { part: words, above: '' }]]) : readParts(words, questions.length);
    // A question the reply skips never goes out with words the card didn't show: its prefilled ones, or none at all.
    if (!parts || questions.some((question, index) => !parts.has(index) && (question.freeform?.initialValue !== undefined
        || (question.required && question.freeform?.allowEmpty === true)))) return { refusal: 'unnumbered_question_answer' };
    for (const [index, { part, above }] of parts) {
        const question = questions[index]!;
        const all = above ? `${above}\n${part}` : part;
        const choice = question.options.length > 0 ? readChoice(part, question) : null;
        const alone = choice?.alone === true && !above;
        const noted = choice !== null && question.canonical && question.allowNote === true;
        const typed = !alone && !noted;
        if (typed && question.options.length > 0 && !question.freeform) return { refusal: 'incomplete_question_answer' };
        if (choice && (!typed || question.selection === 'multiple')) selections.set(index, new Set([choice.index]));
        if (noted && !alone) notes.set(index, all);
        freeformAnswers.set(index, typed ? all : '');
    }
    const form: QuestionFormState = { selections, freeformAnswers, notes, busy: false, outcome: null };
    if (areAllQuestionsAnswered(questions, form)) return { form };
    return { refusal: parts.size < questions.length ? 'unnumbered_question_answer' : 'incomplete_question_answer' };
}
