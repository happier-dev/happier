import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { MCP_APP_PROTOCOL_VERSION, type McpAppDocumentChannel } from '@/components/ui/surfaces/hostedHtml/mcpAppChannel';
import { SessionResumeProvider } from '@/components/sessions/model/SessionResumeContext';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';
import { ServerCredentialAccountScopeBindingProvider, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import McpAppToolResult from './McpAppToolResult';

const boundary = vi.hoisted(() => ({
    reads: [] as Array<{ signal?: AbortSignal; resolve: (value: unknown) => void }>,
    frames: [] as Array<{ channel: McpAppDocumentChannel; html: string }>,
}));

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => {
        const execute = async (_actionId: ActionId, _input: unknown, context?: { signal?: AbortSignal }) => {
            if (context?.signal?.aborted) return { ok: false as const, errorCode: 'aborted', error: 'aborted' };
            return await new Promise<unknown>(resolve => boundary.reads.push({ signal: context?.signal, resolve }));
        };
        return Object.assign(execute, { confirmed: execute, prepare: async () => ({ kind: 'settled' as const, result: { ok: true as const, result: {} } }) });
    },
}));

// The physical browser frame is the only mocked boundary. The MCP App channel and handshake remain real.
vi.mock('@/components/ui/surfaces/framed/HostedFrameHost', () => ({
    HostedFrameHost: (props: Readonly<{ mcpApp: Readonly<{ channel: McpAppDocumentChannel; html: string }> }>) => {
        boundary.frames.push({ channel: props.mcpApp.channel, html: props.mcpApp.html });
        return null;
    },
}));

const scope = { serverId: 'server-a', accountId: 'account-a' } as const;
const binding: ServerCredentialAccountScopeBinding = {
    ...scope,
    revision: 1,
    scope,
    isCurrent: () => true,
    onRetire: () => ({ dispose: () => undefined }),
};
const state = { resolution: { kind: 'bound' as const, scope }, binding };
const appRef = '00000000-0000-4000-8000-000000000001';
const result = { content: [{ type: 'text', text: 'counter result' }] };
const resource = { html: '<main data-app="counter">counter app</main>' };

function renderApp(visible: boolean) {
    return <ServerCredentialAccountScopeBindingProvider serverId={scope.serverId} state={state}>
        <RetainedActivity visible={visible}>
            <McpAppToolResult serverId={scope.serverId} sessionId="session-a" appRef={appRef}
                title="Counter" input={{}} result={result} contentDemand />
        </RetainedActivity>
    </ServerCredentialAccountScopeBindingProvider>;
}

async function completeFrameHandshake(channel: McpAppDocumentChannel) {
    await act(async () => {
        channel.attach(() => undefined);
        channel.receive({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {
            protocolVersion: MCP_APP_PROTOCOL_VERSION, appInfo: { name: 'counter', version: '1' }, appCapabilities: {},
        } });
        channel.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    });
}

afterEach(async () => {
    boundary.reads = [];
    boundary.frames = [];
    await standardCleanup();
});

it('keeps the working MCP App card after its retained Session page hides and shows again', async () => {
    const screen = await renderScreen(renderApp(true));
    expect(screen.findByTestId('transcript-mcp-app-resource')).toBeTruthy();
    expect(boundary.reads).toHaveLength(1);

    await act(async () => {
        boundary.reads[0]!.resolve({ ok: true, result: resource });
    });
    await vi.waitFor(() => expect(boundary.frames).toHaveLength(1));
    await completeFrameHandshake(boundary.frames[0]!.channel);
    expect(boundary.frames[0]!.html).toBe(resource.html);

    await screen.update(renderApp(false));
    await screen.update(renderApp(true));

    expect(screen.findByTestId('transcript-mcp-app-resource')).toBeNull();
    expect(boundary.reads).toHaveLength(1);
    expect(boundary.frames.at(-1)?.html).toBe(resource.html);
    await screen.unmount();
});

it('does not offer to restart a Session to recover an MCP App from its previous connection', async () => {
    const resume = vi.fn(async () => true);
    const screen = await renderScreen(<SessionResumeProvider onResumeSession={resume}>
        {renderApp(true)}
    </SessionResumeProvider>);

    await act(async () => {
        boundary.reads[0]!.resolve({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
    });

    expect(screen.findByTestId('transcript-mcp-app-unavailable')).toBeTruthy();
    expect(screen.findByTestId('transcript-mcp-app-unavailable-action')).toBeNull();
    expect(boundary.reads).toHaveLength(1);
    expect(boundary.frames).toHaveLength(0);
    await screen.unmount();
});
