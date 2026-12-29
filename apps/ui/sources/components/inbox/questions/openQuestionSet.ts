import { Modal } from '@/modal';

import type { AnswerTogetherView } from './answerTogether/AnswerTogetherSheet';
import { AnswerTogetherWindow } from './answerTogether/AnswerTogetherWindow';

/** Opens the running question set: one at a time, or at **Check your answers** (also where Voice hands over). */
export function openQuestionSet({ view = 'one' }: Readonly<{ view?: AnswerTogetherView }> = {}): void {
    Modal.show({
        component: AnswerTogetherWindow,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'answer-together' },
        props: { view },
    });
}
