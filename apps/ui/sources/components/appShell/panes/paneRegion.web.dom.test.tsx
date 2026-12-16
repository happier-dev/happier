/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', () => vi.importActual('react-native-web'));

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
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

it('reads styles only through the first eligible Sessions control across the pane roots', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Sessions() {
        const additionalRoot = React.useRef<HTMLDivElement>(null);
        const boundary = usePaneRegionFocusBoundary('sessionList', true, additionalRoot, 'region');
        return <>
            <style>{'.pane-region-test-hidden { display: none; }'}</style>
            <div ref={boundary.ref} tabIndex={-1} onFocusCapture={boundary.onFocusCapture}>
                <button className="pane-region-test-hidden">Hidden</button>
                <button>First Session</button>
                {Array.from({ length: 40 }, (_, index) => <button key={index}>Session {index + 2}</button>)}
            </div>
            <div ref={additionalRoot}><button>Additional control</button></div>
        </>;
    }
    const computedStyle = vi.spyOn(window, 'getComputedStyle');
    try {
        await act(async () => root.render(<Sessions />));
        const buttons = host.querySelectorAll('button');
        buttons[2]!.focus();
        computedStyle.mockClear();

        expect(focusNamedPaneRegion('sessionList', 'first')).toBe(true);
        expect(document.activeElement).toBe(buttons[1]);
        const buttonStyleReads = computedStyle.mock.calls.filter(([target]) => (
            target instanceof HTMLButtonElement && host.contains(target)
        ));
        expect(buttonStyleReads).toHaveLength(2);
        expect(buttonStyleReads.map(([target]) => target)).toEqual([buttons[0], buttons[1]]);
    } finally {
        computedStyle.mockRestore();
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});

it('registers only while its surface is presented and renders nothing when a retained tab hides or shows', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let renders = 0;
    const Rail = React.memo(function Rail() {
        renders += 1;
        const boundary = usePaneRegionFocusBoundary('rightTabs', true);
        return <div ref={boundary.ref} tabIndex={-1}><button>One</button></div>;
    });
    const tab = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}><Rail /></PluginSurfaceFocusEligibilityProvider>;
    try {
        await act(async () => root.render(tab(true)));
        expect(focusNamedPaneRegion('rightTabs')).toBe(true);
        const mounted = renders;
        await act(async () => root.render(tab(false)));
        expect(focusNamedPaneRegion('rightTabs')).toBe(false);
        await act(async () => root.render(tab(true)));
        expect(focusNamedPaneRegion('rightTabs')).toBe(true);
        expect(renders).toBe(mounted);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
