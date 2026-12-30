import type { PageEditorAuthor, PageEditorCommand, PageEditorElementEdit, PageEditorEntry, PageEditorPartReference, PageEditorPartTarget, PageEditorPayload } from './types';

type EntryCommand = Exclude<PageEditorCommand, { kind: 'redo' | 'undoLast' }>;

export function isSamePart(left: PageEditorPartTarget, right: PageEditorPartTarget): boolean {
    if (left.matchCount !== right.matchCount) return false;
    switch (left.kind) {
        case 'id': return right.kind === 'id' && left.id === right.id;
        case 'data': return right.kind === 'data' && left.attribute === right.attribute && left.value === right.value;
        case 'selector': return right.kind === 'selector' && left.selector === right.selector;
    }
}

export function partEntries(entries: readonly PageEditorEntry[], part: Pick<PageEditorPartReference, 'target'>) {
    return entries.filter(entry => 'target' in entry.payload && isSamePart(entry.payload.target, part.target));
}

function property(payload: PageEditorPayload): string | null {
    switch (payload.kind) {
        case 'style': return `style:${payload.property}`;
        case 'text':
        case 'image':
        case 'link':
        case 'hidden': return payload.kind;
        default: return null;
    }
}

export function pageEditorEffectTarget(entry: PageEditorEntry & { payload: PageEditorElementEdit }): PageEditorPartTarget {
    return (entry.allMatches && entry.allTarget) || entry.payload.target;
}

function updatePart(
    entries: readonly PageEditorEntry[],
    target: PageEditorPartTarget,
    update: (entry: PageEditorEntry) => PageEditorEntry,
): readonly PageEditorEntry[] {
    const updated = entries.map(entry => 'target' in entry.payload && isSamePart(entry.payload.target, target)
        ? update(entry)
        : entry);
    return updated.some((entry, index) => entry !== entries[index]) ? updated : entries;
}

function setHidden(entries: readonly PageEditorEntry[], matches: (entry: PageEditorEntry) => boolean, hidden: boolean) {
    const changes = (entry: PageEditorEntry) => entry.hidden !== hidden && matches(entry);
    return entries.some(changes) ? entries.map(entry => changes(entry) ? { ...entry, hidden } : entry) : entries;
}

export function changePageEditEntries(
    entries: readonly PageEditorEntry[],
    command: EntryCommand,
    by: PageEditorAuthor,
): readonly PageEditorEntry[] {
    switch (command.kind) {
        case 'group':
            return command.commands.reduce((next, member) => changePageEditEntries(next, member, by), entries);
        case 'put': {
            const next = { ...command.entry, by };
            const current = entries.find(entry => entry.id === next.id);
            const nextProperty = property(next.payload);
            if (nextProperty === null || !('target' in next.payload)) {
                return current ? entries.map(entry => entry === current ? next : entry) : [...entries, next];
            }
            const target = next.payload.target;
            const occupying = entries.find(entry => 'target' in entry.payload
                && isSamePart(entry.payload.target, target) && property(entry.payload) === nextProperty);
            const previous = current ?? occupying;
            return [
                ...entries.filter(entry => entry !== current && entry !== occupying),
                { ...next, id: previous?.id ?? next.id,
                    ...(previous?.allMatches ? { allMatches: true, ...(previous.allTarget ? { allTarget: previous.allTarget } : {}) } : {}) },
            ];
        }
        case 'remove':
        case 'undo': {
            const remaining = entries.filter(entry => entry.id !== command.id);
            return remaining.length === entries.length ? entries : remaining;
        }
        case 'setHidden':
            return setHidden(entries, entry => entry.id === command.entryId, command.hidden);
        case 'hideCode':
            return setHidden(entries, ({ payload }) => payload.kind === 'script' ? command.what !== 'versionStyle'
                : payload.kind === 'css' && command.what !== 'versionScript', true);
        case 'setDevice':
            return updatePart(entries, command.partTarget, entry => entry.device === command.device
                ? entry
                : { ...entry, device: command.device });
        case 'setAllMatches':
            return updatePart(entries, command.partTarget, entry => {
                if (property(entry.payload) === null || (entry.allMatches ?? false) === command.all) return entry;
                const { allTarget: _, ...rest } = entry;
                return { ...rest, allMatches: command.all,
                    ...(command.all && command.allTarget ? { allTarget: command.allTarget } : {}) };
            });
        case 'undoAgentTurn': {
            const remaining = entries.filter(entry => entry.by.kind !== 'agent' || entry.by.turnId !== command.turnId);
            return remaining.length === entries.length ? entries : remaining;
        }
    }
}
