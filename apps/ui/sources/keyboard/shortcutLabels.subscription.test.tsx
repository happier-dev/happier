import { createStore } from 'zustand/vanilla';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { KeyboardShortcutLabelsContext, useKeyboardShortcutLabel } from './shortcutLabels';
import type { KeyboardCommandId } from './types';

describe('shortcut label subscriptions', () => {
    it('updates a bound label without subscribing controls that have no command', async () => {
        const renders = { bound: 0, unbound: 0 };
        const labels: string[] = [];
        function Probe(props: { kind: keyof typeof renders; commandId?: KeyboardCommandId }) {
            const label = useKeyboardShortcutLabel(props.commandId);
            renders[props.kind] += 1;
            if (label) labels.push(label);
            return null;
        }
        const children = <><Probe kind="bound" commandId="commandPalette.open" /><Probe kind="unbound" /></>;
        const source = createStore<import('./shortcutLabels').KeyboardShortcutLabels>(() => ({ 'commandPalette.open': 'Ctrl+K' }));
        const screen = await renderScreen(<KeyboardShortcutLabelsContext.Provider value={source}>{children}</KeyboardShortcutLabelsContext.Provider>);
        try {
            expect(renders).toEqual({ bound: 1, unbound: 1 });
            await act(async () => { source.setState({ 'session.new': 'Ctrl+N' }); });
            expect(renders).toEqual({ bound: 1, unbound: 1 });
            await act(async () => { source.setState({ 'commandPalette.open': 'Ctrl+J' }); });
            expect(labels).toEqual(['Ctrl+K', 'Ctrl+J']);
            expect(renders).toEqual({ bound: 2, unbound: 1 });
        } finally { await screen.unmount(); }
    });
});
