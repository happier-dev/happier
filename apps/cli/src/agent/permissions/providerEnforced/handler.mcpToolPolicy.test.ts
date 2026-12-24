import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { McpServerToolPolicyV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import { createMcpPermissionChoices } from '@/mcp/runtime/mcpPermissionChoices';
import { ServerBoundPermissionRpcHandlerManager } from '../testkit/serverBoundPermissionRpcHandlerManager';
import type { PermissionMediationRecordStore, PermissionMediationStoredRecord } from '../mediation/permissionMediationRecordStore';
import { ProviderEnforcedPermissionHandler } from './handler';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';

function catalog(policy: McpServerToolPolicyV1): McpServerCatalogSnapshotV1 {
  return { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1,
    servers: [{ id: 'catalog-id', name: 'docs', title: 'Team docs', transport: 'stdio', stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1, tools: policy,
      toolsSnapshot: { checkedAt: 1, machineId: 'machine', tools: [{ name: 'read_page', title: 'Read page', annotations: { readOnlyHint: true }, tokens: 1 }] } }], bindings: [] } };
}
afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });
function fixture(policy: McpServerToolPolicyV1, options?: { managedDispatch?: true; listedTool?: string }) {
  setActiveAccountSettingsSnapshot({ scopeKey: 'mcp-policy-account', source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], rawSettings: {}, promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
  const session = createMutableApiSessionClientFixture({ sessionId: 'mcp-policy-session',
    ...(options?.listedTool ? { metadata: { allowedTools: [options.listedTool] } } : {}),
  });
  const rpcHandlers = new ServerBoundPermissionRpcHandlerManager(session.sessionId);
  // The authenticated server stamps permission-response RPC authority.
  vi.spyOn(session.rpcHandlerManager, 'registerHandler').mockImplementation((name, handler) => rpcHandlers.registerHandler(name, handler));
  let current = catalog(policy);
  const getMcpToolContext = () => ({ catalog: current, mcpServerIdentities: { docs: { serverId: 'catalog-id', serverTitle: 'Team docs',
    ...(options?.managedDispatch ? { managedDispatch: options.managedDispatch } : {}) } } });
  const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[MCP policy]', getWorkspaceWrites: () => 'allow', getMcpToolContext });
  return { session, handler, getMcpToolContext, change(next: McpServerToolPolicyV1, status?: 'unavailable') {
    current = status ? { status, reason: 'unreachable' } : catalog(next); },
    async answer(id: string, fields: Record<string, unknown> = {}) { await rpcHandlers.handlers.get('permission')?.({ id, approved: true, ...fields }); } };
}
describe('live MCP policy at the session permission owner', () => {
  it('Off beats full access and an existing session grant', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const first = f.handler.handleToolCall('first', 'mcp__docs__read_page', {});
    await f.answer('first', { allowedTools: ['mcp__docs__read_page'] });
    await first;
    f.change({ default: 'allow_all', overrides: { read_page: 'off' } });
    f.handler.setPermissionMode('yolo');
    await expect(f.handler.handleToolCall('second', 'mcp__docs__read_page', {})).resolves.toEqual({ decision: 'denied', reasonCode: 'permission_denied', rationale: 'permission_denied' });
  });
  it('Allow approves without a card and a subsequent Ask edit publishes resolved catalog identity', async () => {
    const f = fixture({ default: 'ask', overrides: { read_page: 'allow' } });
    await expect(f.handler.handleToolCall('allowed', 'mcp__docs__read_page', {})).resolves.toMatchObject({ decision: 'approved' });
    expect(f.session.__getAgentState().requests?.allowed).toBeUndefined();
    f.change({ default: 'allow_read_only', overrides: { read_page: 'ask' } });
    const pending = f.handler.handleToolCall('ask', 'mcp__docs__read_page', {});
    expect(f.session.__getAgentState().requests?.ask).toMatchObject({ mcpTool: { server: 'docs', tool: 'read_page', item: { serverId: 'catalog-id' }, serverTitle: 'Team docs', toolTitle: 'Read page', decision: { approval: 'ask', effectClass: 'read' } } });
    await f.answer('ask'); await pending;
  });
  it('asks for a tool listed at Session birth and honors a subsequent session grant', async () => {
    const tool = 'mcp__docs__read_page';
    const f = fixture({ default: 'ask', overrides: {} }, { listedTool: tool });
    const pending = f.handler.handleToolCall('birth-list', tool, { page: 'team' });
    try {
      expect(f.session.__getAgentState().requests?.['birth-list']).toMatchObject({
        mcpTool: { decision: { approval: 'ask' } },
      });
      await f.answer('birth-list', { allowedTools: [tool] });
      await expect(pending).resolves.toMatchObject({ decision: 'approved' });
      await expect(f.handler.handleToolCall('grant', tool, { page: 'next' }))
        .resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally {
      await f.handler.abortPendingRequestsAndFlush('test cleanup');
    }
  });
  it("remembers a Session answer for one tool of a server outside the catalog, through the Agent's own offer", async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const ask = (id: string, tool: string) => f.handler.handleToolCall(id, tool, {},
      { nativeChoices: createMcpPermissionChoices(id, null) });
    const allowForSession = async (id: string, tool: string) => {
      const pending = ask(id, tool);
      const { requirementId } = f.session.__getAgentState().requests![id]!.nativeChoices!;
      await f.answer(id, { nativeChoice: { requirementId, choiceId: 'approved_for_session' } });
      await expect(pending).resolves.toMatchObject({ decision: 'approved_for_session' });
    };
    try {
      await allowForSession('own', 'mcp__own__create');
      const again = ask('own-again', 'mcp__own__create');
      void again.catch(() => {});
      expect(f.session.__getAgentState().requests?.['own-again']).toBeUndefined();
      await expect(again).resolves.toMatchObject({
        decision: 'approved_for_session', nativeChoice: { choiceId: 'approved_for_session' } });
      // A name alone doesn't say what these would do or whether the catalog has turned them off, so they ask again.
      f.change({ default: 'ask', overrides: {} }, 'unavailable');
      for (const tool of ['Patch', 'mcp__docs__read_page', 'mcp__happier__unlisted']) await allowForSession(tool, tool);
      for (const tool of ['mcp__own__delete', 'mcp__other__create', 'Patch', 'mcp__docs__read_page', 'mcp__happier__unlisted']) {
        const id = `${tool}-again`;
        void ask(id, tool).catch(() => {});
        expect(f.session.__getAgentState().requests?.[id], tool).toBeDefined();
      }
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it("doesn't use that Session answer in Read only or Plan, and uses it again afterwards", async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const ask = (id: string, context?: AcpPermissionCallContext) => {
      const result = f.handler.handleToolCall(id, 'mcp__own__create', {}, { ...context, nativeChoices: createMcpPermissionChoices(id, null) });
      void result.catch(() => {});
      return result;
    };
    const guest: AcpPermissionCallContext = {
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } };
    try {
      const first = ask('first');
      const { requirementId } = f.session.__getAgentState().requests!.first!.nativeChoices!;
      await f.answer('first', { nativeChoice: { requirementId, choiceId: 'approved_for_session' } });
      await first;
      for (const mode of ['read-only', 'plan'] as const) {
        f.handler.setPermissionMode(mode);
        void ask(mode);
        expect(f.session.__getAgentState().requests?.[mode], mode).toBeDefined();
      }
      f.handler.setPermissionMode('default');
      void ask('guest', guest);
      expect(f.session.__getAgentState().requests?.guest).toBeDefined();
      await expect(ask('back')).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it("asks again while the Agent itself is in its Plan mode, and uses the Session answer again in Build", async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const setAgentMode = (modeId: string, updatedAt: number) => f.session.__setMetadata(applyAcpSessionModeIntentSessionMetadata(
      { ...createTestMetadata({ flavor: 'opencode' }), allowedTools: [] }, { v: 1, modeId, updatedAt }));
    const ask = (id: string, command = 'touch notes.txt') => {
      const result = f.handler.handleToolCall(id, 'shell', { command });
      void result.catch(() => {});
      return result;
    };
    const asks = (id: string) => f.session.__getAgentState().requests?.[id] !== undefined;
    try {
      setAgentMode('build', 1);
      const first = ask('first');
      await f.answer('first', { decision: 'approved_for_session' });
      await first;
      setAgentMode('plan', 2);
      void ask('plan');
      expect(asks('plan')).toBe(true);
      setAgentMode('build', 3);
      await expect(ask('build')).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([
    ['Bash', { command: 'touch notes.txt' }, true], ['Patch', { path: 'notes.txt' }, true], ['extra_permissions', {}, true],
    ['Bash', { command: 'git status' }, false], ['Read', { path: 'notes.txt' }, false],
  ] as const)('lets a Session answer for %s %j wait while the Session is in Read only: %s', async (tool, input, waits) => {
    const f = fixture({ default: 'ask', overrides: {} });
    const ask = (id: string) => {
      const result = f.handler.handleToolCall(id, tool, input);
      void result.catch(() => {});
      return result;
    };
    const asks = (id: string) => f.session.__getAgentState().requests?.[id] !== undefined;
    try {
      f.handler.setPermissionMode('read-only');
      // Answered in Read only, the choice settles this request and none beside it that may write.
      const answered = ask('answered');
      void ask('beside');
      await f.answer('answered', { decision: 'approved_for_session' });
      await expect(answered).resolves.toMatchObject({ decision: 'approved_for_session' });
      expect(asks('beside')).toBe(waits);
      void ask('next');
      expect(asks('next')).toBe(waits);
      f.handler.setPermissionMode('default');
      await expect(ask('default')).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it("lets a chat person's Session answer wait while the Session is in Read only", async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const handler = new ProviderEnforcedPermissionHandler(f.session, { logPrefix: '[MCP policy]', getWorkspaceWrites: () => 'allow',
      isMediatorPluginCurrent: () => true, isMediatorContributionCurrent: () => true });
    // Home's stored answers are the boundary; the grant and its use stay real.
    let stored: PermissionMediationStoredRecord | null = null;
    Reflect.set(handler, 'mediationRecordStore', {
      read: async () => stored ? { status: 'found', stored } : { status: 'absent' },
      createExpectedAbsent: async ({ identity, kind, record }) => {
        const created = { identity, kind, record, revision: 'ssr1.AAAACHNldHRsZW1lbnQtMwAAAAE' } as PermissionMediationStoredRecord;
        stored = created;
        return { status: 'created', stored: created };
      },
      list: async () => ({ status: 'ready', records: stored ? [stored] : [], nextCursor: null, hasNext: false }),
      pruneInactive: async () => ({ status: 'unavailable' }), compareAndSet: async () => ({ status: 'conflict' }),
    } satisfies PermissionMediationRecordStore);
    const ask = (id: string) => {
      const result = handler.handleToolCall(id, 'Bash', { command: 'touch notes.txt' }, { turnId: 'turn', causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default', sourceAuthority: { kind: 'mediatedExternal',
          mediatorPluginId: 'happier.channels', sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42',
          admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'session' } } });
      void result.catch(() => {});
      return result;
    };
    try {
      const first = ask('first');
      await expect(handler.respondToMediatedPendingPermission({ sessionId: f.session.sessionId, turnId: 'turn', requestId: 'first',
        sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42', idempotencyKey: 'answer', actor: { namespace: 'discord', principalId: 'person' },
        decision: 'allow', scope: 'session', mediator: { pluginId: 'happier.channels', contributionLocalId: 'discord' },
      })).resolves.toMatchObject({ status: 'applied', effect: { kind: 'sessionGrant' } });
      await first;
      await expect(ask('default')).resolves.toMatchObject({ decision: 'approved' });
      handler.setPermissionMode('read-only');
      void ask('read-only');
      expect(f.session.__getAgentState().requests?.['read-only']).toBeDefined();
    } finally { await handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it('rereads Off at answer time and never applies the pending Allow', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const pending = f.handler.handleToolCall('pending', 'mcp__docs__read_page', {});
    f.change({ default: 'ask', overrides: { read_page: 'off' } });
    await f.answer('pending');
    await expect(pending).resolves.toMatchObject({ decision: 'denied' });
  });
  it('read-only denies an annotated tool unless the server has opted into read classification', () => {
    const f = fixture({ default: 'ask', overrides: { read_page: 'allow' } });
    f.handler.setPermissionMode('read-only');
    expect(f.handler.getImmediateDecision('restricted', 'mcp__docs__read_page', {})).toEqual({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling', rationale: 'permission_exceeds_ceiling' });
    f.change({ default: 'allow_read_only', overrides: {} });
    expect(f.handler.getImmediateDecision('read', 'mcp__docs__read_page', {})).toEqual({ decision: 'approved' });
  });
  it('an attached child Ask does not inherit parent yolo but retains explicit parent grants and ceilings', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    f.handler.setPermissionMode('yolo');
    const run = createRunScopedExecutionPermissionHandler({ runId: 'child', controllerOccurrenceId: 'child-occurrence', handler: f.handler,
      mcpToolPolicy: { permissionMode: 'default', readContext: f.getMcpToolContext } });
    expect(run.handler.getImmediateDecision?.('ask', 'mcp__docs__read_page', {})).toBeNull();
    const pending = run.handler.handleToolCall('ask', 'mcp__docs__read_page', {});
    const requestId = Object.keys(f.session.__getAgentState().requests ?? {})[0]!;
    await f.answer(requestId, { allowedTools: ['mcp__docs__read_page'] });
    await pending;
    await expect(run.handler.handleToolCall('granted', 'mcp__docs__read_page', {})).resolves.toMatchObject({ decision: 'approved_for_session' });
    f.handler.setPermissionMode('read-only');
    const broader = createRunScopedExecutionPermissionHandler({ runId: 'broader', controllerOccurrenceId: 'broader-occurrence', handler: f.handler,
      mcpToolPolicy: { permissionMode: 'yolo', readContext: f.getMcpToolContext } });
    expect(broader.handler.getImmediateDecision?.('restricted', 'mcp__docs__read_page', {})).toEqual({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling', rationale: 'permission_exceeds_ceiling' });
    f.handler.setPermissionMode('yolo');
    expect(broader.handler.getImmediateDecision?.('lost-authority', 'mcp__docs__read_page', {}, { causalPermissionAuthority: null })).toEqual({ decision: 'denied', reasonCode: 'causal_permission_authority_invalid', rationale: 'causal_permission_authority_invalid' });
    await run.dispose('test completed'); await broader.dispose('test completed');
  });

  it('settles only attached Run relay delivery automatically and still asks for its selected effect', async () => {
    const f = fixture({ default: 'ask', overrides: {} }, { managedDispatch: true });
    const tool = 'mcp__docs__read_page';
    const args = { page: 'team' };
    const nativeChoices = createMcpPermissionChoices('provider-mcp', null);
    const managedPolicy = { permissionMode: 'default' as const, readContext: f.getMcpToolContext };
    const managed = createRunScopedExecutionPermissionHandler({ runId: 'managed', controllerOccurrenceId: 'managed-occurrence', handler: f.handler,
      toolPolicy: { permissionMode: 'default', allowedTools: [tool] },
      mcpToolPolicy: managedPolicy });
    let directCatalogAvailable = true;
    const direct = createRunScopedExecutionPermissionHandler({ runId: 'direct', controllerOccurrenceId: 'direct-occurrence', handler: f.handler,
      mcpToolPolicy: { permissionMode: 'default', readContext: () => directCatalogAvailable ? ({ ...f.getMcpToolContext(), mcpServerIdentities: { docs: {
        serverId: 'catalog-id', serverTitle: 'Team docs',
      } } }) : null } });
    try {
      expect(managed.handler.getImmediateDecision?.('delivery', tool, args, { nativeChoices })).toMatchObject({ decision: 'approved' });
      expect(direct.handler.getImmediateDecision?.('direct', tool, args, { nativeChoices })).toBeNull();
      directCatalogAvailable = false;
      expect(direct.handler.getImmediateDecision?.('unavailable-catalog', tool, args, { nativeChoices })).toBeNull();
      const effectContext = {
        buildNativeChoices: ({ mcpTool }) => createMcpPermissionChoices('mcp.tool', mcpTool),
        mcpToolPolicy: { ...managedPolicy, selectedTool: { server: 'docs', tool: 'read_page' } },
      } satisfies AcpPermissionCallContext;
      expect(managed.handler.getImmediateDecision?.('effect', tool, args, effectContext)).toBeNull();
      const pending = managed.handler.handleToolCall('effect', tool, args, effectContext);
      const [id, request] = Object.entries(f.session.__getAgentState().requests ?? {})[0]!;
      expect(request).toMatchObject({ tool, arguments: args, mcpTool: { item: { serverId: 'catalog-id' }, decision: { approval: 'ask' } } });
      await f.answer(id, { nativeChoice: { requirementId: request.nativeChoices!.requirementId, choiceId: 'approved' } });
      await expect(pending).resolves.toMatchObject({ decision: 'approved' });
    } finally { await managed.dispose('test completed'); await direct.dispose('test completed'); }
  });
});
