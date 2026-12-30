import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginHostedWebSecurityPolicyV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/hostedWebSecurity';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { HostedFrameHost } from './HostedFrameHost';

const chunk = vi.hoisted(() => {
    let arrive = () => {};
    return { arrived: new Promise<void>(resolve => { arrive = resolve; }), arrive: () => arrive() };
});
// The network boundary: the frame's own part of the App is still on its way.
vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', async () => {
    await chunk.arrived;
    return { PluginHostedWebFrame: () => React.createElement('PageFrame') };
});

afterEach(standardCleanup);

it('says that a page is loading while its part of the App is still on its way', async () => {
    const screen = await renderScreen(<HostedFrameHost title="Page" testID="page"
        sandbox={{ scripts: false, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false }}
        security={PluginHostedWebSecurityPolicyV1Schema.parse({})} />);
    expect(screen.findByTestId('page-loading')).not.toBeNull();
    await act(async () => { chunk.arrive(); await vi.dynamicImportSettled(); });
    await vi.waitFor(() => expect(screen.root.findAllByType('PageFrame' as never)).toHaveLength(1));
    expect(screen.findByTestId('page-loading')).toBeNull();
});
