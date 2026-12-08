/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Use real RNW pressables and real modal/menu/selection owners; only native
// styling, keyboard, and CJS platform adapters cross the test boundary.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsRealModule();
});
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));

import { SelectionList } from '@/components/ui/selectionList';
import { MachineSummaryStrip } from '@/components/machines/summary/MachineSummaryStrip';
import { MACHINE_SUMMARY_PREVIEW } from '@/components/machines/summary/machineSummaryPreview';
import { Tooltip } from './Tooltip';
import { Pressable } from 'react-native';

it('clicking the selected Machine resource readout settles the row and closes without a change write', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const write = vi.fn();
    function Picker() {
        const [open, setOpen] = React.useState(true);
        return open ? <SelectionList selectedOptionId="studio" autoFocusInputOnWeb={false}
            rootStep={{ id: 'machines', sections: [{ kind: 'static', id: 'all', options: [{ id: 'studio', label: 'Studio',
                rightAccessory: <MachineSummaryStrip testID="resources" availability={MACHINE_SUMMARY_PREVIEW.calm}
                    style="bars" layout="columns" metrics={['cpu', 'memory', 'disk']} />,
            }] }] }}
            onSelect={(id) => { if (id !== 'studio') write(id); setOpen(false); }} onRequestClose={() => setOpen(false)} />
            : <button>Continue</button>;
    }
    try {
        await act(async () => { root.render(<Picker />); });
        const row = container.querySelector('[role="option"][aria-selected="true"]');
        expect(row).not.toBeNull();
        const reading = row!.querySelector<HTMLElement>('[data-testid="resources"] [tabindex]');
        expect(reading).not.toBeNull();
        await act(async () => { reading!.focus(); });
        expect(document.activeElement).toBe(reading);
        await act(async () => { reading!.click(); });
        expect(write).not.toHaveBeenCalled();
        expect(container.textContent).toContain('Continue');
        expect(container.querySelector('[role="option"]')).toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('keeps an actionable tooltip independent from the enclosing row', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const select = vi.fn();
    const copy = vi.fn();
    try {
        await act(async () => {
            root.render(<Pressable onPress={select}><Tooltip testID="copy" label="Copy" onPress={copy}>ID</Tooltip></Pressable>);
        });
        await act(async () => { container.querySelector<HTMLElement>('[data-testid="copy"]')!.click(); });
        expect(copy).toHaveBeenCalledOnce();
        expect(select).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
