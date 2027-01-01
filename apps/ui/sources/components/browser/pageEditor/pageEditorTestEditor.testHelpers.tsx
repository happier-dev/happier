import * as React from 'react';

import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';
import type { PageEditor, PageEditorEntry, PageEditorPart, PageEditorPublishInput } from '@/sync/domains/browser/pageEdits/types';

const still = { getSnapshot: () => null, subscribe: () => () => {} };

export function pagePart(selector: string, more: Partial<PageEditorPart> = {}): PageEditorPart {
    return { kind: 'button', tag: 'button', partName: null, target: { kind: 'selector', selector, matchCount: 1 }, words: 'Take it home', styles: {}, rect: { x: 0, y: 0, width: 10, height: 10 }, fallback: null, matchCount: 1,
        parents: [], pageColors: [], linkAddress: null, imageAddress: null, sameParts: 1, previous: null, next: null, ...more };
}

/** The real draft with a page the test presses itself. */
export function createTestPage(entries: readonly PageEditorEntry[] = [], listed: readonly PageEditorPart[] = []) {
    const source = createPageEditorVersions([{ id: 'a', entries }]);
    const published: PageEditorPublishInput[] = [];
    let part: PageEditorPart | null = null;
    const listeners = new Set<() => void>();
    const tell = () => listeners.forEach((listener) => listener());
    const useEditor = (): PageEditor => {
        const snapshot = React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
        const selectedPart = React.useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => part, () => part);
        return {
            availability: { kind: 'ready', environmentId: 'env-production' }, openManaged: async () => ({ kind: 'ok' }), pick: async (at) => {
                const found = 'listed' in at ? listed[at.listed] : undefined;
                if (!found) return { kind: 'noElement' };
                part = found; tell();
                return { kind: 'picked', part: found };
            },
            writing: false, writeOnPage: async () => ({ kind: 'unavailable' }),
            selectedPart, selectedRect: still, hoveredPart: still, clearSelection: () => { part = null; tell(); }, deviceShown: 'computers',
            versions: snapshot.versions, activeVersionId: snapshot.activeVersionId, draft: snapshot.draft, selectVersion: source.selectVersion, addVersion: source.addVersion,
            change: (command) => source.change(command, { kind: 'person' }), takeOutBlocked: () => {}, canUndo: snapshot.canUndo, canRedo: snapshot.canRedo, showToday: source.showToday,
            preview: {}, blocked: null, where: 'thisPage', setWhere: () => {}, whereChoices: [], publishState: 'never',
            save: async () => ({ kind: 'ok' }), reopen: async () => ({ kind: 'ok' }), publish: async (input) => { published.push(input); return { kind: 'ok' }; }, turnOff: async () => ({ kind: 'ok' }), tryEvent: async () => ({ kind: 'ok' }),
            say: async () => ({ sessionId: 'session-1' }), agentTurn: null, putAwayTurn: () => {}, picture: async () => null,
        };
    };
    return { useEditor, press: (next: PageEditorPart) => { part = next; tell(); }, undo: () => source.change({ kind: 'undoLast' }, { kind: 'person' }), entries: () => source.getSnapshot().draft.entries };
}
