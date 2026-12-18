/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 390 }));

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const nativeWeb = await vi.importActual<typeof import('react-native-web')>('react-native-web');
        const dimensions = () => ({ width: viewport.width, height: 844, scale: 1, fontScale: 1 });
        return {
            ...nativeWeb,
            // Viewport dimensions are a platform boundary; real RNW refs and focus owners run below it.
            Dimensions: {
                get: dimensions,
                addEventListener: nativeWeb.Dimensions.addEventListener.bind(nativeWeb.Dimensions),
            },
            useWindowDimensions: dimensions,
        };
    },
});

const { Popover } = await import('./Popover');
const { BaseModal } = await import('@/modal/components/BaseModal');

describe('Popover phone-sheet live focus', () => {
    it('retains focus near a late live row when it exits while the sheet stays open', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const onClose = vi.fn();
        const render = (rows: readonly string[]) => act(async () => root.render(
            <Popover open phonePresentation="sheet" sheetHeader="none" accessibilityLabel="Running programs" onRequestClose={onClose}>
                {() => <>
                    <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                        {rows.map(row => <div key={row} style={{ minHeight: 45 }}><button data-testid={row}>Stop {row}</button></div>)}
                    </div>
                    <button data-testid="stop-all">Stop all</button>
                </>}
            </Popover>,
        ));
        try {
            const earlierRows = ['one', 'two', 'three', 'four', 'five', 'six'];
            await render([...earlierRows, 'neighbor', 'exiting', 'unfocused']);
            const exiting = document.querySelector<HTMLButtonElement>('[data-testid="exiting"]')!;
            exiting.focus();
            await render([...earlierRows, 'neighbor', 'exiting']);
            expect(document.activeElement).toBe(exiting);

            await render([...earlierRows, 'neighbor']);
            expect(exiting.isConnected).toBe(false);
            expect(document.activeElement).toBe(document.querySelector('[data-testid="neighbor"]'));
            expect(onClose).not.toHaveBeenCalled();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('leaves focus released when a focused action disappears as the sheet starts closing', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const render = (open: boolean) => act(async () => root.render(
            <BaseModal visible={open} placement="bottom" accessibilityLabel="Running programs">
                <button data-testid="closing-survivor">Remaining action</button>
                {open ? <button data-testid="closing-exiting">Exiting action</button> : null}
            </BaseModal>,
        ));
        try {
            await render(true);
            const exiting = document.querySelector<HTMLButtonElement>('[data-testid="closing-exiting"]')!;
            exiting.focus();
            expect(document.activeElement).toBe(exiting);
            await render(false);
            expect(exiting.isConnected).toBe(false);
            const survivor = document.querySelector('[data-testid="closing-survivor"]');
            expect(survivor).not.toBeNull();
            expect(survivor?.closest('[inert]')).toBeNull();
            expect(document.activeElement).toBe(document.body);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
