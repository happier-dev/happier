import { changePageEditEntries } from './draft';
import type { PageEditorAuthor, PageEditorCommand, PageEditorDraft, PageEditorSelection, PageEditorVersion } from './types';

type History = {
    previous: readonly PageEditorVersion[];
    next: readonly PageEditorVersion[];
    gesture?: string;
};

const versionIds = ['a', 'b', 'c', 'd'] as const;
const today: PageEditorDraft = { entries: [] };
const emptyHistory: History = { previous: [], next: [] };

export function createPageEditorVersions(initialVersions: readonly PageEditorVersion[] = []) {
    let versions = initialVersions;
    let activeVersionId: PageEditorVersion['id'] | 'today' = initialVersions[0]?.id ?? 'today';
    let held = false;
    const historyById = new Map<PageEditorSelection, History>();
    const listeners = new Set<() => void>();

    function readActive() {
        return versions.find(version => version.id === activeVersionId);
    }

    function readHistory(): History {
        return historyById.get(activeVersionId) ?? emptyHistory;
    }

    function project() {
        const draft = readActive() ?? today;
        const history = readHistory();
        return {
            versions,
            activeVersionId,
            draft,
            previewEntries: held ? today.entries : draft.entries,
            canUndo: history.previous.length > 0,
            canRedo: history.next.length > 0,
        };
    }

    let snapshot = project();
    function publish() {
        snapshot = project();
        listeners.forEach(listener => listener());
    }

    function selectVersion(id: PageEditorSelection) {
        const nextId = id === 'today' ? id : versions.find(version => version.id === id)?.id;
        if (nextId === undefined || nextId === activeVersionId) return;
        const history = historyById.get(activeVersionId);
        if (history?.gesture !== undefined) historyById.set(activeVersionId, { ...history, gesture: undefined });
        activeVersionId = nextId;
        publish();
    }

    function addVersion() {
        const id = versionIds.find(candidate => !versions.some(version => version.id === candidate));
        if (id === undefined) return;
        versions = [...versions, { id, entries: snapshot.draft.entries }];
        selectVersion(id);
    }

    function change(command: PageEditorCommand, by: PageEditorAuthor) {
        const current = readActive();
        if (!current) return;
        const history = readHistory();
        let next: PageEditorVersion;
        if (command.kind === 'undoLast') {
            const previous = history.previous.at(-1);
            if (!previous) return;
            next = previous;
            historyById.set(current.id, { previous: history.previous.slice(0, -1), next: [...history.next, current] });
        } else if (command.kind === 'redo') {
            const redo = history.next.at(-1);
            if (!redo) return;
            next = redo;
            historyById.set(current.id, { previous: [...history.previous, current], next: history.next.slice(0, -1) });
        } else {
            const entries = changePageEditEntries(current.entries, command, by);
            if (entries === current.entries) return;
            next = { ...current, entries };
            const gesture = command.kind === 'put' ? command.gesture : undefined;
            historyById.set(current.id, {
                previous: gesture !== undefined && history.gesture === gesture ? history.previous : [...history.previous, current],
                next: [],
                gesture,
            });
        }
        versions = versions.map(version => version === current ? next : version);
        publish();
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        addVersion,
        selectVersion,
        change,
        replaceVersions(next: readonly PageEditorVersion[]) {
            versions = next;
            activeVersionId = next.find(version => version.id === activeVersionId)?.id ?? next[0]?.id ?? 'today';
            held = false;
            historyById.clear();
            publish();
        },
        showToday(next: boolean) {
            if (held === next) return;
            held = next;
            publish();
        },
    };
}
