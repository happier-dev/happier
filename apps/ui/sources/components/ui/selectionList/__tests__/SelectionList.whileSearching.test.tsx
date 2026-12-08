import * as React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import type { SelectionListProps, SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const step: SelectionListStep = {
    id: 'root',
    inputPlaceholder: 'Search machines',
    emptyStateForQuery: () => ({ label: 'No machines match' }),
    sections: [
        { kind: 'static', id: 'machines', title: 'Your machines', count: 2, options: [
            { id: 'nl1', label: 'nl1', onSelect: () => {} }, { id: 'mac', label: 'mac', onSelect: () => {} }] },
        { kind: 'static', id: 'presets', title: 'Presets', options: [], resultHint: 'Save the choices you use', whileSearching: 'hide' },
        { kind: 'static', id: 'actions', whileSearching: 'keep', options: [{ id: 'one-off', label: 'One-off machine…', onSelect: () => {} }] },
    ],
};

function props(inputValue: string): SelectionListProps {
    return { rootStep: step, onSelect: vi.fn(), onRequestClose: vi.fn(), keyboardHintsEnabled: false, disableTransitions: true,
        testID: 'sl', inputValue };
}

/** What the list draws: row labels and state lines, read from the props the shared row and line owners take. */
function texts(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
    return [...new Set(screen.tree.findAll((node) => typeof node.type !== 'string'
        && (typeof node.props.label === 'string' || typeof node.props.title === 'string'))
        .map((node) => (typeof node.props.label === 'string' ? node.props.label : node.props.title) as string))];
}

let SelectionList: typeof import('../SelectionList').SelectionList;
beforeAll(async () => { ({ SelectionList } = await import('../SelectionList')); }, 240_000);

/** Every string the tree holds for a hint: drawn lines and the status announcement alike. */
function says(screen: Awaited<ReturnType<typeof renderScreen>>, words: string): boolean {
    return screen.tree.findAll((node) => Object.values(node.props as Record<string, unknown>)
        .some((value) => typeof value === 'string' && value.includes(words))).length > 0;
}

describe('SelectionList while a search is typed (PICKER-A fix 5)', () => {
    it('says a search found nothing above the actions it keeps, and only then', async () => {
        const none = await renderScreen(<SelectionList {...props('zzz')} />);
        try {
            expect(texts(none)).toEqual(expect.arrayContaining(['No machines match', 'One-off machine…']));
            // The browse-only empty hint leaves the list and its announcement.
            expect(says(none, 'Save the choices you use')).toBe(false);
        } finally { await none.unmount(); }
        const browsing = await renderScreen(<SelectionList {...props('')} />);
        try {
            expect(says(browsing, 'Save the choices you use')).toBe(true);
            expect(says(browsing, 'No machines match')).toBe(false);
        } finally { await browsing.unmount(); }
        const some = await renderScreen(<SelectionList {...props('nl')} />);
        try {
            expect(texts(some)).toEqual(expect.arrayContaining(['nl1', 'One-off machine…']));
            expect(texts(some)).not.toContain('No machines match');
        } finally { await some.unmount(); }
    });
});
