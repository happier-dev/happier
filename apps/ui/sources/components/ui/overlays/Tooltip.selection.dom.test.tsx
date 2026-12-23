/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Use real RNW pressables and real modal/menu/selection owners; only native
// styling, keyboard, and CJS platform adapters cross the test boundary.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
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

it('stays closed when a popover hands focus back after a press, and answers the keyboard', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const tooltip = () => document.querySelector('[data-testid="actions-help-tooltip"]');
    try {
        await act(async () => {
            root.render(<><Tooltip testID="actions-help" label="Actions" focusable={false}><Pressable testID="actions" /></Tooltip>
                <Pressable testID="popover-field" /></>);
        });
        const trigger = container.querySelector<HTMLElement>('[data-testid="actions"]')!;
        const field = container.querySelector<HTMLElement>('[data-testid="popover-field"]')!;
        // Press "Add automation" in the popover; closing it returns focus to the trigger.
        await act(async () => {
            field.focus();
            field.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            trigger.focus();
        });
        // The tooltip loads on first show: let that import settle before reading its absence.
        await act(async () => { await import('./AnchoredTooltip'); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(document.activeElement).toBe(trigger);
        expect(tooltip()).toBeNull();

        await act(async () => {
            field.focus();
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
            trigger.focus();
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(tooltip()).not.toBeNull();
        });
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('stays closed under a resting pointer once a pressed popover hands focus away and closes', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const tooltip = () => document.querySelector('[data-testid="add-help-tooltip"]');
    let setPopoverOpen: (open: boolean) => void = () => {};
    function Composer() {
        const [open, setOpen] = React.useState(false);
        setPopoverOpen = setOpen;
        return <><Tooltip testID="add-help" label="Add automation" hidden={open}><Pressable testID="add" /></Tooltip>
            <Pressable testID="popover-field" /></>;
    }
    try {
        await act(async () => { root.render(<Composer />); });
        const host = container.querySelector<HTMLElement>('[data-testid="add-help"]')!;
        const trigger = container.querySelector<HTMLElement>('[data-testid="add"]')!;
        const field = container.querySelector<HTMLElement>('[data-testid="popover-field"]')!;
        // The pointer rests on the trigger and presses it; its popover opens and takes focus.
        await act(async () => { host.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })); });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(tooltip()).not.toBeNull();
        });
        await act(async () => {
            host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            trigger.focus();
            setPopoverOpen(true);
        });
        await act(async () => { field.focus(); });
        // The popover closes and releases its hold on the help while the pointer never left.
        await act(async () => { setPopoverOpen(false); });
        await act(async () => { await import('./AnchoredTooltip'); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(tooltip()).toBeNull();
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
