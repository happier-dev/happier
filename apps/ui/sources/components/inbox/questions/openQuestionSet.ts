import { Modal } from '@/modal';

import type { AnswerTogetherView } from './answerTogether/AnswerTogetherSheet';
import { AnswerTogetherWindow } from './answerTogether/AnswerTogetherWindow';

/** Lab `tog6`: two choices a line with their pictures. */
const WIDTH_PX = 620;

/**
 * Opens the running question set: one at a time, or all of them in one list (picked rows, and where Voice hands over).
 * `inbox`: the Inbox behind it shows what became of each answer, so Send closes the window.
 */
export function openQuestionSet({ view = 'one', results = 'inbox', onSent }: Readonly<{ view?: AnswerTogetherView; results?: 'inbox' | 'here'; onSent?: () => void }> = {}): void {
    Modal.show({
        component: AnswerTogetherWindow,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md', width: WIDTH_PX }, testID: 'answer-together' },
        props: { view, results, onSent },
    });
}
