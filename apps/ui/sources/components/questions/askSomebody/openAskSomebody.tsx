import { Modal } from '@/modal';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { t } from '@/text';

import { canAskSomebody } from './canAskSomebody';
import { consultationOccurrenceKey, openConsultationDraft, readConsultationRecord, type ConsultationDraft } from './consultationState';
import { AskSomebodyWindow } from './AskSomebodyWindow';
import type { AskSomebodyItem, Consultation } from './askSomebodyTypes';

export type OpenAskSomebodyInput = Readonly<{
    scope: ServerAccountScope;
    /** Every question asked in one go; approvals are never among them. */
    items: readonly AskSomebodyItem[];
    /** Passages picked before the window opened (a selection in a document or a chat). */
    picked?: readonly string[];
    /** What the person already said; it stands in the window's line, still theirs to change. */
    line?: string;
    /** Approvals were picked too; the window says why they aren't asked. */
    approvalsStay?: boolean;
    /** Asks the same questions again, from what was sent before. */
    again?: Consultation;
}>;

/** Ask somebody…: the one window for a question the person doesn't want to answer alone, or for several. */
export function openAskSomebody(input: OpenAskSomebodyInput): void {
    const items = input.items.filter(item => canAskSomebody(item.questions) &&
        (item.occurrence.serverId == null || item.occurrence.serverId === input.scope.serverId) &&
        (item.occurrence.accountId == null || item.occurrence.accountId === input.scope.accountId));
    if (items.length === 0) return;
    const again = input.again;
    if (again) {
        if (!areServerAccountScopesEqual(input.scope, again.scope)) return;
        const { id } = again;
        const record = readConsultationRecord(input.scope, id);
        if (!record) return;
        void openConsultationDraft(record).then(draft => {
            const current = readConsultationRecord(input.scope, id);
            if (!current) return;
            if (!draft) {
                Modal.alert(t('askSomebody.failed'));
                return;
            }
            const keys = new Set(current.occurrences.map(occurrence => consultationOccurrenceKey(input.scope, occurrence)));
            const questions = draft.questions.filter(item => keys.has(item.key));
            show({ ...input, items, again: { ...again, occurrences: current.occurrences } }, { ...draft, questions });
        });
        return;
    }
    show({ ...input, items });
}

function show(input: OpenAskSomebodyInput, repeat?: ConsultationDraft): void {
    Modal.show({
        component: AskSomebodyWindow,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md', width: input.items.reduce((sum, item) => sum + item.questions.length, 0) > 1 ? 640 : 560 }, testID: 'ask-somebody' },
        props: { ...input, repeat },
    });
}
