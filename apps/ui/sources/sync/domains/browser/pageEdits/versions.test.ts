import { describe, expect, it } from 'vitest';

import { createPageEditorVersions } from './versions';
import type { PageEditorCommand } from './types';

const person = { kind: 'person' } as const;
const agent = { kind: 'agent', sessionId: 'session', agentId: 'codex', turnId: 'turn' } as const;
const target = { kind: 'id', id: 'checkout', matchCount: 1 } as const;

function color(id: string, value: string, gesture?: string): Extract<PageEditorCommand, { kind: 'put' }> {
    return { kind: 'put', gesture, entry: {
        id,
        hidden: false,
        device: 'both',
        partKind: 'button',
        partName: 'checkout',
        payload: { kind: 'style', target, property: 'color', value },
    } };
}

describe('page editor versions', () => {
    it('replays a continuous live gesture as one history step while keeping the previous value', () => {
        const editor = createPageEditorVersions();
        editor.addVersion();
        editor.change(color('initial', 'red'), person);
        editor.change(color('begin', 'green', 'drag'), person);
        expect(editor.getSnapshot().draft.entries[0]?.payload).toMatchObject({ value: 'green' });
        editor.change(color('end', 'blue', 'drag'), person);
        expect(editor.getSnapshot().draft.entries).toMatchObject([{ id: 'initial', payload: { value: 'blue' } }]);

        editor.change({ kind: 'undoLast' }, person);
        expect(editor.getSnapshot()).toMatchObject({ canRedo: true, draft: { entries: [{ payload: { value: 'red' } }] } });
        editor.change({ kind: 'redo' }, person);
        expect(editor.getSnapshot().draft.entries).toMatchObject([{ payload: { value: 'blue' } }]);
    });

    it('applies grouped puts, visibility changes and removals as one reversible step each', () => {
        const editor = createPageEditorVersions([{ id: 'a', entries: [] }]);
        const ids = ['color', 'words'];
        editor.change({ kind: 'group', commands: [
            color('color', 'red'),
            { kind: 'put', entry: { id: 'words', hidden: false, device: 'both', partKind: 'button',
                partName: 'Checkout', payload: { kind: 'text', target, text: 'Buy' } } },
        ] }, person);
        const entries = () => editor.getSnapshot().draft.entries;
        expect(entries().map(({ id }) => id)).toEqual(ids);
        editor.change({ kind: 'undoLast' }, person);
        expect(entries()).toEqual([]);
        editor.change({ kind: 'redo' }, person);
        editor.change({ kind: 'group', commands: ids.map(entryId => ({ kind: 'setHidden', entryId, hidden: true })) }, person);
        expect(entries().map(({ hidden }) => hidden)).toEqual([true, true]);
        editor.change({ kind: 'undoLast' }, person);
        expect(entries().map(({ hidden }) => hidden)).toEqual([false, false]);
        editor.change({ kind: 'group', commands: ids.map(id => ({ kind: 'undo', id })) }, person);
        expect(entries()).toEqual([]);
        editor.change({ kind: 'undoLast' }, person);
        expect(entries().map(({ id }) => id)).toEqual(ids);
    });

    it('copies the open version and starts empty from today, up to four versions', () => {
        const editor = createPageEditorVersions();
        editor.addVersion();
        editor.change(color('first', 'red'), person);
        editor.addVersion();
        editor.change(color('other', 'green'), person);
        editor.selectVersion('today');
        editor.addVersion();
        editor.addVersion();
        editor.addVersion();

        expect(editor.getSnapshot().versions.map(version => [version.id, version.entries[0]?.payload])).toEqual([
            ['a', { kind: 'style', target, property: 'color', value: 'red' }],
            ['b', { kind: 'style', target, property: 'color', value: 'green' }],
            ['c', undefined],
            ['d', undefined],
        ]);
        expect(editor.getSnapshot().activeVersionId).toBe('d');
    });

    it('temporarily clears preview and undoes only entries attributed to the requested turn', () => {
        const editor = createPageEditorVersions();
        editor.addVersion();
        editor.change(color('color', 'red'), agent);
        editor.change({ kind: 'put', entry: {
            id: 'event', hidden: false, device: 'both', partKind: 'button', partName: null,
            payload: { kind: 'event', rule: { name: 'checkout_clicked', targets: [target], kind: 'press' } },
        } }, person);
        const draft = editor.getSnapshot().draft;
        editor.showToday(true);
        expect(editor.getSnapshot().previewEntries).toEqual([]);
        expect(editor.getSnapshot().draft).toBe(draft);
        editor.showToday(false);
        expect(editor.getSnapshot().previewEntries).toBe(draft.entries);

        editor.change({ kind: 'undoAgentTurn', turnId: agent.turnId }, person);
        expect(editor.getSnapshot().draft.entries).toMatchObject([{ id: 'event', by: person }]);
    });
});
