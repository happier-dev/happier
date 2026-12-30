import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';

export function canAskSomebody(questions: readonly Question[]): boolean {
    return questions.length > 0 && !questions.some(question => question.isSecret);
}
