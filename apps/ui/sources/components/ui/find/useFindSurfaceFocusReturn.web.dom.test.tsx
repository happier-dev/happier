/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installPopoverCommonModuleMocks({ reactNative: async () => vi.importActual<typeof import('react-native-web')>('react-native-web') });

const { Popover } = await import('@/components/ui/popover/Popover');
const { useFindSurfaceFocusReturn } = await import('./useFindSurfaceFocusReturn');

function MenuOpenedFind() {
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [findOpen, setFindOpen] = React.useState(false);
    const trigger = React.useRef<HTMLButtonElement>(null);
    const focusReturn = useFindSurfaceFocusReturn();
    React.useEffect(() => { if (!findOpen) focusReturn.restore(); }, [findOpen, focusReturn.restore]);
    return <>
        <button ref={trigger} aria-label="More" onClick={() => setMenuOpen(true)} />
        <Popover open={menuOpen} anchorRef={trigger} onRequestClose={() => setMenuOpen(false)}>
            {() => <button aria-label="Find in chat" onClick={() => {
                setMenuOpen(false);
                focusReturn.capture(findOpen);
                setFindOpen(true);
            }} />}
        </Popover>
        {findOpen ? <input aria-label="Find" autoFocus onKeyDown={() => setFindOpen(false)} /> : null}
    </>;
}

it('returns focus to the control whose menu opened Find, since the menu item is gone when Find closes', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const press = async (label: string) => {
        const control = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
        await act(async () => { control.focus(); control.click(); });
    };
    try {
        await act(async () => root.render(<MenuOpenedFind />));
        await press('More');
        await press('Find in chat');
        const field = document.querySelector<HTMLInputElement>('[aria-label="Find"]')!;
        expect(document.activeElement).toBe(field);
        // The menu leaves with its exit motion.
        await vi.waitFor(async () => {
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
            expect(document.querySelector('[aria-label="Find in chat"]')).toBeNull();
        });
        await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        expect(document.activeElement).toBe(document.querySelector('[aria-label="More"]'));
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
