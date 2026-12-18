import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen, runWithReactScheduler } from '@/dev/testkit';
import { RetainedPanelSurface } from './RetainedPanelSurface';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type PanelId = 'a' | 'b' | 'c';

it('shows a third retained panel and restores the first while other panels are frozen', async () => {
    let select!: (panel: PanelId) => void;
    const presented = new Set<PanelId>();
    function PanelBody({ panel }: { panel: PanelId }) {
        React.useLayoutEffect(() => {
            presented.add(panel);
            return () => { presented.delete(panel); };
        }, [panel]);
        return React.createElement(panel);
    }
    function Harness() {
        const [active, setActive] = React.useState<PanelId>('a');
        select = setActive;
        return <>
            <RetainedPanelSurface isActive={active === 'a'} suspendWhenHidden><PanelBody panel="a" /></RetainedPanelSurface>
            <RetainedPanelSurface isActive={active === 'b'} suspendWhenHidden><PanelBody panel="b" /></RetainedPanelSurface>
            <RetainedPanelSurface isActive={active === 'c'} hiddenMode="activity"><PanelBody panel="c" /></RetainedPanelSurface>
        </>;
    }

    const tree = await renderScreen(<Harness />);
    try {
        expect(presented).toEqual(new Set(['a']));
        await act(async () => select('b'));
        expect(presented).toEqual(new Set(['b']));
        // Multiple never-resolving freeze boundaries make act spin on Suspense retry lanes.
        await runWithReactScheduler(async () => {
            select('c');
            await vi.waitFor(() => expect(presented).toEqual(new Set(['c'])));
            select('a');
            await vi.waitFor(() => expect(presented).toEqual(new Set(['a'])));
        });
    } finally {
        await tree.unmount();
    }
});
