/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Use real RNW pressables and real modal/menu/selection owners; only native
// styling, keyboard, and CJS platform adapters cross the test boundary.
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

it('lets a checkbox inside a menu row handle the pointer press and keeps the menu open', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onSelect = vi.fn();
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });

    function Menu() {
        const [pinned, setPinned] = React.useState(false);
        const [open, setOpen] = React.useState(true);
        return (
            <DropdownMenu
                open={open}
                onOpenChange={setOpen}
                trigger={<button>More</button>}
                onSelect={onSelect}
                items={[{
                    id: 'sessions',
                    title: 'Sessions',
                    testID: 'sessions-row',
                    rightElementOutsidePressable: true,
                    rightElement: (
                        <span
                            role="checkbox"
                            aria-label="Pin Sessions"
                            aria-checked={pinned}
                            tabIndex={0}
                            onClick={(event) => {
                                event.stopPropagation();
                                setPinned(true);
                            }}
                        >
                            <span>Pin</span>
                        </span>
                    ),
                }]}
            />
        );
    }

    try {
        await act(async () => root.render(<Menu />));
        const getPin = () => document.querySelector<HTMLElement>('[role="checkbox"][aria-label="Pin Sessions"]');
        await vi.waitFor(() => expect(getPin()).not.toBeNull());

        await act(async () => {
            const glyph = getPin()!.firstElementChild as HTMLElement;
            if (glyph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))) {
                glyph.click();
            }
        });
        expect(onSelect).not.toHaveBeenCalled();
        expect(getPin()?.getAttribute('aria-checked')).toBe('true');

        await act(async () => {
            document.querySelector<HTMLElement>('[data-testid="sessions-row"]')!.dispatchEvent(
                new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
            );
        });
        expect(onSelect).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});
