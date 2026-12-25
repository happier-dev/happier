import axios from 'axios';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedAccountCatalogRowReadResponseV1Schema, CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountProfileV4Schema, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { readMultiProviderPoolSwitchV1 } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { applyModelIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { MultiProviderPoolPinV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import type { ApiClient } from '@/api/api';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { recoverMultiProviderPoolForSession } from '@/daemon/connectedServices/runtimeAuth/recoverMultiProviderPoolForSession';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import * as persistence from '@/persistence';
import { resolveCurrentProviderSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDeferred } from '@/testkit/async/deferred';
import type { ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import type { MultiProviderPoolSourceExhaustion } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';

/**
 * The transition's TARGET connected-service binding, through the real
 * spawn-defaulting owner (`resolveSessionSpawnConnectedServicesDefaultsPayload`).
 *
 * Only Home HTTP, credential storage and the recipient Team catalog read are
 * substituted. The admitted Agent catalog, settings bootstrap and purpose-row
 * opener run for real.
 * The owner's own decisions — default projection, Team currentness, typed
 * refusal — run for real, so a Team default that no longer resolves must reach
 * the coordinator as the owner's typed refusal (lane 10 child 02 §11.6 "no
 * silent native fallback"), before the source runtime is touched.
 */

const { runSessionAgentTransition } = await import('./sessionAgentTransitionCoordinator');
type SessionAgentTransitionDeps =
  import('./sessionAgentTransitionCoordinator').SessionAgentTransitionDeps;
const {
  buildTransitionRequest,
  createTransitionDepsHarness,
  overrideOrdinaryTransitionTransport,
  CLAUDE_SOURCE_METADATA,
  TEST_LOCAL_ID,
  TEST_SESSION_ID,
} = await import('./sessionAgentTransitionTestkit');
const { resolveSessionSpawnConnectedServicesDefaultsPayload } =
  await import('@/session/services/spawnConnectedServicesDefaults');
const { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } =
  await import('@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn');
const TEST_CREDENTIALS = { token: `header.${Buffer.from(JSON.stringify({ sub: 'recipient-account' })).toString('base64url')}.signature`, encryption: null } as const;
let CODEX_PURPOSE: QualifiedConnectedAccountPurposeV1;
const CODEX_SERVICE = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const TEAM_SELECTION = {
  source: 'team_resource' as const,
  resourceId: 'resource-a',
  deliveryMode: 'brokered' as const,
};

let hasTeamDefault = true;
let destinationAccounts: QualifiedConnectedAccountProfileV4[];
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
  const scope = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex',
    contributions: runtime.registry.contributes })?.authorizedPurposes.find(scope => scope.serviceRefs[0]?.localId === 'openai-codex');
  if (!scope) throw new Error('Admitted Codex purpose is unavailable');
  CODEX_PURPOSE = scope.purpose;
});
afterAll(async () => { await runtime?.dispose(); });

function buildTeamCatalog(resources: readonly Record<string, unknown>[]) {
  return {
    serverId: 'home-a',
    accountId: 'recipient-account',
    resources,
  } as never;
}

const CURRENT_TEAM_RESOURCE = {
  id: 'resource-a', teamId: 'team-a', displayName: 'Shared Codex account',
  resourceRevision: 7, readiness: { kind: 'available' as const }, recoveryAction: null,
  mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
  sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
  connectedServiceSelections: [TEAM_SELECTION],
  sourcePresentation: { kind: 'connected_service' as const, service: CODEX_SERVICE },
};

const SOURCE_BOUND = {
  ...CLAUDE_SOURCE_METADATA,
  connectedServices: {
    v: 1,
    bindingsByServiceId: {
      'claude-subscription': { source: 'connected', selection: 'profile', profileId: 'team' },
    },
  },
  connectedServicesUpdatedAt: 11,
  connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_source', createdAt: 1, source: 'first_spawn' } satisfies ConnectedServiceMaterializationIdentityV1,
};

function readSealedMetadata(currentView: unknown): Record<string, unknown> {
  const view = currentView as { metadataCiphertext?: unknown };
  return JSON.parse(String(view.metadataCiphertext)) as Record<string, unknown>;
}

function createHarness(input: Readonly<{
  readTeamCatalog: (teamIds: readonly string[]) => Promise<unknown>;
}>) {
  const captured: { currentView: unknown; teamCredentialBindings: unknown; divider?: Parameters<SessionAgentTransitionDeps['applySessionAgentTransitionCutover']>[0]['divider'] } = {
    currentView: null,
    teamCredentialBindings: undefined,
  };
  const readTeamCatalog = vi.fn(async ({ teamIds }: { teamIds: readonly string[] }) =>
    await input.readTeamCatalog(teamIds));
  const harness = createTransitionDepsHarness({
    // The Home's cutover route is the network boundary; what the daemon sends
    // it is the observable contract.
    applySessionAgentTransitionCutover: vi.fn(async (request: Parameters<SessionAgentTransitionDeps['applySessionAgentTransitionCutover']>[0]) => {
      captured.currentView = request.currentView;
      captured.teamCredentialBindings = request.teamCredentialBindings;
      captured.divider = request.divider;
      return { ok: true as const, dividerSeq: 77 };
    }) as unknown as SessionAgentTransitionDeps['applySessionAgentTransitionCutover'],
    resolveSpawnConnectedServicesDefaults: resolveSessionSpawnConnectedServicesDefaultsPayload,
    createTeamCredentialResourceCatalogResolver: () =>
      readTeamCatalog as unknown as ReturnType<
        SessionAgentTransitionDeps['createTeamCredentialResourceCatalogResolver']
      >,
  });
  harness.setMetadata({ ...SOURCE_BOUND });
  return { harness, captured, readTeamCatalog };
}

beforeEach(() => {
  resetInMemoryAccountSettingsContextForTests();
  hasTeamDefault = true;
  destinationAccounts = [];
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(TEST_CREDENTIALS);
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v2/account/settings') return { status: 200,
      data: { content: { t: 'plain', v: {} }, version: 9 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 9 }) };
    if (path === '/v4/connect/qualified/accounts') return { status: 200, data: { service: CODEX_SERVICE, accounts: destinationAccounts } };
    if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) return { status: 200,
      data: ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 3,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: hasTeamDefault ? [{
          purpose: CODEX_PURPOSE,
          target: { kind: 'team_resource', service: CODEX_SERVICE, teamId: 'team-a', selection: TEAM_SELECTION },
        }] : [] } } } }) };
    return { status: 404, data: { error: 'unsupported' } };
  });
});
afterEach(() => { vi.restoreAllMocks(); resetInMemoryAccountSettingsContextForTests(); });

/**
 * A connected-service binding is Agent-scoped: it names a `serviceId` the
 * SOURCE Agent's catalog declares, so the cutover never carries it. Carried in
 * the predecessor tree, `openai-codex` survived a switch to `claude`, the
 * daemon spawn-preflighted the wrong service's credential and the target died
 * with the Session already committed to it.
 */
describe('runSessionAgentTransition — the target binding comes from the one spawn-defaulting owner', () => {
  it.each(['automatic', 'manual', 'missing', 'restricted', 'stale', 'cancelled', 'cancelled-during-source-read', 'cancelled-before-write', 'cancelled-on-conflict-refresh', 'permission-denied', 'team-denied', 'team-admitted', 'team-model-blocked', 'team-quota-blocked', 'team-quota-blocked-with-personal-sibling', 'cutover-denied'] as const)('uses the pinned qualified group through requester custody for %s', async scenario => {
    const groupExists = scenario !== 'missing';
    const teamMember = scenario.startsWith('team-');
    const sourceService = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
    const sourceServiceId = 'happier.agent.claude/claude-subscription';
    const sourceAgent = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude } as const;
    const targetAgent = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
    const targetEffort = { optionId: 'reasoning_effort', valueId: 'high' };
    const sourceModelRef = { agentTargetKey: buildBackendTargetKeyV2(sourceAgent), providerConnectionId: null, modelId: 'claude-test' };
    const pin = { v: 1, activeLegIndex: 0,
      ...(scenario === 'restricted' ? { callerInputConstraints: { permissionModes: null, models: [sourceModelRef] } } : {}),
      ...(scenario === 'permission-denied' ? { credentialInputConstraints: { permissionModes: ['plan'], models: null } } : {}),
      pool: { id: 'my-pool', label: 'My pool', models: [[
      { agentTarget: sourceAgent, modelId: 'claude-test' },
      { agentTarget: targetAgent, modelId: 'gpt-test', effort: targetEffort },
      ...(scenario === 'team-admitted' ? [{ agentTarget: targetAgent, modelId: 'gpt-next' }] : []),
    ]], legs: [
      { group: { service: sourceService, groupId: 'source' } },
      { group: { service: CODEX_SERVICE, groupId: 'target' },
        fallback: { agentTarget: targetAgent, modelId: 'unused-fallback' } },
      ...(scenario === 'team-admitted' ? [{ group: { service: CODEX_SERVICE, groupId: 'next' } }] : []),
    ] } } satisfies MultiProviderPoolPinV1;
    const sourceMetadata = applyModelIntentSessionMetadata({ ...SOURCE_BOUND, multiProviderPoolPinV1: pin, connectedServices: {
      v: 2, bindingsByServiceId: { [sourceServiceId]: { source: 'connected', selection: 'group', groupId: 'source' } },
    } }, { v: 1, updatedAt: 1, selection: sourceModelRef });
    hasTeamDefault = false;
    vi.mocked(persistence.readStoredCredentials).mockResolvedValue({ ...TEST_CREDENTIALS, token: 'daemon-local-bearer' });
    const snapshot = await bootstrapAccountSettingsContext({ credentials: TEST_CREDENTIALS,
      mode: 'blocking', publication: 'invocation', deps: { applySideEffects: () => undefined } });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: TEST_CREDENTIALS,
      snapshot, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true });
    const personalMember = { v: 1, priority: 2, enabled: true, state: {}, createdAt: 1, updatedAt: 1, connectedAccountId: 'dest-login' };
    const teamQuotaBlocked = scenario === 'team-quota-blocked' || scenario === 'team-quota-blocked-with-personal-sibling';
    const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service: CODEX_SERVICE, groupId: 'target' },
      incarnation: 'target-group-row', displayName: 'Target group',
      policy: { v: 2, strategy: 'priority', autoSwitch: scenario === 'team-admitted' },
      activeConnectedAccountId: teamMember ? null : 'dest-login',
      ...(teamMember ? { activeTeamCredentialMemberKey: 'borrowed' } : {}),
      generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, priority: 1, enabled: true, state: scenario === 'team-model-blocked'
        ? { modelUnavailableUntilMsByModelId: { 'gpt-test': 10_000 } }
        : teamQuotaBlocked ? { quotaExhaustedUntilMs: 10_000 } : {}, createdAt: 1, updatedAt: 1,
        ...(teamMember ? { memberKey: 'borrowed', teamCredential: { teamId: 'team-a', resourceId: 'resource-a' } }
          : { connectedAccountId: 'dest-login' }) },
      ...(scenario === 'team-quota-blocked-with-personal-sibling' ? [personalMember] : [])] });
    const cancel = new AbortController();
    const entered = createDeferred<void>();
    const readGroup = vi.fn(async ({ groupId, signal }: { groupId: string; signal?: AbortSignal }) => {
      if (scenario === 'cancelled') {
        entered.resolve();
        expect(signal).toBe(cancel.signal);
        await new Promise<never>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (groupId === 'next') return QualifiedConnectedAccountGroupV4Schema.parse({ ...group,
        ref: { service: CODEX_SERVICE, groupId }, activeTeamCredentialMemberKey: undefined,
        activeConnectedAccountId: 'dest-login',
        members: [personalMember],
      });
      return groupExists ? group : null;
    });
    const listAccounts = vi.fn(async () => ({ service: CODEX_SERVICE, accounts: [QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service: CODEX_SERVICE, accountId: 'dest-login' }, status: 'connected', authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
      configurationReady: true, displayName: 'Target account', scopes: [],
    })] }));
    const { harness, captured } = createHarness({ readTeamCatalog: async () => buildTeamCatalog(teamMember ? [CURRENT_TEAM_RESOURCE] : []) });
    if (scenario === 'cancelled-during-source-read') {
      overrideOrdinaryTransitionTransport(harness, async (readTransport, args) => {
        if (!args.signal) return readTransport(args);
        entered.resolve();
        const signal = args.signal;
        return new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      });
    }
    const expectSourceRestored = scenario === 'cancelled-before-write' || scenario === 'cancelled-on-conflict-refresh';
    if (scenario === 'cancelled-before-write') {
      harness.deps.nowMs = () => {
        if (harness.calls.includes('stop')) cancel.abort();
        return 1_000;
      };
    }
    if (scenario === 'cancelled-on-conflict-refresh') {
      const homeCutover = vi.mocked(harness.deps.applySessionAgentTransitionCutover);
      homeCutover.mockResolvedValueOnce({ ok: false, effect: 'none', error: 'version-mismatch' });
      overrideOrdinaryTransitionTransport(harness, async (readTransport, args) => {
        const row = await readTransport(args);
        if (homeCutover.mock.calls.length === 1) cancel.abort();
        return row;
      });
    }
    const validateTeamBindings = vi.fn<SessionAgentTransitionDeps['validateSessionAgentTransitionTeamBindings']>().mockResolvedValue(
      scenario === 'team-denied' ? { ok: false, reason: 'access_removed' } : { ok: true },
    );
    harness.deps.validateSessionAgentTransitionTeamBindings = validateTeamBindings;
    if (scenario === 'cutover-denied') {
      vi.mocked(harness.deps.applySessionAgentTransitionCutover).mockResolvedValue({
        ok: false, effect: 'none', error: 'forbidden',
        failure: new SignedHomeAuthorizationHttpError(403, {
          ok: false, errorCode: 'action_forbidden', error: 'action_forbidden', requestId: 'home-request',
          failureCause: { phase: 'home.authorization.signed_request', errorCode: 'action_forbidden',
            errorClass: 'HttpStatusError', httpStatus: 403 },
        }, undefined),
      });
    }
    const currentSourceMetadata = scenario === 'stale'
      ? { ...sourceMetadata, multiProviderPoolPinV1: { ...pin, activeLegIndex: 1 } }
      : sourceMetadata;
    harness.deps.decryptOwnerMetadataView = () => captured.currentView ? readSealedMetadata(captured.currentView) : currentSourceMetadata;
    harness.deps.readAccountSettings = () => { throw new Error('Pool recovery consulted the daemon custodian’s settings'); };
    const getActiveAccountSettingsSnapshot = vi.fn(() => null);
    const tryAcquireAuthoritativePluginRuntimeRegistryLease = vi.fn(() => null);
    harness.deps.resolveCurrentProviderSpawnDefinitiveRejection = (input) => resolveCurrentProviderSpawnDefinitiveRejection({
      ...input, deps: { getActiveAccountSettingsSnapshot, tryAcquireAuthoritativePluginRuntimeRegistryLease },
    });

    if (scenario === 'manual') {
      await expect(runSessionAgentTransition({ credentials: TEST_CREDENTIALS, operationContext, actionRequestId: TEST_LOCAL_ID,
        deps: harness.deps, connectedServiceAdmission: { api: {} as ApiClient, qualifiedConnectedAccountApi: { readGroup, listAccounts } },
        request: buildTransitionRequest({ input: undefined, selection: { v: 1, agentId: 'claude', multiProviderPoolLegIndex: 1 } }),
      })).resolves.toMatchObject({ type: 'accepted' });
      expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        credentials: TEST_CREDENTIALS, sessionId: TEST_SESSION_ID,
        metadata: expect.objectContaining({ flavor: 'codex', multiProviderPoolPinV1: { ...pin, activeLegIndex: 1 } }),
      }));
      expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
      const content = SessionStoredMessageContentSchema.parse(captured.divider?.content);
      if (content.t !== 'plain') throw new Error('Expected a plain divider');
      const message = content.v as { content?: { data?: unknown } };
      expect(readMultiProviderPoolSwitchV1({ localId: captured.divider?.localId, event: message.content?.data })).toMatchObject({
        poolId: 'my-pool', sourceLegIndex: 0, targetServiceId: 'happier.agent.codex/openai-codex', quotaExhaustedCount: 0,
      });
      return;
    }
    const tracked: TrackedSession = {
      trackingKey: mintSessionTrackingKey(), pid: 123, startedBy: 'daemon', happySessionId: TEST_SESSION_ID,
      requesterWorkAttributionV1: { accountId: 'recipient-account', serverId: 'home-a', machineId: 'machine-1',
        installationId: 'custodian-installation' },
      spawnOptions: { directory: '/tmp/project', originKind: 'session', originSessionId: 'requesting-agent-session' },
    };
    const sourceAuthorization = { status: 'authorized', tracked, inactive: null } as const;
    const resolveRequesterTransition = async (authorized: MultiProviderPoolSourceExhaustion['sourceAuthorization']) => {
      if (authorized.tracked?.requesterWorkAttributionV1?.accountId !== 'recipient-account') return null;
      return { credentials: TEST_CREDENTIALS, operationContext, deps: harness.deps,
        ...(scenario.startsWith('cancelled') ? { signal: cancel.signal } : {}),
        connectedServiceAdmission: { api: {} as ApiClient, qualifiedConnectedAccountApi: { readGroup, listAccounts }, nowMs: () => 1_000 } };
    };
    const pending = recoverMultiProviderPoolForSession({ sessionId: TEST_SESSION_ID, attemptId: TEST_LOCAL_ID, sourceMetadata,
      exhaustion: {
        sourceAuthorization,
        selection: { serviceId: sourceServiceId, groupId: 'source' },
        classification: { kind: 'usage_limit', serviceId: sourceServiceId, groupId: 'source', profileId: 'source-login',
          resetsAtMs: 2000, rateLimits: null, planType: null, quotaScope: 'account', source: 'structured_provider_error' },
        result: { status: 'no_eligible_member', generation: 1, activeProfileId: 'source-login', groupExhausted: true,
          retryAtMs: 2000, excluded: [{ profileId: 'source-login', reason: 'quota_exhausted', retryAtMs: 2000 }] },
      },
      resolveRequesterTransition,
    });
    if (scenario === 'cancelled' || scenario === 'cancelled-during-source-read') {
      await Promise.race([entered.promise, pending]);
      cancel.abort();
    }
    const result = await pending;
    if (expectSourceRestored) {
      expect(result).toMatchObject({ status: 'multi_provider_pool_blocked', errorCode: 'cancelled',
        multiProviderPoolRecoveryV1: { failure: { phase: 'source_stopped' } } });
      expect(harness.deps.applySessionAgentTransitionCutover).toHaveBeenCalledTimes(
        scenario === 'cancelled-on-conflict-refresh' ? 1 : 0);
      expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sessionId: TEST_SESSION_ID, metadata: expect.objectContaining({ flavor: 'claude' }),
      }));
      return;
    }
    if (scenario === 'cutover-denied') {
      expect(result).toMatchObject({ status: 'multi_provider_pool_blocked', errorCode: 'action_forbidden',
        multiProviderPoolRecoveryV1: { failure: { requestId: 'home-request', phase: 'source_stopped',
          cause: { phase: 'home.authorization.signed_request', errorCode: 'action_forbidden', httpStatus: 403 } } } });
      expect(harness.deps.requestSessionStop).toHaveBeenCalledOnce();
      expect(harness.deps.applySessionAgentTransitionCutover).toHaveBeenCalledOnce();
      expect(captured.divider).toBeUndefined();
      return;
    }
    if (scenario === 'cancelled' || scenario === 'cancelled-during-source-read' || scenario === 'team-denied') {
      expect(result).toMatchObject({ status: 'multi_provider_pool_blocked',
        errorCode: scenario === 'team-denied' ? 'access_removed' : 'cancelled' });
      if (scenario === 'team-denied') expect(validateTeamBindings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        token: TEST_CREDENTIALS.token, sessionId: TEST_SESSION_ID, bindings: [expect.objectContaining({ resourceId: 'resource-a' })],
      }));
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
      expect(captured.divider).toBeUndefined();
      return;
    }
    if (scenario === 'team-model-blocked' || teamQuotaBlocked) {
      expect(result).toMatchObject(
        scenario === 'team-quota-blocked-with-personal-sibling'
          ? { status: 'multi_provider_pool_blocked', errorCode: 'connected_service_auth_group_authority_resolution_unavailable' }
          : { status: scenario === 'team-model-blocked' ? 'multi_provider_pool_blocked' : 'multi_provider_pool_exhausted' },
      );
      expect(validateTeamBindings).not.toHaveBeenCalled();
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      return;
    }
    expect(getActiveAccountSettingsSnapshot).not.toHaveBeenCalled();
    expect(tryAcquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
    if (scenario === 'restricted' || scenario === 'stale' || scenario === 'permission-denied') {
      expect(result).toMatchObject({ status: 'multi_provider_pool_blocked',
        errorCode: scenario === 'restricted' ? 'model_not_granted' : scenario === 'permission-denied' ? 'permission_mode_not_granted' : 'stale_selection' });
      expect(readGroup).not.toHaveBeenCalled();
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      expect(captured.divider).toBeUndefined();
      return;
    }
    expect(readGroup).toHaveBeenCalledExactlyOnceWith({ service: CODEX_SERVICE, groupId: 'target' });
    if (!groupExists) {
      expect(result).toMatchObject({ status: 'multi_provider_pool_blocked', errorCode: 'connected_service_auth_group_authority_group_missing',
        multiProviderPoolRecoveryV1: { targetLegIndex: 1, targetServiceId: 'happier.agent.codex/openai-codex',
          failure: { phase: 'preflight', requestId: TEST_LOCAL_ID } } });
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
      expect(captured.divider).toBeUndefined();
      return;
    }
    expect(result).toMatchObject({ status: 'multi_provider_pool_switched', multiProviderPoolRecoveryV1: { targetLegIndex: 1 } });
    expect(harness.deps.applySessionAgentTransitionCutover).toHaveBeenCalledOnce();
    if (scenario === 'team-admitted') {
      expect(captured.teamCredentialBindings).toEqual([expect.objectContaining({ resourceId: 'resource-a', deliveryMode: 'brokered' })]);
      expect(readSealedMetadata(captured.currentView).connectedServices).toMatchObject({
        bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'team_resource', resourceId: 'resource-a' } },
      });
      expect(listAccounts).not.toHaveBeenCalled();
    }
    expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      credentials: TEST_CREDENTIALS, sessionId: TEST_SESSION_ID,
      metadata: expect.objectContaining({ flavor: 'codex', multiProviderPoolPinV1: { ...pin, activeLegIndex: 1 } }),
    }));
    const content = SessionStoredMessageContentSchema.parse(captured.divider?.content);
    if (content.t !== 'plain') throw new Error('Expected a plain divider');
    const message = content.v as { content?: { data?: unknown } };
    expect(readMultiProviderPoolSwitchV1({ localId: captured.divider?.localId, event: message.content?.data })).toMatchObject({
      poolId: 'my-pool', sourceLegIndex: 0, targetServiceId: 'happier.agent.codex/openai-codex',
      modelId: 'gpt-test', effort: targetEffort, quotaExhaustedCount: 1,
    });
    if (scenario === 'team-admitted') {
      const enteredTeamLeg = readSealedMetadata(captured.currentView);
      const teamRunner = { ...tracked, pid: 124,
        spawnOptions: { ...tracked.spawnOptions!, connectedServices: ConnectedServiceBindingsV2Schema.parse(enteredTeamLeg.connectedServices) },
        happySessionMetadataFromLocalWebhook: enteredTeamLeg as TrackedSession['happySessionMetadataFromLocalWebhook'],
      };
      const recoverTeamLeg = (readPinnedTeamPoolGroup: NonNullable<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0]['readPinnedTeamPoolGroup']>) => handleConnectedServiceRuntimeAuthFailureForSession({
        readPinnedTeamPoolGroup, nowMs: () => 1_100,
        sessionId: TEST_SESSION_ID, getChildren: () => [teamRunner], switchCoordinator: null,
        classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', groupId: null, profileId: null,
          resetsAtMs: 2_000, rateLimits: null, planType: null, quotaScope: 'account', source: 'structured_provider_error' },
        recoverAfterPoolExhaustion: async (exhaustion) => await recoverMultiProviderPoolForSession({
          sessionId: TEST_SESSION_ID, attemptId: 'team-leg-exhausted', sourceMetadata: enteredTeamLeg,
          exhaustion, resolveRequesterTransition,
        }),
      });
      const groupWithPersonalSibling = QualifiedConnectedAccountGroupV4Schema.parse({
        ...group, members: [...group.members, personalMember],
      });
      expect(await recoverTeamLeg(async () => groupWithPersonalSibling)).toMatchObject({
        status: 'switch_coordinator_unavailable', errorCode: 'connected_service_auth_group_authority_resolution_unavailable',
      });
      expect(harness.deps.applySessionAgentTransitionCutover).toHaveBeenCalledOnce();
      const recovered = await recoverTeamLeg(readGroup);
      expect(recovered).toMatchObject({ status: 'multi_provider_pool_switched',
        multiProviderPoolRecoveryV1: { targetLegIndex: 2, legs: [{ legIndex: 1, quotaExhaustedCount: 1 }] } });
      expect(readSealedMetadata(captured.currentView)).toMatchObject({
        multiProviderPoolPinV1: { ...pin, activeLegIndex: 2 },
        connectedServices: { bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'next' },
        } },
      });
      expect(harness.deps.requestInactiveSessionResume).toHaveBeenLastCalledWith(expect.objectContaining({
        credentials: TEST_CREDENTIALS, sessionId: TEST_SESSION_ID,
        metadata: expect.objectContaining({ multiProviderPoolPinV1: { ...pin, activeLegIndex: 2 } }),
      }));
    }
  });

  it.each([true, false])('uses requester custody rather than the daemon bearer when custody is current=%s', async current => {
    hasTeamDefault = false;
    vi.mocked(persistence.readStoredCredentials).mockResolvedValue({ ...TEST_CREDENTIALS, token: 'daemon-local-bearer' });
    const snapshot = await bootstrapAccountSettingsContext({ credentials: TEST_CREDENTIALS,
      mode: 'blocking', publication: 'invocation', deps: { applySideEffects: () => undefined } });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: TEST_CREDENTIALS,
      snapshot, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => current });
    const { harness, captured } = createHarness({ readTeamCatalog: async () => buildTeamCatalog([]) });
    const invocation = { credentials: TEST_CREDENTIALS, request: buildTransitionRequest(),
      operationContext, deps: harness.deps };

    const result = await runSessionAgentTransition(invocation);

    if (current) {
      expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
      expect(readSealedMetadata(captured.currentView).connectedServices).toBeUndefined();
    } else {
      expect(result).toEqual({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none' });
      expect(captured.currentView).toBeNull();
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    }
  });

  it('keeps an explicit native selection even when the destination Team default is unavailable', async () => {
    const { harness, captured, readTeamCatalog } = createHarness({ readTeamCatalog: async () => null });
    const request = buildTransitionRequest();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: {
        ...request,
        selection: { ...request.selection, connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'native' },
        } } },
      },
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(readSealedMetadata(captured.currentView).connectedServices).toBeUndefined();
    expect(readTeamCatalog).not.toHaveBeenCalled();
  });

  it('keeps the source untouched when the explicit destination login is missing', async () => {
    const { harness, captured } = createHarness({ readTeamCatalog: async () => null });
    const request = buildTransitionRequest();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: {
        ...request,
        selection: { ...request.selection, connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'gone' },
        } } },
      },
      deps: harness.deps,
    });

    expect(result).toMatchObject({ type: 'rejected', sourceEffect: 'none',
      errorDetail: { kind: 'launch_error', code: 'connected_service_profile_missing' } });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(captured.currentView).toBeNull();
  });

  it('preserves the reconnect diagnostic before stopping the source for an unusable destination login', async () => {
    const destinationAccount = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service: CODEX_SERVICE, accountId: 'work' },
      status: 'connected',
      authenticationModeId: 'oauth',
      revisionSemantics: 'legacy_unfenced',
      credentialRevision: null,
      configurationRevision: null,
      configurationReady: true,
      displayName: 'Work',
      scopes: [],
    });
    destinationAccounts = [destinationAccount];
    const { harness, captured } = createHarness({ readTeamCatalog: async () => null });
    const request = buildTransitionRequest();

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: {
        ...request,
        selection: { ...request.selection, connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: destinationAccount.ref.accountId },
        } } },
      },
      deps: harness.deps,
    });

    expect(result).toMatchObject({
      type: 'rejected', sourceEffect: 'none',
      errorDetail: {
        kind: 'launch_error',
        code: 'connected_service_credential_reconnect_required',
        uxDiagnostic: { profileId: destinationAccount.ref.accountId, diagnostics: { reconnectCause: 'credential_missing' } },
      },
    });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(captured.currentView).toBeNull();
  });

  it('refuses typed, with the source untouched, when the target Team default no longer resolves', async () => {
    // The Home no longer offers the resource from that Team.
    const { harness, captured, readTeamCatalog } = createHarness({
      readTeamCatalog: async () => buildTeamCatalog([]),
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toMatchObject({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none',
      errorDetail: { code: 'resource_unavailable', failureCause: { code: 'resource_unavailable' } } });
    expect(readTeamCatalog).toHaveBeenCalledWith({ teamIds: ['team-a'] });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
    expect(captured.currentView).toBeNull();
  });

  it('refuses with the command that confirms the encryption change, and leaves the source untouched', async () => {
    const { harness, captured } = createHarness({ readTeamCatalog: async () => buildTeamCatalog([]) });
    const heldKeys = { ...TEST_CREDENTIALS, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };

    const result = await runSessionAgentTransition({ credentials: TEST_CREDENTIALS, request: buildTransitionRequest(),
      deps: { ...harness.deps, resolveSpawnConnectedServicesDefaults: input =>
        resolveSessionSpawnConnectedServicesDefaultsPayload({ ...input, credentials: heldKeys }) } });

    expect(result).toMatchObject({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none', errorDetail: {
      code: 'account_mode_downgrade_unverified', message: expect.stringContaining('happier auth keep-encryption-keys'),
      failureCause: { retryable: false } } });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(captured.currentView).toBeNull();
  });

  it('refuses typed when the Home catalog cannot be read for a Team default', async () => {
    const { harness, captured } = createHarness({ readTeamCatalog: async () => null });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toMatchObject({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none',
      errorDetail: { code: 'resource_unavailable', failureCause: { code: 'resource_unavailable' } } });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(captured.currentView).toBeNull();
  });

  it('rebinds the target to its current Team default instead of carrying the source binding', async () => {
    const { harness, captured } = createHarness({
      readTeamCatalog: async () => buildTeamCatalog([CURRENT_TEAM_RESOURCE]),
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    const sealed = readSealedMetadata(captured.currentView);
    const bindings = ConnectedServiceBindingsV2Schema.parse(sealed.connectedServices);
    expect(Object.fromEntries(Object.entries(bindings.bindingsByServiceId)
      .filter(([, binding]) => binding.source !== 'native')))
      .toEqual({ 'happier.agent.codex/openai-codex': TEAM_SELECTION });
    // The materialized credential home is per-binding; reusing the source's id
    // would point the target at the departed Agent's home.
    expect(sealed.connectedServiceMaterializationIdentityV1).not.toMatchObject({ id: 'csm_source' });
    // The Home admits a Team target only through the Session's own binding
    // witness (lane 10 child 01 principle 3), so the switch mutation carries the
    // slot binding the defaults owner resolved against the same catalog read.
    expect(captured.teamCredentialBindings).toEqual([{
      v: 1,
      slot: { kind: 'connected_service_purpose', purpose: CODEX_PURPOSE },
      resourceId: 'resource-a',
      expectedResourceRevision: 7,
      deliveryMode: 'brokered',
      teamId: 'team-a',
    }]);
  });

  it('leaves the target on native auth when the Account configures no default for it', async () => {
    hasTeamDefault = false;
    const { harness, captured, readTeamCatalog } = createHarness({
      readTeamCatalog: async () => buildTeamCatalog([]),
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(readTeamCatalog).not.toHaveBeenCalled();
    const sealed = readSealedMetadata(captured.currentView);
    expect(sealed.connectedServices).toBeUndefined();
    expect(sealed.connectedServicesUpdatedAt).toBeUndefined();
    expect(sealed.connectedServiceMaterializationIdentityV1).toBeUndefined();
    expect(captured.teamCredentialBindings).toBeUndefined();
  });
});
