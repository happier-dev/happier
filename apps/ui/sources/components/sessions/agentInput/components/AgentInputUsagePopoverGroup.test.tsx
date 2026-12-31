import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { AgentInputUsagePopoverGroup, useAgentInputUsagePopover } from './AgentInputUsagePopoverGroup';

type UsagePopover = ReturnType<typeof useAgentInputUsagePopover>;

function createProbe() {
    const popovers: Record<string, UsagePopover> = {};
    function Probe(props: Readonly<{ name: string }>) {
        popovers[props.name] = useAgentInputUsagePopover();
        return null;
    }
    const openNames = () => Object.keys(popovers).filter((name) => popovers[name]?.open);
    return { popovers, Probe, openNames };
}

describe('AgentInputUsagePopoverGroup', () => {
    it('previews a hovered control in place of the pinned one and returns to it afterwards', async () => {
        const { popovers, Probe, openNames } = createProbe();
        const screen = await renderScreen(
            <AgentInputUsagePopoverGroup><Probe name="context" /><Probe name="provider" /></AgentInputUsagePopoverGroup>,
        );

        act(() => popovers.context?.togglePinned());
        act(() => popovers.provider?.setHovered(true));
        expect(openNames()).toEqual(['provider']);

        act(() => popovers.provider?.setHovered(false));
        expect(openNames()).toEqual(['context']);
        act(() => screen.tree.unmount());
    });

    it('ignores a late close request from the popover that was already replaced', async () => {
        const { popovers, Probe, openNames } = createProbe();
        const screen = await renderScreen(
            <AgentInputUsagePopoverGroup><Probe name="context" /><Probe name="provider" /></AgentInputUsagePopoverGroup>,
        );

        act(() => popovers.context?.togglePinned());
        act(() => popovers.provider?.togglePinned());
        act(() => popovers.context?.close());
        expect(openNames()).toEqual(['provider']);
        act(() => screen.tree.unmount());
    });

    it('releases the popover of a control that leaves the row while hovered', async () => {
        const { popovers, Probe, openNames } = createProbe();
        const row = (showProvider: boolean) => (
            <AgentInputUsagePopoverGroup>
                <Probe name="context" />
                {showProvider ? <Probe name="provider" /> : null}
            </AgentInputUsagePopoverGroup>
        );
        const screen = await renderScreen(row(true));
        act(() => popovers.context?.togglePinned());
        act(() => popovers.provider?.setHovered(true));

        delete popovers.provider;
        await screen.update(row(false));
        expect(openNames()).toEqual(['context']);
        act(() => screen.tree.unmount());
    });

    it('keeps a control outside a group usable on its own', async () => {
        const { popovers, Probe, openNames } = createProbe();
        const screen = await renderScreen(<Probe name="context" />);

        act(() => popovers.context?.togglePinned());
        expect(openNames()).toEqual(['context']);
        act(() => popovers.context?.togglePinned());
        expect(openNames()).toEqual([]);
        act(() => screen.tree.unmount());
    });
});
