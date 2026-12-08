/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DestinationContentRegion } from './DestinationContentRegion';
import { focusPaneRegion } from './paneRegionFocus';
import { usePaneRegionFocusBoundary } from './paneRegion';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('cycles from the rail into page content without requiring a pane host', async () => {
    function Rail() {
        const boundary = usePaneRegionFocusBoundary('rail', true);
        return <nav {...boundary}><button>Search</button></nav>;
    }
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<><Rail /><DestinationContentRegion><button data-testid="retry">Retry</button></DestinationContentRegion></>));
        container.querySelector('nav button')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        (container.querySelector('nav button') as HTMLButtonElement).focus();
        expect(focusPaneRegion('next')).toBe(true);
        expect(document.activeElement).toBe(container.querySelector('[data-testid="retry"]'));
        expect(focusPaneRegion('next')).toBe(true);
        expect(document.activeElement).toBe(container.querySelector('nav button'));
    } finally { await act(async () => root.unmount()); container.remove(); }
});
