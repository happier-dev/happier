import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { AccountSettingsSchema, ActionsSettingsV1Schema, ApprovalRequestSchema, createRoleSourceReaderV1, SessionAgentSpawnPolicyV1StrictSchema, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { createHappierToolInventory } from './listBuiltInHappierTools';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { prepareHappierMcpToolInventory } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { bindSessionToolActions } from '@/mcp/runtime/sessionToolActions';
import { EXECUTION_RUN_STOP_ACTION_ID_V1, REVIEW_APPLY_ACTION_ID_V1, SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createBotTemplateActionExecuteV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateReleaseV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionDirectoryIntentKindV1Schema } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { SessionCreationTargetPreparationRequestV1Schema, SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';

// The Machine transport boundary: the only request these cases send answers that the chosen folder exists.
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc: async ({ method, request }: { method: string; request: unknown }) => {
    if (method !== RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) throw new Error(`Unexpected Machine request: ${method}`);
    const { directory } = SessionCreationTargetPreparationRequestV1Schema.parse(request);
    if (directory.kind !== 'path') throw new Error('Expected a Session folder path');
    return SessionCreationTargetPreparationResultV1Schema.parse({ ok: true, directory: directory.path, directoryKind: 'path',
      directoryCreationRequired: false, checkout: null });
  },
}));

describe('createActionToolExecutorBridge composed host policy', () => {
  it('carries the read-only fixer refusal from Review Apply through the Agent tool call', async () => {
    const sessionId = 'fixing-session';
    const finding = { id: 'finding', title: 'Handle missing input', summary: 'Check the input.', severity: 'high', category: 'correctness' };
    const comment = ReviewCommentV1Schema.parse({
      v: 1, id: 'comment', threadId: 'comment', accountId: 'account', sessionId, runId: 'review',
      workspace: { machineId: 'machine', path: '/repo' }, findingId: finding.id, findingIdentity: 'a'.repeat(64),
      body: finding.summary, bodyVersion: 1, edits: [], flags: {}, dispositions: {}, transitions: [],
      anchor: { kind: 'file', filePath: 'reader.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'agent', agentId: 'codex', sessionId }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 7, createdAt: 1, updatedAt: 1,
    });
    const bridge = createActionToolExecutorBridge({
      surface: 'agent', defaultSessionServerId: 'home', defaultSessionMachineId: 'machine',
      resolveCallerPermissionMode: () => 'default',
      resolveReviewCommentActor: () => ({ kind: 'agent', agentId: 'codex', sessionId }),
      executor: { execute: (id, input, context) => executor.execute(id, input, {
        ...context, serverId: 'home', authority: 'account_automation', actionCaller: { kind: 'host' },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [REVIEW_APPLY_ACTION_ID_V1]: ['agent'] } }),
      }) },
    });
    const sessionTools = bindSessionToolActions({
      bridge: {
        list: async () => ({ tools: [], warnings: [] }),
        call: async () => { throw new Error('Review Apply is a Happier Action'); },
      },
      execute: bridge.executeActionByToolName, sessionId,
    });
    const executor = createActionExecutor({
      ...sessionTools,
      resolveSessionReference: async () => ({ kind: 'unique', address: { serverId: 'home', sessionId } }),
      reviewCommentAction: async () => ({ items: [comment], cursor: null }),
      readReviewFixSessionWorkspaceWrites: async () => ({ ok: true, result: 'deny' }),
      sessionSendMessage: async () => { throw new Error('The read-only Session must not receive the fix'); },
    });
    const args = { sessionId, reviews: [{ runId: 'review', findings: [finding] }] };
    const refusal = { ok: false, errorCode: 'review_fix_requires_workspace_writes',
      error: 'Choose a Session or Role that can change files to implement the findings.' };
    expect(await bridge.executeActionByToolName('action_execute', { actionId: REVIEW_APPLY_ACTION_ID_V1, input: args }, sessionId))
      .toMatchObject(refusal);
    expect(await bridge.executeActionByToolName('action_execute', {
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1, input: { source: 'happier', tool: REVIEW_APPLY_ACTION_ID_V1, args },
    }, sessionId)).toMatchObject(refusal);
  });

  it.each([
    { actionId: 'session.message.send', input: { sessionId: 'other-session', message: 'Continue' } },
    { actionId: 'session.handoff', input: { sessionId: 'source-session', targetMachineId: 'other-machine', workspaceAction: { kind: 'none' } } },
  ] as const)('hydrates current Machine reach policy before $actionId drives existing work', async ({ actionId, input }) => {
    const caller = { kind: 'session' as const, sessionId: 'source-session', starterDepth: 0, turnDepth: 0 };
    const effects: string[] = [];
    // Session metadata, current daemon policy and execution are process boundaries.
    const executor = createActionExecutor({
      sessionStatusGet: async () => ({ session: { machineId: 'other-machine' } }),
      sessionSendMessage: async () => { effects.push('send'); return { status: 'accepted', localId: 'message' }; },
      sessionHandoffStart: async () => { effects.push('handoff'); return { handoffId: 'moved', status: {
        handoffId: 'moved', status: 'completed', phase: 'finalizing', recoveryActions: [],
      }, workspace: { kind: 'none' } }; },
    });
    let policy = SessionAgentSpawnPolicyV1StrictSchema.parse({ machineReach: { kind: 'own_machine' } });
    const bridge = createActionToolExecutorBridge({ surface: 'agent',
      executor: { execute: (id, operands, context) => executor.execute(id, operands, {
        ...context, actionCaller: caller, machineDriveReach: policy.machineReach,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
        agentStartContext: { caller, baseline: { machineId: 'source-machine', directory: '/repo' },
          ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' },
      }) },
      resolveCallerPermissionMode: () => 'read-only',
      resolveActiveTurnPermissionWitness: () => ({ turnId: 'turn', causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }),
      getSessionAgentSpawnPolicyV1: () => policy,
    });
    const execute = () => bridge.executeActionByToolName('action_execute', { actionId, input }, caller.sessionId);
    expect(await execute()).toMatchObject({ ok: false, errorCode: 'machine_reach_denied',
      details: { code: 'machine_reach_denied', machineId: 'other-machine' } });
    expect(effects).toEqual([]);
    policy = SessionAgentSpawnPolicyV1StrictSchema.parse({ machineReach: { kind: 'machines', machineIds: ['other-machine'] } });
    expect(await execute()).toMatchObject({ ok: true });
    expect(effects).toHaveLength(1);
  });

  it.each([
    { surface: 'agent', accountId: 'owner', expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
    { surface: 'mcp', accountId: 'owner', expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
    { surface: 'agent', accountId: 'recipient', expectedRevision: undefined },
    { surface: 'mcp', accountId: 'recipient', expectedRevision: undefined },
  ] as const)('offers Copy approval through $surface for $accountId with the authenticated Session Machine and Agent', async ({ surface, accountId, expectedRevision }) => {
    const sessionId = 'parent-session';
    const artifactId = '84a6bc9c-0418-44f6-a593-8a751bde13e0';
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const release: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: '', releasedAtMs: 1,
      content: { v: 1, identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
        memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
    const envelope = { v: 1 as const, state: 'released' as const, release };
    const forbiddenEffect = async (): Promise<never> => { throw new Error('Copy effects require person approval'); };
    // Only Artifact/Session persistence and native launch are system boundaries.
    // Tool dispatch, inherited-choice normalization and reviewed-child admission remain real.
    const template = createBotTemplateActionExecuteV1({ artifacts: {
      read: async id => id === artifactId ? { artifactId, ownerAccountId: 'owner', access: accountId === 'owner' ? 'owner' : 'view', shared: accountId !== 'owner',
        header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope), revision: { headerVersion: 1, bodyVersion: 1 } } : null,
      create: forbiddenEffect, update: forbiddenEffect,
    }, readDraftSource: async () => ({ draftRef: null, metadata: {} }), writeSourceDraftRef: forbiddenEffect, grant: forbiddenEffect,
      randomId: () => 'new-content', recipient: { readSession: forbiddenEffect, writeInstance: forbiddenEffect } });
    const approvals: unknown[] = [];
    let startContextAvailable = true;
    const executor = createActionExecutor({ botTemplateAction: template,
      prepareBotTemplateInstantiation: request => template.prepareInstantiation(request),
      approvalsCreate: async ({ request }) => { approvals.push(ApprovalRequestSchema.parse(request)); return { artifactId: 'copy-review' }; },
      sessionSpawnNew: forbiddenEffect,
    });
    const bridge = createActionToolExecutorBridge({ surface, executor: { execute: (id, input, context) => executor.execute(id, input, {
      ...context, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      agentStartContext: startContextAvailable ? { caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'current-machine', directory: '/repo', configuration: { agentTarget } },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' } : undefined,
    }) }, resolveCallerPermissionMode: () => 'default',
      resolveActiveTurnPermissionWitness: () => ({ turnId: 'copy-turn', causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
    });
    const input = { source: { kind: 'artifact', serverId: 'home', artifactId }, expectedVersion: '1.0.0',
      ...(expectedRevision ? { expectedRevision } : {}),
      creation: { creationKey: 'copy-current-machine', directory: { kind: 'managed' } } };
    const result = await bridge.executeActionByToolName('action_execute', { actionId: 'template.instantiate', input }, sessionId,
      { actionRequestId: 'copy-request' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'copy-review' } });
    expect(approvals).toEqual([expect.objectContaining({ actionId: 'template.instantiate', actionArgs: expect.objectContaining({
      expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      creation: expect.objectContaining({ executionTarget: { serverId: 'home', machineId: 'current-machine' }, agentTarget }),
    }), preview: expect.objectContaining({ hostReviewedContent: expect.objectContaining({
      source: input.source, release, revision: { headerVersion: 1, bodyVersion: 1 },
    }), hostReviewedChildren: { children: expect.arrayContaining([
      { action: 'session.spawn_new', role: 'create_bot', input: expect.objectContaining({
        executionTarget: { serverId: 'home', machineId: 'current-machine' }, agentTarget,
        identity: { bot: { kind: 'bot' }, createdAsBot: true },
      }) },
    ]) } }) })]);
    approvals.length = 0;
    const explicit = { executionTarget: { serverId: 'home', machineId: 'chosen-machine' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const chosen = await bridge.executeActionByToolName('action_execute', { actionId: 'template.instantiate',
      input: { ...input, creation: { ...input.creation, ...explicit } } }, sessionId, { actionRequestId: 'chosen-copy' });
    expect(chosen, JSON.stringify(chosen)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(approvals).toEqual([expect.objectContaining({ actionArgs: expect.objectContaining({
      creation: expect.objectContaining(explicit),
    }) })]);
    approvals.length = 0;
    for (const stale of [{ expectedVersion: '2.0.0' }, { expectedRevision: { headerVersion: 2, bodyVersion: 1 } }]) {
      const refused = await bridge.executeActionByToolName('action_execute', { actionId: 'template.instantiate',
        input: { ...input, ...stale } }, sessionId);
      expect(refused).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    }
    expect(approvals).toEqual([]);
    for (const malformed of [{ agentTarget: null }, { executionTarget: {} }, { sessionId: 'another-session' }]) {
      const refused = await bridge.executeActionByToolName('action_execute', { actionId: 'template.instantiate',
        input: { ...input, creation: { ...input.creation, ...malformed } } }, sessionId);
      expect(refused).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(approvals).toEqual([]);
    startContextAvailable = false;
    const unavailable = await bridge.executeActionByToolName('action_execute', { actionId: 'template.instantiate', input }, sessionId);
    expect(unavailable).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(approvals).toEqual([]);
  });

  it.each(['agent', 'mcp'] as const)('preserves canonical input diagnostics through the %s tool bridge', async surface => {
    const executor = createActionExecutor({} as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({ surface, executor });
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'invalid-directory-bridge',
      executionTarget: { serverId: 'fixture-home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    const result = await bridge.executeActionByToolName('action_execute', { actionId: 'session.spawn_new', input: {
      ...input,
      directory: { kind: 'local', path: '/private/submitted-path' },
    } }, 'parent-session');
    expect(ActionExecuteFailureSchema.parse(result)).toMatchObject({ errorCode: 'invalid_parameters', details: {
      issues: [{ code: 'invalid_union', path: ['directory', 'kind'], acceptedValues: SessionDirectoryIntentKindV1Schema.options }],
    } });
    expect(JSON.stringify(result)).not.toContain('/private/submitted-path');
  });

  it('reads current host permission mode and spawn policy for each Agent invocation', async () => {
    const credentials = { token: 'live-host-account', encryption: null };
    const accountSettings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {
      'session.spawn_new': { approvalRequiredSurfaces: ['agent'] },
    } } });
    const previousSnapshot = getActiveAccountSettingsSnapshot();
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network',
      settings: accountSettings, rawSettings: {}, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
    const app = fastify();
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    app.get('/v1/account/entity-rows/acp', async () => ({ status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, definitions: [] } } }));
    // The caller's stored record says whether a paused Bot still may start work.
    app.get('/v2/sessions/:sessionId', async () => ({ session: createSessionRecordFixture({ id: 'live-host' }) }));
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: resolveServerHttpBaseUrl() });
    const approvals: unknown[] = [];
    const spawn = vi.fn(async () => { throw new Error('Unapproved child must not start'); });
    // Only Home HTTP, Machine IPC and approval persistence are substituted.
    // Caller resolution, current policy, start admission and approval production stay real.
    const { executor } = createCliActionExecutorHarness({ token: credentials.token, credentials,
      sessionId: 'live-host', mode: 'plain', ctx: null,
      rawSession: { path: '/repo/current', machineId: 'live-machine', workDepth: 0 },
      getCurrentSessionMetadata: () => ({ path: '/repo/current', machineId: 'live-machine', permissionMode: 'read-only' }),
      getCurrentSessionBackendTarget: () => ({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
      // A running Session knows the model it applied; a child on the same Agent inherits it.
      getCurrentAppliedChildSelection: () => ({ status: 'applied', modelId: 'live-model', connectedServices: null,
        backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
      readRoleSources: createRoleSourceReaderV1({}),
      sessionSpawnDirectTargetTransport: { machineId: 'live-machine',
        prepare: async () => ({ ok: true, directory: '/repo/child', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    }, { approvalsCreate: async ({ request }) => {
      approvals.push(ApprovalRequestSchema.parse(request));
      return { artifactId: 'child-approval' };
    } });
    let permissionMode = 'default';
    let spawnPolicy = SessionAgentSpawnPolicyV1StrictSchema.parse({ allowCustomDirectory: false });
    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor,
      resolveCallerPermissionMode: () => permissionMode,
      getSessionAgentSpawnPolicyV1: () => spawnPolicy,
    });
    const input = { executionTarget: { serverId: 'fixture-home', machineId: 'live-machine' },
      directory: { kind: 'path', path: '/repo/child' }, permissionMode: 'yolo',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    };
    const execute = () => bridge.executeActionByToolName('action_execute', { actionId: 'session.spawn_new', input }, 'live-host',
      { actionRequestId: 'live-child-request' });
    try {
      await expect(execute()).resolves.toMatchObject({ ok: false, errorCode: 'policy_denied_field', details: { field: 'directory' } });
      spawnPolicy = SessionAgentSpawnPolicyV1StrictSchema.parse({ allowCustomDirectory: true });
      await expect(execute()).resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
      expect(approvals).toEqual([]);
      permissionMode = 'yolo';
      const accepted = await execute();
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true,
        result: { kind: 'approval_request_created', artifactId: 'child-approval' } });
      expect(approvals).toEqual([expect.objectContaining({ actionId: 'session.spawn_new', actionArgs: expect.objectContaining(input) })]);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      restoreHttp();
      await app.close();
      if (previousSnapshot) setActiveAccountSettingsSnapshot(previousSnapshot);
      else resetActiveAccountSettingsSnapshotForTests();
    }
  });
});

it.each(['Agent bridge', 'fast MCP handler'] as const)('reports a saved Session allow after stopping a Run through the %s', async surface => {
  const actionId = EXECUTION_RUN_STOP_ACTION_ID_V1;
  const sessionId = 'session-with-run';
  const args = { actionId, input: { sessionId, runId: 'stopped-run' } };
  const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
    [actionId]: { approvalRequiredSurfaces: ['agent'] },
  } });
  const executor = createActionExecutor({
    readActionsSettings: () => settings,
    readSessionApprovalConsents: async () => ({
      sessionId, rows: [{ actionId, audience: 'agent', mode: 'allowed' }],
    }),
    executionRunStop: async () => ({ ok: true, status: 'cancelled' }),
  });
  const bridge = createActionToolExecutorBridge({
    surface: 'agent',
    getActionsSettings: () => settings,
    executor: { execute: async (id, input, context) => {
      const result = await executor.execute(id, input, {
        ...context, runtimeAccountId: 'owner', serverId: 'home', authority: 'account_automation',
        actionCaller: { kind: 'session', sessionId },
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, allowedInSession: true });
      return result;
    } },
  });
  if (surface === 'Agent bridge') {
    await expect(bridge.executeActionByToolName('action_execute', args, sessionId))
      .resolves.toMatchObject({ ok: true, result: { status: 'cancelled' }, allowedInSession: true });
    return;
  }
  const { mcp } = createHappierMcpServer(createMutableApiSessionClientFixture({ sessionId }), {
    happierToolsEnabled: true,
    toolCallOnly: true,
    toolInventory: prepareHappierMcpToolInventory({ sessionId, inventory: createHappierToolInventory({ surface: 'agent' }) }),
    toolExecutor: {
      executeTool: ({ toolName, args, approvalOrigin, actionRequestId, signal }) =>
        bridge.executeActionByToolName(toolName, args, sessionId, { approvalOrigin, actionRequestId, signal }),
      callWatch: async () => { throw new Error('Unexpected watch call'); },
    },
  });
  const client = new Client({ name: 'run-stop-client', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const rendered = await client.callTool({ name: 'action_execute', arguments: args });
    expect(rendered.isError).toBe(false);
    if (!Array.isArray(rendered.content)) throw new Error('Expected MCP text payload');
    expect(rendered.content.flatMap(block => block.type === 'text' ? [JSON.parse(block.text)] : []))
      .toEqual([{ ok: true, status: 'cancelled' }, { allowedInSession: true }]);
  } finally {
    await client.close();
    await mcp.close();
  }
});
