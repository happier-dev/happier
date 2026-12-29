import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { READ_ONLY_WRITE_REFUSED_REASON_V1 } from '@happier-dev/protocol/sessions/permissions/v1';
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
/** Home's stored chat answers are the boundary; the grant and its use stay real. Each handler is a new process over them. */
function chatAnswers(f: ReturnType<typeof fixture>) {
  let stored: PermissionMediationStoredRecord | null = null;
  const store = {
    read: async () => stored ? { status: 'found', stored } : { status: 'absent' },
    createExpectedAbsent: async ({ identity, kind, record }) => {
      const created = { identity, kind, record, revision: 'ssr1.AAAACHNldHRsZW1lbnQtMwAAAAE' } as PermissionMediationStoredRecord;
      stored = created;
      return { status: 'created', stored: created };
    },
    list: async () => ({ status: 'ready', records: stored ? [stored] : [], nextCursor: null, hasNext: false }),
    pruneInactive: async () => ({ status: 'unavailable' }),
    compareAndSet: async ({ identity, kind, record }) => {
      const updated = { identity, kind, record, revision: 'ssr1.AAAACHNldHRsZW1lbnQtMwAAAAI' } as PermissionMediationStoredRecord;
      stored = updated;
      return { status: 'updated', stored: updated };
    },
  } satisfies PermissionMediationRecordStore;
  const start = () => {
    const handler = new ProviderEnforcedPermissionHandler(f.session, { logPrefix: '[MCP policy]', getWorkspaceWrites: () => 'allow',
      getMcpToolContext: f.getMcpToolContext, isMediatorPluginCurrent: () => true, isMediatorContributionCurrent: () => true });
    Reflect.set(handler, 'mediationRecordStore', store);
    return handler;
  };
  const allowForSession = async (handler: ProviderEnforcedPermissionHandler, requestId: string) => {
    const answer = await handler.respondToMediatedPendingPermission({
    sessionId: f.session.sessionId, turnId: 'turn', requestId, sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42', idempotencyKey: 'answer',
    actor: { namespace: 'discord', principalId: 'person' }, decision: 'allow', scope: 'session',
    mediator: { pluginId: 'happier.channels', contributionLocalId: 'discord' } });
    if (answer.status !== 'applied' || answer.effect.kind !== 'sessionGrant') throw new Error(JSON.stringify(answer));
    return { effect: answer.effect };
  };
  return { start, allowForSession };
}
const fromChat = (sourceRef = 'binding:ops') => ({ turnId: 'turn', causalPermissionAuthority: {
  kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const, sourceAuthority: { kind: 'mediatedExternal' as const,
    mediatorPluginId: 'happier.channels', sourceRef, sourceRevisionOrEpoch: '42',
    admittedPermissionCeiling: 'default' as const, remoteApprovalMaxScope: 'session' as const } } });
const readOnlyWriteRefusal = {
  decision: 'denied',
  reasonCode: 'permission_exceeds_ceiling',
  storedRefusalReason: READ_ONLY_WRITE_REFUSED_REASON_V1,
} as const;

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
      f.handler.setPermissionMode('read-only');
      for (const choiceId of ['approved', 'denied'] as const) {
        const id = `read-only-${choiceId}`;
        const pending = ask(id);
        const choices = f.session.__getAgentState().requests?.[id]?.nativeChoices;
        expect(choices).toBeDefined();
        await f.answer(id, { nativeChoice: { requirementId: choices!.requirementId, choiceId } });
        await expect(pending).resolves.toMatchObject({ decision: choiceId, nativeChoice: { choiceId } });
      }

      f.handler.setPermissionMode('plan');
      void ask('plan');
      expect(f.session.__getAgentState().requests?.plan).toBeDefined();
      f.handler.setPermissionMode('default');
      void ask('guest', guest);
      expect(f.session.__getAgentState().requests?.guest).toBeDefined();
      await expect(ask('back')).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it("refuses a write in the Agent's Plan mode and resumes asking for new writes in Build", async () => {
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
      expect(asks('first')).toBe(true);
      await f.answer('first', { decision: 'approved_for_session' });
      await expect(first).resolves.toMatchObject({ decision: 'approved_for_session' });

      setAgentMode('plan', 2);
      const blocked = ask('plan');
      expect(asks('plan')).toBe(false);
      await expect(blocked).resolves.toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });

      setAgentMode('build', 3);
      const granted = ask('build');
      expect(asks('build')).toBe(false);
      await expect(granted).resolves.toMatchObject({ decision: 'approved_for_session' });
      const newWrite = ask('new-write', 'touch other.txt');
      expect(asks('new-write')).toBe(true);
      await f.answer('new-write');
      await expect(newWrite).resolves.toMatchObject({ decision: 'approved' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([
    ['Bash', { command: 'touch notes.txt' }],
    ['Patch', { path: 'notes.txt' }],
    ['extra_permissions', {}],
  ] as const)('refuses %s %j in Read only even with a Session grant', async (tool, input) => {
    const f = fixture({ default: 'ask', overrides: {} });
    const call = (id: string) => {
      const result = f.handler.handleToolCall(id, tool, input);
      void result.catch(() => {});
      return result;
    };
    const request = (id: string) => f.session.__getAgentState().requests?.[id];
    try {
      const first = call('first');
      expect(request('first')).toBeDefined();
      await f.answer('first', { decision: 'approved_for_session' });
      await expect(first).resolves.toMatchObject({ decision: 'approved_for_session' });

      f.handler.setPermissionMode('read-only');
      const restricted = call('read-only');
      expect(request('read-only')).toBeUndefined();
      await expect(restricted).resolves.toMatchObject(readOnlyWriteRefusal);

      f.handler.setPermissionMode('default');
      const restored = call('default');
      expect(request('default')).toBeUndefined();
      await expect(restored).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([
    ['Bash', { command: 'git status' }],
    ['Read', { path: 'notes.txt' }],
  ] as const)('allows the read %s %j immediately in Read only', async (tool, input) => {
    const f = fixture({ default: 'ask', overrides: {} });
    try {
      f.handler.setPermissionMode('read-only');
      const read = f.handler.handleToolCall('read', tool, input);
      expect(f.session.__getAgentState().requests?.read).toBeUndefined();
      await expect(read).resolves.toEqual({ decision: 'approved' });

      f.handler.setPermissionMode('default');
      const pending = f.handler.handleToolCall('default', tool, input);
      void pending.catch(() => {});
      expect(f.session.__getAgentState().requests?.default).toBeDefined();
      await f.answer('default');
      await expect(pending).resolves.toMatchObject({ decision: 'approved' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([undefined, { kind: 'plugin' as const, pluginId: 'happier.agent.claude', runtimeId: 'claude' }])(
    "lets the owner's Session answer count for people of the connected chat (%o)", async owner => {
    const f = fixture({ default: 'ask', overrides: {} });
    const ask = (id: string, command: string, from: 'owner' | 'chat', ceiling: 'default' | 'read-only' = 'default') => {
      const result = f.handler.handleToolCall(id, 'Bash', { command }, { turnId: 'turn', ...(owner ? { owner } : {}),
        ...(from === 'chat' ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: ceiling,
          sourceAuthority: { kind: 'mediatedExternal' as const, mediatorPluginId: 'happier.channels', sourceRef: 'binding:ops',
            sourceRevisionOrEpoch: '42', admittedPermissionCeiling: ceiling, remoteApprovalMaxScope: 'session' as const } } } : {}) });
      void result.catch(() => {});
      return result;
    };
    const waits = (id: string) => f.session.__getAgentState().requests?.[id] !== undefined;
    try {
      const chosen = ask('owner', 'touch a.txt', 'owner');
      const waiting = ask('chat-waiting', 'touch a.txt', 'chat');
      expect(waits('chat-waiting')).toBe(true);
      await f.answer('owner', { turnId: 'turn', decision: 'approved_for_session' });
      await chosen;
      await expect(waiting).resolves.toMatchObject({ decision: 'approved' });
      await expect(ask('chat-next', 'touch a.txt', 'chat')).resolves.toMatchObject({ decision: 'approved_for_session' });
      // Only what the owner allowed, and never beyond what the chat itself may do.
      void ask('chat-other', 'touch b.txt', 'chat');
      expect(waits('chat-other')).toBe(true);
      const blocked = ask('chat-read-only', 'touch a.txt', 'chat', 'read-only');
      expect(waits('chat-read-only')).toBe(false);
      await expect(blocked).resolves.toMatchObject(readOnlyWriteRefusal);
      // The owner's answer to a chat request, given in the App, is a Session answer too.
      await f.answer('chat-other', { turnId: 'turn', decision: 'approved_for_session' });
      await expect(ask('owner-after', 'touch b.txt', 'owner')).resolves.toMatchObject({ decision: 'approved_for_session' });
      await expect(ask('chat-after', 'touch b.txt', 'chat')).resolves.toMatchObject({ decision: 'approved_for_session' });
    } finally { await f.handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([
    ['by name', false, false], ["through the Agent's own offer", true, false],
    ['by name after a restart', false, true], ["through the Agent's own offer after a restart", true, true],
  ] as const)("keeps a chat person's Session answer to that chat until it is revoked, %s", async (_name, offered, restart) => {
    const f = fixture({ default: 'ask', overrides: {} });
    const chat = chatAnswers(f);
    let handler = chat.start();
    const tool = offered ? ['mcp__own__create', {}] as const : ['Bash', { command: 'touch notes.txt' }] as const;
    const ask = (id: string, context: AcpPermissionCallContext = {}) => {
      const result = handler.handleToolCall(id, tool[0], tool[1], { ...context,
        owner: { kind: 'plugin', pluginId: 'happier.agent.claude', runtimeId: 'claude' },
        ...(offered ? { nativeChoices: createMcpPermissionChoices(id, null) } : {}) });
      void result.catch(() => {});
      return result;
    };
    const waits = (id: string) => f.session.__getAgentState().requests?.[id] !== undefined;
    const answered = ask('chat', fromChat());
    const { effect } = await chat.allowForSession(handler, 'chat');
    await answered;
    if (restart) handler = chat.start();
    try {
      await handler.listMediatedPermissionGrants({ viewer: { kind: 'host' }, limit: 1 });
      // The offer of a server outside the catalog is asked again each time; its stored answer covers the named tool.
      if (!offered) await expect(ask('chat-repeat', fromChat())).resolves.toMatchObject({ decision: 'approved' });
      void ask('owner'); expect(waits('owner')).toBe(true);
      void ask('other-chat', fromChat('binding:other')); expect(waits('other-chat')).toBe(true);
      await expect(handler.revokeMediatedPermissionGrant({ turnId: 'turn', requestId: 'chat', grantId: effect.grantId, caller: { kind: 'mediatorPlugin', pluginId: 'happier.channels' } }))
        .resolves.toMatchObject({ status: 'revoked' });
      void ask('chat-again', fromChat()); expect(waits('chat-again')).toBe(true);
    } finally { await handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it.each([false, true])("lets the owner's Session answer count for every connected chat (after a restart: %s)", async restart => {
    const f = fixture({ default: 'ask', overrides: {} });
    let handler = f.handler;
    const ask = (id: string, context: AcpPermissionCallContext = {}) => handler.handleToolCall(id, 'Bash', { command: 'touch notes.txt' }, context);
    const answered = ask('owner');
    await f.answer('owner', { decision: 'approved_for_session' });
    await answered;
    if (restart) handler = chatAnswers(f).start();
    for (const chat of ['binding:ops', 'binding:other']) {
      await expect(ask(chat, fromChat(chat))).resolves.toMatchObject({ decision: 'approved_for_session' });
    }
  });
  it("refuses a chat write in Read only and resumes using the chat person's Session grant in Default", async () => {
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
      // It stays the chat's: the owner's own turn still asks.
      void handler.handleToolCall('owner', 'Bash', { command: 'touch notes.txt' }).catch(() => {});
      expect(f.session.__getAgentState().requests?.owner).toBeDefined();
      handler.setPermissionMode('read-only');
      const blocked = ask('read-only');
      expect(f.session.__getAgentState().requests?.['read-only']).toBeUndefined();
      await expect(blocked).resolves.toMatchObject(readOnlyWriteRefusal);

      handler.setPermissionMode('default');
      await expect(ask('restored')).resolves.toMatchObject({ decision: 'approved' });
    } finally { await handler.abortPendingRequestsAndFlush('test cleanup'); }
  });
  it('rereads Off at answer time and never applies the pending Allow', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const pending = f.handler.handleToolCall('pending', 'mcp__docs__read_page', {});
    f.change({ default: 'ask', overrides: { read_page: 'off' } });
    await f.answer('pending');
    await expect(pending).resolves.toMatchObject({ decision: 'denied' });
  });
  it('honors Allow for a classified MCP read and still blocks Off in Read only', async () => {
    const tool = 'mcp__docs__read_page';
    const f = fixture({ default: 'ask', overrides: { read_page: 'allow' } });
    f.handler.setPermissionMode('read-only');
    await expect(f.handler.handleToolCall('unclassified', tool, {}))
      .resolves.toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });

    f.change({ default: 'allow_read_only', overrides: { read_page: 'allow' } });
    const allowed = f.handler.handleToolCall('read', tool, {});
    expect(f.session.__getAgentState().requests?.read).toBeUndefined();
    await expect(allowed).resolves.toEqual({ decision: 'approved' });

    f.change({ default: 'allow_read_only', overrides: { read_page: 'off' } });
    const blocked = f.handler.handleToolCall('off', tool, {});
    expect(f.session.__getAgentState().requests?.off).toBeUndefined();
    await expect(blocked).resolves.toMatchObject({ decision: 'denied', reasonCode: 'permission_denied' });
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
