import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { PluginUiJsonObjectV1 } from '@happier-dev/protocol/plugins/ui';

import { createMcpAppChannel, MCP_APP_PROTOCOL_VERSION } from './mcpAppChannel';

const request = (id: number, method: string, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const notification = (method: string, params = {}) => ({ jsonrpc: '2.0', method, params });
const initialize = request(1, 'ui/initialize', {
    protocolVersion: MCP_APP_PROTOCOL_VERSION,
    appInfo: { name: 'Weather', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
});

type CallTool = (name: string, args: PluginUiJsonObjectV1, signal: AbortSignal) => Promise<ActionExecuteResult>;

function openApp(callTool = vi.fn<CallTool>(async () => ({ ok: true, result: { content: [] } }))) {
    const onFailure = vi.fn();
    const onSize = vi.fn();
    const send = vi.fn();
    const channel = createMcpAppChannel({
        input: { location: 'Paris' },
        result: { content: [{ type: 'text', text: 'Sunny' }] },
        context: { displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'] },
        callTool,
        onFailure,
        onSize,
    });
    const detach = channel.attach(send);
    return { channel, callTool, send, detach, onFailure, onSize };
}

describe('MCP Apps 2026-01-26 document profile', () => {
    it('sends the stored input and result once, after initialization, without executing a tool', () => {
        const { channel, callTool, send } = openApp();
        channel.receive(request(2, 'tools/call', { name: 'save' }));
        channel.receive(initialize);
        expect(send.mock.calls.map(([message]) => message)).toEqual([
            expect.objectContaining({ id: 2, error: expect.objectContaining({ code: -32000 }) }),
            expect.objectContaining({ id: 1, result: expect.objectContaining({
                protocolVersion: MCP_APP_PROTOCOL_VERSION,
                hostCapabilities: { serverTools: {} },
            }) }),
        ]);
        channel.receive(notification('ui/notifications/initialized'));
        channel.receive(notification('ui/notifications/initialized'));
        expect(send.mock.calls.slice(2).map(([message]) => message)).toEqual([
            notification('ui/notifications/tool-input', { arguments: { location: 'Paris' } }),
            notification('ui/notifications/tool-result', { content: [{ type: 'text', text: 'Sunny' }] }),
        ]);
        expect(callTool).not.toHaveBeenCalled();
    });

    it('uses the admitted result and ignores server selection, then retires a late reply with the old channel', async () => {
        const { promise, resolve } = createDeferred<{ ok: true; result: { content: [] } }>();
        const { channel, callTool, send, detach } = openApp(vi.fn<CallTool>(() => promise));
        channel.receive(initialize);
        channel.receive(notification('ui/notifications/initialized'));
        channel.receive(request(2, 'tools/call', { name: 'save', serverId: 'other', arguments: { name: 'A' } }));
        expect(callTool).toHaveBeenCalledExactlyOnceWith('save', { name: 'A' }, expect.any(AbortSignal));
        const signal = callTool.mock.calls[0]?.[2];
        expect(signal?.aborted).toBe(false);
        detach();
        expect(signal?.aborted).toBe(true);
        channel.receive(request(3, 'tools/call', { name: 'save' }));
        resolve({ ok: true, result: { content: [] } });
        await promise;
        expect(send).toHaveBeenCalledTimes(3);
        expect(callTool).toHaveBeenCalledTimes(1);
    });

    it('refuses unsupported methods, carries a typed admission refusal and publishes supported context', async () => {
        const failure: ActionExecuteFailure = {
            ok: false,
            errorCode: 'session_stopped',
            error: 'private upstream error',
            details: { private: 'caller-only information' },
            requestId: 'original-action-request',
            failureCause: { phase: 'dispatch', errorClass: 'RpcError', errorCode: 'RPC_METHOD_NOT_FOUND', httpStatus: null },
        };
        const { channel, send, onSize, callTool } = openApp(vi.fn(async () => failure));
        channel.receive(initialize);
        channel.receive(notification('ui/notifications/initialized'));
        channel.receive(request(2, 'ui/open-link', { url: 'https://other.invalid' }));
        channel.receive(notification('ui/notifications/size-changed', { height: 240 }));
        channel.updateContext({ displayMode: 'fullscreen', availableDisplayModes: ['inline', 'fullscreen'] });
        channel.receive(request(3, 'tools/call', { name: 'save' }));
        await Promise.resolve();
        expect(callTool).toHaveBeenCalledExactlyOnceWith('save', {}, expect.any(AbortSignal));
        expect(onSize).toHaveBeenCalledExactlyOnceWith(240);
        expect(send.mock.calls.slice(3).map(([message]) => message)).toEqual([
            expect.objectContaining({ id: 2, error: expect.objectContaining({ code: -32601 }) }),
            notification('ui/notifications/host-context-changed', { displayMode: 'fullscreen', availableDisplayModes: ['inline', 'fullscreen'] }),
            expect.objectContaining({ id: 3, error: expect.objectContaining({ data: {
                code: 'session_stopped', requestId: failure.requestId, failureCause: failure.failureCause,
            } }) }),
        ]);
    });

    it('falls back for an unsupported protocol version before disclosing the stored result', () => {
        const { channel, onFailure, send } = openApp();
        channel.receive({ ...initialize, params: { ...initialize.params, protocolVersion: 'other' } });
        channel.receive(notification('ui/notifications/initialized'));
        expect(onFailure).toHaveBeenCalledExactlyOnceWith('mcp_app_protocol_unsupported');
        expect(send.mock.calls.map(([message]) => message)).toEqual([
            expect.objectContaining({ id: 1, error: expect.anything() }),
        ]);
    });
});
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
