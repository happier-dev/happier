import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { useSidebarColumnVisible } from './sidebarColumnVisibility';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';

afterEach(standardCleanup);

it('waits for a page change after the first session and respects a deliberate choice', async () => {
    function Probe(props: { page: string; sessions: boolean; collapsed: boolean | null; rail?: boolean }) {
        const visible = useSidebarColumnVisible(props.collapsed, props.rail ?? true, props.sessions, props.page, 'account-a');
        return React.createElement('visibility', { visible });
    }
    const screen = await renderScreen(<Probe page="/" sessions={false} collapsed={null} />);
    const visible = () => screen.root.findByType('visibility').props.visible;
    expect(visible()).toBe(false);
    await screen.update(<Probe page="/" sessions collapsed={null} />);
    expect(visible()).toBe(false);
    await screen.update(<Probe page="/projects" sessions collapsed={null} />);
    expect(visible()).toBe(true);
    await screen.update(<Probe page="/settings" sessions collapsed />);
    expect(visible()).toBe(false);
    await screen.update(<Probe page="/" sessions={false} collapsed={false} />);
    expect(visible()).toBe(true);
    await screen.update(<Probe page="/" sessions={false} collapsed={null} rail={false} />);
    expect(visible()).toBe(true);
    // 0.2 registry at e5f186288996: sidebarCollapsed is a persisted boolean, default false.
    expect(localSettingsParse({ sidebarCollapsed: true }).sidebarCollapsed).toBe(true);
    expect(localSettingsParse({ sidebarCollapsed: false }).sidebarCollapsed).toBe(false);
    expect(localSettingsParse({}).sidebarCollapsed).toBeNull();
});
