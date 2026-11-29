/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', () => vi.importActual('react-native-web'));

import { usePaneRegionFocusBoundary } from './paneRegion';
import { focusNamedPaneRegion } from './paneRegionFocus';

it('focuses the current reachable control, restores the last control and recovers when it leaves', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Rail() {
        const boundary = usePaneRegionFocusBoundary('rail', true);
        return <div ref={boundary.ref} tabIndex={-1} onFocusCapture={boundary.onFocusCapture}>
            <button tabIndex={-1}>Other</button><button>Current</button><button>Last</button>
        </div>;
    }
    try {
        await act(async () => root.render(<Rail />));
        const buttons = host.querySelectorAll('button');
        expect(focusNamedPaneRegion('rail')).toBe(true);
        expect(document.activeElement).toBe(buttons[1]);
        buttons[2]!.focus();
        document.body.focus();
        expect(focusNamedPaneRegion('rail')).toBe(true);
        expect(document.activeElement).toBe(buttons[2]);
        buttons[2]!.remove();
        expect(focusNamedPaneRegion('rail')).toBe(true);
        expect(document.activeElement).toBe(buttons[1]);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
