import { Modal } from '@/modal';
import { t } from '@/text';

/** Names the questions that were settled before they could go out; `sentTo` only once the rest is known to have gone. */
export function showLeftOutQuestions(leftOut: readonly string[], sentTo: string | null): void {
    if (leftOut.length === 0) return;
    const questions = leftOut.join('\n');
    Modal.alert(t('askSomebody.leftOutTitle'), sentTo ? t('askSomebody.leftOut', { name: sentTo, questions }) : questions);
}
