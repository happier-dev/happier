import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';

/** What the person reads as one change: every look of one part made by the same hand is one line. */
export type PageChangeLine = Readonly<{ id: string; entries: readonly [PageEditorEntry, ...PageEditorEntry[]] }>;

const togetherKey = (entry: PageEditorEntry): string | null => entry.payload.kind === 'style'
    ? JSON.stringify([entry.payload.target, entry.device, entry.hidden, entry.by.kind === 'agent' ? entry.by.turnId : entry.by.accountId ?? null]) : null;

export function pageChangeLines(entries: readonly PageEditorEntry[]): readonly PageChangeLine[] {
    const lines: { id: string; entries: [PageEditorEntry, ...PageEditorEntry[]] }[] = [];
    const looks = new Map<string, (typeof lines)[number]>();
    for (const entry of entries) {
        const key = togetherKey(entry);
        const line = key === null ? undefined : looks.get(key);
        if (line) { line.entries.push(entry); continue; }
        const next = { id: entry.id, entries: [entry] as [PageEditorEntry] };
        lines.push(next);
        if (key !== null) looks.set(key, next);
    }
    return lines;
}
