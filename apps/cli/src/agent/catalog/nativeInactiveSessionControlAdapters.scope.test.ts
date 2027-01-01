import axios, { AxiosHeaders } from 'axios';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Headers, Response, fetch as providerFetch } from 'undici';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerMachineSessionGoalRpcHandlers } from '@/api/machine/rpcHandlers.sessionGoals';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandler } from '@/api/rpc/types';
import { buildRecoveryIntentFromUsageLimitIssue } from '@/session/usageLimitRecoveryControls/buildUsageLimitRecoveryIntent';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { bindInactiveSessionControlLaunchScope, type ResolveInactiveSessionControlLaunchScope } from '@/daemon/spawn/inactiveSessionControlLaunchScope';
import { prepareInactiveSessionControlLaunchScope } from '@/daemon/spawn/prepareInactiveSessionControlLaunchScope';
import { createCodexForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import { openReleasedPresetForSessionFixture, releasedPresetSessionMetadata } from '@/daemon/testkit/releasedPresetSessionFixture';
import { createAdmittedPluginRuntimeFixture, retireAdmittedPluginRuntimeRegistry } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AIBackendProfileSchema, deriveSessionCreationTagV1, SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { generateConnectedServiceMaterializationIdentityV1 } from '@/daemon/connectedServices/materialization/identity';
import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { createCodexNativeAppServerClient } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/client';
import { OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL, OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL } from '../../../../../packages/plugins/codex/src/agent/auth/services/quota/rateLimitResetCreditsClient';
import { routeSessionGoalControl } from '@/session/goalControls/sessionGoalControlRouter';
import type { SessionCatalogControlAdapterParams } from '@/session/catalogControls/sessionCatalogControlTypes';
import { createNativeInactiveGoalAdapter, createNativeInactiveCatalogAdapter, createNativeInactiveUsageAdapter } from './nativeInactiveSessionControlAdapters';
import { rawSession, metadata, commonRouteParams } from './nativeInactiveSessionControlAdapters.testkit';

// Keep the daemon's HTTP host and SDK services real. Replace only the network.
vi.mock('undici', async importOriginal => ({ ...await importOriginal<typeof import('undici')>(), fetch: vi.fn() }));

type ScopedInactiveFixture = Readonly<{
  goal: ReturnType<typeof createNativeInactiveGoalAdapter>;
  catalog: ReturnType<typeof createNativeInactiveCatalogAdapter>;
  usage: ReturnType<typeof createNativeInactiveUsageAdapter>;
  inputFor(profile: string): SessionCatalogControlAdapterParams;
  consumeNativeResetCredit(options?: Readonly<{ retirePluginDuringRedeem: boolean }>): Promise<unknown>;
  quotaProbeCount(): Promise<number>;
  set(profile: string, reportScopeError?: boolean): Promise<unknown>;
  resumeGoal(profile: string): Promise<unknown>;
  setStoppedGoal(profile: string, useNativeLogin?: boolean): Promise<unknown>;
  signOutNativeLogin(): Promise<void>;
  homeFor(profile: string): string | undefined;
  editReleasedRole(role: RoleArtifactV1['runsAs']): void;
  removeReleasedPreset(): void;
  retireAccountAfterNextAdmission(): void;
  retireAccountDuringNativePreparation(): void;
}>;

async function createScopedInactiveFixture(useReleasedSession = false, compareProfileFormats = false): Promise<ScopedInactiveFixture & Readonly<{ dispose(): Promise<void> }>> {
    const root = await createTempDir('inactive-daemon-goal-scope-');
    const hostHome = join(root, '.codex');
    await mkdir(hostHome);
    const resetWindow = Math.floor(Date.now() / 1_000) + 60;
    const quotaProbes = join(root, 'quota-probes');
    const debited = join(hostHome, 'fixture-credit-debited');
    const script = join(root, 'native.cjs');
    // Third-party native process boundary. All host admission, plugin activation,
    // invocation services, controls, RPC codecs, Exec and persistence stay real.
    await writeFile(script, `
      #!/usr/bin/env node
      const fs = require('node:fs'), path = require('node:path');
      if (process.argv.includes('--version')) { process.stdout.write('codex-cli 0.162.1\\n'); process.exit(0); }
      if (process.argv[2] === 'features') {
        if (fs.existsSync(${JSON.stringify(join(root, 'retire-after-probe'))}))
          fs.writeFileSync(${JSON.stringify(join(root, 'account-retired'))}, 'retired');
        process.exit(0);
      }
      if (process.argv[2] === 'login' && process.argv[3] === 'status') {
        process.exit(fs.existsSync(${JSON.stringify(join(root, "native-signed-out"))}) ? 1 : 0);
      }
      const file = path.join(process.env.CODEX_HOME || ${JSON.stringify(hostHome)}, 'goal.json');
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const m = JSON.parse(line); if (m.id === undefined) return;
        let result = {};
        if (m.method === 'account/read') result = { account: null, requiresOpenaiAuth: true };
        if (m.method === 'thread/goal/set') {
          const goal = { ...m.params, createdAt: 1776272400, updatedAt: 1776272460,
            tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0, scopeProfile: process.env.SCOPE_PROFILE };
          goal.sqlitePinned = process.argv.includes('sqlite_home="' + process.env.CODEX_SQLITE_HOME + '"');
          fs.writeFileSync(file, JSON.stringify(goal)); result = { goal };
        }
        if (m.method === 'thread/goal/get') result = { goal: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
        if (m.method === 'plugin/list') result = [{ id: 'plugin://' + path.dirname(file), name: path.dirname(file), installed: true, enabled: true }];
        if (m.method === 'account/rateLimits/read') {
          fs.appendFileSync(${JSON.stringify(quotaProbes)}, '.');
          result = { primary: { usedPercent: fs.existsSync(file) || fs.existsSync(${JSON.stringify(debited)}) ? 10 : 100,
            resetsAt: ${resetWindow} } };
        }
        if (m.method === 'thread/goal/clear') fs.rmSync(file, { force: true });
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
      });
    `.trimStart());
    await chmod(script, 0o755);
    vi.stubEnv('HAPPIER_CODEX_PATH', script);
    vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', process.execPath);
    vi.stubEnv('HAPPIER_EXPERIMENTAL_CODEX_APP_SERVER', '1');
    vi.stubEnv('OPENAI_API_KEY', undefined);
    vi.stubEnv('CODEX_API_KEY', undefined);
    const account = await createCodexForegroundConnectedAccountFixture(['a', 'b']);
    const requesterCredentials = useReleasedSession
      ? { ...account.credentials, token: 'retained-requester-token' }
      : account.credentials;
    const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: account.runtimeOptions });
    await account.dependenciesFor(admitted.registry, root);
    const homes = new Map<string, string>();
    const profiles = ['a', 'b'].map(id => ({ v: 2 as const, id: `launch-${id}`, name: `Launch ${id}`,
      extraEnvironmentVariables: [{ name: 'SCOPE_PROFILE', value: id }, { name: 'CODEX_SQLITE_HOME', value: join(root, `sqlite-${id}`) }],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1 }));
    const reservedName = 'CODEX_API_KEY';
    const storedProfiles = compareProfileFormats ? [
      AIBackendProfileSchema.parse({ id: profiles[0]!.id, name: profiles[0]!.name, createdAt: 1, updatedAt: 1,
        environmentVariables: [...profiles[0]!.extraEnvironmentVariables, { name: reservedName, value: 'fixture-only' }],
      }),
      { ...profiles[1]!, envVarRequirements: [{ name: reservedName, kind: 'config' as const, required: false }] },
    ] : profiles;
    const rawSettings = {
      connectedServicesProviderStateSharingSettingsV1: { v: 1,
        defaults: { configMode: 'isolated', stateMode: 'isolated' }, byAgentId: {}, acknowledgedRisksByAgentId: {} },
    };
    // An observed empty role-overrides row list reads through to the opened Settings source.
    const snapshot = { source: 'network' as const, rawSettings, settings: { ...accountSettingsParse(rawSettings), profiles: storedProfiles },
      settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(requesterCredentials) };
    const correspondenceFor = (id: string) => SessionCreationCorrespondenceV1Schema.parse({
      v: 1, sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: `scope-${id}` }),
      recipe: { execution: { machineId: 'machine-local', directory: { kind: 'path', path: root } },
        organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        modelSelection: null, profileId: `launch-${id}`, requestedPermissionMode: null,
        agentModeId: null, configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
        terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null },
    });
    const releasedPreset = useReleasedSession
      ? await openReleasedPresetForSessionFixture(true, join(root, 'sqlite-b'))
      : undefined;
    let retainedCatalog = releasedPreset?.profileCatalog;
    let retainedProfiles = releasedPreset?.profilesSnapshot;
    const inputFor = (profile: string) => ({ ...commonRouteParams(profile), cwd: root, sessionMachineId: 'machine-local',
      token: requesterCredentials.token, credentials: requesterCredentials,
      rawSession: { ...rawSession(profile), path: root },
      metadata: { ...metadata(), path: root, ...(releasedPreset && profile === 'b'
        ? { ...releasedPresetSessionMetadata, path: root }
        : { sessionCreationCorrespondenceV1: correspondenceFor(profile) }),
        connectedServiceMaterializationIdentityV1: generateConnectedServiceMaterializationIdentityV1(),
        connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
          source: 'connected', selection: 'profile', profileId: profile,
        } } },
      } });
    let admissionError: unknown;
    let accountCurrent = true;
    const retainedRole = releasedPreset?.roleArtifact;
    const operation = retainedRole ? createInvocationSavedSecretOperationContextV1({
      credentials: requesterCredentials, snapshot, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      isCurrent: async () => accountCurrent,
    }) : undefined;
    let role = retainedRole?.role;
    let roleRevision = 1;
    if (retainedRole) {
      // The opened row and Role are produced by the released conversion. Serve
      // the Role through the same Home HTTP contract used by goal, usage and plugin controls.
      const currentGet = vi.mocked(axios.get).getMockImplementation();
      if (!currentGet) throw new Error('The Home fixture did not install its HTTP boundary');
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1 }) };
        }
        if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
          return { status: 200, data: { status: 'listed', rows: [] } };
        }
        if (path === '/v2/account/settings') {
          return { status: 200, data: { content: { t: 'plain', v: rawSettings }, version: snapshot.settingsVersion } };
        }
        if (path !== `/v1/artifacts/${encodeURIComponent(retainedRole.artifactId)}`) return currentGet(url, config);
        if (config?.headers?.Authorization !== `Bearer ${requesterCredentials.token}`) {
          throw new Error('The released Role is private to the Session requester');
        }
        if (!role) throw new Error('The released Role was not retained');
        return { status: 200, data: { id: retainedRole.artifactId, ownerAccountId: 'retained-owner',
          access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          header: encodePlainArtifactStoredContent(buildRoleArtifactHeaderV1(role)),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }),
          headerVersion: 1, bodyVersion: roleRevision, seq: roleRevision, createdAt: 1, updatedAt: roleRevision,
        } };
      });
    }
    let retireAfterAdmission = false;
    let retireDuringNativePreparation = false;
    const resolveScope: ResolveInactiveSessionControlLaunchScope = async input => {
      try {
        const scope = await prepareInactiveSessionControlLaunchScope(input, {
          credentials: requesterCredentials, api: account.api, activeServerDir: join(root, 'server'),
          ...(operation ? { savedSecretOperationContext: operation } : {}),
          connectedServicesMaterializationBaseDir: join(root, 'materialized'),
          readAccountSettingsSnapshot: () => retainedCatalog && input.adapterParams.sessionId === 'b'
            ? { ...snapshot, profileCatalog: retainedCatalog }
            : snapshot,
          readAccountLaunchProfiles: async () => {
            const profileCatalog = input.adapterParams.sessionId === 'b' ? retainedCatalog : undefined;
            return {
              ...(profileCatalog && retainedProfiles ? retainedProfiles : readProfilesFromAccountSettings(snapshot.settings)),
              artifactsById: new Map(),
              profileCatalog: profileCatalog ?? { status: 'ready', source: 'legacy', authority: 'inactive', records: [],
                diagnostics: [], referenceGuardRevision: 'absent', control: null, controlRevision: 'absent' },
            };
          },
          connectedServiceRefreshCoordinator: null, connectedAccountsOwner: account.owner,
          activatePurposeBindings: account.owner.activatePurposeBindings,
          qualifiedConnectedAccountApi: { listAccounts: request => listQualifiedConnectedAccountsV4({ token: account.credentials.token, ...request }),
            async readGroup() { throw new Error('No group selected'); } },
          processEnv: { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: hostHome },
          connectedAccountRequestAuthRegistry: account.requestAuthRegistry, connectedAccountRequestAuthHttpPort: 43123,
          async assertCurrent() {
            if (input.adapterParams.credentials?.token !== requesterCredentials.token
              || !accountCurrent || existsSync(join(root, 'account-retired'))) throw new Error('requester_session_not_current');
          },
        });
        if (retireAfterAdmission) accountCurrent = false;
        if (retireDuringNativePreparation) {
          await writeFile(join(root, 'retire-after-probe'), 'armed');
          // Codex probe answers are held per binary; a changed binary is probed again.
          await appendFile(script, '\n');
        }
        homes.set(input.adapterParams.sessionId, scope.environment.CODEX_HOME!);
        return scope;
      } catch (error) { admissionError = error; throw error; }
    };
    const unbind = bindInactiveSessionControlLaunchScope(resolveScope);
    const dependencies = { acquireRuntimeRegistryLease: async () => {
      const lease = admitted.controller.tryAcquireRuntimeRegistry();
      if (!lease) throw new Error('Fixture runtime retired');
      return lease;
    } };
    const goal = createNativeInactiveGoalAdapter({ agentId: 'codex', native: { get: true, set: true, clear: true }, dependencies });
    const usage = createNativeInactiveUsageAdapter({ agentId: 'codex', native: { checkNow: true, consumeResetCredit: true }, dependencies });
    return {
        goal, usage, inputFor, homeFor: profile => homes.get(profile),
        editReleasedRole(runsAs) {
          if (!role) throw new Error('The fixture has no released Role');
          role = { ...role, runsAs };
          roleRevision += 1;
        },
        removeReleasedPreset() {
          if (!retainedCatalog) throw new Error('The fixture has no released catalog');
          retainedCatalog = { ...retainedCatalog, records: [] };
          retainedProfiles = readProfilesFromAccountSettings(snapshot.settings, undefined, undefined, retainedCatalog);
        },
        retireAccountAfterNextAdmission() { retireAfterAdmission = true; },
        retireAccountDuringNativePreparation() { retireDuringNativePreparation = true; },
        catalog: createNativeInactiveCatalogAdapter({ agentId: 'codex', native: { vendorPlugins: true, skills: false }, dependencies }),
        async quotaProbeCount() { return existsSync(quotaProbes) ? (await readFile(quotaProbes)).length : 0; },
        async consumeNativeResetCredit(options) {
          await writeFile(join(hostHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt',
            tokens: { access_token: 'fixture-stopped-token', account_id: 'fixture-stopped-account' } }));
          vi.mocked(providerFetch).mockImplementation(async (url, init) => {
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe('Bearer fixture-stopped-token');
            expect(headers.get('ChatGPT-Account-Id')).toBe('fixture-stopped-account');
            if (String(url) === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL && init?.method === 'GET') {
              return Response.json({ available_count: 1, credits: [{ id: 'fixture-credit', status: 'available' }] });
            }
            if (String(url) === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL && init?.method === 'POST') {
              if (!(init.body instanceof Uint8Array)) throw new Error('Missing redeem payload');
              expect(JSON.parse(new TextDecoder().decode(init.body))).toEqual({
                redeem_request_id: `fixture-stopped-account:${Math.round(resetWindow / 300)}:reset-credit`,
              });
              await writeFile(debited, 'debited', { flag: 'wx' });
              if (options?.retirePluginDuringRedeem) {
                await retireAdmittedPluginRuntimeRegistry({
                  controller: admitted.controller,
                  registry: admitted.registry,
                  happyHomeDir: admitted.happyHomeDir,
                });
              }
              return Response.json({ code: 'reset', windows_reset: 1 });
            }
            throw new Error(`Unexpected provider request ${init?.method} ${String(url)}`);
          });
          const sessionId = 'native-credit';
          return await usage.consumeResetCredit!({ ...commonRouteParams(sessionId), cwd: root, sessionMachineId: 'machine-local',
            token: account.credentials.token, credentials: account.credentials, rawSession: { ...rawSession(sessionId), path: root },
            metadata: { ...metadata(), path: root }, issueFingerprint: 'stopped-limit' });
        },
        async set(profile, reportScopeError = true) {
          admissionError = undefined;
          const result = await routeSessionGoalControl({ ...inputFor(profile), operation: 'set',
            request: { objective: `paused-${profile}`, status: 'paused' }, resumeInactiveWithInitialGoal: false,
            resolveAdapter: async () => goal });
          if (reportScopeError && admissionError) throw admissionError;
          return result;
        },
        async signOutNativeLogin() { await writeFile(join(root, 'native-signed-out'), 'signed out'); },
        async setStoppedGoal(profile, useNativeLogin) {
          const sessionId = 'c123456789012345678901234';
          await updateMachineRegistration(() => ({ machineId: 'machine-local' }));
          const input = inputFor(profile);
          const session = { ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain' as const,
            metadata: JSON.stringify({ ...input.metadata,
              ...(useNativeLogin ? { connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'native' },
              } } } : {}),
            }) };
          const get = vi.mocked(axios.get);
          const previousGet = get.getMockImplementation()!;
          get.mockImplementation(async (url, config) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') {
              return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            return previousGet(url, config);
          });
          const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
          registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: {
            registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
              handlers.set(method, async raw => handler(raw as TRequest));
            },
          }, deps: { readStoredCredentials: async () => requesterCredentials, currentMachineId: 'machine-local',
            stageWorkStateMutation: async () => {} } });
          const restoreHttp = installAxiosRequestMethodAdapter();
          try {
            return await handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_SET)!({
              sessionId, objective: 'Retained Goal', status: 'paused',
            });
          } finally {
            restoreHttp();
            get.mockImplementation(previousGet);
          }
        },
        async resumeGoal(profile) {
          const signal = new AbortController();
          const scope = await resolveScope({ agentId: 'codex', runtimeRegistryLease: admitted.lease, adapterParams: inputFor(profile), signal: signal.signal });
          try {
            const actor = admitted.registry.agentRuntimesByAgentId.get('codex');
            if (!actor) throw new Error('Current native Agent unavailable');
            const { nativeOperation, ...launchScope } = scope;
            if (nativeOperation) throw new Error('Expected a launch without native isolation');
            const services = await admitted.registry.createAgentInvocationServices({
              pluginId: actor.pluginId, pluginVersion: actor.pluginVersion, agentId: 'codex',
              occurrenceId: actor.occurrenceId, correlationId: `resume-${profile}`, cwd: root,
              ...launchScope, signal: signal.signal, isOccurrenceCurrent: actor.isCurrent,
            });
            const client = await createCodexNativeAppServerClient({ exec: services.exec, cwd: root, processEnv: scope.environment });
            try {
              await client.request('thread/resume', { threadId: 'thread-1' });
              return await client.request('thread/goal/get', { threadId: 'thread-1' });
            } finally { await client.dispose(); }
          } finally { signal.abort(); await scope.dispose(); }
        },
      async dispose() {
        unbind();
        try { await account.cleanup(); }
        finally {
          try { await admitted.dispose(); }
          finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); await removeTempDir(root); }
        }
      },
    };
}

describe('admitted inactive daemon launch scope', () => {
  let fixture: Awaited<ReturnType<typeof createScopedInactiveFixture>> | undefined;
  beforeEach(async () => {
    fixture = await createScopedInactiveFixture();
    for (const profile of ['a', 'b']) {
      await expect(fixture.set(profile)).resolves.toMatchObject({ status: 'applied' });
    }
  });
  afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

  it('guides a stopped Goal to an available Connected Account', async () => {
    const current = fixture!;
    await expect(current.setStoppedGoal('b')).resolves.toMatchObject({ status: 'applied' });
    const get = vi.mocked(axios.get);
    const previousGet = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      const response = await previousGet(url, config);
      if (new URL(String(url)).pathname !== '/v4/connect/qualified/accounts') return response;
      if (!response || typeof response !== 'object' || !('data' in response)) throw new Error('Expected the qualified account list response');
      const data = QualifiedConnectedAccountListResponseV4Schema.parse(response.data);
      return { ...response, data: { ...data, accounts: data.accounts.filter(row => row.ref.accountId !== 'b') } };
    });
    try {
      await expect(current.setStoppedGoal('b')).resolves.toMatchObject({
        ok: false, errorCode: 'connected_service_profile_missing', error: expect.stringMatching(/select a profile/i),
      });
    } finally {
      get.mockImplementation(previousGet);
    }
  });

  it('guides a stopped Goal to sign in or use its selected Connected Account', async () => {
    const current = fixture!;
    await current.signOutNativeLogin();
    await expect(current.setStoppedGoal('a')).resolves.toMatchObject({ status: 'applied' });
    await expect(current.setStoppedGoal('a', true)).resolves.toMatchObject({
      ok: false, errorCode: 'agent_signed_out', error: expect.stringMatching(/sign in.*codex/i),
      details: { agentId: 'codex' },
    });
  });

  it.each([
    { state: 'reconnect', code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired, retryable: false },
    { state: 'expires during admission', code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialRefreshUnavailable, retryable: true },
  ])('reports when the selected Goal credential $state', async ({ state, code, retryable }) => {
    const current = fixture;
    const home = current?.homeFor('a');
    if (!current || !home) throw new Error('Admitted native home unavailable');
    const before = await readFile(join(home, 'goal.json'), 'utf8');
    const currentGet = vi.mocked(axios.get).getMockImplementation();
    if (!currentGet) throw new Error('The Home fixture did not install its HTTP boundary');
    const expiresAt = Date.now() + 1_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt - 1);
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      const response = await currentGet(url, options);
      if (new URL(String(url)).pathname !== '/v4/connect/qualified/accounts') return response;
      if (!response || typeof response !== 'object' || !('data' in response)) throw new Error('Expected the qualified account list response');
      const listed = QualifiedConnectedAccountListResponseV4Schema.parse(response.data);
      if (retryable) clock.mockReturnValue(expiresAt);
      return { ...response, data: { ...listed, accounts: listed.accounts.map(profile => profile.ref.accountId !== 'a'
        ? profile : state === 'reconnect' ? { ...profile, status: 'needs_reauth' } : { ...profile, expiresAt }) } };
    });
    try {
      await expect(current.set('a', false)).resolves.toMatchObject({
        ok: false, errorCode: code, retryable, details: { uxDiagnostic: {
          code, profileId: 'a', serviceId: 'happier.agent.codex/openai-codex', retryable,
        } },
      });
      expect(await readFile(join(home, 'goal.json'), 'utf8')).toBe(before);
      await expect(current.set('b')).resolves.toMatchObject({ status: 'applied' });
    } finally {
      vi.mocked(axios.get).mockImplementation(currentGet);
      clock.mockRestore();
    }
  });

  it('uses admitted inactive daemon scope so same-thread Resume sees Set and two profiles remain isolated', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    for (const profile of ['a', 'b']) {
      await expect(fixture.resumeGoal(profile)).resolves.toMatchObject({ goal: { objective: `paused-${profile}`, scopeProfile: profile, sqlitePinned: true } });
    }
    expect(fixture.homeFor('a')).not.toBe(fixture.homeFor('b'));
    await expect(fixture.goal.getGoal!(fixture.inputFor('a'))).resolves.toMatchObject({ workState: { items: [{ title: 'paused-a' }] } });
  });

  it('uses the admitted inactive scope for catalog and usage facets', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    await expect(fixture.catalog.listVendorPlugins!(fixture.inputFor('b'))).resolves.toMatchObject({
      vendorPlugins: [{ name: fixture.homeFor('b') }],
    });
    await expect(fixture.usage.checkNow!(fixture.inputFor('b'))).resolves.toMatchObject({ status: 'ready' });
  });

  it('identifies the stopped Check Now launch input that was refused before probing quota', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    const input = fixture.inputFor('b');
    await expect(fixture.usage.checkNow!({ ...input, cwd: '' })).resolves.toMatchObject({
      ok: false, errorCode: 'inactive_agent_launch_scope_missing_directory',
    });
    await expect(fixture.usage.checkNow!({ ...input, metadata: { ...input.metadata, connectedServices: { v: 99 } } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'inactive_agent_launch_scope_invalid_connected_services' });
    expect(await fixture.quotaProbeCount()).toBe(0);
  });

  it('spends one reset credit from the stopped Session launch home and refuses a real Connected Account binding', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    vi.mocked(providerFetch).mockReset();
    await expect(fixture.usage.consumeResetCredit!({ ...fixture.inputFor('b'), issueFingerprint: 'connected-limit' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'codex_reset_credit_connected_account' });
    expect(await fixture.quotaProbeCount()).toBe(0);
    expect(providerFetch).not.toHaveBeenCalled();

    await expect(fixture.consumeNativeResetCredit()).resolves.toMatchObject({ status: 'ready' });
    expect(await fixture.quotaProbeCount()).toBe(2);
    expect(vi.mocked(providerFetch).mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'POST']);
  });

  it('preserves the stopped Session reset result when the plugin retires during redemption', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    vi.mocked(providerFetch).mockReset();
    await expect(fixture.consumeNativeResetCredit({ retirePluginDuringRedeem: true })).resolves.toMatchObject({
      status: 'waiting', diagnostic: { code: 'codex_usage_limit_probe_failed' },
    });
    expect(await fixture.quotaProbeCount()).toBe(1);
    expect(vi.mocked(providerFetch).mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'POST']);
  });

  it('refuses native effects when the Account retires after scope preparation', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    const home = fixture.homeFor('a');
    if (!home) throw new Error('Admitted native home unavailable');
    const before = await readFile(join(home, 'goal.json'), 'utf8');
    fixture.retireAccountAfterNextAdmission();
    await expect(fixture.goal.setGoal!({ ...fixture.inputFor('a'),
      request: { objective: 'Must remain unlaunched after retirement', status: 'paused' },
    })).resolves.toMatchObject({ ok: false });
    expect(await readFile(join(home, 'goal.json'), 'utf8')).toBe(before);
  });

  it('rechecks Account authority after the native probe and before the unqualified control process launches', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    const home = fixture.homeFor('a');
    if (!home) throw new Error('Admitted native home unavailable');
    const before = await readFile(join(home, 'goal.json'), 'utf8');
    fixture.retireAccountDuringNativePreparation();
    await expect(fixture.goal.setGoal!({ ...fixture.inputFor('a'),
      request: { objective: 'Must remain unlaunched after native probe', status: 'paused' },
    })).resolves.toMatchObject({ ok: false });
    expect(await readFile(join(home, 'goal.json'), 'utf8')).toBe(before);
  });

  it('isolates inactive Clear across profiles and refuses an unadmitted stored binding', async () => {
    if (!fixture) throw new Error('Scope fixture unavailable');
    await expect(fixture.goal.clearGoal!(fixture.inputFor('a'))).resolves.toMatchObject({ status: 'applied' });
    await expect(fixture.resumeGoal('a')).resolves.toEqual({ goal: null });
    await expect(fixture.goal.getGoal!(fixture.inputFor('b'))).resolves.toMatchObject({ workState: { items: [{ title: 'paused-b' }] } });
    await expect(fixture.goal.getGoal!(fixture.inputFor('missing-profile'))).resolves.toMatchObject({
      ok: false, errorCode: 'profile_launch_unavailable',
    });
    const corrupt = fixture.inputFor('a');
    await expect(fixture.goal.getGoal!({ ...corrupt, metadata: { ...corrupt.metadata, connectedServices: { v: 99 } } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'inactive_agent_launch_scope_invalid_connected_services' });
  });
});


it('uses the selected Profile format before enabling inactive Session effects', async () => {
  const fixture = await createScopedInactiveFixture(false, true);
  try {
    // Same native binding, one legacy declaration and one V2 config declaration of the same key.
    await expect(fixture.set('a')).resolves.toMatchObject({ status: 'applied' });
    await expect(fixture.resumeGoal('a')).resolves.toMatchObject({ goal: { objective: 'paused-a', scopeProfile: 'a' } });
    await expect(fixture.set('b')).rejects.toMatchObject({ code: 'inactive_agent_launch_scope_unavailable',
      cause: { errorCode: 'INVALID_ENVIRONMENT_VARIABLES', errorMessage: expect.stringContaining('CODEX_API_KEY') },
    });
    expect(fixture.homeFor('b')).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
});

it('keeps stopped-Session goal, usage and plugin controls after converting a released Preset', async () => {
  const fixture = await createScopedInactiveFixture(true);
  try {
    await expect(fixture.set('b')).resolves.toMatchObject({ status: 'applied' });
    await expect(fixture.resumeGoal('b')).resolves.toMatchObject({
      goal: { objective: 'paused-b', scopeProfile: '  release-b  ' },
    });
    await expect(fixture.catalog.listVendorPlugins!(fixture.inputFor('b'))).resolves.toMatchObject({
      vendorPlugins: [{ name: fixture.homeFor('b') }],
    });
    await expect(fixture.usage.checkNow!(fixture.inputFor('b'))).resolves.toMatchObject({ status: 'ready' });
    fixture.editReleasedRole({ kind: 'background_run', intent: 'agent' });
    await expect(fixture.set('b', false)).resolves.toMatchObject({
      ok: false, errorCode: 'role_runs_as_mismatch', status: 'unavailable',
      diagnostic: { code: 'role_runs_as_mismatch' }, retryable: false,
    });
    fixture.removeReleasedPreset();
    const refused = await fixture.set('b', false);
    expect(refused, `stopped Preset deletion: ${JSON.stringify(refused)}`).toMatchObject({ ok: false, errorCode: 'profile_launch_unavailable',
      details: { profileRefusal: { profileId: releasedPresetSessionMetadata.profileId, reason: 'profile_resume_unavailable' } },
    });
  } finally {
    await fixture.dispose();
  }
});
