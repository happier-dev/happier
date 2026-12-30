import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MCP_APP_RESOURCE_READ_ACTION_ID_V1, MCP_APP_TOOL_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

const homes = createHomeGovernanceHarness();
const network = await installSessionOpsNetworkBoundary();
installHomeGovernanceBoundaries(homes);
const machineTransport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const sessionTransport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');

beforeEach(async () => {
    network.resetRequests();
    await homes.reset();
    installHomeGovernanceBoundaries(homes);
});

it('reads an MCP App from the exact selected Session and preserves the refusal of an app tool call', async () => {
    const accountId = 'mcp-app-reader';
    const serverUrl = 'https://mcp-app-selected-home.test';
    const serverId = await homes.addHome({ name: 'Selected Home', serverUrl,
        accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const sessionId = 'mcp-app-origin-session';
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, encryptionMode: 'plain' })),
    });
    const appRef = '75cc6f26-4d8c-4813-a3f7-257ae8827d1d';
    const readMethod = SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1;
    const callMethod = SESSION_RPC_METHODS.SESSION_MCP_APP_TOOL_CALL_V1;
    const resource = { html: '<main>App</main>' };
    const refusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied', requestId: 'original-guest-request',
        failureCause: { phase: 'dispatch', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: 403 } };
    network.respond(readMethod, { ok: true, result: resource });
    network.respond(callMethod, refusal);
    const execute = createFrontDoorActionExecute();
    const context = { surface: 'ui' as const, authority: 'present_user' as const,
        actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
    const origin = { sessionId, appRef };
    await expect(execute(MCP_APP_RESOURCE_READ_ACTION_ID_V1, origin, context)).resolves.toEqual({ ok: true, result: resource });
    const call = { ...origin, toolName: 'adjust', arguments: { choice: 1 } };
    await expect(execute(MCP_APP_TOOL_CALL_ACTION_ID_V1, call, context)).resolves.toMatchObject(refusal);
    await expect(execute(MCP_APP_RESOURCE_READ_ACTION_ID_V1, origin, context)).resolves.toEqual({ ok: true, result: resource });
    expect(network.requests.map(request => [request.serverUrl, request.targetId, request.method])).toEqual([
        [serverUrl, sessionId, readMethod], [serverUrl, sessionId, callMethod], [serverUrl, sessionId, readMethod],
    ]);
    network.setRpcAckResponder(async (request) => ({
        ok: false, error: 'Session RPC refused',
        errorCode: request.method === readMethod ? RPC_ERROR_CODES.METHOD_NOT_FOUND : RPC_ERROR_CODES.FORBIDDEN,
    }));
    await expect(execute(MCP_APP_RESOURCE_READ_ACTION_ID_V1, origin, context))
        .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
    await expect(execute(MCP_APP_TOOL_CALL_ACTION_ID_V1, call, context))
        .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
});

it.each([
    { state: 'retired origin', rpcRefused: false, response: { ok: false, errorCode: MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1, error: 'Private upstream error' }, action: 'rerun' },
    { state: 'stopped origin', rpcRefused: true, response: { ok: false as const, errorCode: 'target_unavailable', error: 'Private upstream error' }, action: 'resume' },
    { state: 'live renderer that fails to load', rpcRefused: false, response: { ok: true, result: { html: '<main>App</main>' } }, action: 'reload' },
] as const)('keeps the ordinary MCP result and uses the recovery for a $state', async ({ rpcRefused, response, action }) => {
    const { createElement } = await import('react');
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    const { SessionResumeProvider } = await import('@/components/sessions/model/SessionResumeContext');
    const { default: McpAppToolResult } = await import('@/components/sessions/transcript/references/McpAppToolResult');
    const { t } = await import('@/text');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const accountId = 'mcp-recovery-reader';
    const serverId = await homes.addHome({ name: 'Selected Home', serverUrl: 'https://mcp-app-recovery.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const sessionId = 'mcp-app-recovery-session';
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, encryptionMode: 'plain' })),
    });
    const readMethod = SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1;
    if (rpcRefused) network.setRpcAckResponder(async () => response);
    else network.respond(readMethod, response);
    const onResumeSession = vi.fn(async () => true);
    if (action === 'reload') {
        vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL('https://mcp-app-recovery.test') }));
    }
    const screen = await renderScreen(createElement(SessionResumeProvider, { onResumeSession, children:
        createElement(McpAppToolResult, { serverId, sessionId, appRef: '75cc6f26-4d8c-4813-a3f7-257ae8827d1d',
            title: 'Forecast', input: { location: 'Paris' },
            result: { content: [{ type: 'text', text: 'Stored forecast result' }] }, contentDemand: true }),
    }));
    try {
        const { act } = await import('react-test-renderer');
        const findFrame = () => screen.findAll(node => node.type === 'iframe' && node.props['data-testid'] === 'transcript-mcp-app-frame')[0];
        if (action === 'reload') {
            await vi.waitFor(() => expect(findFrame()).toBeDefined());
            await act(async () => { findFrame()!.props.onError(); });
        }
        await vi.waitFor(() => expect(screen.findByTestId('transcript-mcp-app-unavailable')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Stored forecast result');
        expect(screen.getTextContent()).not.toContain('Private upstream error');
        const actionTestId = 'transcript-mcp-app-unavailable-action';
        if (action === 'rerun') {
            expect(screen.getTextContent()).toContain(t('session.mcpAppRerun'));
            expect(screen.findByTestId(actionTestId)).toBeNull();
        } else if (action === 'reload') {
            const failure = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'transcript-mcp-app-unavailable');
            expect(failure?.props).toMatchObject({ diagnosticCode: 'load_failed', action: { label: t('browserShell.toolbar.reload') } });
            await screen.pressByTestIdAsync(actionTestId);
            await vi.waitFor(() => expect(findFrame()).toBeDefined());
            expect(screen.getTextContent()).not.toContain('Stored forecast result');
        } else {
            expect(screen.getTextContent()).toContain(t('sessionGitPane.paused.resume'));
            await screen.pressByTestIdAsync(actionTestId);
        }
        expect(onResumeSession).toHaveBeenCalledTimes(action === 'resume' ? 1 : 0);
        expect(network.requests.map(request => request.method)).toEqual([readMethod]);
    } finally {
        await screen.unmount();
        if (action === 'reload') vi.unstubAllGlobals();
    }
});

it('formats an MCP result only when its fallback becomes visible', async () => {
    const { createElement } = await import('react');
    const { createDeferred, renderScreen } = await import('@/dev/testkit');
    const { default: McpAppToolResult } = await import('@/components/sessions/transcript/references/McpAppToolResult');
    const serverId = await homes.addHome({ name: 'Selected Home', serverUrl: 'https://mcp-app-fallback.test',
        accountId: 'mcp-app-fallback-reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const sessionId = 'mcp-app-fallback-session';
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, encryptionMode: 'plain' })),
    });
    const refusal = { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Session RPC refused' } as const;
    const reply = createDeferred<typeof refusal>();
    network.setRpcAckResponder(() => reply.promise);
    const first = { forecast: 'Initial forecast' };
    const updated = { forecast: 'Stored forecast result' };
    const renderResult = (structuredContent: typeof first) => createElement(McpAppToolResult, { serverId, sessionId,
        appRef: '75cc6f26-4d8c-4813-a3f7-257ae8827d1d', title: 'Forecast', input: { location: 'Paris' },
        result: { structuredContent }, contentDemand: true });
    const screen = await renderScreen(renderResult(first));
    const stringify = vi.spyOn(JSON, 'stringify');
    const prettyPrintCount = () => stringify.mock.calls.filter(([value, , space]) => value === updated && space === 2).length;
    try {
        await vi.waitFor(() => expect(network.requests).toHaveLength(1));
        expect(screen.findByTestId('transcript-mcp-app-resource-loading')).not.toBeNull();
        await screen.update(renderResult(updated));
        expect(screen.getTextContent()).not.toContain(updated.forecast);
        const formatsWhilePending = prettyPrintCount();
        reply.resolve(refusal);
        await vi.waitFor(() => expect(screen.findByTestId('transcript-mcp-app-unavailable')).not.toBeNull());
        expect(screen.getTextContent()).toContain(updated.forecast);
        expect(network.requests.map(request => request.method)).toEqual([SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1]);
        expect(formatsWhilePending).toBe(0);
        expect(prettyPrintCount()).toBe(1);
    } finally {
        reply.resolve(refusal);
        stringify.mockRestore();
        await screen.unmount();
    }
});

afterAll(async () => {
    await homes.reset();
    network.dispose();
});

it('targets the admitted Account on a saved Home for Machine hook and Session work reads', async () => {
    const accountId = 'scope-reader';
    const serverId = await homes.addHome({ name: 'Saved Home', serverUrl: 'https://action-read-scope.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const machineId = 'hook-machine';
    const sessionId = 'work-session';
    homes.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId }) },
    });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, encryptionMode: 'plain' })),
    });
    const status = { ok: true, rows: [], nextCursor: null, diagnostics: [] };
    const work = { workState: { v: 1, backendId: 'codex', updatedAt: 1, items: [] } };
    network.respond(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_STATUS_GET, status);
    network.respond(SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, work);
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui' as const, serverId, expectedAccountId: accountId };

    // Observe the explicit scope passed to both real transports. The Home
    // boundary above supplies their actual replies.
    const machineRpc = vi.spyOn(machineTransport, 'machineRpcWithServerScope');
    const sessionRpc = vi.spyOn(sessionTransport, 'sessionRpcWithServerAccountScope');
    try {
        await expect(executor.execute('plugins.sessionHooks.status.get', { machineId, intent: 'passive_inventory' }, context))
            .resolves.toEqual({ ok: true, result: status });
        await expect(executor.execute('session.work_state.get', { sessionId }, context))
            .resolves.toEqual({ ok: true, result: work });
        expect.soft(machineRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_STATUS_GET, accountId, serverId,
        }));
        expect.soft(sessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, scope: { serverId, accountId },
        }));
    } finally {
        machineRpc.mockRestore();
        sessionRpc.mockRestore();
    }
});
