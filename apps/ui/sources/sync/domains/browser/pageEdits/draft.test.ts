import { describe, expect, it } from 'vitest';

import { changePageEditEntries } from './draft';
import type { PageEditorEntry, PageEditorStyleProperty } from './types';

const person = { kind: 'person' } as const;
const agent = { kind: 'agent', sessionId: 'session-agent', agentId: 'codex', turnId: 'turn' } as const;
const target = { kind: 'id', id: 'checkout', matchCount: 1 } as const;

function edit(id: string, property: PageEditorStyleProperty, value: string, by: PageEditorEntry['by'] = person): PageEditorEntry {
    return {
        id,
        by,
        device: 'both',
        hidden: false,
        partKind: 'button',
        partName: 'checkout',
        payload: { kind: 'style', target, property, value },
    };
}

describe('page edit draft', () => {
    it('undoes a middle entry while retaining the surrounding entries in order', () => {
        const align = edit('align', 'text-align', 'center');
        const color = edit('color', 'color', 'red');
        const size = edit('size', 'font-size', '20px', agent);

        const undone = changePageEditEntries([align, color, size], { kind: 'undo', id: color.id }, person);

        expect(undone).toEqual([align, size]);
    });

    it('keeps the most recent writer and value for a property and preserves independent edits', () => {
        const color = edit('red', 'color', 'red');
        const size = edit('size', 'font-size', '20px');
        const { by, ...agentColor } = edit('green', 'color', 'green', agent);

        const changed = changePageEditEntries([color, size], { kind: 'put', entry: agentColor }, by);

        expect(changed).toEqual([size, { ...agentColor, by, id: color.id }]);
        expect(changePageEditEntries(changed, { kind: 'remove', id: color.id }, person)).toEqual([size]);
    });

    it('replaces an existing entry by id when the entry itself is changed', () => {
        const event = {
            id: 'event', by: person, hidden: false, device: 'both', partKind: 'button', partName: null,
            payload: { kind: 'event', rule: { name: 'checkout_started', kind: 'press', targets: [target] } },
        } as const satisfies PageEditorEntry;
        const revised = { ...event, payload: { ...event.payload, rule: { ...event.payload.rule, name: 'checkout_confirmed' } } };

        expect(changePageEditEntries([event], { kind: 'put', entry: revised }, person)).toEqual([revised]);
    });
});
