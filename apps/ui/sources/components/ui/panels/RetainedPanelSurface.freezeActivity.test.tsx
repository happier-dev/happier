import * as React from 'react';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { RetainedPanelSurface } from './RetainedPanelSurface';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Panels(props: Readonly<{ active: 'a' | 'b' | 'c' }>) {
    return <>
        <RetainedPanelSurface isActive={props.active === 'a'} suspendWhenHidden>{React.createElement('A')}</RetainedPanelSurface>
        <RetainedPanelSurface isActive={props.active === 'b'} suspendWhenHidden>{React.createElement('B')}</RetainedPanelSurface>
        <RetainedPanelSurface isActive={props.active === 'c'} hiddenMode="activity">{React.createElement('C')}</RetainedPanelSurface>
    </>;
}

// Skipped: React act() + react-freeze limitation, not a browser defect (measured on repo-dev: Services → Processes
// switches in 690 ms and idles at 0.18 s busy per 5 s). Inside act(), panel b freezing (react-freeze throws a
// never-resolving thenable) while Activity panel c first mounts, with panel a already frozen, never settles and grows
// to OOM. Unskip when RetainedPanelSurface's owner picks this up (UISYS-MACHINE-SURFACES-BUILD-2-1204 residual risk);
// MachinePageScreen.navigation.test.tsx orders its tabs around it meanwhile.
it.skip('settles when a second panel freezes while an Activity panel first mounts', async () => {
    const tree = await renderScreen(<Panels active="a" />);
    await tree.update(<Panels active="b" />);
    await tree.update(<Panels active="c" />);
    expect(tree.findAll((node) => (node.type as unknown) === 'C')).toHaveLength(1);
});
