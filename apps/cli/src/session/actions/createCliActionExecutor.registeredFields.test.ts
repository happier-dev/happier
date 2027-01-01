import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadHeadersBatchInputV1Schema, ArtifactReadHeadersBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { SESSION_STATUS_CLEAR_ACTION_ID_V1, SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1, SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { ActionsSettingsV1Schema, FeaturesResponseSchema, SessionEffectiveAccessV1Schema, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { createPlainSessionOwnerMetadataEnvelopeV1, SessionMetadataOwnerPatchV1Schema, SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { SessionConfigOptionRequestSchema } from '@happier-dev/protocol/sessions/control/sessionConfigOptionV1';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliControlActionDeps } from '@/session/services/cliControlActionDeps';

const boundary = vi.hoisted(() => ({
  session: null as RawSessionRecord | null,
  patches: [] as unknown[],
  refuse: false,
  reads: 0,
  rpcCalls: 0,
  race: null as 'unrelated' | 'same-field' | null,
  raceField: 'memory' as 'memory' | 'context' | 'instructions' | 'voice' | 'bot',
  accountMode: 'plain' as 'plain' | 'e2ee',
  concurrentTitle: false,
  bots: true,
}));

const botSecret = new Uint8Array(32).fill(17);
const botMaterial = { type: 'legacy' as const, secret: botSecret };
function sealBotOwner(ownerMetadata: Parameters<typeof createPlainSessionOwnerMetadataEnvelopeV1>[0]) {
  return boundary.accountMode === 'plain' ? createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata)
    : sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: botMaterial, ownerMetadata,
      randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) });
}
function readBotOwner() {
  const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: boundary.accountMode, envelope: boundary.session?.ownerMetadata,
    ...(boundary.accountMode === 'e2ee' ? { material: botMaterial } : {}) });
  if (!opened.ok) throw new Error('Expected readable owner fixture');
  return opened.ownerMetadata;
}

// Only HTTP adapters are replaced: target lookup, Account-mode parsing, the
// registered field engine, envelope projection and metadata CAS remain real.
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById: async () => { boundary.reads += 1; return boundary.session; },
  fetchSessionByIdCompat: async () => { boundary.reads += 1; return boundary.session; },
  lookupSessionsByTags: async () => ({ state: 'available' as const, sessions: [] }),
  fetchSessionListPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
  fetchSessionListQueryPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
  patchSessionMetadataEnvelopeTuple: async (request: Readonly<{ patch: unknown }>) => {
    if (boundary.refuse) throw Object.assign(new Error('forbidden'), { status: 403 });
    boundary.patches.push(request.patch);
    if (boundary.session?.metadataLayoutVersion === 1) {
      const patch = SessionMetadataOwnerPatchV1Schema.parse(request.patch);
      const current = boundary.session;
      if (boundary.concurrentTitle) {
        boundary.concurrentTitle = false;
        boundary.session = { ...current, metadataVersion: current.metadataVersion + 1,
          metadata: JSON.stringify({ v: 1, summary: { text: 'Manual rename', updatedAt: 2 } }) };
        return { success: false, error: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: boundary.session.metadataVersion }, agentState: { version: current.agentStateVersion } };
      }
      if (boundary.race) {
        const currentOwner = readBotOwner();
        const work = currentOwner.work;
        const { bot: _bot, ...workWithoutBot } = work ?? {};
        const racedWork = boundary.race === 'same-field' && boundary.raceField === 'bot' ? workWithoutBot : work;
        boundary.session = { ...current, metadataVersion: current.metadataVersion + 1,
          ownerMetadata: sealBotOwner({ ...currentOwner, work: {
            ...racedWork, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Concurrent notes' },
            ...(boundary.race === 'same-field' ? boundary.raceField === 'memory' ? { memoryEnabled: true }
              : boundary.raceField === 'voice' ? { voicePreference: { providerContributionId: 'example.voice/speech', settingFieldPath: 'voice', value: 'competing' } }
              : boundary.raceField === 'bot' ? {}
              : { promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: 'competing' }, enabled: true, placement: 'system_append' }] } : {}),
          } }) };
        boundary.race = null;
        return { success: false, error: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: boundary.session.metadataVersion }, agentState: { version: current.agentStateVersion } };
      }
      expect(patch.sharedMetadata.expectedVersion).toBe(current.metadataVersion);
      expect(patch.expectedOwnerMetadata).toEqual(current.ownerMetadata);
      boundary.session = { ...current, metadataVersion: current.metadataVersion + 1, metadata: patch.sharedMetadata.ciphertext,
        ownerMetadata: patch.ownerMetadata, agentState: patch.agentState.ciphertext, agentStateVersion: current.agentStateVersion! + 1,
        ...(patch.botPausedAt !== undefined ? { botPausedAt: patch.botPausedAt } : {}) };
      return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: boundary.session.metadataVersion },
        agentState: { version: boundary.session.agentStateVersion } };
    }
    return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 8 } };
  },
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
  fetchAccountEncryptionCurrentness: async () => { boundary.reads += 1;
    if (boundary.accountMode === 'e2ee') {
      const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: botMaterial });
      return { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } };
    }
    return ({
    mode: 'plain', version: 1, signingKeyFingerprint: null,
    contentKeyFingerprint: null, updatedAt: 1,
    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
  }); },
}));
vi.mock('@/session/transport/rpc/sessionRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(),
  callSessionRpc: async () => { boundary.rpcCalls += 1; throw new Error('Account metadata Actions must not invoke execution-host RPC'); },
}));

const sessionId = 'c123456789012345678901234';

function actionDeps(actionsSettingsProvider: Parameters<typeof createCliActionDeps>[0]['actionsSettingsProvider']
  = createActionSettingsProvider({ accountSettings: accountSettingsParse({}) })) {
  return createCliActionDeps({
    token: 'token', credentials: { token: 'token', encryption: boundary.accountMode === 'e2ee' ? botMaterial : null,
      requesterSessionCredentialScope: { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test' } },
    sessionId, ...(boundary.accountMode === 'e2ee'
      ? { mode: 'e2ee', ctx: { encryptionKey: botSecret, encryptionVariant: 'legacy' } } : { mode: 'plain', ctx: null }), serverId: 'home',
    serverHttpBaseUrl: 'https://home.example.test',
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({ features: { bots: { enabled: boundary.bots } }, capabilities: {} }) }),
    actionsSettingsProvider,
  });
}

function executor() {
  return createActionExecutor({ ...actionDeps(), clientActionExecute: async ({ actionId }) => clientActionUnavailable(actionId) });
}

async function executeThroughMcp(
  owner: ReturnType<typeof executor>, actionId: ActionId, toolName: string, input: Record<string, unknown>,
) {
  const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
    [actionId]: { toolExposureModes: { mcp: 'direct' } },
  } });
  const catalog = createHappierToolInventory({ surface: 'mcp', actionsSettings: settings });
  const inventory = prepareHappierMcpToolInventory({ sessionId, inventory: {
    ...catalog, tools: catalog.tools.filter(tool => tool.name === toolName),
  } });
  const bridge = createActionToolExecutorBridge({ surface: 'mcp', actionsSettings: settings,
    executor: { execute: (actionId, input, context) => owner.execute(actionId, input, { ...context, serverId: 'home' }) } });
  const server = new McpServer({ name: 'session-action-test', version: '1' });
  registerHappierMcpBuiltInTools(server, { sessionId, surface: 'mcp', actionsSettings: settings, toolInventory: inventory,
    deps: { ...bridge, changeTitle: async () => ({ success: true }),
      resolveActionOptions: args => bridge.resolveActionOptions(args, sessionId) } });
  const client = new Client({ name: 'session-action-caller', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain(toolName);
    const { content, isError } = await client.callTool({ name: toolName, arguments: { sessionId, ...input } });
    if (!Array.isArray(content) || content[0]?.type !== 'text') throw new Error('Expected the Session Action result');
    const result: unknown = JSON.parse(content[0].text);
    return { isError, result };
  } finally {
    await client.close();
    await server.close();
  }
}

describe('headless registered Session field Actions', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    boundary.patches.length = 0;
    boundary.refuse = false;
    boundary.reads = 0;
    boundary.rpcCalls = 0;
    boundary.race = null;
    boundary.accountMode = 'plain';
    boundary.concurrentTitle = false;
    boundary.bots = true;
    boundary.session = V2SessionRecordSchema.parse({
      id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
      encryptionMode: 'plain', metadataLayoutVersion: 0, metadataVersion: 4,
      metadata: JSON.stringify({ path: '/repo', host: 'host', summary: { text: 'Keep', updatedAt: 1 },
        work: { viewPreferences: { toolCalls: 'shown' } } }),
      agentState: null, agentStateVersion: 7, dataEncryptionKey: null,
      effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }),
    });
  });

  it.each(['memory', 'context', 'instructions', 'voice'] as const)(
    'reapplies the headless %s Action after an unrelated writer, without overwriting a competing field edit', async field => {
      if (!boundary.session) throw new Error('Missing Home fixture');
      const initialOwner = createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, work: { memoryEnabled: false,
        promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: 'original' }, enabled: true, placement: 'system_append' }],
        voicePreference: { providerContributionId: 'example.voice/speech', settingFieldPath: 'voice', value: 'original' },
      } });
      boundary.session = { ...boundary.session, active: true, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: initialOwner };
      boundary.raceField = field;
      const owner = executor();
      const target = { sessionId, serverId: 'home', expectedMetadataRevision: 4 };
      for (const surface of ['cli', 'agent', 'mcp'] as const) {
        boundary.session = { ...boundary.session, metadataVersion: 4, ownerMetadata: initialOwner };
        const context = { surface, authority: 'present_user', serverId: 'home', defaultSessionId: sessionId } as const;
        const execute = (expectedMetadataRevision = target.expectedMetadataRevision) => field === 'memory'
          ? owner.execute('session.memory.set', { ...target, expectedMetadataRevision, enabled: true }, context)
          : field === 'context' ? owner.execute('session.context.update', { ...target, expectedMetadataRevision, intent: { kind: 'detach', entryId: 'session.instructions' } }, context)
          : field === 'instructions' ? owner.execute('session.instructions.set', { ...target, expectedMetadataRevision, ref: null }, context)
          : owner.execute('session.voice.preference.set', { ...target, expectedMetadataRevision, preference: null }, context);
        boundary.race = 'unrelated';
        const commitsBeforeStale = boundary.patches.length;
        expect(await execute(3)).toMatchObject({ ok: false, errorCode: 'conflict' });
        expect(boundary.patches).toHaveLength(commitsBeforeStale);
        const applied = await execute();
        expect(applied, JSON.stringify({ surface, applied })).toMatchObject({ ok: true, result: { version: 6 } });
        expect(boundary.session.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { sessionRolesV1: { notes: 'Concurrent notes' },
          ...(field === 'memory' ? { memoryEnabled: true } : field === 'context' || field === 'instructions' ? { promptStack: [] } : {}),
        } } });
        if (field === 'voice' && boundary.session.ownerMetadata?.t === 'plain') expect(boundary.session.ownerMetadata.v.work).not.toHaveProperty('voicePreference');
        boundary.session = { ...boundary.session, metadataVersion: 4, ownerMetadata: initialOwner };
        boundary.race = 'same-field';
        const commitsBeforeConflict = boundary.patches.length;
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'conflict' });
        expect(boundary.patches).toHaveLength(commitsBeforeConflict + 1);
        expect(boundary.session.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { sessionRolesV1: { notes: 'Concurrent notes' } } } });
      }
    },
  );

  it('preserves a manual rename that wins an initial-mode agent title version conflict', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, active: true, metadataLayoutVersion: 1,
      metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }) };
    const context = { serverId: 'home', defaultSessionId: sessionId } as const;
    const actionCaller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 });
    const settings = accountSettingsParse({ codingPromptBehaviorV1: { sessionTitleUpdates: 'initial' } });
    const writeField = actionDeps(createActionSettingsProvider({ accountSettings: settings })).sessionStateFieldSet;
    if (!writeField) throw new Error('Missing registered field writer');
    const nameAsAgent = () => writeField({
      actionId: 'session.title.set', fieldId: 'display.title', sessionId, serverId: 'home', value: 'Agent title',
      context: { ...context, surface: 'agent', authority: 'account_automation', actionCaller },
    });

    boundary.concurrentTitle = true;
    const refused = await nameAsAgent();
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'session_title_updates_disabled' });
    expect(boundary.patches).toHaveLength(1);
    expect(JSON.parse(boundary.session.metadata)).toMatchObject({ summary: { text: 'Manual rename' } });

    expect(await executor().execute('session.title.set', { sessionId, title: 'New manual title' },
      { ...context, surface: 'cli', authority: 'present_user' })).toMatchObject({ ok: true });
    expect(JSON.parse(boundary.session.metadata)).toMatchObject({ summary: { text: 'New manual title' } });
  });

  it('persists an addressed Session progress count from MCP and clears it from the CLI', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = {
      ...boundary.session, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
    };
    const owner = executor();
    const context = { authority: 'present_user', serverId: 'home', defaultSessionId: sessionId } as const;
    const progress = { label: 'Checks', done: 24, total: 24 };

    expect(await owner.execute(SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1, { progress }, { ...context, surface: 'mcp' }))
      .toMatchObject({ ok: true });
    expect(readBotOwner().work?.statusProgress).toEqual(progress);

    expect(await owner.execute(SESSION_STATUS_CLEAR_ACTION_ID_V1, { sessionId }, { ...context, surface: 'cli' }))
      .toMatchObject({ ok: true });
    expect(readBotOwner().work?.statusProgress).toBeUndefined();
    expect(boundary.rpcCalls).toBe(0);
  });

  it('refuses the real Action when its registered-field dependency is missing, without any metadata write', async () => {
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId, mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test' });
    const miswired = createActionExecutor({ ...deps, sessionStateFieldSet: undefined });
    expect(await miswired.execute('session.memory.set', { sessionId, serverId: 'home', expectedMetadataRevision: 4, enabled: true },
      { surface: 'cli', authority: 'present_user', serverId: 'home' })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(boundary.patches).toEqual([]);
  });

  it('lets the Bot owner and their Agent read and change one work choice', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    const bot = { kind: 'bot' } as const;
    const birth = { value: { afterMinutes: 2 }, source: 'team', fixed: true } as const;
    boundary.session = { ...boundary.session, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1, bot }),
      ownerMetadata: sealBotOwner({ v: 1, work: { bot, sessionStartSettingsV1: { coordinationHelperQuietReport: birth },
        settings: { coordinationHelperQuietReport: { afterMinutes: 7 }, coordinationSaveAsTasks: 'always' } } }) };
    const executor = createActionExecutor(actionDeps());
    const owner = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const actionCaller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 });
    const agent = { ...owner, surface: 'agent', authority: 'account_automation', actionCaller,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'settings.set': ['agent'], 'settings.reset': ['agent'],
      } }),
    } as const;
    const input = { anchor: 'coordination.helperQuietReport', target: { kind: 'bot', serverId: 'home', sessionId } };
    expect(await executor.execute('settings.get', input, agent)).toMatchObject({ ok: true, result: {
      value: { afterMinutes: 7 }, started: birth, effective: { status: 'available', value: birth.value, source: 'team' },
    } });
    const changed = await executor.execute('settings.set', { ...input, value: { afterMinutes: 5 } }, agent);
    expect(changed, JSON.stringify(changed))
      .toMatchObject({ ok: true, result: { value: { afterMinutes: 5 }, started: birth, effective: { value: birth.value } } });
    expect(await executor.execute('settings.reset', input, { ...owner, presentUserConfirmation: { actionId: 'settings.reset' } }))
      .toMatchObject({ ok: true, result: { unset: true, started: birth, effective: { value: birth.value } } });
    expect(readBotOwner().work?.settings).toEqual({ coordinationSaveAsTasks: 'always' });

    const conflict = await executor.execute('settings.set', { ...input, value: { afterMinutes: 9 }, expectedRevision: 4 }, agent);
    expect(conflict).toMatchObject({ ok: false, errorCode: 'conflict' });
    const patches = boundary.patches.length;
    boundary.session = { ...boundary.session, ownerMetadata: undefined,
      effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'other-person-share' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) }) };
    for (const [actionId, operation] of [
      ['settings.get', input], ['settings.set', { ...input, value: { afterMinutes: 9 } }], ['settings.reset', input],
    ] as const) {
      const result = await executor.execute(actionId, operation,
        { ...owner, presentUserConfirmation: { actionId } });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'forbidden', effectAttempted: false });
    }
    expect(boundary.patches).toHaveLength(patches);
  });

  it.each(['plain', 'e2ee'] as const)('pauses and resumes an existing Bot through the %s owner tuple without waking it', async mode => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.accountMode = mode;
    const marker = { kind: 'bot' } as const;
    const initialOwner = sealBotOwner({ v: 1, work: { bot: marker, memoryEnabled: true } });
    boundary.session = { ...boundary.session, metadataLayoutVersion: 1, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encrypt(botSecret, 'legacy', { v: 1 })) : JSON.stringify({ v: 1 }),
      ownerMetadata: initialOwner };
    const owner = executor();
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const pausedAt = 1_800_000_000_000;
    for (const desired of [pausedAt, null]) {
      const response = await owner.execute('session.bot.set', { sessionId, bot: marker, expectedBot: marker, pausedAt: desired }, context);
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { pausedAt: desired } });
      expect(boundary.session).toMatchObject({ botPausedAt: desired, ownerMetadata: initialOwner });
      expect(readBotOwner().work).toMatchObject({ bot: marker, memoryEnabled: true });
    }
    expect(boundary.rpcCalls).toBe(0);
  });

  it.each(['plain', 'e2ee'] as const)('guards Bot inverses through %s headless Actions on the first read and every metadata retry', async mode => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.accountMode = mode;
    const initialOwner = sealBotOwner({ v: 1, work: {
      bot: { kind: 'bot' }, memoryEnabled: true, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' },
    } });
    boundary.session = { ...boundary.session, metadataLayoutVersion: 1, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encrypt(botSecret, 'legacy', { v: 1 })) : JSON.stringify({ v: 1 }), ownerMetadata: initialOwner };
    const owner = executor();
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const inverse = { sessionId, bot: null, expectedBot: { kind: 'bot' } };

    expect(await owner.execute('session.bot.set', { ...inverse, expectedBot: { kind: 'agent' } }, context))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(boundary.patches).toHaveLength(0);

    // A competing demotion before the initial read is refused without a PATCH.
    boundary.session = { ...boundary.session, ownerMetadata: sealBotOwner({ v: 1, work: { memoryEnabled: true } }) };
    expect(await owner.execute('session.bot.set', inverse, context)).toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(boundary.patches).toHaveLength(0);

    boundary.session = { ...boundary.session, metadataVersion: 4, ownerMetadata: initialOwner };
    boundary.raceField = 'bot';
    boundary.race = 'unrelated';
    expect(await owner.execute('session.bot.set', inverse, context)).toMatchObject({ ok: true, result: { version: 6 } });
    expect(readBotOwner()).toMatchObject({ work: { memoryEnabled: true,
      sessionRolesV1: { notes: 'Concurrent notes' } } });
    expect(readBotOwner()).not.toHaveProperty('work.bot');

    // The first candidate can match while the refreshed CAS candidate does not.
    boundary.session = { ...boundary.session, metadataVersion: 4, ownerMetadata: initialOwner };
    boundary.race = 'same-field';
    const patchesBeforeRace = boundary.patches.length;
    expect(await owner.execute('session.bot.set', inverse, context)).toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(boundary.patches).toHaveLength(patchesBeforeRace + 1);
    expect(readBotOwner()).not.toHaveProperty('work.bot');

    // Explicit null is a condition; omission retains ordinary promotion/demotion.
    expect(await owner.execute('session.bot.set', { sessionId, bot: { kind: 'bot' }, expectedBot: null }, context))
      .toMatchObject({ ok: true });
    const patchesBeforeNull = boundary.patches.length;
    expect(await owner.execute('session.bot.set', { sessionId, bot: null, expectedBot: null }, context))
      .toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(boundary.patches).toHaveLength(patchesBeforeNull);
    expect(await owner.execute('session.bot.set', { sessionId, bot: null }, context)).toMatchObject({ ok: true });
  });

  it.each((['plain', 'e2ee'] as const).flatMap(mode =>
    (['cli', 'agent', 'mcp'] as const).map(surface => ({ mode, surface }))))(
    'retains a custom face through $mode $surface metadata CAS and resets only the face', async ({ mode, surface }) => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.accountMode = mode;
    const shared = { v: 1, bot: { kind: 'bot' }, botFace: { seed: 'previous' } };
    const readShared = (ciphertext: string) => SessionSharedMetadataV1Schema.parse(mode === 'e2ee'
      ? decrypt(botSecret, 'legacy', decodeBase64(ciphertext)) : JSON.parse(ciphertext));
    const memoryEnabled = mode === 'e2ee';
    boundary.session = { ...boundary.session, metadataLayoutVersion: 1, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encrypt(botSecret, 'legacy', shared)) : JSON.stringify(shared),
      ownerMetadata: sealBotOwner({ v: 1, work: { bot: { kind: 'bot' }, memoryEnabled,
        sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' } } }) };
    const owner = executor();
    const context = { surface, authority: 'present_user', serverId: 'home', defaultSessionId: sessionId } as const;
    const face = { style: 'planet', body: 'tall', palette: 'ink', seed: 'chosen-reroll', shape: {
      v: 1, fill: ['M 8 82 L 8 18 L 28 30 Q 45 15 62 30 L 82 18 L 82 82 Z'],
      stroke: [['M 20 75 Q 45 88 70 75', 2]], cut: ['M 13 24 L 22 30 L 13 35 Z'],
      mouth: [45, 55, 0.8], origin: 'custom',
    } } as const;
    boundary.race = 'unrelated';
    const rerolled = surface === 'mcp'
      ? await executeThroughMcp(owner, 'session.bot.face.set', 'session_bot_face_set', { face })
        .then(({ isError, result }) => ({ ok: !isError, result }))
      : await owner.execute('session.bot.face.set', { sessionId, face }, context);
    expect(rerolled, JSON.stringify(rerolled))
      .toMatchObject({ ok: true, result: { version: 6, face } });
    expect(boundary.patches).toHaveLength(2);
    for (const request of boundary.patches) {
      const patch = SessionMetadataOwnerPatchV1Schema.parse(request);
      expect(readShared(patch.sharedMetadata.ciphertext)).toMatchObject({ bot: { kind: 'bot' }, botFace: face });
    }
    expect(readShared(boundary.session.metadata!)).toMatchObject({ bot: { kind: 'bot' }, botFace: face });
    expect(readBotOwner()).toMatchObject({ work: { bot: { kind: 'bot' }, memoryEnabled, sessionRolesV1: { notes: 'Concurrent notes' } } });

    expect(await owner.execute('session.bot.face.set', { sessionId, face: null }, context))
      .toMatchObject({ ok: true, result: { version: 7, face: null } });
    const reset = readShared(boundary.session.metadata!);
    expect(reset).not.toHaveProperty('botFace');
    expect(reset.bot).toEqual({ kind: 'bot' });
    expect(readBotOwner()).toMatchObject({ work: { bot: { kind: 'bot' }, memoryEnabled, sessionRolesV1: { notes: 'Concurrent notes' } } });
    expect(boundary.rpcCalls).toBe(0);
  });

  it.each([
    { flavor: 'pi', offered: null, request: 'plan', accepted: false },
    { flavor: 'claude', offered: null, request: 'plan', accepted: true },
    { flavor: 'codex', offered: ['default', 'plan'], request: 'plan', accepted: true },
    { flavor: 'opencode', offered: ['build', 'plan'], request: 'plan', accepted: true },
    { flavor: 'opencode', offered: ['build'], request: 'plan', accepted: false },
    { flavor: 'opencode', offered: [], request: 'plan', accepted: false },
    { flavor: 'opencode', offered: null, request: 'plan', accepted: true },
  ])('sets $flavor mode $request according to its offered modes ($offered)', async ({ flavor, offered, request, accepted }) => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, metadata: JSON.stringify({
      path: '/repo', host: 'host', flavor,
      ...(offered === null ? {} : { sessionModesV2: {
        v: 2, agentId: flavor, updatedAt: 1, currentModeId: offered[0] ?? null,
        availableModes: offered.map(id => ({ id, name: id })),
      } }),
    }) };
    const result = await executor().execute('session.mode.set', { sessionId, modeId: request },
      { surface: 'cli', authority: 'present_user', defaultSessionId: sessionId });
    if (accepted) {
      expect(result).toMatchObject({ ok: true, result: { modeId: request } });
      expect(boundary.patches.length).toBeGreaterThan(0);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining('does not offer') });
      expect(boundary.patches).toEqual([]);
    }
  });

  it('reports the unavailable Pi mode to an MCP caller without writing metadata', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, metadata: JSON.stringify({ path: '/repo', host: 'host', flavor: 'pi' }) };
    const refusal = await executeThroughMcp(executor(), 'session.mode.set', 'session_mode_set', { modeId: 'plan' });
    expect(refusal).toMatchObject({
      isError: true, result: { errorCode: 'invalid_parameters', error: expect.stringContaining('does not offer') },
    });
    expect(boundary.patches).toEqual([]);
  });

  it('requires a client for staged next-prompt mode without changing immediate metadata ownership', async () => {
    const owner = executor();
    const input = { sessionId, permissionMode: 'read-only' };
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home' };
    expect(await owner.execute('session.permission_mode.set', { ...input, applyTiming: 'next_prompt' }, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    expect(boundary.patches).toEqual([]);
    const readsAfterNextPrompt = boundary.reads;
    expect(await owner.execute('session.permission_mode.set', { ...input, applyTiming: 'immediate' }, context))
      .toMatchObject({ ok: true, result: { ok: true, permissionMode: 'read-only' } });
    expect(boundary.reads).toBeGreaterThan(readsAfterNextPrompt);
    expect(boundary.patches.length).toBeGreaterThan(0);
  });

  it('makes no new Bot while the Home has Bots off, but still pauses and ends an existing one', async () => {
    const owner = executor();
    const context = { surface: 'cli' as const, serverId: 'home' };
    const bot = { kind: 'bot' as const };
    boundary.bots = false;
    for (const [actionId, input] of [['session.bot.set', { bot }], ['session.bot.set', { bot, pausedAt: 5 }],
      ['session.bot.face.set', { face: { seed: 'new' } }]] as const) {
      expect(await owner.execute(actionId, { sessionId, ...input }, context)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    }
    expect(boundary.patches).toEqual([]);
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: sealBotOwner({ v: 1, work: { bot } }) };
    expect(await owner.execute('session.bot.set', { sessionId, bot, expectedBot: bot, pausedAt: 5 }, context)).toMatchObject({ ok: true });
    expect(await owner.execute('session.bot.set', { sessionId, bot: null, expectedBot: bot }, context)).toMatchObject({ ok: true });
    expect(readBotOwner()).not.toHaveProperty('work.bot');
  });

  it('writes owner metadata while the execution host is inactive, without any runtime RPC', async () => {
    const owner = executor();
    expect(await owner.execute('session.bot.set', { sessionId, bot: { kind: 'bot' } }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { ok: true, version: 5 } });
    const promoted = SessionMetadataOwnerPatchV1Schema.parse(boundary.patches.at(-1));
    expect(promoted.ownerMetadata).toMatchObject({ t: 'plain', v: {
      work: { memoryEnabled: false, viewPreferences: { toolCalls: 'shown' } },
    } });
    expect(JSON.parse(promoted.sharedMetadata.ciphertext)).toMatchObject({ bot: { kind: 'bot' } });
    for (const surface of ['ui', 'voice', 'cli'] as const) {
      for (const toolCalls of ['shown', 'grouped', 'hidden', null] as const) {
        if (!boundary.session) throw new Error('Missing Home fixture');
        boundary.session = { ...boundary.session, metadata: JSON.stringify({
          path: '/repo', host: 'host', summary: { text: 'Keep', updatedAt: 1 },
          work: { viewPreferences: { toolCalls: toolCalls === 'shown' ? 'grouped' : 'shown' } },
        }) };
        expect(await owner.execute('session.view.toolCalls.set', { sessionId, toolCalls }, {
          surface, authority: 'present_user', serverId: 'home',
        })).toMatchObject({ ok: true, result: { ok: true, version: 5 } });
        const patch = SessionMetadataOwnerPatchV1Schema.parse(boundary.patches.at(-1));
        if (patch.ownerMetadata.t !== 'plain') throw new Error('Expected plain owner metadata');
        if (toolCalls === null) {
          expect(patch.ownerMetadata.v.work?.viewPreferences).not.toHaveProperty('toolCalls');
        } else {
          expect(patch).toMatchObject({ ownerMetadata: { v: {
            work: { viewPreferences: { toolCalls } },
          } } });
        }
      }
    }
  });

  it('refuses denied or unavailable metadata rather than reporting success', async () => {
    boundary.refuse = true;
    expect(await executor().execute('session.bot.set', { sessionId, bot: null }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'forbidden' });
    boundary.refuse = false;
    boundary.session = null;
    expect(await executor().execute('session.bot.set', { sessionId, bot: null }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'session_not_found' });
    expect(boundary.patches).toEqual([]);
  });

  it('admits current Artifact headers and refuses stale reviewed metadata without a write', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, metadata: JSON.stringify({ path: '/repo', host: 'host', work: {
      memoryEnabled: false, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep notes' },
      promptStack: [{ id: 'neighbor', ref: { kind: 'doc', artifactId: 'neighbor-doc' }, enabled: true, placement: 'composer_insert' }],
    } }) };
    const headers = ['instructions', 'dashboard'].map(id => ({
      id, ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent(id === 'instructions'
        ? { v: 1, kind: 'prompt_doc.v2', title: 'Instructions' }
        : { v: 1, kind: 'prompt_bundle.v2', title: 'Dashboard', bundleSchemaId: 'dashboard.v1' }),
      publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }));
    // The same Account Artifact store used by prompt Actions sees genuine HTTP-shaped data.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      const request = new URL(String(url));
      expect(request.origin).toBe('https://home.example.test');
      expect(request.pathname).toBe('/v1/artifacts/read');
      expect(options?.headers?.Authorization).toBe('Bearer token');
      const { artifactIds } = ArtifactReadHeadersBatchInputV1Schema.parse(body);
      expect(artifactIds).toHaveLength(1);
      return { status: 200, data: ArtifactReadHeadersBatchResponseV1Schema.parse({
        projection: 'headers', items: artifactIds.map(artifactId => {
          const artifact = headers.find(header => header.id === artifactId);
          if (!artifact) throw new Error(`Unexpected selected Artifact: ${artifactId}`);
          return { artifactId, ok: true, artifact };
        }),
      }) };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const request = new URL(url);
      expect(request.origin).toBe('https://home.example.test');
      if (request.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      throw new Error(`Unexpected Artifact HTTP read: ${url}`);
    });
    const owner = createActionExecutor(createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null,
        requesterSessionCredentialScope: { serverId: 'home-profile', serverHttpBaseUrl: 'https://home.example.test' } },
      sessionId, mode: 'plain', ctx: null, serverId: 'home-profile', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://home.example.test',
    }));
    const target = { sessionId, serverId: 'home', expectedMetadataRevision: 4 };
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const deniedIntent = { kind: 'attach', entry: { id: 'dashboard', ref: { kind: 'bundle', artifactId: 'dashboard' } } };
    const denied = await owner.execute('session.context.update', { ...target, intent: deniedIntent }, context);
    expect(denied, JSON.stringify(denied))
      .toMatchObject({ ok: false, errorCode: 'attachment_unavailable' });
    expect(boundary.patches).toEqual([]);
    const ref = { kind: 'doc', artifactId: 'instructions', serverId: 'home' };
    // Another person's turn can't put the owner's document into the prompt it writes.
    const guestTurn: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
      defaultSessionId: sessionId, actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: { requestRef: 'message', requester: { serverId: 'home', accountId: 'guest' },
        persona: { serverId: 'home', sessionId }, origin: null } };
    for (const [actionId, choice] of [
      ['session.context.update', { intent: { kind: 'attach', entry: { id: 'theirs', ref } } }],
      ['session.instructions.set', { ref }],
    ] as const) expect(await owner.execute(actionId, { ...target, ...choice }, guestTurn))
      .toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(boundary.patches).toEqual([]);
    expect(await owner.execute('session.instructions.set', { ...target, ref }, context))
      .toMatchObject({ ok: true, result: { version: 5, work: { memoryEnabled: false, sessionRolesV1: { notes: 'Keep notes' }, promptStack: [
        { id: 'neighbor', placement: 'composer_insert' }, { id: 'session.instructions', ref, required: true, placement: 'system_append' },
      ] } } });
    expect(await owner.execute('session.memory.set', { ...target, enabled: true }, context))
      .toMatchObject({ ok: true, result: { enabled: true, version: 5 } });
    const commitsBeforeStale = boundary.patches.length;
    expect(await owner.execute('session.memory.set', { ...target, expectedMetadataRevision: 3, enabled: true }, context))
      .toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(await owner.execute('session.context.update', { ...target, expectedMetadataRevision: 3,
      intent: { kind: 'inherited_enable', entryId: 'inherited', enabled: false } }, context))
      .toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(boundary.patches).toHaveLength(commitsBeforeStale);
  });

  it('selects a Plan through the Context Action against the reviewed revision, preserving current neighboring metadata', async () => {
    if (!boundary.session) throw new Error('Missing Home fixture');
    boundary.session = { ...boundary.session, metadataVersion: 5, metadata: JSON.stringify({ path: '/repo', host: 'host', work: {
      memoryEnabled: false, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Concurrent notes' }, promptStack: [
        { id: 'a', ref: { kind: 'doc', artifactId: 'doc-a' }, enabled: true, placement: 'system_append', plan: true },
        { id: 'b', ref: { kind: 'doc', artifactId: 'doc-b' }, enabled: false, placement: 'composer_insert', maxChars: 42 },
      ],
    } }) };
    const owner = executor();
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const target = { sessionId, serverId: 'home', expectedMetadataRevision: 5, intent: { kind: 'set_plan', entryId: 'b' } };
    expect(await owner.execute('session.context.update', { ...target, expectedMetadataRevision: 4 }, context))
      .toMatchObject({ ok: false, errorCode: 'conflict' });
    expect(boundary.patches).toEqual([]);
    const selected = await owner.execute('session.context.update', target, context);
    expect(selected, JSON.stringify(selected))
      .toMatchObject({ ok: true, result: { work: { memoryEnabled: false, sessionRolesV1: { notes: 'Concurrent notes' }, promptStack: [
        { id: 'a' }, { id: 'b', plan: true, enabled: false, placement: 'composer_insert', maxChars: 42 },
      ] } } });
    const patch = SessionMetadataOwnerPatchV1Schema.parse(boundary.patches.at(-1));
    expect(patch).toMatchObject({ ownerMetadata: { t: 'plain', v: { work: {
      sessionRolesV1: { notes: 'Concurrent notes' }, promptStack: [
        { id: 'a' }, { id: 'b', plan: true, enabled: false, maxChars: 42 },
      ],
    } } } });
    expect(JSON.stringify(patch)).not.toContain('"planEntryId"');
    if (patch.ownerMetadata.t !== 'plain') throw new Error('Expected plain owner metadata');
    expect(patch.ownerMetadata.v.work?.promptStack?.[0]).not.toHaveProperty('plan');
  });

  it('preserves an existing Session memory choice and context when promoting or demoting its Bot marker', async () => {
    const stack = [{ id: 'own', ref: { kind: 'doc', artifactId: 'own-doc' }, enabled: true, placement: 'system_append' }];
    const owner = executor();
    for (const { bot, choice, expected } of [
      { bot: { kind: 'bot' }, choice: false, expected: false },
      { bot: null, choice: false, expected: false },
      { bot: null, choice: undefined, expected: true },
    ]) {
      if (!boundary.session) throw new Error('Missing Home fixture');
      boundary.session = { ...boundary.session, metadata: JSON.stringify({ path: '/repo', host: 'host',
        ...(bot === null ? { bot: { kind: 'bot' } } : {}), work: {
        ...(choice === undefined ? {} : { memoryEnabled: choice }), promptStack: stack, disabledInheritedEntryIds: ['inherited'],
      } }) };
      expect(await owner.execute('session.bot.set', { sessionId, bot }, { surface: 'cli', serverId: 'home' }))
        .toMatchObject({ ok: true, result: { version: 5 } });
      expect(SessionMetadataOwnerPatchV1Schema.parse(boundary.patches.at(-1))).toMatchObject({ ownerMetadata: { v: { work: {
        memoryEnabled: expected, promptStack: stack, disabledInheritedEntryIds: ['inherited'],
      } } } });
    }
  });

  it('advertises the transcript preference as writable to agents; its default Ask governs the write', async () => {
    expect(await executor().execute('settings.list', { pageId: 'transcript' }, { surface: 'agent' }))
      .toMatchObject({ ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ anchor: 'transcript.showToolCalls', writable: true })]) } });
  });

  it('does not let an authenticated Session agent hide tool calls through a human-looking surface', async () => {
    // This metadata fixture has no Approval Artifact transport.
    const owner = createActionExecutor({ ...actionDeps(), approvalsCreate: undefined });
    const initialMetadata = boundary.session?.metadata;
    const actionCaller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 });
    for (const surface of ['agent', 'mcp', 'ui', 'voice', 'cli'] as const) {
      const context = { surface, serverId: 'home', authority: 'present_user' as const, actionCaller };
      for (const toolCalls of ['hidden', null] as const) {
        const input = { sessionId, toolCalls };
        expect(await owner.prepare('session.view.toolCalls.set', input, context))
          .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'approvals_not_supported' } });
        expect(await owner.execute('session.view.toolCalls.set', input, context))
          .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
      }
      // The Account preference has no per-setting surface gate; without a waiver the
      // agent's write reaches only the default Ask, never the preference itself.
      for (const actionId of ['settings.set', 'settings.invoke'] as const) {
        const input = { anchor: 'transcript.showToolCalls', ...(actionId === 'settings.set' ? { value: 'hidden' } : {}) };
        await owner.execute(actionId, input, context);
      }
    }
    expect(boundary.patches).toEqual([]);
    expect(boundary.session?.metadata).toBe(initialMetadata);
  });

  describe('a shared Session keeps its safety settings with its owner', () => {
    const agentCaller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const workFor = (accountId: string | null, extra: Partial<ActionExecutorContext> = {}): ActionExecutorContext => ({
      surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: sessionId,
      runtimeAccountId: 'owner', callerPermissionMode: 'safe-yolo', actionCaller: agentCaller,
      ...(accountId ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
        requestRef: 'admitted-turn', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null,
      }) } : {}),
      ...extra,
    });
    const approvedBy = (actionId: ActionId, decidingAccountId: string) => ({ presentUserApproval: {
      artifactId: 'approval', actionId, requestId: 'request', inputDigest: 'digest', requestSurface: 'agent' as const, decidingAccountId,
    } });
    const workflow = { actionCaller: { kind: 'workflowRun' as const, runId: 'run',
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } } };
    const changes = [
      ['session.permission_mode.set', { sessionId, permissionMode: 'safe-yolo' }],
      ['session.permission_mode.set', { sessionId, permissionMode: 'read-only' }],
      ['session.mode.set', { sessionId, modeId: 'bypass' }],
    ] as const;

    it.each(changes)('refuses %s %j in work another person asked for and saves nothing', async (actionId, input) => {
      const owner = executor();
      for (const context of [workFor('guest'), workFor('guest', workflow), workFor('guest', approvedBy(actionId, 'guest'))]) {
        expect(await owner.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      }
      expect(boundary.patches).toEqual([]);
    });

    it.each(changes)('saves %s %j for the owner, for work naming nobody and once the owner approved it', async (actionId, input) => {
      const owner = executor();
      const admitted = [workFor('owner'), workFor('owner', workflow), workFor(null), workFor('guest', approvedBy(actionId, 'owner'))];
      for (const context of admitted) {
        const saved = boundary.patches.length;
        expect(await owner.execute(actionId, input, context)).toMatchObject({ ok: true });
        expect(boundary.patches.length).toBeGreaterThan(saved);
      }
    });

    // The recorded answer as the approval replay hands it to the saver.
    const answeredBy = (actionId: ActionId, decidingAccountId: string): Partial<ActionExecutorContext> => ({
      ...approvedBy(actionId, decidingAccountId), bypassApprovals: true,
      approvedActionReplay: { artifactId: 'approval', origin: { authority: 'account_automation', surface: 'agent', caller: agentCaller } },
    });

    it('changes private work capacity for the owner through the CLI and an agent turn', async () => {
      if (!boundary.session) throw new Error('Missing Home fixture');
      boundary.accountMode = 'e2ee';
      boundary.session = { ...boundary.session, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
        ownerMetadata: sealBotOwner({ v: 1, work: { memoryEnabled: false },
          workCapacityV1: { v: 1, limit: 4, workflowShares: { 'existing-run': 3 } } }) };
      const owner = executor();
      const actionId = SESSION_WORK_CAPACITY_SET_ACTION_ID_V1;

      expect(await owner.execute(actionId, { sessionId, limit: null }, workFor('guest')))
        .toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect(boundary.patches).toEqual([]);

      expect(await owner.execute(actionId, { sessionId, limit: 2 },
        { surface: 'cli', authority: 'present_user', serverId: 'home' }))
        .toMatchObject({ ok: true, result: { ok: true, sessionId, limit: 2, version: 5 } });
      expect(readBotOwner().workCapacityV1).toEqual({ v: 1, limit: 2, workflowShares: { 'existing-run': 3 }, requestedWorkflowShares: { 'existing-run': 2 } });
      expect(boundary.session.ownerMetadata).toMatchObject({ t: 'encrypted' });
      expect(boundary.session.metadata).not.toContain('existing-run');

      expect(await owner.execute(actionId, { sessionId, limit: null }, workFor('owner')))
        .toMatchObject({ ok: true, result: { ok: true, sessionId, limit: null, version: 6 } });
      expect(readBotOwner().work).toEqual({ memoryEnabled: false });
      expect(readBotOwner().workCapacityV1).toEqual({ v: 1, limit: null,
        workflowShares: { 'existing-run': 3 }, requestedWorkflowShares: { 'existing-run': null } });
      expect(boundary.patches).toHaveLength(2);
    });

    it('changes the approval profile only for the owner or once the owner approved it', async () => {
      if (!boundary.session) throw new Error('Missing Home fixture');
      const actionId = 'session.approval_profile.set';
      const unprofiled = { ...boundary.session, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }) };
      const attach = async (context: ActionExecutorContext) => {
        boundary.session = unprofiled;
        return await executor().execute(actionId, { sessionId, serverId: 'home',
          expectedMetadataRevision: unprofiled.metadataVersion, approvalProfileId: 'builtin:full-trust' }, context);
      };

      for (const context of [workFor('guest', answeredBy(actionId, 'guest')), workFor('guest', { ...answeredBy(actionId, 'guest'), ...workflow })]) {
        const refused = await attach(context);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      }
      expect(boundary.patches).toEqual([]);

      for (const context of [workFor('guest', answeredBy(actionId, 'owner')), workFor('owner', answeredBy(actionId, 'owner'))]) {
        const attached = await attach(context);
        expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true });
        expect(readBotOwner().runtime?.approvalProfileId).toBe('builtin:full-trust');
      }
    });

    it('changes the mode through an Agent option only for the owner or once the owner approved it, and leaves other options open', async () => {
      const actionId = 'session.config_option.set';
      const sent: unknown[] = [];
      const mode = { sessionId, configId: 'mode', valueId: 'full-access' };
      const effort = { sessionId, configId: 'effort', valueId: 'high' };
      const notReached = async () => { throw new Error('Only the Machine call belongs to this Action'); };
      const deps = createCliControlActionDeps({ token: 'token', credentials: { token: 'token', encryption: null }, sessionId, mode: 'plain', ctx: null,
        serverId: 'home', serverHttpBaseUrl: 'https://home.example.test' }, {
        callMachineAction: async call => { sent.push(call.request); return { ...SessionConfigOptionRequestSchema.parse(call.request), metadataVersion: 5 }; },
        readServerFeaturesSnapshot: async () => undefined, resolveServerRequestHeaders: () => null,
        resolveTransportForSession: notReached, withProjectHome: operation => operation(),
      });
      const owner = createActionExecutor({ ...actionDeps(), sessionConfigOptionSet: deps.sessionConfigOptionSet,
        clientActionExecute: async ({ actionId: id }) => clientActionUnavailable(id) });
      const change = (context: ActionExecutorContext, input: typeof mode = mode) => owner.execute(actionId, input,
        { ...context, expectedSessionMachineId: 'machine', defaultSessionMachineId: 'machine' });

      for (const context of [workFor('guest'), workFor('guest', workflow), workFor('guest', approvedBy(actionId, 'guest'))]) {
        expect(await change(context)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      }
      expect(sent).toEqual([]);

      const admitted = [workFor('owner'), workFor(null), workFor('guest', approvedBy(actionId, 'owner'))];
      for (const context of admitted) expect(await change(context)).toMatchObject({ ok: true });
      expect(sent).toEqual(admitted.map(() => mode));

      expect(await change(workFor('guest'), effort)).toMatchObject({ ok: true });
      expect(sent.at(-1)).toEqual(effort);
    });
  });
});
