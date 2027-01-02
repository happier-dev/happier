import { expect, it, vi, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { spawnPublicInstalledProjectAgentSession } from '@/daemon/testkit/publicInstalledProjectAgentSpawn.testkit';
import { createInstalledMachineRpcDatabaseBoundary, createInstalledMachineRpcRelay } from '@/daemon/testkit/installedMachineRpcRelay.testkit';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { runInstalledFirstConversationRuntime } from '@/daemon/testkit/firstConversationRuntime.testkit';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { UserMessageSchema, type UserMessage } from '@/api/types';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { createRetainedExecutionRunInputDelivery } from '@/agent/runtime/bridges/executionRun/pending/retainedExecutionRunInputDelivery';
import { COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildComposerReferenceMentionPayloadV1 } from '@happier-dev/protocol/runtime/input/composerReferenceProviderV1';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAgentCompositionThroughRuntimeRegistry } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readStoredCredentialsForServerId } from '@/persistence';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ComposerAttachmentResolveRequestV1Schema, HappierStructuredInputV1Schema } from '@happier-dev/protocol';
import { CHANNELS_PLUGIN_ID } from '@happier-dev/channels-protocol/v1';
import { DESIGN_MIX_ATTACHMENT_ID, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DOCUMENT_PREVIEWS_PLUGIN_ID } from '../../../../../packages/plugins/document-previews/src/office/officeActionIds';
import { OFFICE_SELECTION_ATTACHMENT_LOCAL_ID, OfficeSelectionAttachmentValueSchema } from '../../../../../packages/plugins/document-previews/src/office/composer/officeSelectionAttachment';
import { designImplementMessage } from '../../../../../packages/plugins/design/src/actions/designMixActions';
import { frameId, pinned, work } from '../../../../../packages/plugins/design/testkit/designMixFixture';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  database: null as ReturnType<typeof createInstalledMachineRpcDatabaseBoundary> | null,
}));
// The listener and database are system boundaries. Session creation, Home
// admission, daemon registration, runner custody, parent startup and Exec are real.
vi.mock('@/daemon/controlServer', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/controlServer')>(), startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
vi.mock('../../../../server/sources/storage/db', () => ({
  getDbProviderFromEnv: () => 'postgres',
  db: new Proxy({}, { get: (_target, property) => {
    if (!boundary.database) throw new Error('First-conversation database boundary is not installed');
    return Reflect.get(boundary.database.db, property);
  } }),
}));
function retainBoundaryCleanup() {
  // Fixture resources retire before their HTTP/socket boundaries are restored.
  onTestFinished(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    resetActiveAccountSettingsSnapshotForTests();
    boundary.control = null; boundary.database = null;
  });
}

const workspaceRead = { relativePath: 'first-conversation.txt', text: 'Owned first-conversation workspace' };
const conversationAgent = createFirstConversationAgentFixture('UI_CODEX_FIRST_INPUT', { workspaceRead });

it.each([
  'owner', 'owner attachment', 'member use', 'member manage',
  ...(process.platform === 'win32' ? [] : ['notes ', ' notes'] as const),
] as const)(
  'processes the first public Session input through admitted daemon services only for %s', async actor => {
  retainBoundaryCleanup();
  const home = 'srv_first_conversation';
  const attachment = definePlugin({ id: 'acme.project-launch', version: '1.0.0',
    composer: { attachments: { entry: { title: 'Entry', icon: 'error', cardinality: 'many',
      value: defineProtocolObject({}, { policy: 'closed' }),
      runtime: { resolveForDispatch: async request => ({ attachments: request.attachments.map(item => ({
        instanceId: item.instanceId, status: 'ready' as const, context: 'Mounted entry context',
      })) }) },
    } } } });
  const mountedAgent = { manifest: { ...conversationAgent.manifest, contributes: {
    ...conversationAgent.manifest.contributes, composerAttachments: attachment.manifest.contributes?.composerAttachments,
  } }, files: { ...conversationAgent.files, 'daemon.mjs': `import { factory } from './agent.mjs';
    export function activate(api) {
      api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
      api.composerAttachments.register('entry', { async resolveForDispatch(request) {
        return { attachments: request.attachments.map(item => ({ instanceId: item.instanceId,
          status: 'ready', context: 'Mounted entry context' })) };
      } });
    }` } };
  const workspaceName = actor === 'notes ' || actor === ' notes' ? actor : undefined;
  const agent = workspaceName
    ? createFirstConversationAgentFixture('UI_CODEX_FIRST_INPUT', { workspaceRead, nativeStartupExec: true })
    : conversationAgent;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true,
    actor === 'owner attachment' ? mountedAgent : agent, undefined, {
    unassociatedDirectoryName: workspaceName,
    externalActionAccountId: 'requester', homeServerIdentityId: home, ordinaryAccountSession: true,
    machineRpcMethods: [RPC_METHODS.SESSION_SPAWN_NEW],
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  const owner = actor === 'owner' || actor === 'owner attachment' || workspaceName !== undefined;
  boundary.database = createInstalledMachineRpcDatabaseBoundary({ machineId: 'machine', ownerAccountId: 'requester',
    installation: h.f.installation, members: [{ accountId: 'member', accessLevel: actor === 'member use' ? 'view' : 'admin' }] });
  await writeFile(join(h.cwd, workspaceRead.relativePath), workspaceRead.text);
  const manager = Reflect.get(h.machine, 'rpcHandlerManager') as RpcHandlerManager;
  let relay: Awaited<ReturnType<typeof createInstalledMachineRpcRelay>> | undefined;
  let pending: UserMessage | undefined;
  const created = await spawnPublicInstalledProjectAgentSession({ fixture: h, homeServerIdentityId: home,
    actor: owner ? 'owner' : 'member', memberRole: actor === 'member use' ? 'use' : 'manage',
    ...(actor === 'owner attachment' ? { initialInput: { text: 'UI_CODEX_FIRST_INPUT', structuredInput: {
      v: 1 as const, composerAttachments: [{ v: 1 as const, instanceId: 'mounted-entry',
        attachment: { pluginId: 'acme.project-launch', localId: 'entry' }, key: 'entry', value: {},
        presentation: { label: 'Selected entry', typeLabel: 'Entry' } }],
    } } } : {}),
    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
    publicIngress: { manager, async invoke(method, params) {
      relay = await createInstalledMachineRpcRelay({ manager, machineId: 'machine', transportOwnerAccountId: 'requester',
        methods: [RPC_METHODS.SESSION_SPAWN_NEW], ui: { installation: h.f.installation, ownerAccountId: 'requester' } });
      return await relay.invokeUi(method, params, { actorAccountId: owner ? 'requester' : 'member' });
    } },
    onPending: input => { pending = UserMessageSchema.parse({ ...UserMessageSchema.parse(input.message), localId: input.localId }); },
  });
  if (workspaceName) expect(created).toBeDefined();
  if (!created) {
    expect(pending).toBeUndefined();
    expect(h.nativeEffects()).toBe(0);
    return;
  }
  expect(pending).toMatchObject({ content: { text: 'UI_CODEX_FIRST_INPUT' } });
  const credentials = h.installedCredentials;
  if (!credentials || !pending) throw new Error('Public creator omitted ordinary owner custody or initial Pending input');
  const initialMessage = pending;
  if (!boundary.control) throw new Error('Daemon did not install control callbacks');
  if (actor === 'owner attachment') {
    // Full daemon startup has already loaded this exact ordinary Account. This
    // startup-service fixture obtains the same snapshot through real Home HTTP.
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    expect(initialMessage.meta).toMatchObject({ happierStructuredInputV1: { composerAttachments: [
      expect.objectContaining({ instanceId: 'mounted-entry' }),
    ] } });
    const response = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'mounted-first-input',
      request: { kind: 'composerAttachment', attachment: { pluginId: 'acme.project-launch', localId: 'entry' },
        request: { sessionId: h.sessionId, localId: initialMessage.localId!,
          attachments: [{ instanceId: 'mounted-entry', key: 'entry', value: {} }] } } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'turn_contributions', status: 'resolved',
      contributions: { kind: 'composerAttachment', result: { attachments: [{
        instanceId: 'mounted-entry', status: 'ready', context: 'Mounted entry context',
      }] } } } });
    await relay?.close();
    return;
  }
  const { outcome, answered, completed, failed, turns, assistant, stop } = await runInstalledFirstConversationRuntime({
    fixture: h, homeServerIdentityId: home, initialMessage, control: boundary.control });
  const turnFailed = failed.promise.then(() => {
    const failure = turns.find(mutation => mutation.action === 'fail');
    throw new Error(`The first public conversation Turn failed: ${JSON.stringify(failure?.issue)}`);
  });
  try {
    await Promise.race([answered.promise, turnFailed, outcome.then(() => { throw new Error('Parent stopped before its first native reply'); })]);
    await Promise.race([completed.promise, turnFailed, outcome.then(() => { throw new Error('Parent stopped before its first completed Turn'); })]);
    expect(assistant.join('')).toMatch(/^git version /);
    expect(assistant.join('')).not.toContain('UI_CODEX_FIRST_INPUT');
    const begin = turns.find(mutation => mutation.action === 'begin');
    expect(begin).toMatchObject({ sessionId: h.sessionId, startingInputId: initialMessage.localId });
    expect(turns.filter(mutation => mutation.action === 'complete')).toEqual([
      expect.objectContaining({ sessionId: h.sessionId, turnId: begin && 'turnId' in begin ? begin.turnId : undefined,
        transcriptAnchors: expect.objectContaining({ startUserMessageSeq: 1, userMessageSeqs: [1] }) }),
    ]);
    expect(h.tracked.requesterWorkAttributionV1).toMatchObject({ accountId: 'requester', machineId: 'machine',
      installationId: h.f.installation.installationId });
  } finally {
    await stop?.();
    await outcome;
    await relay?.close();
  }
}, 120_000);

it.each([
  { access: 'own rented Restricted', team: false, inline: true, accountEncryptionMode: 'e2ee', restrictedTarget: true, missingRequester: false },
  { access: 'Team member Restricted', team: true, inline: false, accountEncryptionMode: 'e2ee', restrictedTarget: true, missingRequester: false },
  { access: 'encrypted guest Full', team: true, inline: true, accountEncryptionMode: 'e2ee', restrictedTarget: false, missingRequester: false },
  { access: 'plain guest Restricted', team: true, inline: true, accountEncryptionMode: 'plain', restrictedTarget: true, missingRequester: false },
  { access: 'Full without requester custody', team: false, inline: true, accountEncryptionMode: 'e2ee', restrictedTarget: false, missingRequester: true },
  { access: 'Full guest reference', team: true, inline: true, accountEncryptionMode: 'plain', restrictedTarget: false, missingRequester: false, referenceMode: 'guest' },
  { access: 'Full owner reference', team: false, inline: true, accountEncryptionMode: 'plain', restrictedTarget: false, missingRequester: false, referenceMode: 'owner' },
  { access: 'Full retained Run reference', team: true, inline: true, accountEncryptionMode: 'plain', restrictedTarget: false, missingRequester: false, referenceMode: 'retained' },
] as const)('refuses Account reads from the Runner on $access and reads what carries everything itself',
async (row) => {
  const { team, inline, accountEncryptionMode, restrictedTarget, missingRequester } = row;
  const referenceMode = 'referenceMode' in row ? row.referenceMode : undefined;
  retainBoundaryCleanup();
  const installedAccountId = team ? 'installed' : 'requester';
  const installed = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: installedAccountId,
      ...(referenceMode === 'owner' ? { provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } } : {}),
    })).toString('base64url')}.signature`,
    encryption: null,
  };
  const id = 'acme.project-launch';
  const accountAttachment = definePlugin({ id, version: '1.0.0', composer: { attachments: {
    account: { title: 'Account', icon: 'error', cardinality: 'one',
      value: defineProtocolObject({}, { policy: 'closed' }),
      runtime: { resolveForDispatch: async () => ({ attachments: [] }) },
    },
  }, references: { 'account-reference': { title: 'Account reference', description: 'Read an Account setting',
    icon: 'search', triggers: ['@'], async search() { return []; },
    async resolve(id) { return { id, label: id, context: id }; },
  } } } });
  const plugin = { manifest: { ...conversationAgent.manifest, contributes: {
    ...conversationAgent.manifest.contributes,
    composerAttachments: accountAttachment.manifest.contributes?.composerAttachments,
    composerReferences: accountAttachment.manifest.contributes?.composerReferences,
    settings: [{ id: 'preferences', version: 1, title: 'Preferences', scope: 'account' as const,
      target: { kind: 'plugin' as const }, fields: [{ id: 'endpoint', title: 'Endpoint', schema: { type: 'string' as const } }],
      presentation: { sections: [], subagentSections: [] } }],
  } }, files: { ...conversationAgent.files, 'daemon.mjs': `import { factory } from './agent.mjs';
    export function activate(api) {
      api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
      api.composerReferences.register('account-reference', { async search() { return []; },
        async resolve(id, context) {
          if (id === 'public') return { id, label: id, context: 'Self-contained reference' };
          const endpoint = await context.services.settings.forScope({ kind: 'account' }).get('endpoint');
          return { id, label: id, context: endpoint };
        },
      });
      api.composerAttachments.register('account', { async resolveForDispatch(request, context) {
        if (context.session?.id !== request.sessionId) throw new Error('Missing admitted Session');
        const endpoint = await context.services.settings.forScope({ kind: 'account' }).get('endpoint');
        return { attachments: [{ instanceId: request.attachments[0].instanceId, status: 'ready', context: endpoint }] };
      } });
    }` } };
  const readInstalledSettings = vi.fn(async () => ({
    status: 'present' as const, revision: 1, values: { endpoint: 'installed-only' },
  }));
  const readOwnerSettings = vi.fn(async () => ({
    status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, values: { endpoint: 'owner-reference-setting' } } } },
  }));
  const ownerHome = 'srv_composer_reference_owner';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, plugin, undefined, {
    credentials: installed, externalActionAccountId: installedAccountId,
    ...(referenceMode === 'owner' ? {
      ordinaryAccountSession: true, accountActionCredentials: installed, homeServerIdentityId: ownerHome,
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: ownerHome, machineId: 'machine' }),
      async readAdditionalHttpResponse(url, request) {
        if (url !== `https://session-home.test/v1/account/plugin-settings/${id}`) return undefined;
        expect(request?.headers).toMatchObject({ Authorization: `Bearer ${installed.token}` });
        return await readOwnerSettings();
      },
    } : missingRequester ? { ordinaryAccountSession: true } : { freshRequesterCustody: true }),
    ...(team ? { machineAccess: { custodianAccountId: installedAccountId, role: 'use' as const } } : {}),
    additionalPluginIds: [DESIGN_PLUGIN_ID, CHANNELS_PLUGIN_ID, DOCUMENT_PREVIEWS_PLUGIN_ID],
    pluginRuntimeOptions: {
      scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() },
      accountSettingsRecordAdapter: { bindOperation: async () => ({
        readRecord: readInstalledSettings,
        writeRecord: async () => ({ status: 'unavailable' }),
      }) },
    },
  });
  const { attribution, homeServerIdentityId } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing requester Home');
  expect(attribution.accountId).toBe('requester');
  if (referenceMode === 'owner') {
    h.tracked.committedLaunchOwnerRead = { token: installed.token, serverHttpBaseUrl: 'https://session-home.test',
      session: { id: h.sessionId, share: null, effectiveAccess: createSessionNotificationContextFixture(h.sessionId).effectiveAccess } };
  }
  if (!missingRequester && !referenceMode) h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId,
    start: { v: 1, token: 'signed-start', binding: { serverIdentityId: homeServerIdentityId, accountId: attribution.accountId,
      machineId: attribution.machineId, installationId: attribution.installationId, custodianAccountId: installedAccountId,
      actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode,
      requestId: 'scoped-start', requestEnvelopeDigest: 'a'.repeat(43),
      ...(restrictedTarget ? { restrictedTarget: true as const } : {}),
      target: { kind: 'machine', machineId: attribution.machineId } } },
  };

  const resolveReference = (candidateId: string) => h.dispatch({ kind: 'turn_contributions.resolve', requestId: candidateId,
    request: { kind: 'composerReference', reference: { pluginId: id, localId: 'account-reference' }, candidateId } });
  if (referenceMode) {
    if (referenceMode === 'retained') {
      const deliverInput = vi.fn(async () => ({ status: 'admitted' as const }));
      const controller = {
        kind: 'backend', controllerOccurrenceId: 'retained-reference',
        backend: {
          interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
          deliverInput, getRuntimeLifetimeSignal: () => h.signal, subscribeMessages: () => () => undefined,
          readResumeSupport: async () => true, provisionRuntime: async () => ({ runtimeId: 'provider-session' }),
          cancel: async () => undefined, dispose: async () => undefined,
        },
        backendSupportsResume: true, runtimeId: 'provider-session', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '',
        streamWriter: null, cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false,
        turnCancelReason: null, turnCancelEpoch: null, admittedLiveInterventions: [], admittedLiveInterventionsSignal: null,
        lastMarkerWriteAtMs: 0, terminalPromise: Promise.resolve(), resolveTerminal: () => undefined,
      } satisfies ExecutionRunBackendController;
      const run = createRetainedExecutionRunInputDelivery({ runId: 'retained-reference', runs: new Map(), controller,
        authorizeProviderEffect: async () => ({ ok: true }), structuredInputContext: { composerReferences: { signal: h.signal,
          // The Runner receives the real daemon reply across this transport boundary.
          async resolve({ candidateId }) {
            const response = await resolveReference(candidateId);
            if (!response.ok) throw new PluginError({ code: response.error.code, message: 'Session input was refused' });
            const result = response.result;
            if (result.kind !== 'turn_contributions' || result.status !== 'resolved'
              || result.contributions.kind !== 'composerReference') throw new Error('Expected a Composer reference reply');
            return result.contributions.resolution;
          },
        } } });
      try {
        const result = await run.delivery.deliver({ role: 'user', content: { type: 'text', text: 'Inspect the issue' },
          localId: 'follow-up', authorAccountId: 'requester', inputAdmissionReceipt: null, pendingProviderAction: 'send',
          meta: { happierStructuredInputV1: { v: 1, mentions: [{
            ...buildComposerReferenceMentionPayloadV1({ reference: { pluginId: id, localId: 'account-reference' },
              candidate: { id: 'private', label: 'Issue' } }),
            token: 'Issue',
          }] } } }, h.signal);
        expect.soft(result).toMatchObject({ status: 'rejected_before_effect',
          diagnostic: { code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE } });
        expect.soft(deliverInput).not.toHaveBeenCalled();
        expect(readInstalledSettings).not.toHaveBeenCalled();
      } finally { run.dispose(); }
      return;
    }
    const result = await resolveReference('private');
    if (referenceMode === 'guest') {
      expect.soft(result).toMatchObject({ ok: false, error: { code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE } });
      expect.soft(readInstalledSettings).not.toHaveBeenCalled();
      expect(await resolveReference('public')).toMatchObject({ ok: true, result: { status: 'resolved',
        contributions: { kind: 'composerReference', resolution: { context: 'Self-contained reference' } } } });
    } else {
      expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true,
        result: { status: 'resolved', contributions: { kind: 'composerReference', resolution: { context: 'owner-reference-setting' } } } });
      expect(readOwnerSettings).toHaveBeenCalledTimes(1);
      expect(readInstalledSettings).not.toHaveBeenCalled();
    }
    return;
  }

  const accountRead = { attachment: { pluginId: id, localId: 'account' },
    request: { sessionId: h.sessionId, localId: 'settings-input', attachments: [{ instanceId: 'settings', key: 'settings', value: {} }] } };
  const registry = h.plugin.registry.composerAttachments;
  if (!registry) throw new Error('Missing Composer attachment registry');
  await expect(registry.resolveForDispatch({ ...accountRead, signal: h.signal })).resolves.toMatchObject({
    attachments: [{ instanceId: 'settings', status: 'ready', context: 'installed-only' }],
  });
  expect(readInstalledSettings).toHaveBeenCalledTimes(1);
  readInstalledSettings.mockClear();
  expect(await resolveReference('private')).toMatchObject({
    ok: false, error: { code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE },
  });
  if (missingRequester) {
    expect(await resolveReference('public')).toMatchObject({
      ok: false, error: { code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE },
    });
    expect(await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'without-requester',
      request: { kind: 'composerAttachment', ...accountRead } })).toMatchObject({
      ok: false, error: { code: 'plugin_action_caller_unavailable',
        cause: { code: 'plugin_action_caller_unavailable', stage: 'dispatch' } },
    });
    expect(readInstalledSettings).not.toHaveBeenCalled();
    return;
  }

  expect(await resolveReference('public')).toMatchObject({ ok: true, result: { status: 'resolved',
    contributions: { kind: 'composerReference', resolution: { context: 'Self-contained reference' } } } });
  expect(readInstalledSettings).not.toHaveBeenCalled();

  const destination = pinned('selected-design');
  const design = work(inline ? 'A selected layer' : 'Design content. '.repeat(2_000));
  const { text, attachments: [selection] } = designImplementMessage({ destination, variants: [] },
    { work: design, frame: design.frames[frameId]! }, {});
  if (!selection) throw new Error('Design did not attach the selected frame');
  const localId = 'design-build-input';
  const structuredInput = HappierStructuredInputV1Schema.parse({ v: 1, composerAttachments: [{
    v: 1, instanceId: 'design-selection', attachment: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_MIX_ATTACHMENT_ID },
    ...selection.value, presentation: { ...selection.value.presentation, typeLabel: 'Design' },
  }] });
  const prepared = await prepareSessionInputForProviderDispatch({
    prompt: { text, localId, structuredInput },
    transformedUserText: text, signal: h.signal, localId, providerNativeCommand: false,
    services: {
      sessionId: h.sessionId,
      async resolveComposerAttachmentForDispatch({ attachment, request }) {
        const response = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: localId,
          request: { kind: 'composerAttachment', attachment, request: ComposerAttachmentResolveRequestV1Schema.parse(request) } });
        expect.soft(response).toMatchObject({ ok: true, result: { kind: 'turn_contributions', status: 'resolved' } });
        if (!response.ok || response.result.kind !== 'turn_contributions' || response.result.status !== 'resolved'
          || response.result.contributions.kind !== 'composerAttachment') throw new Error('Missing resolved Design attachment');
        return response.result.contributions.result;
      },
    },
  });
  const [beforeData, rest] = prepared.requiredPrompt.split('<happier_references v="1">');
  const [data, afterData] = rest!.split('</happier_references>');
  expect(beforeData! + afterData).toContain('Build the attached design selection in the project code.');
  const contextLine = data?.split('\n').find(line => line.startsWith('context='));
  if (!contextLine) throw new Error('Missing Design selection from the agent prompt');
  const context: unknown = JSON.parse(JSON.parse(contextLine.slice('context='.length)));
  expect(context).toMatchObject({ destination, selection: { kind: 'revision', revision: destination.revision } });
  if (inline) {
    expect(context).toMatchObject({ bundle: { destination: { frame: {
      layerTree: { nodes: { copy: { text: 'A selected layer' } } },
    } } } });
  } else {
    expect(context).toMatchObject({ bundleStatus: 'attachment_limit',
      views: { viewports: expect.arrayContaining([expect.objectContaining({ width: expect.any(Number) })]) } });
    expect(context).not.toHaveProperty('bundle');
  }
  const selectionValue = OfficeSelectionAttachmentValueSchema.parse({
    address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace-a', machineId: attribution.machineId, path: 'Guest workbook.xlsx' },
      place: { format: 'xlsx', sheet: 'Sheet1', range: 'A1' }, sha256: 'a'.repeat(64), label: 'Guest workbook' },
    cells: [], outline: ['Guest-only outline'],
  });
  const officeRequest = {
    attachment: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_SELECTION_ATTACHMENT_LOCAL_ID },
    request: ComposerAttachmentResolveRequestV1Schema.parse({
      sessionId: h.sessionId, localId: 'guest-office-message', attachments: [{
        instanceId: 'guest-office-selection', key: 'guest-workbook', value: selectionValue,
      }],
    }),
  };
  await expect(h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'guest-office-reader',
    request: { kind: 'composerAttachment', ...officeRequest } })).resolves.toMatchObject({
    ok: true, result: { status: 'resolved', contributions: { kind: 'composerAttachment', result: {
      attachments: [{ instanceId: 'guest-office-selection', status: 'ready',
        context: expect.stringContaining('Guest-only outline'), data: selectionValue }],
    } } },
  });

  expect(await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'account-reader',
    request: { kind: 'composerAttachment', ...accountRead } })).toMatchObject({
    ok: false, error: { code: 'plugin_action_caller_unavailable',
      message: 'Runner PluginServices preparation failed (dispatch: plugin_action_caller_unavailable)',
      cause: { code: 'plugin_action_caller_unavailable', stage: 'dispatch' } },
  });
  const channelFile = {
    attachment: { pluginId: CHANNELS_PLUGIN_ID, localId: 'channel-file' },
    request: { sessionId: h.sessionId, localId: 'channel-file-input', attachments: [{
      instanceId: 'channel-file', key: 'file', value: {
        connectionId: 'connection', connectionAuthorityEpoch: 1, messageId: 'message', contentProvenance: 'original',
        descriptor: { attachmentId: 'attachment', name: 'file.txt', mediaType: 'text/plain' },
      },
    }] },
  };
  await expect(registry.resolveForDispatch({ ...channelFile, signal: h.signal })).resolves.toMatchObject({
    attachments: [{ instanceId: 'channel-file', status: 'unavailable' }],
  });
  expect(await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'channel-file',
    request: { kind: 'composerAttachment', ...channelFile } })).toMatchObject({
    ok: false, error: { code: 'plugin_action_caller_unavailable',
      message: 'Runner PluginServices preparation failed (dispatch: plugin_action_caller_unavailable)',
      cause: { code: 'plugin_action_caller_unavailable', stage: 'dispatch' } },
  });
  expect(readInstalledSettings).not.toHaveBeenCalled();
}, 120_000);

it.each([false, true])('composes the admitted agent Session with requester data and refuses a different person’s Session (owner proof of the installed Account: %s)', async withInstalledProof => {
  retainBoundaryCleanup();
  const installed = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'installed' })).toString('base64url')}.signature`,
    encryption: null,
  };
  const manifest = createPluginManifestV2Fixture({ id: 'acme.project-launch', hostAccess: {
    required: [{ id: 'read-session', capability: 'sessions', reason: 'Read the Session for this turn', scope: { access: ['read'] } }],
    optional: [],
  }, contributes: {
    agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
    hooks: [{ id: 'context', on: 'agent.composition.resolve', category: 'augmentation', scope: 'agent',
      executionKind: 'augment', hostAccess: ['read-session'] }],
  } });
  const plugin = { manifest, files: {
    'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("No Agent open at composition"); } } }; }',
    'daemon.mjs': `import { factory } from './agent.mjs';
      export function activate(api) {
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
        api.hooks.register('context', async ({ sessionId }, { services, signal }) => {
          const session = await services.sessions.get(sessionId, { signal });
          const summary = await session?.summary({ signal });
          const current = await services.sessions.current?.summary({ signal });
          if (current?.id !== sessionId) return { additionalInstructions: 'Missing current Session' };
          const otherSession = await services.sessions.get('installed-private-session', { signal });
          return { additionalInstructions: otherSession ? 'Unexpected foreign Session' : summary?.title ?? 'Missing requester Session' };
        });
      }`,
  } };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, plugin, undefined, {
    credentials: installed, externalActionAccountId: 'installed', freshRequesterCustody: true,
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) },
    machineAccess: { custodianAccountId: 'installed', role: 'use' },
    pluginRuntimeOptions: { scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() } },
    async readAdditionalHttpResponse(url, request) {
      const id = new URL(url).pathname.match(/^\/v2\/sessions\/(project-session|installed-private-session)$/u)?.[1];
      if (!id) return undefined;
      const header = request?.headers?.Authorization;
      const accountId = typeof header === 'string' && header.startsWith('Bearer ')
        ? readAccountIdFromToken(header.slice('Bearer '.length)) : null;
      const isInstalled = accountId === 'installed';
      if (!isInstalled && (accountId !== 'requester' || id === 'installed-private-session')) {
        return { status: 404, data: { error: 'session_not_found' } };
      }
      return { status: 200, data: { session: createSessionRecordFixture({ id, encryptionMode: 'plain',
        metadata: JSON.stringify({ ...createTestMetadata({ machineId: 'machine' }),
          summary: { text: isInstalled ? 'Installed Account title' : 'Admitted requester title', updatedAt: 1 } }),
        dataEncryptionKey: null, share: null }) } };
    },
  });
  if (withInstalledProof) {
    h.tracked.committedLaunchOwnerRead = { token: installed.token, serverHttpBaseUrl: 'https://session-home.test',
      session: { id: h.sessionId, share: null,
        effectiveAccess: createSessionNotificationContextFixture(h.sessionId).effectiveAccess } };
  }
  const result = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'requester-composition',
    request: { kind: 'composition', runtimeFamily: 'hostSession' } });
  expect(result).toMatchObject({ ok: true, result: { kind: 'turn_contributions', status: 'resolved',
    contributions: { kind: 'composition', additionalInstructions: [
      { pluginId: 'acme.project-launch', text: 'Admitted requester title' },
    ] } } });
  const unattributed = await resolveAgentCompositionThroughRuntimeRegistry(h.plugin.registry, {
    sessionId: h.sessionId, agentId: h.retainedAgent.agentId, runtimeFamily: 'hostSession',
  });
  expect(unattributed.additionalInstructions).toEqual([]);
}, 120_000);

it.each([false, true])('keeps ordinary composition independent of Account Settings (static hook %s)', async (staticHook) => {
  retainBoundaryCleanup();
  const home = 'srv_ordinary_composition_home';
  const excludedReads: string[] = [];
  let observe = false;
  const manifest = createPluginManifestV2Fixture({ id: 'acme.project-launch', contributes: {
    agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
    ...(staticHook ? { hooks: [{ id: 'context', on: 'agent.composition.resolve', category: 'augmentation',
      scope: 'agent', executionKind: 'augment' }] } : {}),
  } });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, { manifest, files: {
    'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("No Agent open at composition"); } } }; }',
    'daemon.mjs': `import { factory } from './agent.mjs';
      export function activate(api) {
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
        ${staticHook ? "api.hooks.register('context', () => ({ additionalInstructions: 'Static Project context' }));" : ''}
      }`,
  } }, undefined, {
    externalActionAccountId: 'requester', homeServerIdentityId: home, ordinaryAccountSession: true,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    async readAdditionalHttpResponse(url) {
      const path = new URL(url).pathname;
      if (observe && /^\/v[12]\/account\/(?:settings|encryption\/currentness)$/u.test(path)) {
        excludedReads.push(path);
        return { status: 503, data: { error: 'settings_unavailable' } };
      }
      return undefined;
    },
  });
  observe = true;
  const result = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'static-composition',
    request: { kind: 'composition', runtimeFamily: 'hostSession' } });
  expect(excludedReads).toEqual([]);
  expect(result).toMatchObject({ ok: true, result: { kind: 'turn_contributions', status: 'resolved',
    contributions: { kind: 'composition', additionalInstructions: staticHook
      ? [{ pluginId: 'acme.project-launch', text: 'Static Project context' }] : [] } } });
}, 120_000);

it.each([
  { start: 'created by this daemon', proof: 'own', machineReads: 0, sessionReads: 0, admitted: true },
  { start: 'created by this daemon, with isolation on', proof: 'own', isolated: true, machineReads: 1, sessionReads: 0, admitted: true },
  { start: 'found again after a daemon restart', proof: 'none', machineReads: 1, sessionReads: 1, admitted: true },
  { start: 'created before the sign-in was renewed', proof: 'earlier sign-in', machineReads: 1, sessionReads: 1, admitted: true },
  { start: 'created with the proof of another Session', proof: 'another Session', machineReads: 1, sessionReads: 1, admitted: true },
  { start: 'found again, but owned by somebody else', proof: 'none', machineReads: 1, sessionReads: 1, admitted: false },
  { start: 'created by somebody who only shares it here', proof: 'shared', machineReads: 0, sessionReads: 0, admitted: false },
  // The Turn runs either way. Reads at the Home are refused; local Session storage still works.
  { start: 'created by this daemon, signed out since', proof: 'own', signedOut: true, machineReads: 0, sessionReads: 0, admitted: true },
] as const)('reads the Session for its owner only when the daemon does not hold that fact: $start', async ({ proof, machineReads, sessionReads, admitted, ...row }) => {
  retainBoundaryCleanup();
  const home = 'srv_ordinary_owner_fact_home';
  const manifest = createPluginManifestV2Fixture({ id: 'acme.project-launch', hostAccess: {
    required: [{ id: 'read-session', capability: 'sessions', reason: 'Read the Session for this turn', scope: { access: ['read'] } }],
    optional: [],
  }, contributes: {
    agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
    hooks: [{ id: 'context', on: 'agent.composition.resolve', category: 'augmentation', scope: 'agent',
      executionKind: 'augment', hostAccess: ['read-session'] }],
  } });
  const { effectiveAccess: owned } = createSessionNotificationContextFixture('ordinary-native-owner');
  const sharedHere = { v: 1 as const, level: 'view' as const, sources: [{ kind: 'direct' as const, shareId: 'share' }],
    capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [] }) };
  let observe = false;
  const reads: string[] = [];
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, { manifest, files: {
    'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("No Agent open at composition"); } } }; }',
    'daemon.mjs': `import { factory } from './agent.mjs';
      export function activate(api) {
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
        api.hooks.register('context', (_input, { services }) => ({ additionalInstructions: services.sessions.current ? 'admitted' : 'refused' }));
      }`,
  } }, undefined, {
    externalActionAccountId: 'requester', homeServerIdentityId: home, ordinaryAccountSession: true,
    agentIsolation: { read: () => ({ enabled: 'isolated' in row, status: { kind: 'disabled' as const }, workspaceRoots: [] }) },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    async readAdditionalHttpResponse(url) {
      const path = new URL(url).pathname;
      if (!observe) return undefined;
      reads.push(path);
      if ('signedOut' in row) return { status: 401, data: { error: 'Invalid authentication token' } };
      return !admitted && path === '/v2/sessions/ordinary-native-owner' ? { status: 200, data: { session:
        createSessionRecordFixture({ id: 'ordinary-native-owner', encryptionMode: 'plain', effectiveAccess: sharedHere }) } } : undefined;
    },
  });
  if (proof !== 'none') {
    const token = proof === 'earlier sign-in' ? 'earlier-sign-in' : (await readStoredCredentialsForServerId('session-home'))!.token;
    const id = proof === 'another Session' ? 'another-session' : h.sessionId;
    h.tracked.committedLaunchOwnerRead = { token, serverHttpBaseUrl: 'https://session-home.test',
      session: { id, share: null, effectiveAccess: proof === 'shared' ? sharedHere : owned } };
  }
  observe = true;
  const result = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: 'owner-composition',
    request: { kind: 'composition', runtimeFamily: 'hostSession' } });
  expect(reads.filter(path => path === '/v1/machines/machine')).toHaveLength(machineReads);
  expect(reads.filter(path => path === '/v2/sessions/ordinary-native-owner')).toHaveLength(sessionReads);
  expect(result).toMatchObject({ ok: true, result: { contributions: { kind: 'composition',
    additionalInstructions: [{ pluginId: 'acme.project-launch', text: admitted ? 'admitted' : 'refused' }] } } });
}, 120_000);
