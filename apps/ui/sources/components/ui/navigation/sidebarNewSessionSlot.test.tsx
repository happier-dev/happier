import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SidebarNewSessionSlotProvider, useSidebarNewSessionSlotBottom } from './sidebarNewSessionSlot';

let slotBottom: number | null | undefined;
function SelectionBar(_props: Readonly<{ shown: boolean }>) {
    slotBottom = useSidebarNewSessionSlotBottom();
    return null;
}

describe('SidebarNewSessionSlot', () => {
    it('tells the column selection bar where the slot sits', async () => {
        await renderScreen(<SidebarNewSessionSlotProvider bottomPx={12}><SelectionBar shown /></SidebarNewSessionSlotProvider>);
        expect(slotBottom).toBe(12);
    });

    it('gives a bar outside the sidebar no slot', async () => {
        await renderScreen(<SelectionBar shown />);
        expect(slotBottom).toBeNull();
    });
});
