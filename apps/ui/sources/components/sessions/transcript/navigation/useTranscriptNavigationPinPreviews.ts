import * as React from 'react';

import { findTranscriptNavigationPinMessage } from './deriveTranscriptNavigationEntries';
import type { TranscriptNavigationEntry, TranscriptNavigationLoadedMessage } from './transcriptNavigationTypes';

export type ReadTranscriptNavigationPinMessages = (
    seqs: readonly number[],
    signal: AbortSignal,
) => Promise<readonly TranscriptNavigationLoadedMessage[]>;

type PreviewRead = Readonly<{
    owner: ReadTranscriptNavigationPinMessages;
    rowsBySeq: ReadonlyMap<number, readonly TranscriptNavigationLoadedMessage[]>;
}>;

function needsPinPreview(entry: TranscriptNavigationEntry): entry is TranscriptNavigationEntry & { seq: number } {
    return entry.pinned && entry.seq !== null && !entry.loaded
        && (entry.role === 'user' ? entry.promptPreview === null : entry.responsePreview === null);
}

export function useTranscriptNavigationPinPreviews(
    entries: readonly TranscriptNavigationEntry[],
    active: boolean,
    read: ReadTranscriptNavigationPinMessages | undefined,
) {
    const [result, setResult] = React.useState<PreviewRead | null>(null);
    const rowsBySeq = result?.owner === read ? result?.rowsBySeq : undefined;
    const pending = React.useMemo(() => {
        if (!active || !read) return '';
        const seqs = entries.filter(needsPinPreview).map(entry => entry.seq).filter(seq => !rowsBySeq?.has(seq));
        return [...new Set(seqs)].sort((a, b) => a - b).join(',');
    }, [active, entries, read, rowsBySeq]);

    React.useEffect(() => {
        if (!read || !pending) return;
        const controller = new AbortController();
        const seqs = pending.split(',').map(Number);
        const settle = (messages: readonly TranscriptNavigationLoadedMessage[]) => {
            if (controller.signal.aborted) return;
            const rows = new Map<number, TranscriptNavigationLoadedMessage[]>(seqs.map(seq => [seq, []]));
            for (const message of messages) {
                if (message.seq !== null) rows.get(message.seq)?.push(message);
            }
            setResult(previous => ({
                owner: read,
                rowsBySeq: new Map([...(previous?.owner === read ? previous.rowsBySeq : []), ...rows]),
            }));
        };
        void read(seqs, controller.signal).then(settle, () => settle([]));
        return () => controller.abort();
    }, [pending, read]);

    const retry = React.useCallback((entry: TranscriptNavigationEntry) => {
        const seq = entry.seq;
        if (seq === null) return;
        setResult(previous => {
            if (!previous || previous.owner !== read || !previous.rowsBySeq.has(seq)) return previous;
            const next = new Map(previous.rowsBySeq);
            next.delete(seq);
            return { owner: previous.owner, rowsBySeq: next };
        });
    }, [read]);

    const withPreviews = React.useMemo(() => {
        if (!active || !read) return entries;
        return entries.map(entry => {
            if (!needsPinPreview(entry)) return entry;
            const rows = rowsBySeq?.get(entry.seq);
            if (!rows) return { ...entry, pinPreviewStatus: 'loading' as const };
            const message = findTranscriptNavigationPinMessage(rows, entry);
            if (!message) return { ...entry, pinPreviewStatus: 'unavailable' as const };
            if (!message.text) return entry;
            return {
                ...entry,
                label: entry.label || message.text,
                createdAtMs: message.createdAtMs ?? entry.createdAtMs,
                ...(entry.role === 'user' ? { promptPreview: message.text } : { responsePreview: message.text }),
            };
        });
    }, [active, entries, read, rowsBySeq]);

    return { entries: withPreviews, retry };
}
