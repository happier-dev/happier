/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { paneRegionFocus } from '@/components/appShell/panes/paneRegionFocus';
import { AppShellSkipLink } from './AppShellSkipLink';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('reveals the keyboard-focused link and activates the canonical main region', async () => {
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
        await act(async () => link.focus());
        expect(link.style.clip).toBe('');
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
