/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { paneRegionFocus } from '@/components/appShell/panes/paneRegionFocus';
import { AppShellSkipLink } from './AppShellSkipLink';

// The dark theme's ink: react-native-web's own default is black, whatever colour the link around the words has.
const ink = vi.hoisted(() => 'rgb(250, 250, 250)');
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({ theme: { colors: { text: { primary: ink } } } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('reveals the link only to keyboard focus and activates the canonical main region', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const main = document.createElement('main');
    main.tabIndex = -1;
    document.body.append(main);
    const unregister = paneRegionFocus.register('main', () => ({
        visible: true, containsFocus: document.activeElement === main,
        focus: () => { main.focus(); return document.activeElement === main; },
    }));
    try {
        await act(async () => root.render(<><AppShellSkipLink /><button>Chrome action</button></>));
        const link = container.querySelector<HTMLAnchorElement>('a')!;
        expect(link).not.toBeNull();
        expect(container.querySelector('a, button')).toBe(link);
        expect(link.style.clip).not.toBe('');
        // A script focus before any input (a launch, a reload, a webview taking first responder) stays hidden.
        await act(async () => link.focus());
        expect(document.activeElement).toBe(link);
        expect(link.style.clip).not.toBe('');
        await act(async () => link.blur());
        // So does focus that follows a pointer press.
        await act(async () => { document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
        await act(async () => link.focus());
        expect(link.style.clip).not.toBe('');
        await act(async () => link.blur());
        // Only a keyboard walk reveals it.
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
        await act(async () => link.focus());
        expect(link.style.clip).toBe('');
        expect(getComputedStyle(link.firstElementChild!).color).toBe(ink);
        const activation = new MouseEvent('click', { bubbles: true, cancelable: true });
        await act(async () => { link.dispatchEvent(activation); });
        expect(activation.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(main);
        expect(link.style.clip).not.toBe('');
    } finally {
        unregister();
        await act(async () => root.unmount());
        container.remove();
        main.remove();
    }
});
