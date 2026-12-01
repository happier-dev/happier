import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SidebarNewSessionSlot, SidebarNewSessionSlotProvider, useClaimSidebarNewSessionSlot } from './sidebarNewSessionSlot';

function Plus() {
    return React.createElement('Plus');
}

let slotBottom: number | null | undefined;
function SelectionBar(props: Readonly<{ shown: boolean }>) {
    slotBottom = useClaimSidebarNewSessionSlot(props.shown);
    return null;
}

function Column(props: Readonly<{ barShown: boolean; barMounted?: boolean }>) {
    return (
        <SidebarNewSessionSlotProvider bottomPx={-32}>
            {props.barMounted === false ? null : <SelectionBar shown={props.barShown} />}
            <SidebarNewSessionSlot><Plus /></SidebarNewSessionSlot>
        </SidebarNewSessionSlotProvider>
    );
}

describe('SidebarNewSessionSlot', () => {
    it('the "+" steps aside while the column selection bar shows and returns when it hides or unmounts', async () => {
        const screen = await renderScreen(<Column barShown={false} />);
        expect(screen.findAllByType('Plus')).toHaveLength(1);

        await screen.update(<Column barShown />);
        expect(screen.findAllByType('Plus')).toHaveLength(0);
        // The bar is told where the slot is, so it sits exactly where the "+" sat.
        expect(slotBottom).toBe(-32);

        await screen.update(<Column barShown={false} />);
        expect(screen.findAllByType('Plus')).toHaveLength(1);

        await screen.update(<Column barShown />);
        await screen.update(<Column barShown barMounted={false} />);
        expect(screen.findAllByType('Plus')).toHaveLength(1);
    });

    it('keeps the "+" where no column holds the slot (a bar outside the sidebar claims nothing)', async () => {
        const screen = await renderScreen(<><SelectionBar shown /><SidebarNewSessionSlot><Plus /></SidebarNewSessionSlot></>);
        expect(screen.findAllByType('Plus')).toHaveLength(1);
        expect(slotBottom).toBeNull();
    });
});
