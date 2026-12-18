/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Real RNW pressables and the real menu, popover and floating-surface owners; only native styling and CJS platform
// adapters cross the test boundary (as DropdownMenu.submenuKeyboard.dom.test.tsx).
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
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

import { DropdownMenu } from './DropdownMenu';

// DESIGN-ACCEPT-DBW-1214 round 3 (defect 7): the Workbench filter's value step cascaded a third panel onto the column
// list on desktop and stood on the sheet's edges on a phone.
it('opens a content submenu in place of its level, under its Back, and goes back one level on Escape and Left', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onOpenChange = vi.fn();
    // jsdom's document is 0 px wide, which is a phone: there the submenu is pushed. This is the desktop's.
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const press = async (key: string) => {
        const target = (document.activeElement as HTMLElement | null) ?? document.body;
        await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
    };
    const focusRow = async (testID: string) => {
        await vi.waitFor(() => expect(document.querySelector(`[data-testid="${testID}"]`)).not.toBeNull());
        await act(async () => {
            const row = document.querySelector<HTMLElement>(`[data-testid="${testID}:scroll-frame"]`)!;
            (row.querySelector<HTMLElement>('[tabindex]') ?? row).focus();
        });
    };
    try {
        await act(async () => {
            root.render(<DropdownMenu open onOpenChange={onOpenChange} onSelect={() => {}} trigger={null} items={[
                { id: 'status', title: 'status', testID: 'cs-status', submenu: { title: 'status is', items: [],
                    renderContent: () => <div><input aria-label="Value" data-testid="cs-value" /><button data-testid="cs-add">Add filter</button></div> } },
                { id: 'number', title: 'number', testID: 'cs-number' },
            ]} />);
        });
        for (const leave of ['Escape', 'ArrowLeft']) {
            await focusRow('cs-status');
            await press('ArrowRight');
            await vi.waitFor(() => expect(document.querySelector('[data-testid="cs-value"]')).not.toBeNull());
            // In place: the level's own rows give way, so no third panel stands beside them, and its Back names it.
            expect(document.querySelector('[data-testid="cs-number"]')).toBeNull();
            expect(document.querySelector('[data-testid="popover-push.back"]')).not.toBeNull();
            expect(document.body.textContent).toContain('status is');
            // It takes the level's padding, and opens on its first field.
            const frame = document.querySelector<HTMLElement>('[data-testid="dropdown-submenu-content"]')!;
            expect(Number.parseFloat(frame.style.paddingLeft || frame.style.padding)).toBeGreaterThan(0);
            await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-testid="cs-value"]')));
            // A field keeps Left for its caret (`handleSubmenuBackKey`); from the form's button it goes back.
            if (leave === 'ArrowLeft') act(() => { document.querySelector<HTMLElement>('[data-testid="cs-add"]')!.focus(); });
            await press(leave);
            await vi.waitFor(() => expect(document.querySelector('[data-testid="cs-value"]')).toBeNull());
            // Back one level, not out of the menu, with focus on the row that opened it.
            expect(document.querySelector('[data-testid="cs-number"]')).not.toBeNull();
            expect(onOpenChange).not.toHaveBeenCalledWith(false);
            await vi.waitFor(() => expect(document.activeElement?.closest('[data-testid="cs-status:scroll-frame"]')).not.toBeNull());
        }
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        width.mockRestore();
        height.mockRestore();
        window.dispatchEvent(new Event('resize'));
        container.remove();
    }
});

function ConditionForm({ onPick }: Readonly<{ onPick: (id: string) => void }>) {
    const [open, setOpen] = React.useState(true);
    return <div data-testid="cs-form">
        <DropdownMenu open={open} onOpenChange={setOpen} trigger={null} onSelect={onPick}
            items={[{ id: 'is', title: 'is', testID: 'cs-op-is' }, { id: 'isNot', title: 'is not', testID: 'cs-op-is-not' }]} />
    </div>;
}

it.each([1440, 390])('keeps a value form open when the person chooses in a picker of its own (window %i px wide)', async (windowWidth) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const picked: string[] = [];
    const onOpenChange = vi.fn();
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(windowWidth);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const row = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    const press = async (testID: string) => {
        await vi.waitFor(() => expect(row(testID)).not.toBeNull());
        await act(async () => { row(testID)!.click(); });
    };
    try {
        await act(async () => {
            root.render(<DropdownMenu open onOpenChange={onOpenChange} onSelect={() => {}} trigger={null} items={[
                { id: 'status', title: 'status', testID: 'cs-status', submenu: { title: 'status is', items: [],
                    renderContent: () => <ConditionForm onPick={(id) => { picked.push(id); }} /> } },
            ]} />);
        });
        await press('cs-status');
        await press('cs-op-is-not');
        await vi.waitFor(() => expect(picked).toEqual(['isNot']));
        await vi.waitFor(() => expect(row('cs-op-is')).toBeNull());
        expect(row('cs-form')).not.toBeNull();
        expect(onOpenChange).not.toHaveBeenCalledWith(false);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        width.mockRestore();
        height.mockRestore();
        window.dispatchEvent(new Event('resize'));
        container.remove();
    }
});
