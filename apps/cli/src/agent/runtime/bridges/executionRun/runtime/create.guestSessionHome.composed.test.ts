import { join } from 'node:path';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

// The daemon's control route is another process; it answers with the real home preparation or a lent account's home.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
  readBroughtAgents: vi.fn<typeof import('@/daemon/controlClient')['readExecutionRunBroughtAgents']>(async () => ({ brought: null })),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  readExecutionRunBroughtAgents: daemon.readBroughtAgents,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import { findCatalogEntry } from '@/agent/catalog/registry';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { configuration } from '@/configuration';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createExecutionRunRequesterHomePreparer } from '@/daemon/connectedServices/runs/requesterHome';
import { REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV } from '@/daemon/sessionEncryption/requesterSessionCustody';
import { createRequesterSessionCredentialCustody, readRequesterSessionCredentialsForChild } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { AcpCatalogDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers';
import { resolveAccountSettingsScopeKeyForAccount } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { ExecutionRunHostBridge } from '../ExecutionRunHostBridge';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';
import type { ExecutionRunProviderLaunchRequest } from './providerLaunch';

const AGENTS = [['opencode', 'XDG_DATA_HOME'], ['codex', 'CODEX_HOME'], ['claude', 'CLAUDE_CONFIG_DIR']] as const;
const OPENAI_CODEX_ACCOUNT_SERVICE_ID = 'happier.agent.codex/openai-codex';

/**
 * The Session's process is signed in as its person, so its background Run is that person's own work. Only the
 * daemon's private file names whose computer it is. Real: that file, the plugins' home declarations, the home
 * preparation and the Run's launch environment. The Agent itself is the boundary.
 */
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [
    'happier.agent.codex', 'happier.agent.claude', 'happier.agent.opencode'] } });
}, 120_000);
afterAll(async () => { await runtime?.dispose(); });

const materialized = () => join(configuration.activeServerDir, 'run-homes');
const lentBindings = { v: 2, bindingsByServiceId: {
  [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'connected', selection: 'profile', profileId: 'lent' } } } as const;
beforeEach(() => {
  daemon.prepare.mockReset().mockImplementation(async input => {
    const env = input.requesterHome
      ? (await createExecutionRunRequesterHomePreparer({ activeServerDir: configuration.activeServerDir, readIsolation: () => undefined,
        resolveBaseDir: async () => materialized() })({ runKey: input.runId, agentId: input.agentId as CatalogAgentId,
        parentSessionId: 'session', sessionDirectory: input.cwd }))!.env
      : { CODEX_HOME: '/lent-account/codex-home' };
    return { ok: true, result: { activationId: 'activation', env, connectedServicesBindings: input.connectedServices,
      ...(input.requesterHome ? {} : { producedConnectedAccountPurposes: ['primary'] }) } } as never;
  });
});
afterEach(() => { vi.unstubAllEnvs(); });

type RunInput = Readonly<{
  agentId: string;
  computerOwner: string;
  encryptionMode?: 'plain' | 'e2ee';
  lent?: true;
  ownProvider?: true;
  ownAgent?: true;
  reviewRequesterAccountId?: string;
}>;

async function provisionRun(input: RunInput) {
  const { agentId } = input;
  const sessionId = `session-${agentId}-${input.computerOwner}-${input.encryptionMode}-${input.lent}`;
  const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir, sessionId,
    attribution: { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'machine', installationId: 'installation' },
    credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`, encryption: null },
    homeServerIdentityId: 'srv_home',
    machineAdmission: { custodianAccountId: input.computerOwner, role: 'use', encryptionMode: input.encryptionMode ?? 'plain' } });
  const environment = { ...process.env,
    ...Object.fromEntries(AGENTS.map(([, home]) => [home, undefined])), HOME: '/computer-owner', CHOSEN_BY_THE_PERSON: 'dummy-value',
    [REQUESTER_SESSION_ID_ENV]: sessionId, [REQUESTER_SESSION_CREDENTIAL_FILE_ENV]: custody.path };
  const credentials = input.ownAgent ? await runInHostedSessionScope({ environment },
    () => readRequesterSessionCredentialsForChild(custody.path)) : null;
  if (input.ownAgent && !credentials) throw new Error('Requester custody was not opened');
  const catalogAccount = credentials ? createInvocationSavedSecretOperationContextV1({
    credentials, snapshot: null, serverHttpBaseUrl: configuration.serverUrl, isCurrent: async () => true,
  }) : undefined;
  const stopped = new Error('Stopped at the Agent boundary');
  let launch: ReturnType<typeof buildLaunchEnvironment> | undefined;
  let chosenProvider: ExecutionRunProviderLaunchRequest | undefined;
  const suppliedAgents: unknown[] = [];
  const resolution = { backendId: agentId, agentId, provenance: 'first_party', backend: { id: agentId, agentId },
    agent: { id: agentId, provenance: 'first_party', catalogEntry: findCatalogEntry(agentId as CatalogAgentId) },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      launch = buildLaunchEnvironment(options);
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const options = { cwd: configuration.happyHomeDir,
    runId: `run-${sessionId}`, backendId: agentId, permissionMode: 'default',
    ...(catalogAccount ? {
      backendTarget: { kind: 'configuredAcpBackend' as const, backendId: 'mine' },
      resolveAccountSettingsSnapshot: Object.assign(async () => null, { readOperationContext: () => catalogAccount }),
    } : {}),
    ...(input.ownProvider ? { backendTarget: { kind: 'builtInAgent' as const, agentId }, modelSelection: ProviderBoundModelRefSchema.parse({
      agentTargetKey: `agent:happier.agent.${agentId}/${agentId}`, providerConnectionId: 'pc_own', modelId: 'own-model' }),
      resolveAccountSettingsSnapshot: Object.assign(async () => null, { admittedAccountScopeKey: resolveAccountSettingsScopeKeyForAccount('guest') }),
      // The daemon has the guest's connection and opens it for this Session.
      providerLaunch: { prepareLaunch: async (request: ExecutionRunProviderLaunchRequest) => {
        chosenProvider = request;
        if (request.expectedAccountSettingsScopeKey !== resolveAccountSettingsScopeKeyForAccount('guest')) {
          throw Object.assign(new Error('Provider Account changed'), { code: 'provider_authorization_changed' });
        }
        if (request.selection?.modelId !== 'own-model') throw new Error('No matching Provider model in the Session Account');
        throw stopped;
      } } }
      : { connectedServices: input.lent ? lentBindings : null }),
    start: { intent: input.reviewRequesterAccountId ? 'review' as const : 'delegate' as const, retentionPolicy: 'ephemeral' as const },
    engineRegistry: { resolveForBackendId: async () => resolution,
      resolveForAgentTarget: async (...[, , supplied]: Parameters<ResolvedCliEngineRegistry['resolveForAgentTarget']>) => { suppliedAgents.push(supplied); return resolution; },
      contributions: input.ownProvider ? runtime.registry.contributes
        : { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry };
  const run = (() => {
    const accountId = input.reviewRequesterAccountId;
    if (!accountId) return createExecutionRunRuntime({ ...options, launchAuthority: 'installed_account', scope: 'session_owned' });
    const manager = new ExecutionRunHostBridge({ cwd: options.cwd, machineId: 'machine', parentProvider: 'codex', sendAcp: async () => {} });
    onTestFinished(() => manager.dispose());
    const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'review-admission', binding: {
      accountId, custodianAccountId: input.computerOwner, actionId: 'review.start',
      accountEncryptionMode: input.encryptionMode, authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'srv_home', machineId: 'machine', installationId: 'installation', requestId: 'review-request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      ...(input.encryptionMode === 'e2ee' ? { restrictedReviewStartCodec: true } : {}),
    } });
    // The attached start has already been accepted. Exercise its host-owned runtime factory and the real Provider preparation.
    manager['runs'].set(options.runId, { runId: options.runId, callId: 'call', sidechainId: 'sidechain', sessionId,
      backendId: agentId, backendTarget: { kind: 'builtInAgent', agentId }, depth: 0, instructions: '',
      intent: 'review', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1, executionAuthorization, admittedAccountId: accountId, resumeHandle: null });
    return manager['createExecutionRunRuntime'](options);
  })();
  const failure: unknown = await runInHostedSessionScope({ environment },
    () => run.provisionRuntime().then(() => null, (error: unknown) => error));
  return { failure, stopped, launch, chosenProvider, suppliedAgents };
}

async function openRun(input: RunInput) {
  const { failure, stopped, launch } = await provisionRun(input);
  expect(failure).toBe(stopped);
  if (!launch) throw new Error('The Agent boundary was not reached');
  return launch.values;
}

it.each(AGENTS.flatMap(([agentId, home]) => (['plain', 'e2ee'] as const).map(encryptionMode => ({ agentId, home, encryptionMode }))))(
  "starts $agentId in a guest's background Run in a home of its own ($encryptionMode Account)", async ({ agentId, home, encryptionMode }) => {
    const values = await openRun({ agentId, computerOwner: 'computer-owner', encryptionMode });
    expect(values[home]?.startsWith(materialized())).toBe(true);
    // What the guest set for the Session keeps working in its Runs.
    expect(values).toHaveProperty('CHOSEN_BY_THE_PERSON');
  });

it.each(AGENTS)("starts %s in the ordinary home when the computer is the person's own", async (agentId, home) => {
  const values = await openRun({ agentId, computerOwner: 'guest' });
  expect(values[home]).toBeUndefined();
  expect(values.HOME).toBe('/computer-owner');
  expect(daemon.prepare).not.toHaveBeenCalled();
});

it("keeps a guest's background Run on the account lent to it", async () => {
  expect(await openRun({ agentId: 'codex', computerOwner: 'computer-owner', lent: true })).toMatchObject({ CODEX_HOME: '/lent-account/codex-home' });
  expect(daemon.prepare).toHaveBeenCalledTimes(1);
});

it.each([
  { person: 'a guest whose device sent it', computerOwner: 'computer-owner', brought: true },
  { person: 'a guest whose device sent none', computerOwner: 'computer-owner', brought: false },
  { person: "the computer's owner", computerOwner: 'guest', brought: false },
])("starts the own Agent of $person in a Session's Run", async ({ computerOwner, brought }) => {
  const definition = AcpCatalogDefinitionV1Schema.parse({ id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command', command: '/guest/mine' }, env: {}, createdAt: 1, updatedAt: 1 });
  daemon.readBroughtAgents.mockReset().mockResolvedValue({ brought: brought ? { accountId: 'guest', agents: [{ definition, secretEnvironment: { MINE_KEY: 'mine-key' } }] } : null });
  const { failure, stopped, launch, suppliedAgents } = await provisionRun({ agentId: 'codex', computerOwner, ownAgent: true });
  expect(failure).toMatchObject({ message: stopped.message });
  // Without one the Run reads the Account its Session is signed in with, as before.
  expect(suppliedAgents).toEqual([brought ? { definition, accountId: 'guest' } : undefined]);
  // The key reaches only this Agent's process.
  expect(launch?.values.MINE_KEY).toBe(brought ? 'mine-key' : undefined);
  expect(process.env.MINE_KEY).toBeUndefined();
  // A person's own computer reads their Account itself.
  expect(daemon.readBroughtAgents).toHaveBeenCalledTimes(computerOwner === 'guest' ? 0 : 1);
});

it("says why a guest's own Agent could not be fetched, not that it is missing", async () => {
  daemon.readBroughtAgents.mockReset().mockResolvedValue({ ok: false, errorCode: 'connected_service_run_materialization_unavailable', errorMessage: 'The daemon is stopping' });
  const { failure, suppliedAgents } = await provisionRun({ agentId: 'codex', computerOwner: 'computer-owner', ownAgent: true });
  expect(failure).toMatchObject({ message: 'The daemon is stopping', executionRunErrorCode: 'connected_service_run_materialization_unavailable' });
  expect(suppliedAgents).toEqual([]);
});

/** Only the Home's answers are made up: this person's Settings and their default account for one more purpose of Codex. */
function answerAsHome(mode: 'plain' | 'e2ee') {
  const scope = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex', contributions: runtime.registry.contributes })
    ?.authorizedPurposes.find(({ serviceRefs }) => serviceRefs[0] && !serviceRefs[0].localId.startsWith('openai-codex'));
  const service = scope?.serviceRefs[0];
  if (!scope || !service) throw new Error('Codex declares no other purpose');
  const home = vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v2/account/settings') return { status: 200,
      data: { version: 7, content: mode === 'plain' ? { t: 'plain', v: {} } : { t: 'encrypted', c: 'sealed' } } };
    if (path.endsWith('/currentness')) return { status: 200, data: { mode, version: 1, settingsVersion: 7,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain',
      v: { key: 'purposes', value: { v: 1, bindings: [{ purpose: scope.purpose, target: { kind: 'group', service, groupId: 'own-group' } }] } } } } };
    return { status: 404, data: { error: 'unsupported' } };
  });
  onTestFinished(() => home.mockRestore());
  return { [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'group', groupId: 'own-group' } };
}

it("starts a guest's background Run on the Provider they chose although their default accounts can't be read there", async () => {
  answerAsHome('e2ee');
  const { failure, stopped, chosenProvider } = await provisionRun({ agentId: 'codex', computerOwner: 'computer-owner', encryptionMode: 'e2ee', ownProvider: true });
  expect(failure).toBe(stopped);
  expect(chosenProvider?.connectedServices).toBeNull();
});

it('keeps the default accounts a plain guest has for other purposes beside the Provider they chose', async () => {
  const defaults = answerAsHome('plain');
  const { failure, stopped, chosenProvider } = await provisionRun({ agentId: 'codex', computerOwner: 'computer-owner', ownProvider: true });
  expect(failure).toBe(stopped);
  expect(chosenProvider?.connectedServices?.bindingsByServiceId).toMatchObject(defaults);
});

it.each(['plain', 'e2ee'] as const)("opens the chosen Provider for an attached Review in the guest's own Session (%s)", async encryptionMode => {
  answerAsHome(encryptionMode);
  const base = { agentId: 'codex', computerOwner: 'computer-owner', encryptionMode, ownProvider: true } as const;
  const { failure, stopped, chosenProvider } = await provisionRun({ ...base, reviewRequesterAccountId: 'guest' });
  expect(failure).toBe(stopped);
  expect(chosenProvider?.selection).toMatchObject({ providerConnectionId: 'pc_own', modelId: 'own-model' });

  const otherGuest = await provisionRun({ ...base, reviewRequesterAccountId: 'another-guest' });
  expect(otherGuest.failure).toMatchObject({ code: 'provider_authorization_changed' });
  expect(otherGuest.chosenProvider?.expectedAccountSettingsScopeKey).toBe(resolveAccountSettingsScopeKeyForAccount('another-guest'));
});
