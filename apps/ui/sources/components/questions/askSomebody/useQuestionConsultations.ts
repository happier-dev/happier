import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { isConsultationInFlight } from './consultationActions';
import type { Consultation } from './askSomebodyTypes';
import {
    consultationOccurrenceKey, openConsultationDraft, projectConsultation, recordsForQuestion, subscribeToConsultations,
    type ConsultationDraft, type ConsultationRecord,
} from './consultationState';

export { forgetQuestionConsultationOccurrence } from './consultationState';

const empty: readonly ConsultationRecord[] = [];
const noDrafts: ReadonlyMap<string, ConsultationDraft | null> = new Map();

export function useQuestionConsultations(
    scope: ServerAccountScope | null, occurrence: PendingRequestOccurrence | null,
): readonly Consultation[] {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const identity = useMemo(() => createServerAccountScope(serverId, accountId), [serverId, accountId]);
    const key = identity && occurrence && (occurrence.serverId == null || occurrence.serverId === serverId)
        && (occurrence.accountId == null || occurrence.accountId === accountId) ? consultationOccurrenceKey(identity, occurrence) : null;
    const source = useMemo(() => {
        let previous = empty;
        const read = () => {
            const next = identity && key ? recordsForQuestion(identity, key) : empty;
            if (next.length !== previous.length || next.some((record, index) => record !== previous[index])) previous = next;
            return previous;
        };
        return { read, subscribe: (listener: () => void) => identity && key ? subscribeToConsultations(identity, listener) : () => {} };
    }, [identity, key]);
    const records = useSyncExternalStore(source.subscribe, source.read, source.read);
    const [opened, setOpened] = useState<{ source: typeof source; drafts: typeof noDrafts } | null>(null);
    const drafts = opened?.source === source ? opened.drafts : noDrafts;
    useEffect(() => {
        if (!records.length) {
            setOpened(null);
            return;
        }
        const retained = records.flatMap(record => {
            const draft = drafts.get(record.id);
            return draft === undefined ? [] : [[record.id, draft] as const];
        });
        const missing = records.filter(record => !drafts.has(record.id));
        if (!missing.length && retained.length === drafts.size) return;
        let current = true;
        void Promise.all(missing.map(async record => [record.id, await openConsultationDraft(record)] as const)).then(entries => {
            if (current) setOpened({ source, drafts: new Map([...retained, ...entries]) });
        });
        return () => { current = false; };
    }, [drafts, records, source]);
    return useMemo(() => records.map(record => projectConsultation(record, drafts.get(record.id),
        isConsultationInFlight(record.scope, record.id))), [drafts, records]);
}
