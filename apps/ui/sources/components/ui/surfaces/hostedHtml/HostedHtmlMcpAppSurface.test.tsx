import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { HostedHtmlMcpAppSurface } from './HostedHtmlMcpAppSurface';
import { MCP_APP_PROTOCOL_VERSION, type McpAppDocumentChannel } from './mcpAppChannel';

const frame = vi.hoisted(() => ({ channel: null as unknown }));
// The physical browser frame only; the test sends the App's messages through its real channel.
vi.mock('@/components/ui/surfaces/framed/HostedFrameHost', () => ({
    HostedFrameHost: (props: Readonly<{ mcpApp: Readonly<{ channel: unknown }> }>) => {
        frame.channel = props.mcpApp.channel;
        return null;
    },
}));

afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

it('takes the height an MCP App reports in a browser', async () => {
    let runFrame: (() => void) | undefined;
    // Browsers throw "Illegal invocation" when these run as another object's method.
    vi.stubGlobal('requestAnimationFrame', function (this: unknown, callback: () => void) {
        if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
        runFrame = callback;
        return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', function (this: unknown) {
        if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    });
    const screen = await renderScreen(<HostedHtmlMcpAppSurface title="Counter" testID="counter" fallback={null}
        mcpApp={{ mountKey: 'counter', html: '<main></main>', csp: {}, input: {}, result: {}, callTool: vi.fn() }} />);
    const heights = () => screen.tree.root.findAll(node => typeof node.type === 'string')
        .map(node => StyleSheet.flatten(node.props.style)?.height).filter(height => typeof height === 'number');
    const reserved = heights()[0]!;
    const channel = frame.channel as McpAppDocumentChannel;
    await act(async () => {
        channel.attach(() => undefined);
        channel.receive({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { protocolVersion: MCP_APP_PROTOCOL_VERSION,
            appInfo: { name: 'counter', version: '1' }, appCapabilities: {} } });
        channel.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
        channel.receive({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 40 } });
        runFrame?.();
    });
    expect(heights()[0]).toBeLessThan(reserved);
    // Leaving the row with a size report still waiting cancels that frame.
    await act(async () => {
        channel.receive({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 60 } });
    });
    await screen.tree.unmount();
});
