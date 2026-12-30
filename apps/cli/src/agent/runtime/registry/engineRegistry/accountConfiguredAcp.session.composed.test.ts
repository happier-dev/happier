import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import 'fake-indexeddb/auto';

import { accountSettingsParse, sealSavedSecretResourceStoredContentV1, formatSharedSavedSecretRefV1, FeaturesResponseSchema } from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import type { AgentSessionConfigurationSnapshot, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createExecutionRunRuntime } from '@/agent/runtime/bridges/executionRun/runtime/create';
import { readExecutionRunErrorCode } from '@/agent/runtime/bridges/executionRun/errors';
import { SessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import type { EngineAdapterResolution } from '../engineRegistryTypes';
import type { StoredCredentials } from '@/persistence';
import { setActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, commitActiveAcpCatalog,
  getActiveAccountSettingsSnapshotLifetimeToken, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createProviderRedactionLease, PROVIDER_REDACTION_REPLACEMENT } from '@/providers/spawn/redaction';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/custom-acp/src/manifest';
import type { ResolveEngineRegistryParams } from './types';
import { resolveBackendEngineAdapterResolution, resolveCliEngineRegistry } from './registry';
import { resolveAccountConfiguredAcpLaunch, resolveAccountConfiguredAcpLaunchForAgent, resolveAdmittedConfiguredAcpLaunchForAgent } from './accountConfiguredAcp';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { evaluateExistingSessionAutomationEligibility } from '@happier-dev/agents';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createNativeAgentLaunchPreparationFixture } from './nativeAgentSession.composed.testkit';
import { waitForCondition } from '@/testkit/async/waitFor';
import { withTempDir } from '@/testkit/fs/tempDir';
import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '../../../../../../../apps/ui/sources/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { flushSessionDraft, resetSessionDraftRepositoryForTests } from '../../../../../../../apps/ui/sources/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '../../../../../../../apps/ui/sources/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { buildNewSessionAuthoringDraftFromPersistedDraft, buildSessionSpawnNewInputV2FromAuthoringDraft } from '../../../../../../../apps/ui/sources/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';

// The draft adapters are real UI consumers. Substitute the native platform
// modules at the CLI test boundary.
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('../../../../../../../apps/ui/sources/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../../../../apps/ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});

const mocks = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
}));

vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: mocks.readStoredCredentials,
  readSettings: async () => ({}),
}));

const BACKEND_ID = 'review-bot';
const PROVIDER_SESSION_ID = 'configured-provider-session';
const CUSTOM_ACP_ID = 'custom-acp';
let observedMaterialStatus: 'ready' | 'access_removed' = 'ready';
const runtimeCleanups: Array<() => Promise<void>> = [];
let launchFixture: Awaited<ReturnType<typeof createNativeAgentLaunchPreparationFixture>>;
let homeCatalog: AcpCatalogSnapshotV1 | undefined;

function publishConfiguredCatalog(input: Parameters<typeof commitActiveAcpCatalog>[0]) {
  homeCatalog = input.catalog;
  return commitActiveAcpCatalog(input);
}

async function createContributedRuntimeFixture(definitionId = BACKEND_ID, savedSecretOperationContext?: ResolveEngineRegistryParams['savedSecretOperationContext']) {
  const fixture = await createCustomAcpAdmittedRuntimeFixture();
  runtimeCleanups.push(fixture.dispose);
  const agent = [...fixture.registry.contributes.agentDefinitionsById.values()].find(value => value.identity?.pluginId === PLUGIN_MANIFEST.id);
  if (!agent) throw new Error('The actual activation fixture did not project its Agent');
  const registryParams = {
    backendId: agent.id,
    runtimeRegistry: fixture.registry,
    agentTarget: { kind: 'agent', identity: { pluginId: PLUGIN_MANIFEST.id, localId: CUSTOM_ACP_ID }, definitionId },
    savedSecretOperationContext,
  } satisfies ResolveEngineRegistryParams;
  return { fixture, registryParams };
}

async function createContributedRegistryParams(definitionId = BACKEND_ID, savedSecretOperationContext?: ResolveEngineRegistryParams['savedSecretOperationContext']) {
  return (await createContributedRuntimeFixture(definitionId, savedSecretOperationContext)).registryParams;
}

async function resolveContributedConfiguredRuntime(definitionId = BACKEND_ID, savedSecretOperationContext?: ResolveEngineRegistryParams['savedSecretOperationContext']) {
  const params = await createContributedRegistryParams(definitionId, savedSecretOperationContext);
  const registry = await resolveCliEngineRegistry(params);
  return registry.resolveForBackendId(params.backendId);
}

function createCredentials(): StoredCredentials {
  return {
    token: 'requester-token',
    encryption: null,
  };
}

function writeConfiguredAcpAgentScript(dir: string, fileName = 'configured-acp-agent.mjs', recorded?: {
  initialize: Record<string, unknown>; newSession: Record<string, unknown>;
}): string {
  return writeAcpTestAgentScript({
    dir,
    fileName,
    source: `
      import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      import { fileURLToPath } from 'node:url';

      const here = path.dirname(fileURLToPath(import.meta.url));
      const conversationPath = path.join(here, 'conversation.json');
      const observedPath = path.join(here, 'observed.json');
      const temporaryPath = observedPath + '.' + process.pid + '.tmp';
      const { ACP_SESSION_BASE, CONFIGURED_ACP_EXPANDED, CONFIGURED_ACP_LITERAL, CONFIGURED_ACP_SECRET } = process.env;
      const observed = { pid: process.pid, scriptPath: fileURLToPath(import.meta.url),
        env: { ACP_SESSION_BASE, CONFIGURED_ACP_EXPANDED, CONFIGURED_ACP_LITERAL, CONFIGURED_ACP_SECRET },
        methods: [], loadedSessionIds: [], configurationChanges: [] };
      const persist = () => {
        writeFileSync(temporaryPath, JSON.stringify(observed), 'utf8');
        renameSync(temporaryPath, observedPath);
      };
      persist();

      const decoder = new TextDecoder();
      let buffer = '';
      const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
      const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
      let cancellablePromptId = null;

      process.stdin.on('data', (chunk) => {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const request = JSON.parse(line);
          if (typeof request.method !== 'string') continue;
          observed.methods.push(request.method);
          persist();
          if (request.method === 'initialize') {
            ok(request.id, ${recorded ? JSON.stringify(recorded.initialize) : `{
              protocolVersion: 1,
              agentCapabilities: { loadSession: true },
              authMethods: [],
            }`});
          } else if (request.method === 'session/new') {
            ok(request.id, ${recorded ? JSON.stringify(recorded.newSession) : `{ sessionId: '${PROVIDER_SESSION_ID}',
              modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'review', name: 'Review' }, { id: 'explicit-mode', name: 'Explicit' }] },
              models: { currentModelId: 'provider-default', availableModels: [{ modelId: 'provider-default', name: 'Default' }, { modelId: 'registry-model', name: 'Registry' }, { modelId: 'explicit-model', name: 'Explicit' }] },
            }`});
          } else if (request.method === 'session/set_mode' || request.method === 'session/set_model') {
            observed.configurationChanges.push({ method: request.method, ...request.params });
            persist();
            ok(request.id, {});
          } else if (request.method === 'session/load') {
            observed.loadedSessionIds.push(request.params.sessionId);
            persist();
            if (existsSync(conversationPath)) {
              observed.retainedConversation = JSON.parse(readFileSync(conversationPath, 'utf8'));
              persist();
            }
            ok(request.id, {});
          } else if (request.method === 'session/prompt') {
            const prompt = request.params.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('');
            if (prompt === 'hello configured backend') {
              writeFileSync(conversationPath, JSON.stringify({ prompt, tool: { id: 'configured-read-1', result: 'project facts' } }));
              send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: request.params.sessionId,
                update: { sessionUpdate: 'tool_call_update', toolCallId: 'configured-read-1', status: 'completed',
                  kind: 'read', title: 'Read project', rawInput: { path: 'README.md' },
                  content: [{ type: 'content', content: { type: 'text', text: 'project facts' } }] } } });
            }
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: request.params.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: prompt === 'hello resumed backend' && observed.retainedConversation
                    ? 'configured reply after ' + observed.retainedConversation.prompt + ' and ' + observed.retainedConversation.tool.result
                    : 'configured reply' },
                },
              },
            });
            if (request.params.prompt.some((block) => block.type === 'text' && block.text === 'wait for cancellation')) {
              cancellablePromptId = request.id;
            } else {
              ok(request.id, { stopReason: 'end_turn' });
            }
          } else if (request.method === 'session/cancel') {
            if (cancellablePromptId !== null) {
              ok(cancellablePromptId, { stopReason: 'cancelled' });
              cancellablePromptId = null;
            }
          } else if (request.id !== undefined && request.id !== null) {
            ok(request.id, {});
          }
        }
      });
    `,
  });
}

function readObserved(dir: string): Readonly<{
  pid: number;
  scriptPath: string;
  env: Record<string, string>;
  methods: string[];
  loadedSessionIds: string[];
  retainedConversation?: { prompt: string; tool: { id: string; result: string } };
  configurationChanges: readonly Readonly<{ method: string; sessionId: string; modeId?: string; modelId?: string }>[];
}> {
  return JSON.parse(readFileSync(path.join(dir, 'observed.json'), 'utf8'));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Host disposal owns the configured ACP child process. Proving the exact pid is
 * gone keeps this composed journey from passing while leaking the very process
 * the retired parallel runtime used to own.
 */
async function expectAcpChildExited(pid: number): Promise<void> {
  await waitForCondition(
    () => !isProcessAlive(pid),
    { timeoutMs: 10_000, intervalMs: 25, label: `configured ACP child ${pid} exit` },
  );
}

function setConfiguredAcpAccountSettings(scriptPath: string): void {
  setActiveAccountSettingsSnapshot({
    source: 'network',
    settings: accountSettingsParse({
      schemaVersion: 6,
    }),
    acpCatalog: { status: 'ready', revision: 4, record: AcpCatalogRecordV1Schema.parse({
        v: 1,
        definitions: [{
          id: BACKEND_ID,
          name: BACKEND_ID,
          title: 'Review Bot',
          launch: { kind: 'command', command: process.execPath, args: [scriptPath] },
          env: {
            CONFIGURED_ACP_LITERAL: { t: 'literal', v: 'from-account-declaration' },
            CONFIGURED_ACP_SECRET: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('acp-secret-resource') },
          },
          capabilities: {
            supportsLoadSession: true,
            supportsModes: 'unknown',
            supportsModels: 'unknown',
            supportsConfigOptions: 'unknown',
            promptImageSupport: 'no',
          },
          createdAt: 1,
          updatedAt: 2,
        }],
    }) },
    settingsVersion: 1,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKey(createCredentials()),
    savedSecretCatalogState: 'ready',
    savedSecretResources: [{ resourceId: 'acp-secret-resource', ownerAccountId: 'account-owner', displayName: 'ACP token',
      kind: 'token', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'acp-secret-resource', mode: 'plain',
        content: { v: 1, name: 'ACP token', kind: 'token', value: 'plain-runtime-secret' } }) }],
  });
  homeCatalog = getActiveAccountSettingsSnapshot()?.acpCatalog;
}

function setConfiguredNativeDefaults(defaultMode = 'review', defaultModel = 'registry-model') {
  const active = getActiveAccountSettingsSnapshot()!;
  if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
  publishConfiguredCatalog({ scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
    catalog: { ...active.acpCatalog, revision: 5, record: { ...active.acpCatalog.record,
      definitions: active.acpCatalog.record.definitions.map(definition => ({ ...definition, defaultMode, defaultModel })),
    } } });
}

function createComposedRuntime(resolution: EngineAdapterResolution | null, cwd: string, configuration?: AgentSessionConfigurationSnapshot) {
  if (!resolution) throw new Error('Expected the configured engine adapter');
  const runtime = resolution.engineAdapter.runtimeCore.createExecutionRunBackend({
    cwd, backendId: resolution.backendId, runId: 'configured-host-run',
    controllerOccurrenceId: 'configured-controller', scope: 'session_owned', permissionMode: 'read_only',
    projectLaunchContext: launchFixture.projectLaunchContext,
    ...(configuration ? { configuration } : {}),
    start: { runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
    sessionInteractionHost: {
      machineId: 'machine',
      permissionHandler: createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: resolution.backendId }),
      // Genuine Session transport boundary, matching the incumbent native
      // Session context testkit. All runtime/context/ACP composition is real.
      session: {
        sessionId: 'configured-host-session', getMetadataSnapshot: () => null,
        updateMetadata: vi.fn(async () => {}), updateAgentState: vi.fn(async () => {}),
        enqueueAgentMessageCommitted: vi.fn(async () => ({ persisted: true, delivered: true })),
      },
    },
  });
  if (!runtime) throw new Error('Expected the composed retained Session runtime');
  return runtime;
}

describe('Account-configured ACP composed Session journey', () => {
  beforeEach(async () => {
    await updateMachineRegistration(() => ({ machineId: 'configured-machine' }));
    mocks.readStoredCredentials.mockReset();
    mocks.readStoredCredentials.mockResolvedValue(createCredentials());
    launchFixture = await createNativeAgentLaunchPreparationFixture();
    resetActiveAccountSettingsSnapshotForTests();
    homeCatalog = undefined;
    observedMaterialStatus = 'ready';
    // Genuine Home transport boundaries; admission, hydration, and resource
    // materialization remain real throughout the composed launch.
    const homeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      if (!String(input).endsWith('/v1/features/authenticated')) return homeFetch(input, init);
      return new Response(JSON.stringify(FeaturesResponseSchema.parse({
        features: { teams: { enabled: true } }, capabilities: {},
      })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (String(url).endsWith(ACP_CATALOG_ROWS_ROUTE_V1)) {
        if (homeCatalog?.status !== 'ready') throw new Error('Missing Home catalog fixture');
        return { status: 200, data: { status: 'present', revision: homeCatalog.revision,
          content: { t: 'plain', v: homeCatalog.record } } };
      }
      if (!String(url).endsWith('/v1/account/saved-secrets/resources/materials')) return launchFixture.homeGet(url, config);
      const ref = formatSharedSavedSecretRefV1('acp-secret-resource');
      return { status: 200, data: SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
        resourceId: 'acp-secret-resource', encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'ACP token', kind: 'token',
          ownerAccountId: 'account-owner', revision: observedMaterialStatus === 'ready' ? 1 : 2,
          materialStatus: observedMaterialStatus,
          capabilities: { use: observedMaterialStatus === 'ready', rename: true, rotate: true, manageAccess: true, delete: true } },
        storedContent: observedMaterialStatus === 'ready'
          ? sealSavedSecretResourceStoredContentV1({ resourceId: 'acp-secret-resource', mode: 'plain',
            content: { v: 1, name: 'ACP token', kind: 'token', value: 'plain-runtime-secret' } }) : null,
      }] }) };
    });
  });

  afterEach(async () => {
    for (const dispose of runtimeCleanups.splice(0).reverse()) await dispose();
    resetSessionDraftRepositoryForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('uses each hosted Session baseline for configured references and the native process', async () => {
    await withTempDir('happier-configured-acp-scope-', async dir => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      const active = getActiveAccountSettingsSnapshot()!;
      if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
      publishConfiguredCatalog({ scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog: { ...active.acpCatalog, revision: 5, record: { ...active.acpCatalog.record,
          definitions: active.acpCatalog.record.definitions.map(definition => ({ ...definition, env: {
            ...definition.env, CONFIGURED_ACP_EXPANDED: { t: 'literal' as const, v: '${ACP_SESSION_BASE}' },
          } })),
        } } });
      const admittedSettings = getActiveAccountSettingsSnapshot()!;
      vi.stubEnv('ACP_SESSION_BASE', 'physical-host');
      for (const id of ['first-session', 'second-session']) {
        await runAddedHostedSession({ environment: { ...process.env, ACP_SESSION_BASE: id }, workingDirectory: dir, end() {} }, async () => {
          setActiveAccountSettingsSnapshot(admittedSettings);
          const runtime = createComposedRuntime(await resolveContributedConfiguredRuntime(), dir);
          try {
            await runtime.provisionRuntime();
            expect(readObserved(dir).env).toMatchObject({
              ACP_SESSION_BASE: id, CONFIGURED_ACP_EXPANDED: id,
              CONFIGURED_ACP_LITERAL: 'from-account-declaration', CONFIGURED_ACP_SECRET: 'plain-runtime-secret',
            });
          } finally { await runtime.dispose(); }
          await expectAcpChildExited(readObserved(dir).pid);
        });
      }
    });
  });

  it.each(['none', 'both', 'mode'] as const)('applies saved native defaults through the configured Agent Session composition (explicit override: %s)', async explicit => {
    await withTempDir('happier-configured-acp-defaults-', async dir => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      setConfiguredNativeDefaults();
      const resolution = await resolveContributedConfiguredRuntime();
      const runtime = createComposedRuntime(resolution, dir, explicit !== 'none' ? {
        mode: { value: 'explicit-mode', updatedAtMs: 10 },
        model: { value: explicit === 'both' ? 'explicit-model' : null, updatedAtMs: 10 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
      } : undefined);
      try {
        await runtime.provisionRuntime();
        expect(readObserved(dir).configurationChanges).toEqual([
          { method: 'session/set_mode', sessionId: PROVIDER_SESSION_ID, modeId: explicit !== 'none' ? 'explicit-mode' : 'review' },
          { method: 'session/set_model', sessionId: PROVIDER_SESSION_ID, modelId: explicit === 'both' ? 'explicit-model' : 'registry-model' },
        ]);
      } finally { await runtime.dispose(); }
      await expectAcpChildExited(readObserved(dir).pid);
    });
  });

  it('refuses managed first-use without captured authenticated Machine admission', async () => {
    await withTempDir('happier-acp-foreign-managed-', async dir => {
      setConfiguredAcpAccountSettings('/tmp/unused.mjs');
      vi.stubEnv('HAPPIER_HOME_DIR', dir);
      vi.stubEnv('HAPPIER_PNPM_BIN', path.join(dir, 'missing-pnpm'));
      const active = getActiveAccountSettingsSnapshot()!;
      if (active.acpCatalog?.status !== 'ready') throw new Error('Missing catalog');
      const credentials = { token: 'foreign-requester-token', encryption: null } satisfies StoredCredentials;
      const snapshot = { ...active, scopeKey: resolveAccountSettingsScopeKey(credentials),
        acpCatalog: { ...active.acpCatalog, record: { v: 1 as const, definitions: active.acpCatalog.record.definitions.map(definition => ({
          ...definition, env: {}, launch: { kind: 'npm' as const, package: '@fixture/agent', version: '1.2.3', args: [] },
        })) } } };
      homeCatalog = snapshot.acpCatalog;
      const context = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
        serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true,
      });
      const launch = await resolveAccountConfiguredAcpLaunch(BACKEND_ID, context);
      await expect(launch.resolveHostLaunch({ cwd: dir })).rejects.toMatchObject({
        code: 'ACP_CATALOG_UNAVAILABLE', reason: 'managed-install-account-unavailable',
      });
    });
  });

  it.each([undefined, false, true])('only declares steering when the saved definition selects it (%s)', (supportsInFlightSteer) => {
    const selection = buildConfiguredAcpAgentSelectionV1('alpha');
    const launch = resolveAdmittedConfiguredAcpLaunchForAgent({
      identity: selection.agentTarget.identity, agentTarget: selection.agentTarget,
      facts: { definitionId: 'alpha', backendId: 'alpha', name: 'alpha', title: 'Alpha',
        capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
          supportsConfigOptions: 'unknown', promptImageSupport: 'no',
          ...(supportsInFlightSteer === undefined ? {} : { supportsInFlightSteer }) } },
      readMaterial: async () => { throw new Error('Capability projection needs no launch material'); },
    });
    expect(launch?.sessionCapabilities.delivery.includes('steer')).toBe(supportsInFlightSteer === true);
  });

  it('composes a daemon-admitted definition from its facts, reads launch material only at Open, and refuses another definition', async () => {
    const selection = buildConfiguredAcpAgentSelectionV1('alpha');
    const facts = { definitionId: 'alpha', backendId: 'alpha', name: 'alpha', title: 'Alpha', defaultModel: 'requester/model',
      capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
        supportsConfigOptions: 'unknown', promptImageSupport: 'no' } } as const;
    const material = { command: process.execPath, args: ['alpha.mjs'], env: {}, launchEnv: { REQUESTER_KEY: 'requester-secret' } };
    const daemonReads: string[] = [];
    const admitted = (definitionId: string, answeredDefinitionId = definitionId) => resolveAdmittedConfiguredAcpLaunchForAgent({
      identity: selection.agentTarget.identity, agentTarget: buildConfiguredAcpAgentSelectionV1(definitionId).agentTarget, facts,
      readMaterial: async () => { daemonReads.push(answeredDefinitionId); return { definitionId: answeredDefinitionId, material }; },
    });
    const launch = admitted('alpha');
    expect(launch).toMatchObject({ definitionId: 'alpha', configurationDefaults: { model: 'requester/model' },
      sessionCapabilities: { open: ['create', 'resume'] } });
    expect(daemonReads).toEqual([]);
    const host = await launch!.resolveHostLaunch({ cwd: path.dirname(process.execPath) });
    expect(host).toMatchObject({ command: process.execPath, env: expect.objectContaining({ REQUESTER_KEY: 'requester-secret' }) });
    expect(host.args).toContain('alpha.mjs');
    expect((() => { try { return admitted('beta'); } catch (error) { return error; } })()).toMatchObject({ reason: 'definition-mismatch' });
    await expect(admitted('alpha', 'beta')!.resolveHostLaunch({ cwd: path.dirname(process.execPath) }))
      .rejects.toMatchObject({ reason: 'definition-mismatch' });
  });

  it.each([
    { requester: 'the Machine custodian', actorAccountId: 'machine-owner', reads: true },
    { requester: 'another person', actorAccountId: 'guest', reads: false },
  ])('expands a definition literal from the Machine environment only for its custodian ($requester)', async ({ actorAccountId, reads }) => {
    setConfiguredAcpAccountSettings('/tmp/unused.mjs');
    vi.stubEnv('ACP_OWNER_ONLY_KEY', 'machine-owner-secret');
    const active = getActiveAccountSettingsSnapshot()!;
    if (active.acpCatalog?.status !== 'ready') throw new Error('Missing catalog');
    const credentials = { token: `${actorAccountId}-token`, encryption: null } satisfies StoredCredentials;
    const snapshot = { ...active, scopeKey: resolveAccountSettingsScopeKey(credentials),
      acpCatalog: { ...active.acpCatalog, record: { v: 1 as const, definitions: active.acpCatalog.record.definitions.map(definition => ({
        ...definition, env: { COPIED: { t: 'literal' as const, v: '${ACP_OWNER_ONLY_KEY}' } },
      })) } } };
    homeCatalog = snapshot.acpCatalog;
    const context = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
      machineAdmission: { actorAccountId, custodianAccountId: 'machine-owner' },
      serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true });
    const launch = await resolveAccountConfiguredAcpLaunch(BACKEND_ID, context);
    const outcome = await Promise.resolve(launch.resolveHostLaunch({ cwd: path.dirname(process.execPath) }))
      .then(host => ({ copied: host.env?.COPIED }), (error: unknown) => ({ refused: String(error) }));
    expect(outcome).toEqual(reads ? { copied: 'machine-owner-secret' }
      : { refused: expect.stringContaining('env:COPIED') });
  });

  it('refuses a definition ID that has no declared executable Agent contribution', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const registry = await resolveCliEngineRegistry({ contributes: createResolvedContributionRegistry({}) });
    expect(await registry.resolveForBackendId(BACKEND_ID)).toBeNull();
  });

  it('refuses a selected Agent target paired with another backend before sharing in-flight resolution', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const params = await createContributedRegistryParams();
    const registry = await resolveCliEngineRegistry(params);
    const selected = registry.resolveForBackendId(params.backendId);
    await expect(registry.resolveForBackendId('another-agent')).rejects.toMatchObject({
      code: 'AGENT_TARGET_CONTRIBUTION_MISMATCH',
    });
    expect(await selected).toMatchObject({ backendId: params.backendId });
    await expect(resolveBackendEngineAdapterResolution('another-agent', params)).rejects.toMatchObject({
      code: 'AGENT_TARGET_CONTRIBUTION_MISMATCH',
    });
  });

  it('refuses a direct Session bridge target whose runtime descriptor names another contribution or definition', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const { fixture, registryParams } = await createContributedRuntimeFixture();
    for (const [agentId, definitionId, reason] of [
      [registryParams.backendId, 'another-definition', 'definition-mismatch'],
      ['codex', BACKEND_ID, 'contribution-mismatch'],
    ]) {
      const outcome = await new SessionHostBridge().createSessionRuntime(registryParams.backendId, {
        credentials: createCredentials(), directory: process.cwd(), startedBy: 'terminal',
        agentTarget: registryParams.agentTarget,
        runtimeDescriptorV1: { v: 1, agentId, agent: { definitionId } },
      }, { pluginRuntimeRegistryLease: fixture.lease }).then(async plan => {
        await plan.config.pluginRuntimeRegistryLease?.release();
        return { ok: true };
      }, (error: unknown) => ({
        ok: false,
        code: error instanceof Error && 'code' in error ? error.code : undefined,
        reason: error instanceof Error && 'reason' in error ? error.reason : undefined,
      }));
      expect(outcome).toEqual({
        ok: false, code: 'ACP_CATALOG_UNAVAILABLE', reason,
      });
    }
  });

  it.each([true, false])('publishes the configured owner descriptor through the direct Session bridge (descriptor supplied: %s)', async supplied => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const { fixture, registryParams } = await createContributedRuntimeFixture();
    const runtimeDescriptorV1 = { v: 1, agentId: registryParams.backendId,
      agent: { definitionId: BACKEND_ID, acpSessionId: PROVIDER_SESSION_ID } };
    const outcome = await new SessionHostBridge().createSessionRuntime(registryParams.backendId, {
      credentials: createCredentials(), directory: process.cwd(), startedBy: 'terminal',
      ...(supplied ? { runtimeDescriptorV1 } : { agentTarget: registryParams.agentTarget }),
    }, { pluginRuntimeRegistryLease: fixture.lease }).then(async plan => {
      const descriptor = plan.opts.runtimeDescriptorV1;
      await plan.config.pluginRuntimeRegistryLease?.release();
      return { ok: true, runtimeDescriptorV1: descriptor };
    }, (error: unknown) => ({
      ok: false, code: error instanceof Error && 'code' in error ? error.code : undefined,
    }));
    expect(outcome).toEqual({ ok: true, runtimeDescriptorV1: {
      v: 1,
      agentId: buildQualifiedPluginContributionKey(registryParams.agentTarget.identity),
      agent: { definitionId: BACKEND_ID, ...(supplied ? { acpSessionId: PROVIDER_SESSION_ID } : {}) },
    } });
  });

  it('preserves the selected qualified configured contribution in runtime and Session projections', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const identity = { pluginId: PLUGIN_MANIFEST.id, localId: CUSTOM_ACP_ID };
    const agentId = buildQualifiedPluginContributionKey(identity);
    const agentTarget = { kind: 'agent' as const, identity, definitionId: BACKEND_ID };
    const runtimeDescriptorV1 = { v: 1 as const, agentId,
      agent: { definitionId: BACKEND_ID, acpSessionId: PROVIDER_SESSION_ID } };
    const launch = await resolveAccountConfiguredAcpLaunchForAgent({ identity, agentTarget,
      startupRuntimeDescriptorV1: runtimeDescriptorV1 });
    expect(launch?.sessionProjection.flavor).toBe(agentId);
    expect(launch?.sessionProjection.augmentSessionMetadata({ path: process.cwd(), host: 'fixture', flavor: 'other' }))
      .toMatchObject({ flavor: agentId });
    expect(launch).toMatchObject({ agentTarget, runtimeDescriptorV1, runtimeAuthorityAgentId: agentId });
  });

  it('selects a configured ACP Session for automation using the launched definition', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    const { agentTarget, runtimeDescriptorV1 } = buildConfiguredAcpAgentSelectionV1(BACKEND_ID);
    const launch = await resolveAccountConfiguredAcpLaunchForAgent({
      identity: agentTarget.identity, agentTarget, startupRuntimeDescriptorV1: runtimeDescriptorV1,
    });
    if (!launch) throw new Error('Expected the configured ACP launch');
    const metadata = launch.sessionProjection.augmentSessionMetadata({
      path: process.cwd(), host: 'fixture', runtimeDescriptorV1: launch.runtimeDescriptorV1,
    });
    expect.soft(evaluateExistingSessionAutomationEligibility({ metadata })).toEqual({
      eligible: true, strategy: 'happy_attach', compatBackendId: BACKEND_ID,
    });
    expect(evaluateExistingSessionAutomationEligibility({ metadata: {
      ...metadata,
      runtimeDescriptorV1: { ...runtimeDescriptorV1, agent: { definitionId: 'other-definition' } },
    } })).toEqual({ eligible: false, reasonCode: 'agent_unknown' });
  });

  it('flushes and reopens two definitions before launching each through the same contributed Agent with its own command and environment', async () => {
    await withTempDir('happier-custom-acp-two-definitions-', async (dir) => {
      const firstScript = writeConfiguredAcpAgentScript(dir, 'first.mjs');
      const secondScript = writeConfiguredAcpAgentScript(dir, 'second.mjs');
      setConfiguredAcpAccountSettings(firstScript);
      const active = getActiveAccountSettingsSnapshot()!;
      if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
      const firstDefinition = active.acpCatalog.record.definitions[0]!;
      publishConfiguredCatalog({ scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog: { ...active.acpCatalog, revision: 5, record: { v: 1, definitions: [firstDefinition,
          { ...firstDefinition, id: 'second-definition', name: 'second-definition', launch: { kind: 'command', command: process.execPath, args: [secondScript] },
            env: { CONFIGURED_ACP_LITERAL: { t: 'literal', v: 'second-environment' } } },
        ] } } });
      // New-session draft addresses are UUIDs; a reload drops any other spelling.
      const definitions = [
        [BACKEND_ID, firstScript, 'from-account-declaration', '6f0c5a3e-6a1d-4c36-9d3e-1f6a7b8c9d01'],
        ['second-definition', secondScript, 'second-environment', '6f0c5a3e-6a1d-4c36-9d3e-1f6a7b8c9d02'],
      ] as const;
      const scope = { serverId: 'server-a', accountId: 'account-a' };
      await prepareSessionDraftPersistenceStorage();
      resetSessionDraftRepositoryForTests();
      for (const [definitionId, , , draftId] of definitions) {
        writeNewSessionDraftToRepository({ scope, draftId, draft: {
          input: 'Review this repository', composerAttachments: [], selectedMachineId: 'machine-b', selectedPath: dir,
          entryIntent: 'session', selectedProfileId: null, selectedSecretId: null, agentType: 'codex',
          permissionMode: 'default', acpSessionModeId: null, updatedAt: 10,
          agentTarget: { kind: 'agent', identity: { pluginId: PLUGIN_MANIFEST.id, localId: CUSTOM_ACP_ID }, definitionId },
          backendTarget: { kind: 'backend', backendId: definitionId, configuredBackendId: definitionId },
          executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId: 'machine-b' } },
        } });
        await flushSessionDraft({ scope, address: { kind: 'newSession', draftId } });
      }
      resetSessionDraftRepositoryForTests();
      for (const [definitionId, scriptPath, literal, draftId] of definitions) {
        const reopened = readNewSessionDraftFromRepository({ scope, draftId });
        if (!reopened) throw new Error('Expected the flushed Custom ACP selection');
        const spawn = buildSessionSpawnNewInputV2FromAuthoringDraft({
          draft: buildNewSessionAuthoringDraftFromPersistedDraft(reopened),
          creationKey: `manual:configured-${definitionId}`, permissionMode: 'default', configurationUpdatedAtMs: 10,
        });
        expect(spawn.agentTarget).toEqual({ kind: 'agent',
          identity: { pluginId: PLUGIN_MANIFEST.id, localId: CUSTOM_ACP_ID }, definitionId });
        const params = await createContributedRegistryParams();
        const registry = await resolveCliEngineRegistry({ ...params, agentTarget: spawn.agentTarget });
        const resolution = await registry.resolveForBackendId(params.backendId);
        expect(resolution).toMatchObject({
          runtimeOwner: { selected: { kind: 'plugin_engine', pluginId: 'happier.agent.custom-acp' } } });
        const runtime = createComposedRuntime(resolution, dir);
        try {
          await runtime.provisionRuntime();
          expect(readObserved(dir)).toMatchObject({ scriptPath, env: { CONFIGURED_ACP_LITERAL: literal } });
        } finally { await runtime.dispose(); }
        await expectAcpChildExited(readObserved(dir).pid);
      }
      resetSessionDraftRepositoryForTests();
    });
  }, 40_000);

  it('re-resolves configured launches after a catalog-only update through the retained registry', async () => {
    await withTempDir('happier-configured-acp-catalog-update-', async (dir) => {
    vi.stubEnv('HAPPIER_TEST_CONFIGURED_REGION', 'eu');
    setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir, 'first-acp.mjs'));
    const params = await createContributedRegistryParams();
    const registry = await resolveCliEngineRegistry(params);
    const first = await registry.resolveForBackendId(params.backendId);
    const changedScript = writeConfiguredAcpAgentScript(dir, 'changed-acp.mjs');
    const active = getActiveAccountSettingsSnapshot()!;
    if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
    publishConfiguredCatalog({ scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      catalog: { status: 'ready', revision: 5, record: { ...active.acpCatalog.record,
        definitions: active.acpCatalog.record.definitions.map(definition => ({ ...definition,
          launch: { kind: 'command', command: process.execPath, args: [changedScript] },
          env: {
            CONFIGURED_ACP_LITERAL: { t: 'literal', v: '${HAPPIER_TEST_CONFIGURED_REGION}' },
            CONFIGURED_ACP_SECRET: { t: 'template', template: '{region}:Bearer {key}', vars: {
              region: { t: 'literal', v: '${HAPPIER_TEST_CONFIGURED_REGION}' },
              key: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('acp-secret-resource') },
            } },
          },
        })) } } });
    const second = await registry.resolveForBackendId(params.backendId);
    expect(second?.engineAdapter).not.toBe(first?.engineAdapter);
    expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(1);
    const runtime = createComposedRuntime(second, dir);
    try {
      await runtime.provisionRuntime();
      expect(readObserved(dir)).toMatchObject({ scriptPath: changedScript, env: {
        CONFIGURED_ACP_LITERAL: 'eu', CONFIGURED_ACP_SECRET: 'eu:Bearer plain-runtime-secret',
      } });
    } finally { await runtime.dispose(); }
    await expectAcpChildExited(readObserved(dir).pid);
    });
  });

  it('uses the selected definition resume capability for detached execution runs', async () => {
    setConfiguredAcpAccountSettings('/tmp/custom-acp.mjs');
    async function readDetachedResumeSupport() {
      const resolution = await resolveContributedConfiguredRuntime();
      if (!resolution) throw new Error('Expected the declared Agent runtime');
      const runtime = resolution.engineAdapter.runtimeCore.createExecutionRunBackend({
        cwd: process.cwd(), backendId: resolution.backendId, runId: 'configured-detached-run',
        controllerOccurrenceId: 'configured-controller', callId: 'configured-call', sidechainId: 'configured-sidechain',
        scope: 'detached', permissionMode: 'read_only',
        start: { profileId: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
      });
      if (!runtime) throw new Error('Expected the detached runtime');
      try { return await runtime.readResumeSupport(); }
      finally { await runtime.dispose(); }
    }
    expect(await readDetachedResumeSupport()).toBe(true);
    const active = getActiveAccountSettingsSnapshot()!;
    if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
    publishConfiguredCatalog({ scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      catalog: { status: 'ready', revision: 5, record: { ...active.acpCatalog.record,
        definitions: active.acpCatalog.record.definitions.map(definition => ({
          ...definition, capabilities: { ...definition.capabilities, supportsLoadSession: false },
        })),
      } },
    });
    expect(await readDetachedResumeSupport()).toBe(false);
  });

  it('terminalizes a configured ACP detached launch without requester execution protection', async () => {
    await withTempDir('happier-configured-acp-detached-', async dir => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      const params = await createContributedRegistryParams();
      const registry = await resolveCliEngineRegistry(params);
      const runtime = createExecutionRunRuntime({
        launchAuthority: 'installed_account',
        cwd: dir, backendId: params.backendId,
        backendTarget: { kind: 'configuredAcpBackend', backendId: BACKEND_ID },
        engineRegistry: registry, runId: 'configured-detached-result', controllerOccurrenceId: 'detached-controller',
        callId: 'detached-call', sidechainId: 'detached-sidechain', scope: 'detached', permissionMode: 'read_only',
        start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'request_response' },
      });
      let completion: Promise<void> | undefined;
      let completionCode: string | null | undefined;
      try {
        const { runtimeId } = await runtime.provisionRuntime();
        await expect(runtime.deliverInput(runtimeId, { text: 'hello configured backend' }, { localId: 'detached-input' }))
          .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
        completion = runtime.waitForTurnCompletion!().then(() => { completionCode = null; }, error => {
          completionCode = readExecutionRunErrorCode(error);
        });
        await vi.waitFor(() => expect(completionCode).toBe('agent_isolation_unavailable'));
        expect(existsSync(path.join(dir, 'observed.json'))).toBe(false);
      } finally { await runtime.dispose(); await completion; }
    });
  });

  it('migrates a selected configured execution-run target through the contributed Agent', async () => {
    await withTempDir('happier-custom-acp-selected-run-', async dir => {
      const script = writeConfiguredAcpAgentScript(dir);
      setConfiguredAcpAccountSettings(script);
      const params = await createContributedRegistryParams();
      const registry = await resolveCliEngineRegistry(params);
      const runtime = createExecutionRunRuntime({
        launchAuthority: 'installed_account',
        cwd: dir, backendId: params.backendId,
        backendTarget: { kind: 'configuredAcpBackend', backendId: BACKEND_ID },
        engineRegistry: registry, runId: 'selected-configured-run', controllerOccurrenceId: 'selected-controller',
        scope: 'session_owned', permissionMode: 'read_only',
        projectLaunchContext: launchFixture.projectLaunchContext,
        start: { runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
        sessionInteractionHost: {
          machineId: 'machine',
          permissionHandler: createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: params.backendId }),
          session: {
            sessionId: 'configured-host-session', getMetadataSnapshot: () => null,
            updateMetadata: vi.fn(async () => {}), updateAgentState: vi.fn(async () => {}),
            enqueueAgentMessageCommitted: vi.fn(async () => ({ persisted: true, delivered: true })),
          },
        },
      });
      try {
        await runtime.provisionRuntime();
        expect(readObserved(dir)).toMatchObject({ scriptPath: script, env: { CONFIGURED_ACP_LITERAL: 'from-account-declaration' } });
      } finally { await runtime.dispose(); }
      await expectAcpChildExited(readObserved(dir).pid);
    });
  }, 40_000);

  it('does not cache a configured miss after the Account row adds the backend', async () => {
    setConfiguredAcpAccountSettings('/tmp/new-acp.mjs');
    const active = getActiveAccountSettingsSnapshot()!;
    if (active.acpCatalog?.status !== 'ready') throw new Error('Missing test catalog');
    const record = active.acpCatalog.record;
    const scope = { scopeKey: active.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
    publishConfiguredCatalog({ ...scope, catalog: { status: 'ready', revision: 5, record: { v: 1, definitions: [] } } });
    const params = await createContributedRegistryParams();
    const registry = await resolveCliEngineRegistry(params);
    await expect(registry.resolveForBackendId(params.backendId)).rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE', reason: 'definition-not-found' });
    publishConfiguredCatalog({ ...scope, catalog: { status: 'ready', revision: 6, record } });
    expect(await registry.resolveForBackendId(params.backendId)).toMatchObject({ backendId: params.backendId, provenance: 'first_party' });
  });

  it('resolves the configured runtime from the owning invocation without borrowing the focused Account', async () => {
    await withTempDir('happier-configured-acp-owning-invocation-', async (dir) => {
    const script = writeConfiguredAcpAgentScript(dir);
    setConfiguredAcpAccountSettings(script);
    const captured = getActiveAccountSettingsSnapshot()!;
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials: createCredentials(), snapshot: captured,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true,
    });
    const focusedCredentials: StoredCredentials = { token: 'focused-other-account', encryption: null };
    const focused = { ...captured, scopeKey: resolveAccountSettingsScopeKey(focusedCredentials),
      acpCatalog: { status: 'ready' as const, revision: 1, record: { v: 1 as const, definitions: [] } } };
    setActiveAccountSettingsSnapshot(focused);
    const focusedSnapshot = getActiveAccountSettingsSnapshot();
    mocks.readStoredCredentials.mockResolvedValue(focusedCredentials);
    const params = await createContributedRegistryParams(BACKEND_ID, operationContext);
    const registry = await resolveCliEngineRegistry(params);
    const resolution = await registry.resolveForBackendId(params.backendId);
    expect(resolution).toMatchObject({ backendId: params.backendId, provenance: 'first_party' });
    const runtime = createComposedRuntime(resolution, dir);
    try {
      await runtime.provisionRuntime();
      expect(readObserved(dir)).toMatchObject({ scriptPath: script, env: { CONFIGURED_ACP_SECRET: 'plain-runtime-secret' } });
    } finally { await runtime.dispose(); }
    await expectAcpChildExited(readObserved(dir).pid);
    expect(getActiveAccountSettingsSnapshot()).toBe(focusedSnapshot);
    });
  });

  it('creates, stops, and resumes the configured ACP boundary fixture with its recorded native advertisement', async () => {
    await withTempDir('happier-configured-acp-composed-create-', async (dir) => {
      // Actual OpenCode 1.19.0 ACP results from qa-a-acp-alpha on r1112u.
      // Its real turn failed, so tool and load responses below remain constructed.
      const recorded = JSON.parse(readFileSync(new URL(
        '../../../acp/testkit/opencode119.producerFrames.json', import.meta.url,
      ), 'utf8')) as { initialize: Record<string, unknown>; newSession: Record<string, unknown> };
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir, 'configured-acp-agent.mjs', recorded));

      const resolution = await resolveContributedConfiguredRuntime(BACKEND_ID);
      expect(resolution?.agent.identity).toEqual({ pluginId: PLUGIN_MANIFEST.id, localId: CUSTOM_ACP_ID });

      const runtime = createComposedRuntime(resolution, dir);
      expect(runtime.interaction?.capabilities.open).toEqual(['create', 'resume']);
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = runtime.subscribeRuntimeEvents?.((event) => { events.push(event); });
      try {
        const { runtimeId } = await runtime.provisionRuntime();
        await runtime.deliverInput(runtimeId, { text: 'hello configured backend' }, { localId: 'configured-input-1' });
        await waitForCondition(
          () => events.some((event) => event.kind === 'turn-complete'),
          { timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP turn-complete' },
        );
        const observed = readObserved(dir);
        expect(observed.methods.filter((method) => method === 'session/prompt')).toHaveLength(1);
        expect(observed.env.CONFIGURED_ACP_LITERAL).toBe('from-account-declaration');
        expect(observed.env.CONFIGURED_ACP_SECRET).toBe('plain-runtime-secret');
        expect(observed.methods).toContain('session/new');
        expect(observed.methods).not.toContain('session/load');

        expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-start', startedBy: 'host' }));
        expect(events.filter(event => event.kind === 'input-accepted')).toEqual([
          expect.objectContaining({ inputIds: ['configured-input-1'] }),
        ]);
        expect(events.some(event => event.kind === 'input-custody-unknown')).toBe(false);
        expect(
          events.filter((event) => event.kind === 'provider-session-id'),
        ).toEqual([expect.objectContaining({ providerSessionId: PROVIDER_SESSION_ID })]);
        expect(
          events
            .filter((event): event is Extract<AgentSessionRuntimeEvent, { kind: 'message-delta' }> => (
              event.kind === 'message-delta'
            ))
            .map((event) => event.text)
            .join(''),
        ).toContain('configured reply');
        expect(events).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'tool-call', toolCallId: 'configured-read-1' }),
          expect.objectContaining({ kind: 'tool-result', toolCallId: 'configured-read-1' }),
        ]));
        expect(JSON.parse(readFileSync(path.join(dir, 'conversation.json'), 'utf8'))).toEqual({
          prompt: 'hello configured backend', tool: { id: 'configured-read-1', result: 'project facts' },
        });
        await runtime.deliverInput(runtimeId, { text: 'wait for cancellation' }, { localId: 'configured-stop-input' });
        await waitForCondition(() => events.filter(event => event.kind === 'input-accepted').length === 2, {
          timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP Stop input accepted',
        });
        await runtime.cancel(runtimeId);
        await waitForCondition(() => events.some(event => event.kind === 'turn-cancelled'), {
          timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP Stop settled',
        });
      } finally {
        await runtime.dispose();
        unsubscribe?.();
      }
      expect(events.filter((event) => ['turn-complete', 'turn-failed', 'turn-cancelled'].includes(event.kind))).toEqual([
        expect.objectContaining({ kind: 'turn-complete' }),
        expect.objectContaining({ kind: 'turn-cancelled', cause: 'user' }),
      ]);
      await expectAcpChildExited(readObserved(dir).pid);
      setConfiguredNativeDefaults('build', 'ollama/qwen2.5:3b');
      const resumed = createComposedRuntime(await resolveContributedConfiguredRuntime(BACKEND_ID), dir);
      const resumedEvents: AgentSessionRuntimeEvent[] = [];
      const stopResumed = resumed.subscribeRuntimeEvents?.(event => { resumedEvents.push(event); });
      try {
        const { runtimeId } = await resumed.provisionRuntime({ resumeRuntimeId: PROVIDER_SESSION_ID });
        await resumed.deliverInput(runtimeId, { text: 'hello resumed backend' }, { localId: 'configured-resume-input' });
        await waitForCondition(() => resumedEvents.some(event => event.kind === 'turn-complete'), {
          timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP retained turn-complete',
        });
        expect(readObserved(dir)).toMatchObject({
          loadedSessionIds: [PROVIDER_SESSION_ID],
          retainedConversation: { prompt: 'hello configured backend', tool: { id: 'configured-read-1', result: 'project facts' } },
          // Both requested defaults are already current in the recorded advertisement.
          configurationChanges: [],
        });
        expect(readObserved(dir).methods).not.toContain('session/new');
        expect(resumedEvents).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'message-delta', text: 'configured reply after hello configured backend and project facts' }),
          expect.objectContaining({ kind: 'turn-complete' }),
        ]));
      } finally {
        await resumed.dispose();
        stopResumed?.();
      }
      await expectAcpChildExited(readObserved(dir).pid);
    });
  }, 40_000);

  it.each([
    ['plain-runtime-secret', PROVIDER_REDACTION_REPLACEMENT],
    ['clear-text-fixture', 'clear-text-fixture'],
  ])('projects transcript text after admitting an ACP environment template (%#)', async (text, expected) => {
    await withTempDir('happier-configured-acp-template-', async dir => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      const catalog = getActiveAccountSettingsSnapshot()!.acpCatalog;
      if (catalog?.status !== 'ready') throw new Error('Expected ready configured catalog');
      catalog.record.definitions[0]!.env = {
        CONFIGURED_ACP_SECRET: { t: 'template', template: '{prefix} {key}', vars: {
          prefix: { t: 'literal', v: 'clear-text-fixture' },
          key: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('acp-secret-resource') },
        } },
      };
      const launch = await resolveAccountConfiguredAcpLaunch(BACKEND_ID);
      const admitted = await launch.admitLaunch({ cwd: dir });
      expect(admitted.material.launchEnv.CONFIGURED_ACP_SECRET).toBe('clear-text-fixture plain-runtime-secret');
      const redaction = createProviderRedactionLease({ values: [...admitted.secretValues] });
      try {
        expect(redaction.redact(text)).toBe(expected);
      } finally {
        redaction.close();
      }
    });
  });

  it('refuses a configured launch after Home revokes its template credential without a local notification', async () => {
    await withTempDir('happier-configured-acp-revoked-launch-', async (dir) => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      const catalog = getActiveAccountSettingsSnapshot()!.acpCatalog;
      if (catalog?.status !== 'ready') throw new Error('Expected ready configured catalog');
      catalog.record.definitions[0]!.env = { CONFIGURED_ACP_SECRET: {
        t: 'template', template: 'Bearer {key}', vars: {
          key: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('acp-secret-resource') },
        },
      } };
      const runtime = createComposedRuntime(await resolveContributedConfiguredRuntime(BACKEND_ID), dir);
      const active = getActiveAccountSettingsSnapshot()!;
      const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
      expect(active.savedSecretResources?.[0]?.materialStatus).toBe('ready');
      expect(getActiveAccountSettingsSnapshot()?.acpCatalog).toBe(active.acpCatalog);
      expect(getActiveAccountSettingsSnapshotLifetimeToken()).toBe(lifetimeToken);
      observedMaterialStatus = 'access_removed';
      try {
        await expect(runtime.provisionRuntime()).rejects.toMatchObject({ code: 'saved_secret_resolution_failed' });
        expect(existsSync(path.join(dir, 'observed.json'))).toBe(false);
      } finally {
        await runtime.dispose();
      }
    });
  }, 40_000);

  it('resumes a configured ACP Session natively through one provider load and no replay re-import', async () => {
    await withTempDir('happier-configured-acp-composed-resume-', async (dir) => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      setConfiguredNativeDefaults();

      const runtime = createComposedRuntime(await resolveContributedConfiguredRuntime(BACKEND_ID), dir);
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = runtime.subscribeRuntimeEvents?.((event) => { events.push(event); });
      try {
        const { runtimeId } = await runtime.provisionRuntime({ resumeRuntimeId: PROVIDER_SESSION_ID });
        await runtime.deliverInput(runtimeId, { text: 'hello resumed backend' }, { localId: 'resumed-input' });
        await waitForCondition(() => events.some((event) => event.kind === 'turn-complete'), {
          timeoutMs: 15_000, intervalMs: 10, label: 'resumed configured ACP turn-complete',
        });
        const observed = readObserved(dir);
        expect(observed.loadedSessionIds).toEqual([PROVIDER_SESSION_ID]);
        expect(observed.methods).not.toContain('session/new');
        expect(observed.configurationChanges).toEqual([]);
      } finally {
        await runtime.dispose();
        unsubscribe?.();
      }
      expect(events.filter((event) => ['turn-complete', 'turn-failed', 'turn-cancelled'].includes(event.kind))).toEqual([
        expect.objectContaining({ kind: 'turn-complete' }),
      ]);
      await expectAcpChildExited(readObserved(dir).pid);
    });
  }, 40_000);

  it('cancels one provider-observed configured ACP turn after exact input acceptance', async () => {
    await withTempDir('happier-configured-acp-composed-cancel-', async (dir) => {
      setConfiguredAcpAccountSettings(writeConfiguredAcpAgentScript(dir));
      const runtime = createComposedRuntime(await resolveContributedConfiguredRuntime(BACKEND_ID), dir);
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = runtime.subscribeRuntimeEvents?.((event) => { events.push(event); });
      try {
        const { runtimeId } = await runtime.provisionRuntime();
        await runtime.deliverInput(runtimeId, { text: 'wait for cancellation' }, { localId: 'cancelled-input' });
        await waitForCondition(() => events.some((event) => event.kind === 'message-delta'), {
          timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP output before cancel',
        });
        await runtime.cancel(runtimeId);
        await waitForCondition(() => events.some((event) => event.kind === 'turn-cancelled'), {
          timeoutMs: 15_000, intervalMs: 10, label: 'configured ACP turn-cancelled',
        });
        expect(events.filter(event => event.kind === 'input-accepted')).toEqual([
          expect.objectContaining({ inputIds: ['cancelled-input'] }),
        ]);
        expect(events.some(event => event.kind === 'input-custody-unknown')).toBe(false);
        expect(readObserved(dir).methods.filter((method) => method === 'session/prompt')).toHaveLength(1);
      } finally {
        await runtime.dispose();
        unsubscribe?.();
      }
      expect(events.filter((event) => ['turn-complete', 'turn-failed', 'turn-cancelled'].includes(event.kind))).toEqual([
        expect.objectContaining({ kind: 'turn-cancelled', cause: 'user' }),
      ]);
      await expectAcpChildExited(readObserved(dir).pid);
    });
  }, 40_000);
});
