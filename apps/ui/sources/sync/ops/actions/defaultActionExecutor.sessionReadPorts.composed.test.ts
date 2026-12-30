import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS, RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createPlainMachineRowFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishHomeAccountChange, publishSessionRecordHistorySocketUpdate } from '@/sync/runtime/orchestration/homeAccountChange';

const homes = createHomeGovernanceHarness();
const network = await installSessionOpsNetworkBoundary();
installHomeGovernanceBoundaries(homes);
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');

beforeEach(async () => {
    network.resetRequests();
    await homes.reset();
    installHomeGovernanceBoundaries(homes);
});
afterAll(async () => {
    await homes.reset();
    network.dispose();
});

it.each([
    { action: 'session.vendor_plugin_catalog.list', method: SESSION_RPC_METHODS.SESSION_VENDOR_PLUGIN_CATALOG_LIST, key: 'vendorPlugins' },
    { action: 'session.skill_catalog.list', method: SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST, key: 'skills' },
] as const)('reads $action through the Session owner and conceals a foreign Session', async ({ action, method, key }) => {
    const serverId = await homes.addHome({ name: 'Catalog Home', serverUrl: 'https://session-catalog.test',
        accountId: 'reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const visible = 'visible-session';
    homes.answer(serverId, `GET /v2/sessions/${visible}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({
            id: visible, active: true, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
        })),
    });
    homes.answer(serverId, 'GET /v2/sessions/foreign-session', { status: 404, body: { error: 'Session not found' } });
    network.respond(method, { supported: true, [key]: [] });
    const executor = createDefaultActionExecutor();
    const execute = (sessionId: string) => executor.execute(action, { sessionId },
        { surface: 'ui', serverId, expectedAccountId: 'reader' });

    expect(await execute(visible)).toEqual({ ok: true, result: { supported: true, [key]: [] } });
    expect(await execute('foreign-session')).toEqual({ ok: true, result: {
        unsupported: true, [key]: [], diagnostic: 'session_not_found',
    } });
});

it('waits on requester evidence for an idle Session and conceals a foreign Session', async () => {
    const serverId = await homes.addHome({ name: 'Idle Home', serverUrl: 'https://session-idle.test',
        accountId: 'reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const visible = 'idle-session';
    const response = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: visible, active: false, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
        agentState: { controlledByUser: false, requests: {} },
    }));
    homes.answer(serverId, `GET /v2/sessions/${visible}`, { body: { session: {
        ...response.session, latestTurnStatus: 'in_progress', pendingCount: 0,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
    } } });
    homes.answer(serverId, 'GET /v2/sessions/foreign-session', { status: 404, body: { error: 'Session not found' } });
    const executor = createDefaultActionExecutor();
    const execute = (sessionId: string) => executor.execute('session.wait.idle', { sessionId, timeoutSeconds: 5 },
        { surface: 'ui', serverId, expectedAccountId: 'reader' });

    homes.answer(serverId, `GET /v1/sessions/${visible}/messages`, { body: {
        messages: [], hasMore: false, activity: { latestTurnStatus: 'in_progress',
            pendingCount: 0, pendingBlockedCount: 0, pendingBlockedNoEffectCount: 0,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 },
    } });
    const pending = execute(visible);
    await vi.waitFor(() => expect(network.socketBoundaries.some(socket => socket.listeners.get('update')?.size)).toBe(true),
        { timeout: 750 });
    const socket = network.socketBoundaries.find(socket => socket.listeners.get('update')?.size);
    socket?.trigger('update', { id: 'idle-confirmed', seq: 2, createdAt: 2, body: {
        t: 'update-session', id: visible, latestTurnStatus: 'completed', pendingCount: 0,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
        agentState: { version: 2, value: '{"controlledByUser":false,"requests":{}}' },
    } });
    expect(await pending).toMatchObject({ ok: true, result: { ok: true, sessionId: visible, idle: true, observedAt: expect.any(Number) } });
    expect(await execute('foreign-session')).toMatchObject({ ok: false, errorCode: 'session_not_found', details: { ok: false, code: 'session_not_found' } });
});

it.each(['account update', 'reconnect'] as const)('settles an active idle wait when deletion is learned by %s', async observedBy => {
    const serverId = await homes.addHome({ name: 'Idle Home', serverUrl: 'https://session-idle-removal.test',
        accountId: 'reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const sessionId = 'deleted-session';
    const sessionRequest = `GET /v2/sessions/${sessionId}`;
    const response = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: true, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
        agentState: { controlledByUser: false, requests: {} },
    }));
    homes.answer(serverId, sessionRequest, { body: { session: {
        ...response.session, latestTurnStatus: 'in_progress', pendingCount: 0,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
    } } });
    homes.answer(serverId, `GET /v1/sessions/${sessionId}/messages`, { body: {
        messages: [], hasMore: false, activity: { latestTurnStatus: 'in_progress',
            pendingCount: 0, pendingBlockedCount: 0, pendingBlockedNoEffectCount: 0,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 },
    } });
    const pending = createDefaultActionExecutor().execute('session.wait.idle', { sessionId, timeoutSeconds: 1 },
        { surface: 'ui', serverId, expectedAccountId: 'reader' });
    await vi.waitFor(() => expect(network.socketBoundaries.some(socket => socket.listeners.get('update')?.size)).toBe(true),
        { timeout: 750 });
    if (observedBy === 'account update') {
        publishSessionRecordHistorySocketUpdate(serverId, 'reader', { t: 'delete-session', sid: sessionId });
    } else {
        homes.answer(serverId, sessionRequest, { status: 404, body: { error: 'Session not found' } });
        publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true });
    }
    expect(await pending).toMatchObject({ ok: false, errorCode: 'session_not_found', details: { ok: false, code: 'session_not_found' } });
});

it('projects the Machine preview and preserves the Machine refusal', async () => {
    const serverId = await homes.addHome({ name: 'Preview Home', serverUrl: 'https://spawn-preview.test',
        accountId: 'reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const machineId = 'preview-machine';
    homes.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'reader' }) },
    });
    const preview = { ok: true, builtIn: [{ key: 'built-in:test', name: 'test', title: 'Test server',
        transport: 'stdio', authMode: 'none', selected: true, selectable: false, availability: 'active',
        sourceKind: 'builtIn', scopeKind: 'builtIn',
    }], managed: [], detected: [] };
    network.respond(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, preview);
    const executor = createDefaultActionExecutor();
    const execute = () => executor.execute('sessions.spawn.mcp_servers.preview', { machineId, agentId: 'codex', directory: '/workspace' },
        { surface: 'ui', serverId, expectedAccountId: 'reader' });
    expect(await execute()).toEqual({ ok: true, result: { ok: true, preview, items: [{
        value: 'built-in:test', label: 'Test server', selected: true, selectable: false,
        sourceKind: 'builtIn', authMode: 'none', availability: 'active',
    }] } });
    network.setRpcAckResponder(async () => ({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Access denied' }));
    expect(await execute()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
});

it.each([
    { reply: { ok: true, builtIn: [], managed: [], detected: [] },
      direct: { ok: true, result: { ok: true, items: [] } }, options: { ok: true, result: { options: [] } } },
    { reply: { ok: false, errorCode: 'preparation_pending', reason: 'project_association_unavailable', error: 'Project association unavailable' },
      direct: { ok: false, errorCode: 'project_association_unavailable', details: { status: 'preparation_pending' } },
      options: { ok: false, errorCode: 'project_association_unavailable', details: { status: 'preparation_pending' } } },
    { reply: { ok: false, errorCode: 'internal_error', error: 'Preview service unavailable' },
      direct: { ok: false, errorCode: 'internal_error', error: 'Preview service unavailable' },
      options: { ok: false, errorCode: 'internal_error', error: 'Preview service unavailable' } },
])('preserves the addressed Home’s MCP preview result through both Actions ($reply)', async ({ reply, direct, options }) => {
    await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused.test',
        accountId: 'different-reader', currentAccount: true, accountEncryptionMode: 'plain' });
    const serverId = await homes.addHome({ name: 'Preview Home', serverUrl: 'https://preview-result.test',
        accountId: 'reader', currentAccount: false, accountEncryptionMode: 'plain' });
    const machineId = 'preview-machine';
    homes.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'reader' }) },
    });
    network.respond(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, reply);
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui', serverId, expectedAccountId: 'reader' } as const;
    const input = { machineId, agentId: 'codex', directory: '/workspace' };
    const results = await Promise.all([
        executor.execute('sessions.spawn.mcp_servers.preview', input, context),
        executor.execute('action.options.resolve', { optionsSourceId: 'sessions.spawn.mcp_servers.preview', draftInput: input }, context),
    ]);
    expect(results).toMatchObject([direct, options]);
});

it('asks for a Machine when neither the MCP preview nor a Session names one', async () => {
    const serverId = await homes.addHome({ name: 'Preview Home', serverUrl: 'https://preview-target.test',
        accountId: 'reader', currentAccount: true, accountEncryptionMode: 'plain' });
    network.respond(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { ok: true, builtIn: [], managed: [], detected: [] });
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui', serverId, expectedAccountId: 'reader' } as const;
    const input = { agentId: 'codex', directory: '/workspace' };
    const calls = network.requests.length;
    expect(await Promise.all([
        executor.execute('sessions.spawn.mcp_servers.preview', input, context),
        executor.execute('action.options.resolve', { optionsSourceId: 'sessions.spawn.mcp_servers.preview', draftInput: input }, context),
    ])).toMatchObject([{ ok: false, errorCode: 'machine_not_selected' }, { ok: false, errorCode: 'machine_not_selected' }]);
    expect(network.requests).toHaveLength(calls);
});
