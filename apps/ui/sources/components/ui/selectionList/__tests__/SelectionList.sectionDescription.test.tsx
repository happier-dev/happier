import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SelectionList } from '../SelectionList';
import type { SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// A section heading may finish its thought on the same line ("Presets  How a session starts…"): the
// description belongs to the heading, in its own quieter ink, never a row and never a second line above the rows.
describe('SelectionList section description', () => {
    it('draws a static and a dynamic section description inside its own heading', async () => {
        const step: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search presets, roles and crews',
            sections: [
                { kind: 'static', id: 'presets', title: 'Presets', description: 'How a session starts',
                    options: [{ id: 'work', label: 'Work' }] },
                { kind: 'dynamic', id: 'crews', title: 'Crews', description: 'A lead and the agents it works with',
                    resolve: async () => ({ options: [{ id: 'bugs', label: 'Bug squad' }] }) },
            ],
        };
        const screen = await renderScreen(
            <SelectionList rootStep={step} onSelect={vi.fn()} onRequestClose={vi.fn()} disableTransitions testID="sl" />,
        );
        // A dynamic section resolves after its debounce (default 120 ms).
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
        const text = screen.getTextContent();
        expect(text).toContain('Presets How a session starts');
        expect(text).toContain('Crews A lead and the agents it works with');
    });

    it('reads a sentence true of every row in full, once, under its heading', async () => {
        const note = 'Using this account makes the session visible to the Team.';
        const step: SelectionListStep = { id: 'root', inputPlaceholder: 'Search',
            sections: [{ kind: 'static', id: 'account', title: 'Studio · Team', note,
                options: [{ id: 'a', label: 'Model A' }, { id: 'b', label: 'Model B' }] }] };
        const screen = await renderScreen(
            <SelectionList rootStep={step} onSelect={vi.fn()} onRequestClose={vi.fn()} disableTransitions testID="sl" />,
        );
        const drawn = screen.findAllByTestId('sl:section:account:header:note');
        expect(drawn.length).toBeGreaterThan(0);
        expect(drawn[0]!.props.numberOfLines).toBeUndefined();
        const text = screen.getTextContent();
        expect(text.indexOf(note)).toBeGreaterThan(text.indexOf('Studio · Team'));
        expect(text.indexOf(note)).toBeLessThan(text.indexOf('Model A'));
    });
});
