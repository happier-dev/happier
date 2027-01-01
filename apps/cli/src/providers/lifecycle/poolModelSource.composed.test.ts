import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { composeActionCliInput, parseActionCliCommandInput } from '@/cli/actions/parseCommandInput';
import { readSessionTeamCredentialProviderModels } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createRunnerManagedProviderHttpBindingRequest } from '@/agent/runtime/session/process/runnerManagedProviderConsumerAccess';
import { prepareRunnerProviderTransition } from '@/daemon/spawn/prepareRunnerProviderTransition';
import { createRunnerDaemonPluginServicesPreparationError } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { readProviderLimitFailure } from '@/providers/broker/providerLimitFailure';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { connectedApiKey } from '../../../../../packages/plugins/openrouter/src/auth/connectedAccountRuntime';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { PluginApi } from '@happier-dev/plugin-sdk';
import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ConnectedServiceBindingsV2Schema, convertBackendTargetRefV2ToV1, ProviderContributionV1Schema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { MODEL_NOT_IN_PROVIDER_LIST_CAUSE } from '@happier-dev/protocol/providers/refusalTextV1';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';

import { describeTeamCredentialRefusal } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { applyConnectedAccountRequestAuthRecovery } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthRecovery';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { CONNECTED_ACCOUNT_EXHAUSTED_HEADER, createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '@/daemon/connectedServices/runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createConnectedServicesBrokerSourceMemberSelect, createConnectedServicesBrokerSourceOpen } from '@/providers/broker/connectedServicesSource';
import { createPrivateProviderBrokerStreamLifetime } from '@/providers/broker/daemonProviderBrokerRuntime';
import { createProviderConnectionHttpTransport } from '@/providers/broker/providerConnectionHttpTransport';
import { createTeamCredentialBrokerSourceOwner } from '@/providers/broker/teamCredentialBrokerSourceOwner';
import { plainShare } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { createManagedProviderExplicitStartCustody } from '@/providers/connections/publicManagedRuntimeStart';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { ConnectedServiceQuotasCoordinator } from '@/daemon/connectedServices/quotas/ConnectedServiceQuotasCoordinator';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import {
  prepareExecutionRunProviderLaunch, type ExecutionRunProviderLaunchServices, type ExecutionRunTeamCredentialProviderBindingPreparer,
} from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import { resolveExecutionRunRuntimeBackendTarget } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createRunnerExecutionRunSnapshots } from '@/daemon/agentRuntime/runnerExecutionRunSnapshots';
import type { AgentRuntimeDaemonServiceRoutes } from '@/daemon/controlServer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import {
  AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createExecutionRunManagedProviderEndpointPreparer } from '@/agent/runtime/bridges/executionRun/runtime/managedProvider';
import { createDaemonAccountConnectionManagedConsumerOpen } from '@/daemon/providers/accountConnectionManagedConsumerComposition';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { TeamCredentialProviderModelCatalogEntryV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, PROVIDER_BROKER_ENDPOINT_PATH_HEADER, PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH } from '@/providers/broker/providerBrokerPrivateProtocol';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { openSessionTeamCredentialProviderBinding } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { resolveProviderSourceFacts } from '@/providers/registry/sourceFacts';
import { Server as AccountUpdatesServer } from 'socket.io';
import { readConnectedServiceChildSelectionsFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createPoolRunMaterializer } from './poolRunMaterializer.testkit';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { writeCredentialsTokenOnly } from '@/persistence';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createManagedRunLaunchFixture } from './managedRunLaunch.testkit';
import { ConnectedAccountProviderSessionAdmissionV1Schema } from './connectedAccountProviderSessionAdmission';
import { reopenManagedPurposeSession } from './managedPurposeLaunch';
import { prepareProviderLaunch } from './prepareLaunch';
import { createProviderLaunchResourceScope } from './resourceScope';

const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const provider = { pluginId: 'acme.shared-registry', localId: 'gateway' };
const siblingService = { pluginId: 'acme.managed-run', localId: 'sibling' };
const purpose = { consumer: provider, purpose: 'upstream' };
const revisions: Readonly<Record<string, string>> = {
  first: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
  second: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
  third: 'csr_cccccccccccccccccccccc',
};
const homeToken = `fixture.${Buffer.from(JSON.stringify({
  sub: 'owner', provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.fixture`;
const spentCredit = JSON.stringify({ error: { code: 402, message: 'Insufficient credits',
  metadata: { limit_source: 'openrouter_credits', remedy_hint: 'Add credits' } } });

function dailyRefusal(resetAtMs: number) {
  return JSON.stringify({ error: { code: 403, message: 'Key limit exceeded (daily limit).',
    metadata: { limit_source: 'openrouter_key_limit', scope: 'key_limit', reason: 'daily',
      resets_at: new Date(resetAtMs).toISOString() } } });
}

/** The Home's saved pool. Only its persistence is substituted. */
function createSavedPool(accountIds: readonly string[], authenticationModeId = 'manual', poolService = service, poolId = 'source-pool') {
  const service = poolService;
  let active = 'first';
  let borrowed = false;
  let generation = 1;
  let stateRevision = 1;
  const memberStates = new Map<string, unknown>();
  const turnedOff = new Set<string>();
  const members = new Set(accountIds);
  const readGroup = async () => QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service, groupId: poolId }, incarnation: 'pool-incarnation', displayName: 'Pool',
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true },
    activeConnectedAccountId: borrowed ? null : active, ...(borrowed ? { activeTeamCredentialMemberKey: 'team-member' } : {}), generation, runtimeStateRevision: stateRevision, state: {}, createdAt: 1, updatedAt: 1,
    members: [
      ...Array.from(members, (connectedAccountId, index) => ({ connectedAccountId, priority: index * 2 })),
      { memberKey: 'team-member', teamCredential: { teamId: 'team', resourceId: 'team-account' }, priority: 1 },
    ].map(member => ({ v: 1, ...member, enabled: !('connectedAccountId' in member && turnedOff.has(member.connectedAccountId)), state: 'connectedAccountId' in member ? memberStates.get(member.connectedAccountId) ?? {} : {}, createdAt: 1, updatedAt: 1 })),
  });
  return {
    readGroup,
    /** The owner presses "Make active" on the Account borrowed from a Team. */
    makeBorrowedActive: () => { borrowed = true; generation += 1; },
    makeOwnActive: () => { borrowed = false; generation += 1; },
    removeMember: (accountId: string) => { members.delete(accountId); generation += 1; },
    addMember: (accountId: string) => { members.add(accountId); generation += 1; },
    turnOff: (accountId: string) => { turnedOff.add(accountId); generation += 1; },
    listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service,
      accounts: accountIds.map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId,
        revisionSemantics: 'revisioned', credentialRevision: revisions[accountId], configurationReady: true,
        configurationRevision: null, scopes: [] })) }),
    updateRuntimeState: async ({ patch }: Readonly<{ patch: Readonly<{ runtimeState: Readonly<{
      memberStates?: readonly Readonly<{ connectedAccountId: string; state: unknown }>[] }> }> }>) => {
      for (const member of patch.runtimeState.memberStates ?? []) memberStates.set(member.connectedAccountId, member.state);
      stateRevision += 1;
      return await readGroup();
    },
    setActiveAccount: async ({ mutation }: Readonly<{ mutation: Readonly<{ connectedAccountId: string; expectedGeneration: number }> }>) => {
      expect(mutation.expectedGeneration).toBe(generation);
      active = mutation.connectedAccountId;
      generation += 1;
      return await readGroup();
    },
  };
}

const unused = async (): Promise<never> => { throw new Error('Unrelated Account operation'); };

async function openPoolQuotaReader(pool: ReturnType<typeof createSavedPool>, spent: ReadonlySet<string>) {
  const vendorQuotaReads: string[] = [];
  const authentication = {
    defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual' as const, outcomeReconciliation: 'none' as const,
      fields: [{ id: 'token', title: 'Token', schema: { type: 'string' as const }, secret: true }] }],
  };
  const http = createPluginHttpFixture({ async request(input) {
    expect(input).toMatchObject({ url: 'https://openrouter.ai/api/v1/key', method: 'GET' });
    const authorization = input.headers?.authorization;
    if (!authorization) throw new Error('Expected the OpenRouter API key');
    vendorQuotaReads.push(authorization);
    const remaining = spent.has(authorization) ? 0 : 9;
    return { status: 200, headers: {},
      body: new TextEncoder().encode(JSON.stringify({ data: { usage: 10 - remaining, limit: 10, limit_remaining: remaining } })) };
  } });
  const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
    resolveContributes: async happyHomeDir => createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir })),
    plugins: [{
      manifest: { schemaVersion: 2, id: service.pluginId, version: '1.0.0', displayName: 'Pool account',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
        hostAccess: { required: [], optional: [] },
        contributes: { connectedAccountDescriptors: [{ id: service.localId, title: 'Pool account', authentication }] } },
      files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate(api: PluginApi) {
        api.connectedAccounts.register(service.localId, { ...connectedApiKey.runtime,
          quota: (context, options) => connectedApiKey.runtime.quota({ ...context, services: { ...context.services, http } }, options),
        });
      } }),
    }],
  });
  onTestFinished(() => runtime.dispose());
  const credentials = { token: homeToken, encryption: null };
  const establishedRuntimeOwner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: runtime.controller, credentials, getAccountEncryptionMode: async () => 'plain',
    readCredential: async ({ ref }) => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref, authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revisions[ref.accountId],
      configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { token: `key-${ref.accountId}` } } }, metadata: { scopes: [] },
    }),
    readConfiguration: async () => null,
    configuration: { read: unused, secrets: { admit: unused, has: unused, read: unused } },
  });
  const coordinator = new ConnectedServiceQuotasCoordinator({
    credentials, now: Date.now, randomBytes, accountUsageStore: createProviderAccountUsageStore(),
    api: { getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
      getConnectedServiceQuotaSnapshotSealed: unused, getConnectedServiceCredentialSealed: unused },
    qualifiedConnectedAccountRuntime: {
      resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner,
      listScheduledAccounts: async () => (await pool.listAccounts()).accounts,
      listGroupQuotaTargets: async ({ accountIds }) => {
        const { generation } = await pool.readGroup();
        return (await pool.listAccounts()).accounts.filter(profile => accountIds?.includes(profile.ref.accountId))
          .map(profile => ({ profile, groupGeneration: generation }));
      },
      readGroup: pool.readGroup, readQuota: async () => null, writeProviderAccountUsage: async () => ({ success: true }),
      updateGroupRuntimeState: async ({ runtimeState }) => await pool.updateRuntimeState({ patch: { runtimeState } }),
    },
  });
  return { authentication, coordinator, vendorQuotaReads };
}

/** The pool owner's Machine: real purpose, request-auth and switch owners around one vendor. */
async function openPoolHost(homeDir: string, alternateModel = false, promoteBeforeRecording = false, anthropic = false, managedDailyResetAtMs?: number, readVendorQuota = false, threeAccounts = false, nativeRun = false, multiple = false) {
  const vendorKeys: (string | undefined)[] = [];
  const nativeVendor = nativeRun ? createServer((request, response) => {
    request.resume();
    vendorKeys.push(request.headers.authorization);
    response.end(JSON.stringify({ output_text: 'The owned account answered.' }));
  }) : null;
  if (nativeVendor) {
    nativeVendor.listen(0, '127.0.0.1');
    await once(nativeVendor, 'listening');
  }
  const nativeAddress = nativeVendor?.address();
  const nativeUrl = nativeAddress && typeof nativeAddress !== 'string' ? `http://127.0.0.1:${nativeAddress.port}` : null;
  const spent = new Set([alternateModel ? 'Bearer key-second' : 'Bearer key-first']);
  const vendor = (authorization: string | undefined) => {
    vendorKeys.push(authorization);
    return spent.has(authorization!)
      ? { status: 402, body: spentCredit } : { status: 200, body: 'answered' };
  };
  const pool = createSavedPool(alternateModel || threeAccounts ? ['first', 'second', 'third'] : ['first', 'second'],
    readVendorQuota ? 'token' : 'manual');
  const quota = readVendorQuota ? await openPoolQuotaReader(pool, spent) : null;
  const owner = createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
    selectTarget: unused, projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
    resolveTarget: createPurposeTargetResolver({ available: true, readGroup: pool.readGroup,
      resolveService: async () => ({ service, authentication: quota?.authentication ?? { defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual',
        outcomeReconciliation: 'none', fields: [{ id: 'key', title: 'Key', schema: { type: 'string' }, secret: true }] }] } }),
      listAccounts: async () => (await pool.listAccounts()).accounts }),
    ...(quota ? { probeIdlePoolQuota: async ({ group, profileIds, signal }) => {
      const result = await quota.coordinator.probeGroupQuotaSnapshots({
        serviceId: buildQualifiedPluginContributionKey(group.service), groupId: group.groupId, profileIds,
        reconcileMemberBlockers: true, signal,
      });
      return (result.readProfileCount ?? 0) > 0;
    } } : {}),
    resolveCredentialRevision: async (account: QualifiedConnectedAccountRef) => revisions[account.accountId]!,
    materializeAccount: async request => {
      request.credentialRevisionBasis?.captureCredentialRevision(revisions[request.account.accountId]!);
      return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer key-${request.account.accountId}` } };
    },
  });
  const switching = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: homeToken, nowMs: Date.now,
    api: pool, applyGeneration: async () => ({ ok: true }) });
  const quotaGroups: Array<string | undefined> = [];
  const requestAuth = createConnectedAccountRequestAuthService({
    // The Session belongs to the Machine's own Account.
    ...createDaemonQualifiedRequestAuthCallbacks({ withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      assertSessionAccountCurrent: async () => {} }),
    refreshAfterAuthFailure: unused,
    reportQuotaFailure: async ({ resolved, failure, signal }) => {
      quotaGroups.push(resolved.group?.groupId);
      const recovery = await applyConnectedAccountRequestAuthRecovery({ resolved, failure, signal, refreshCredential: unused,
        recordTemporaryRetry: async () => ({ status: 'recorded' }),
        switchAfterClassifiedFailure: async input => {
          if (promoteBeforeRecording) {
            // The refusal was validated against B's request while A was still active.
            await pool.setActiveAccount({ mutation: { connectedAccountId: 'second', expectedGeneration: resolved.group!.generation } });
          }
          return await switching.switchAfterClassifiedFailure(input);
        } });
      if (recovery.effect === 'stale_context') return { status: 'stale_context' };
      return { status: 'current_unchanged',
        ...('accountExhausted' in recovery && recovery.accountExhausted ? { accountExhausted: true } : {}),
      };
    },
  });

  // The managed gateway process asks for each request's credential and reports
  // the vendor's refusal, as its own transport tests cover.
  let finishLongAnswer = () => {};
  const managedGateway = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const subject = fixture.gateway!.requestAuthRegistry.authenticate(request.headers['x-fixture-capability']);
    if (!subject) { response.writeHead(403).end(); return; }
    const material = await requestAuth.lookupRequestAuth({ subject, purpose }).catch(() => null);
    if (!material) {
      response.writeHead(503, { [PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]: 'broker_unavailable' }).end();
      return;
    }
    if (body.includes('long answer')) {
      vendorKeys.push(material.headers.authorization);
      response.writeHead(200).write('begun ');
      finishLongAnswer = () => { response.end('finished'); };
      return;
    }
    const answer = vendor(material.headers.authorization);
    const accountId = material.credentialContext.account.accountId;
    const refusalBody = answer.status === 402 && managedDailyResetAtMs !== undefined
      ? dailyRefusal(managedDailyResetAtMs + (accountId === 'first' ? 0 : 3_600_000)) : null;
    const normalizedFailure = await readProviderLimitFailure({
      status: refusalBody ? 403 : answer.status, headers: {}, readBody: async () => refusalBody ?? answer.body,
    });
    if (normalizedFailure) {
      const outcome = await requestAuth.reportQuotaFailure({
        subject, request: { credentialContext: material.credentialContext, normalizedFailure },
      }).catch(() => undefined);
      if (outcome?.accountExhausted) response.setHeader(CONNECTED_ACCOUNT_EXHAUSTED_HEADER, accountId);
    }
    if (answer.status === 200 && body.includes('background model request')) {
      const requestBody = JSON.parse(body);
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: requestBody.model }] }],
      }));
      return;
    }
    response.writeHead(answer.status).end(refusalBody ?? answer.body);
  });
  managedGateway.listen(0, '127.0.0.1');
  await once(managedGateway, 'listening');
  const address = managedGateway.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP gateway');
  const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
    physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1',
    ...(nativeRun ? { readUpstreamAnswer: true, reviewEngine: true, connectedAccounts: [
      { purpose: 'primary', service, required: false, credentialKinds: ['oauth'], materializationKinds: ['httpHeaders'] },
      ...(multiple ? [{ purpose: 'sibling', service: siblingService, required: false, credentialKinds: ['token'] as const, materializationKinds: ['httpHeaders'] as const }] : []),
    ] } : {}),
    ...(managedDailyResetAtMs !== undefined ? { requireBoundUpstream: true } : {}),
    ...(anthropic ? { agentProviderProtocol: 'anthropic', acceptedCredentialFormats: ['raw'] } : {}),
    upstreamUrl: `http://127.0.0.1:${address.port}/responses`,
    ...(alternateModel ? { observedAccountCatalog: true as const }
      : { connectedAccountModels: [{ id: 'example', name: 'Example' }] }), resumableConversation: true,
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'home', hostAccountAgent: {
        accountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation' } }) } });
  return { vendorKeys, vendorQuotaReads: quota?.vendorQuotaReads, vendor, spent, pool, owner, requestAuth, fixture, quotaGroups, nativeUrl, finishLongAnswer: () => finishLongAnswer(),
    accountAuthority: { readCredentials: async () => ({ token: homeToken, encryption: null }), connectedAccountsOwner: owner,
      operationAuthority: fixture.gateway!.operationAuthority.forPurposeBindingOwner(owner) },
    async close() {
      await fixture.cleanup();
      nativeVendor?.closeAllConnections();
      if (nativeVendor) await new Promise<void>(resolve => nativeVendor.close(() => resolve()));
      managedGateway.closeAllConnections();
      await new Promise<void>(resolve => managedGateway.close(() => resolve()));
    } };
}

it('offers an independent account and the enabled members’ models under the chosen pool', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'pool-picker-' }, async ({ homeDir }) => {
    const { pool, owner, fixture, close } = await openPoolHost(homeDir, true, false, false, undefined, false, true);
    try {
      pool.removeMember('third');
      const discovery = createRuntimeProviderModelManagementServices({
        machineId: fixture.machineId, acquireRuntimeLease: async () => fixture.lease, featureGate: { isEnabled: () => true },
        getAccountSettingsSnapshot: () => fixture.snapshot,
        resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
        listProviderConnectedAccountProfiles: async () => (await pool.listAccounts()).accounts,
        listProviderConnectedAccountGroups: async () => [await pool.readGroup()],
        modelSettingsMutation: unused,
        invokeConnectedAccountNativeModels: async ({ params }) => {
          const bindings = ConnectedServiceBindingsV2Schema.parse((params as { connectedServices: unknown }).connectedServices);
          const binding = bindings.bindingsByServiceId['acme.shared-registry/accounts'];
          if (binding?.source !== 'connected' || !('profileId' in binding)) throw new Error('Expected an account probe');
          return { ok: true, result: { agentId: fixture.agentId, source: 'dynamic', supportsFreeform: false,
            availableModels: ['both', binding.profileId].map(id => ({ id, name: id })) } };
        },
      });
      const result = await discovery.projectModels({
        machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected', selection: 'group', groupId: 'source-pool' },
        } },
      });
      if (result.status !== 'success') throw new Error(JSON.stringify(result));
      const account = result.groups.find(group => group.connectedAccountTarget?.kind === 'account'
        && group.connectedAccountTarget.account.accountId === 'third');
      expect(account?.rows.map(row => row.descriptor.id)).toEqual(['both', 'third']);
      const target = { kind: 'group', service, groupId: 'source-pool' };
      const group = result.groups.find(group => group.connectedAccountTarget?.kind === 'group');
      expect(group?.connectedAccountTarget).toEqual(target);
      expect(group?.rows.map(row => row.descriptor.id).sort()).toEqual(['both', 'first', 'second']);
      expect(group?.rows.map(row => row.gatewaySlots?.[0]?.target)).toEqual([target, target, target]);
    } finally { await close(); }
  });
});

it.each([
  { gateway: 'managed', kind: 'session', alternate: false },
  { gateway: 'managed', kind: 'execution_run', alternate: false },
  { gateway: 'direct', kind: 'session', alternate: false },
  { gateway: 'direct', kind: 'session', alternate: false, dailyLimit: 'replay' },
  { gateway: 'direct', kind: 'session', alternate: false, dailyLimit: 'exhausted' },
  { gateway: 'managed', kind: 'session', alternate: false, dailyLimit: 'exhausted' },
  { gateway: 'managed', kind: 'session', alternate: false, dailyLimit: 'restored' },
  { gateway: 'direct', kind: 'execution_run', alternate: false },
  { gateway: 'managed', kind: 'session', alternate: true },
  { gateway: 'direct', kind: 'session', alternate: true },
  { gateway: 'direct', kind: 'session', alternate: true, promoteBeforeRecording: true },
  { gateway: 'managed', kind: 'session', alternate: true, third: true, dailyLimit: 'matching-spent' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, dailyLimit: 'matching-spent' },
  { gateway: 'managed', kind: 'session', alternate: true, third: true },
  { gateway: 'direct', kind: 'session', alternate: true, third: true },
  { gateway: 'managed', kind: 'session', alternate: true, third: true, reopen: true },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, reopen: true },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, reopen: 'cold' },
  { gateway: 'managed', kind: 'execution_run', alternate: true, third: true, reopen: 'cold' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, lateMember: true },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, unknown: 'unreadable' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, reopen: 'cold', unknown: 'unreadable' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, reopen: 'cold', unknown: 'stale' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, unknown: 'empty' },
  { gateway: 'direct', kind: 'session', alternate: true, third: true, unknown: 'stale' },
  { gateway: 'managed', kind: 'session', alternate: false, third: true },
  { gateway: 'direct', kind: 'session', alternate: false, third: true },
  { gateway: 'managed', kind: 'execution_run', alternate: false, third: true },
  { gateway: 'direct', kind: 'execution_run', alternate: false, third: true },
] as const)('moves to another pool account when the model source runs out of credit ($gateway, $kind, alternate=$alternate, late=$promoteBeforeRecording, daily limit=$dailyLimit, third=$third, reopen=$reopen, late member=$lateMember, unknown=$unknown)', async scenario => {
  await withConfiguredDaemonTestHome({ prefix: 'pool-model-source-' }, async ({ homeDir }) => {
    const { gateway: route, kind, alternate } = scenario;
    const promoteBeforeRecording = 'promoteBeforeRecording' in scenario;
    const threeAccounts = 'third' in scenario;
    const dailyLimit = 'dailyLimit' in scenario ? scenario.dailyLimit : null;
    if (dailyLimit === 'restored') {
      vi.useFakeTimers({ toFake: ['Date'] });
      onTestFinished(() => vi.useRealTimers());
    }
    const resetAtMs = Date.now() + 60 * 60 * 1000;
    const answerMessage = { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'answered' }] };
    const { vendorKeys, vendorQuotaReads, vendor, spent, pool, owner, requestAuth, fixture, accountAuthority, quotaGroups, close } = await openPoolHost(
      homeDir, alternate, promoteBeforeRecording, route === 'direct' && dailyLimit !== null,
      route === 'managed' && dailyLimit !== null ? resetAtMs : undefined, dailyLimit === 'restored', threeAccounts);
    const lateMember = 'lateMember' in scenario;
    if (lateMember) pool.removeMember('third');
    if (threeAccounts || dailyLimit === 'exhausted' || dailyLimit === 'restored') spent.add('Bearer key-second');
    let lease = fixture.lease;
    if (route === 'direct') {
      const contributes = lease.registry.contributes;
      lease = { ...lease, registry: { ...lease.registry, contributes: { ...contributes,
        providersByContributionKey: new Map([...contributes.providersByContributionKey!].map(([key, value]) => {
          const { managedRuntime: _managedRuntime, ...declared } = value.definition;
          const definition = ProviderContributionV1Schema.parse({ ...declared,
            ...(dailyLimit === null ? {} : {
              endpointTemplates: declared.endpointTemplates.map(endpoint => ({ ...endpoint, protocol: 'anthropic', baseUrl: 'https://example.test/api' })),
              ...(declared.credential ? { credential: { ...declared.credential, transports: declared.credential.transports.map(
                transport => ({ ...transport, protocols: ['anthropic'] })) } } : {}),
              compatibilityOverrides: declared.compatibilityOverrides?.map(override => ({ ...override, protocol: 'anthropic' })),
            }),
            requestAuthUses: declared.requestAuthUses?.map(use => ({ ...use,
              materialization: { ...use.materialization, origin: 'https://example.test' } })) });
          return [key, { ...value, definition,
            connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: value.identity, definition }) }];
        })) } } };
    }
    try {
      const catalogReads: string[] = [];
      let projectionReads = 0;
      const unknownList = 'unknown' in scenario ? scenario.unknown : undefined;
      let catalogState: 'unreadable' | 'empty' | 'stale' | undefined = unknownList;
      const catalog = alternate ? createRuntimeProviderModelManagementServices({
        machineId: fixture.machineId, acquireRuntimeLease: async () => lease, featureGate: { isEnabled: () => true },
        getAccountSettingsSnapshot: () => fixture.snapshot,
        resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
        modelSettingsMutation: unused,
        invokeConnectedAccountNativeModels: async ({ params }) => {
          const bindings = ConnectedServiceBindingsV2Schema.parse((params as { connectedServices: unknown }).connectedServices);
          const selection = bindings.bindingsByServiceId['acme.shared-registry/accounts'];
          if (selection?.source !== 'connected' || !('profileId' in selection)) throw new Error('Expected an account probe');
          catalogReads.push(selection.profileId);
          const firstCatalog = selection.profileId === 'first' ? catalogState : undefined;
          if (firstCatalog === 'unreadable') throw new Error('Model vendor unavailable');
          const id = selection.profileId === 'first' || (dailyLimit === 'matching-spent' && selection.profileId === 'third') ? 'different-model' : 'example';
          return { ok: true, result: { agentId: fixture.agentId, source: 'dynamic', supportsFreeform: false,
            ...(firstCatalog === 'stale' ? { refreshError: true } : {}),
            availableModels: firstCatalog === 'empty' ? [] : [{ id, name: id }] } };
        },
      }) : undefined;
      const providerContext = { lease, happyHomeDir: homeDir, purposeBindings: owner, connectedAccountRequestAuth: requestAuth,
        resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
        ...(catalog ? { readModelProjection: ((request, context) => {
          projectionReads += 1;
          return catalog.projectModels(request, context);
        }) satisfies typeof catalog.projectModels } : {}),
        accountAuthority,
        resolveProviderAddresses: async () => ['1.1.1.1'],
        providerConnectionHttpTransport: createProviderConnectionHttpTransport({ openHttp: async request => {
          const credential = request.headers?.authorization;
          if (dailyLimit !== null) expect(new URL(request.url).pathname).toBe('/api/v1/messages');
          const answer = vendor(credential);
          const isDailyRefusal = dailyLimit !== null && answer.status === 402;
          const body = dailyLimit === null ? answer.body
            : isDailyRefusal ? dailyRefusal(resetAtMs + (credential === 'Bearer key-second' ? 3_600_000 : 0)) : JSON.stringify(answerMessage);
          const chunks = [new TextEncoder().encode(body)];
          return { status: isDailyRefusal ? 403 : answer.status, headers: { 'content-type': 'application/json' }, contentLength: null,
            read: async () => chunks.shift() ?? null, cancel() {} };
        } }) };
      const selection = (modelId: string) => ({ v: 2, updatedAt: 1, ref: { source: 'connected_account', purpose,
        endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId } }) as const;
      const backendTarget = { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } } as const;
      const poolBinding = { source: 'connected', selection: 'group', groupId: 'source-pool' } as const;
      let connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
        'acme.shared-registry/accounts': poolBinding } });
      let selectedModel = selection('example');
      if (!alternate && !threeAccounts && dailyLimit === null) {
        const discovery = createRuntimeProviderModelManagementServices({
          machineId: fixture.machineId, acquireRuntimeLease: async () => lease, featureGate: { isEnabled: () => true },
          getAccountSettingsSnapshot: () => fixture.snapshot,
          resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
          listProviderConnectedAccountProfiles: async () => (await pool.listAccounts()).accounts,
          listProviderConnectedAccountGroups: async () => [await pool.readGroup()],
          modelSettingsMutation: unused,
        });
        const projection = await discovery.projectModels({
          machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
          connectedServices: { v: 2, bindingsByServiceId: {} }, includeSavedConnections: true,
        });
        expect(projection).toMatchObject({ status: 'success', groups: expect.arrayContaining([expect.objectContaining({
          connectedAccountTarget: { kind: 'group', service, groupId: 'source-pool' },
          rows: expect.arrayContaining([expect.objectContaining({ ref: selectedModel.ref })]),
        })]) });
        if (projection.status !== 'success') throw new Error('Expected the model picker');
        const row = projection.groups.find(group => group.connectedAccountTarget?.kind === 'group')?.rows
          .find(row => row.descriptor.id === 'example');
        const target = row?.gatewaySlots?.[0]?.target;
        if (!row || !('source' in row.ref) || row.ref.source !== 'connected_account' || target?.kind !== 'group') {
          throw new Error('Expected a Provider-purpose model with its pool binding');
        }
        selectedModel = { ...selectedModel, ref: row.ref };
        connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
          'acme.shared-registry/accounts': { ...poolBinding, groupId: target.groupId },
        } });
      }
      const launch = (modelId = 'example') => prepareProviderLaunch({
        selection: modelId === 'example' ? selectedModel : selection(modelId), backendTarget, connectedServices,
        machineId: fixture.machineId, agentId: fixture.agentId, previousBinding: null,
        featureEnabled: true, resolvePrerequisites: async () => ({ ok: true }), createAuthorizationAttempt: unused,
        managedPurposeContext: providerContext,
      });
      const launched = await launch();
      if (!launched.ok || launched.kind !== 'managedPurpose') throw new Error(`Launch refused: ${JSON.stringify(launched)}`);
      if (threeAccounts && alternate) {
        expect(launched.sessionAdmission?.accountAtAdmission.accountId).toBe('second');
      }
      if (alternate) expect([...catalogReads].sort()).toEqual(lateMember ? ['first', 'second'] : ['first', 'second', 'third']);
      const scope = kind === 'session' ? { kind, sessionId: 'pool-session' } : { kind, executionRunId: 'pool-run' };
      const coldReopen = 'reopen' in scenario && scenario.reopen === 'cold';
      const storedAdmission = launched.sessionAdmission
        && ConnectedAccountProviderSessionAdmissionV1Schema.parse(JSON.parse(JSON.stringify(launched.sessionAdmission)));
      const reopen = (stored: boolean) => {
        const admission = stored ? storedAdmission : launched.sessionAdmission;
        if (!admission) throw new Error('Expected the pool admission');
        return reopenManagedPurposeSession({
          ...providerContext, admission,
          agentId: fixture.agentId, machineId: fixture.machineId, signal: new AbortController().signal,
        })!;
      };
      if (coldReopen && scope.kind === 'execution_run') {
        spent.clear();
        const runRequest = {
          selection: launched.selection, connectedServices: launched.connectedServices,
        };
        const prepareRun = (retained: typeof runRequest) => prepareExecutionRunProviderLaunch({
          ...retained, backendTarget, runId: scope.executionRunId, backgroundTaskDirect: true,
          machineId: fixture.machineId, agentId: fixture.agentId, featureEnabled: true,
          happyHomeDir: homeDir, runtimeRegistryLease: lease, accountSettingsSnapshot: fixture.snapshot,
          managedProviderAccountAuthority: accountAuthority,
          resolveManagedPurposeBindingIntentSelection: providerContext.resolveManagedPurposeBindingIntentSelection,
          readModelProjection: providerContext.readModelProjection,
        });
        const initialRun = await prepareRun(runRequest);
        await initialRun.cleanupOnExit?.();
        const readsBeforeReopen = catalogReads.length;
        const projectionsBeforeReopen = projectionReads;
        const reopenedRun = await prepareRun(JSON.parse(JSON.stringify(runRequest)));
        try {
          const generate = reopenedRun.generateBackgroundTaskText;
          if (!generate) throw new Error('Expected background generation');
          for (let turn = 0; turn < 2; turn += 1) {
            await expect(generate('background model request', new AbortController().signal)).resolves.toBe('example');
          }
          expect(vendorKeys).toEqual(['Bearer key-second', 'Bearer key-second']);
          expect(catalogReads.slice(readsBeforeReopen).sort()).toEqual(['first', 'second', 'third']);
          expect(projectionReads - projectionsBeforeReopen).toBe(3);
        } finally {
          await reopenedRun.cleanupOnExit?.();
        }
        expect(await launch('missing')).toMatchObject({ ok: false, error: {
          code: 'provider_model_not_found', failureCause: MODEL_NOT_IN_PROVIDER_LIST_CAUSE,
        } });
        return;
      }
      const start = async () => {
        if (dailyLimit !== 'restored' && !('reopen' in scenario)) {
          const materialized = await launched.materialize(scope);
          if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
          const environment = (name: string) => materialized.environmentOverlay.find(entry => entry.name === name)!.value!;
          return { ...materialized, send: () => route === 'managed' || dailyLimit === null
            ? fetch(environment('RUN_PROVIDER_URL') + '/responses', { method: 'POST',
              headers: { authorization: 'Bearer ' + environment('RUN_PROVIDER_TOKEN'), 'content-type': 'application/json' },
              body: JSON.stringify({ model: 'example', input: 'hello' }) })
            : fetch(new URL('/v1/messages', environment('RUN_PROVIDER_URL')), { method: 'POST',
              headers: { 'x-api-key': environment('RUN_PROVIDER_TOKEN'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
              body: JSON.stringify({ model: 'example', max_tokens: 32, messages: [{ role: 'user', content: 'hello' }] }) }) };
        }
        const admission = launched.sessionAdmission;
        if (!admission) throw new Error('Expected the Session admission');
        const reopened = reopen(coldReopen);
        const gateway = await reopened.openGateway(scope);
        if (!gateway.ok) throw new Error(JSON.stringify(gateway.error));
        const forward = createRunnerManagedProviderHttpBindingRequest(async () => gateway.access, undefined, admission.protocol);
        const pathAndQuery = new URL(gateway.access.endpointUrl + '/responses').pathname;
        return { cleanup: gateway.cleanup, async send() {
          const result = await forward({ method: 'POST', pathAndQuery, headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ model: 'example', input: 'hello' })) });
          if (!result.ok) throw new Error(JSON.stringify(result));
          return toManagedServiceResponse(result.response);
        } };
      };
      const running = await start();
      const { send } = running;
      try {
        const openedReads = [...catalogReads];
        const openedProjections = projectionReads;
        if (lateMember) pool.addMember('third');
        const expectNoCatalogReads = () => {
          expect(catalogReads).toEqual(openedReads);
          expect(projectionReads).toBe(openedProjections);
        };
        if (dailyLimit === 'matching-spent') {
          const refusal = await send();
          const retryAt = resetAtMs + 3_600_000;
          expect({ status: refusal.status, body: await refusal.json(), vendorKeys }).toMatchObject({
            status: 429, body: { error: { code: 'usage_limit', reset_at_ms: retryAt } }, vendorKeys: ['Bearer key-second'],
          });
          expectNoCatalogReads();
          const expected = { ok: false, error: { code: 'provider_endpoint_rate_limited', usageLimitResetAtMs: retryAt } };
          expect(await launch()).toMatchObject(expected);
          const readsBeforeReopen = catalogReads.length;
          const projectionsBeforeReopen = projectionReads;
          expect(await reopen(false).openGateway(scope)).toMatchObject(expected);
          expect(catalogReads).toHaveLength(readsBeforeReopen);
          expect(projectionReads).toBe(projectionsBeforeReopen);
          const cold = await reopen(true).openGateway(scope);
          if (cold.ok) await cold.cleanup();
          expect(cold).toMatchObject(expected);
          expect(catalogReads.slice(readsBeforeReopen).sort()).toEqual(['first', 'second', 'third']);
          expect(projectionReads - projectionsBeforeReopen).toBe(3);
          return;
        }
        if (threeAccounts) {
          const firstAnswer = await send();
          expect({ status: firstAnswer.status, body: await firstAnswer.text(), vendorKeys }).toEqual({
            status: 200, body: 'answered',
            vendorKeys: unknownList ? ['Bearer key-first'] : alternate ? ['Bearer key-second', 'Bearer key-third']
              : ['Bearer key-first', 'Bearer key-second', 'Bearer key-third'],
          });
          expect(await pool.readGroup()).toMatchObject({ activeConnectedAccountId: alternate ? 'first' : 'third' });
          if ('reopen' in scenario) {
            expect(catalogReads.slice(3).sort()).toEqual(coldReopen ? ['first', 'second', 'third'] : []);
            expect(projectionReads).toBe(coldReopen ? 6 : 3);
          }
          if (unknownList || lateMember) {
            expectNoCatalogReads();
            if (coldReopen) {
              catalogState = undefined;
              vendorKeys.length = 0;
              const next = await start();
              try {
                const answer = await next.send();
                expect({ status: answer.status, body: await answer.text(), vendorKeys }).toEqual({
                  status: 200, body: 'answered', vendorKeys: ['Bearer key-second', 'Bearer key-third'],
                });
              } finally {
                await next.cleanup();
              }
            }
            return;
          }
          for (let message = 0; message < 3; message += 1) {
            vendorKeys.length = 0;
            const answer = await send();
            expect({ status: answer.status, body: await answer.text(), vendorKeys }).toEqual({
              status: 200, body: 'answered', vendorKeys: ['Bearer key-third'],
            });
          }
          expectNoCatalogReads();
          if (alternate && !('reopen' in scenario) && scope.kind === 'session') {
            for (const state of ['unreadable', 'empty'] as const) {
              catalogState = state;
              vendorKeys.length = 0;
              const answer = await send();
              expect({ status: answer.status, body: await answer.text(), vendorKeys }).toEqual({
                status: 200, body: 'answered', vendorKeys: ['Bearer key-third'],
              });
            }
            expectNoCatalogReads();
            catalogState = undefined;

            const launchResourceScope = createProviderLaunchResourceScope();
            try {
              const { environmentOverlay } = await prepareRunnerProviderTransition({
                ...providerContext, effectiveBackendTarget: backendTarget, catalogAgentId: fixture.agentId,
                options: { directory: homeDir, backendTarget, machineId: fixture.machineId, connectedServices },
                modelSelection: selection('different-model'),
                connectedAccountBinding: launched.connectedAccountBinding,
                normalizedExistingSessionId: scope.sessionId, launchResourceScope, memberLaunch: false,
                managedProviderAccountAuthority: accountAuthority, providerRuntimeHomeDir: homeDir,
                accountSettingsSnapshot: fixture.snapshot, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
                persistedProviderBinding: null, processEnv: {}, resolveProvidersFeatureEnabled: () => true,
                pluginRuntimeLease: { currentRegistry: lease.registry, acquire: async () => lease, release: async () => {} },
              });
              const environment = (name: string) => environmentOverlay.find(entry => entry.name === name)!.value!;
              expect(catalogReads.slice(openedReads.length).sort()).toEqual(['first', 'second', 'third']);
              const changedReads = projectionReads;
              vendorKeys.length = 0;
              const answer = await fetch(environment('RUN_PROVIDER_URL') + '/responses', { method: 'POST',
                headers: { authorization: 'Bearer ' + environment('RUN_PROVIDER_TOKEN'), 'content-type': 'application/json' },
                body: JSON.stringify({ model: 'different-model', input: 'hello' }) });
              expect({ status: answer.status, body: await answer.text(), vendorKeys }).toEqual({
                status: 200, body: 'answered', vendorKeys: ['Bearer key-first'],
              });
              vendorKeys.length = 0;
              const incumbent = await send();
              expect({ status: incumbent.status, body: await incumbent.text(), vendorKeys }).toEqual({
                status: 200, body: 'answered', vendorKeys: ['Bearer key-third'],
              });
              expect(projectionReads).toBe(changedReads);
            } finally {
              await launchResourceScope.retire();
            }
          }
          return;
        }
        const refused = await send();
        if (dailyLimit === 'replay') {
          expect({ status: refused.status, body: await refused.json(), vendorKeys })
            .toEqual({ status: 200, body: answerMessage, vendorKeys: ['Bearer key-first', 'Bearer key-second'] });
          return;
        }
        if (dailyLimit === 'exhausted' || dailyLimit === 'restored') {
          expect(refused.headers.get('x-should-retry')).toBe('false');
          expect({ status: refused.status, body: await refused.json(), vendorKeys }).toMatchObject({
            status: 429, body: { error: { code: 'usage_limit', reset_at_ms: resetAtMs, ...(route === 'direct' ? { message: expect.stringContaining(`| ${resetAtMs}.`) } : {}) } },
            vendorKeys: ['Bearer key-first', 'Bearer key-second'],
          });
          if (dailyLimit !== 'restored') {
            expect(await launch()).toMatchObject({ ok: false, error: { code: 'provider_endpoint_rate_limited' } });
          }
          if (route === 'direct') {
            const admission = launched.sessionAdmission;
            if (!admission) throw new Error('Expected the Session admission');
            const reopened = reopenManagedPurposeSession({
              lease, admission, agentId: fixture.agentId, machineId: fixture.machineId, happyHomeDir: homeDir,
              signal: new AbortController().signal, purposeBindings: owner, connectedAccountRequestAuth: requestAuth,
              resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
              resolveProviderAddresses: async () => ['1.1.1.1'],
            });
            const forward = createRunnerManagedProviderHttpBindingRequest(async () => {
              const replacement = await reopened!.openGateway({ kind: 'session', sessionId: 'pool-session' });
              if (!replacement.ok) {
                throw createRunnerDaemonPluginServicesPreparationError(replacement.error, 'managed_provider', { preserveProviderError: true });
              }
              await replacement.cleanup();
              throw new Error('The spent pool unexpectedly opened an upstream binding');
            }, undefined, admission.protocol);
            const next = await forward({ method: 'POST', pathAndQuery: '/v1/messages', headers: { 'content-type': 'application/json' },
              body: new TextEncoder().encode(JSON.stringify({ model: 'example', max_tokens: 32, messages: [{ role: 'user', content: 'hello' }] })),
            });
            if (!next.ok) throw new Error(JSON.stringify(next));
            expect(next.response.status).toBe(429);
            expect(next.response.headers).toMatchObject({ 'retry-after': new Date(resetAtMs).toUTCString(), 'x-should-retry': 'false' });
            expect(await new Response(next.response.body).json()).toMatchObject({
              error: { code: 'usage_limit', reset_at_ms: resetAtMs, message: expect.stringContaining(`| ${resetAtMs}.`) },
            });
            expect(vendorKeys).toEqual(['Bearer key-first', 'Bearer key-second']);
          }
          if (route === 'managed' && dailyLimit === 'exhausted') {
            const pid = Number(await readFile(join(homeDir, 'fixture', 'gateway-started'), 'utf8'));
            expect(pid).toBeGreaterThan(0);
            process.kill(pid, 'SIGTERM');
            await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
          }
          if (dailyLimit === 'restored') {
            const group = await pool.readGroup();
            vi.setSystemTime(Date.now() + group.policy.cooldownMs + 1);
            const expectedReads = ['Bearer key-first', 'Bearer key-second'];
            expect(vendorQuotaReads).toEqual([]);

            const stillSpent = await send();
            expect(stillSpent.headers.get('x-should-retry')).toBe('false');
            expect({ status: stillSpent.status, body: await stillSpent.json(), vendorKeys }).toMatchObject({
              status: 429, body: { error: { code: 'usage_limit', reset_at_ms: resetAtMs } },
              vendorKeys: ['Bearer key-first', 'Bearer key-second'],
            });
            expect(vendorQuotaReads?.slice().sort()).toEqual(expectedReads);

            spent.delete('Bearer key-first');
            const recovered = await send();
            expect({ status: recovered.status, body: await recovered.text(), vendorKeys }).toEqual({
              status: 200, body: 'answered', vendorKeys: ['Bearer key-first', 'Bearer key-second', 'Bearer key-first'],
            });
            expect(vendorQuotaReads?.slice(expectedReads.length).sort()).toEqual(expectedReads);

            const healthy = await send();
            expect({ status: healthy.status, body: await healthy.text() }).toEqual({ status: 200, body: 'answered' });
            expect(vendorQuotaReads).toHaveLength(2 * expectedReads.length);
            return;
          }
          const next = await send();
          expect(next.headers.get('retry-after')).toBe(new Date(resetAtMs).toUTCString());
          expect({ status: next.status, retry: next.headers.get('x-should-retry'), body: await next.json(), vendorKeys }).toMatchObject({
            retry: 'false',
            status: 429, body: { error: { code: 'usage_limit', reset_at_ms: resetAtMs } },
            vendorKeys: ['Bearer key-first', 'Bearer key-second'],
          });
          return;
        }
        expect(quotaGroups).toEqual(['source-pool']);
        if (promoteBeforeRecording) {
          expect(refused.status).toBe(402);
          expect(await refused.text()).toBe(spentCredit);
          expect(vendorKeys).toEqual(['Bearer key-second']);
          expect(await pool.readGroup()).toMatchObject({ activeConnectedAccountId: 'second', generation: 2 });
          return;
        }
        expect(refused.headers.has(CONNECTED_ACCOUNT_EXHAUSTED_HEADER)).toBe(false);
        const next = refused;
        expect(vendorKeys).toEqual(alternate ? ['Bearer key-second', 'Bearer key-third'] : ['Bearer key-first', 'Bearer key-second']);
        expect(next.status).toBe(200);
        expect(await next.text()).toBe('answered');
        if (alternate) {
          const group = await pool.readGroup();
          expect(group).toMatchObject({ activeConnectedAccountId: 'first', generation: 1 });
          expect(group.members).toContainEqual(expect.objectContaining({ connectedAccountId: 'second',
            state: expect.objectContaining({ lastFailureProviderLimitId: 'openrouter_credits' }) }));
          return;
        }
        expect(await pool.readGroup()).toMatchObject({ activeConnectedAccountId: 'second' });
        if (!('revalidateBeforeCommit' in running)) throw new Error('Expected the materialized provider binding');
        expect(await running.revalidateBeforeCommit()).toEqual({ ok: true });

        // A launch can't use the borrowed Account here, so this one keeps the Account it had.
        pool.makeBorrowedActive();
        const kept = await send();
        expect(await kept.text()).toBe('answered');
        expect(vendorKeys.at(-1)).toBe('Bearer key-second');
        expect(await launch()).toMatchObject({ ok: false });
        // The owner's choice stands when the kept Account's credit is spent too.
        spent.add('Bearer key-second');
        const keptSpent = await send();
        expect(await keptSpent.text()).toBe(spentCredit);
        expect(await pool.readGroup()).toMatchObject({ activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'team-member' });
        // An Account the owner turned off is not kept.
        pool.turnOff('second');
        const requests = vendorKeys.length;
        expect((await send()).ok).toBe(false);
        expect(vendorKeys).toHaveLength(requests);
      } finally { await running.cleanup?.(); }
    } finally {
      await close();
    }
  });
});

it.each([
  { operation: { kind: 'session', sessionId: 'team-session' }, third: false },
  { operation: { kind: 'execution_run', executionRunId: 'team-run' }, third: false },
  { operation: { kind: 'session', sessionId: 'team-session' }, third: true },
] as const)('moves a pool shared with a Team when an account runs out of credit ($operation.kind, third=$third)', async ({ operation, third }) => {
  await withConfiguredDaemonTestHome({ prefix: 'team-pool-source-' }, async ({ homeDir }) => {
    const { vendorKeys, owner, fixture, accountAuthority, finishLongAnswer, close, spent, pool } = await openPoolHost(
      homeDir, false, false, false, undefined, false, third);
    if (third) spent.add('Bearer key-second');
    const application = { agentTargetKey: fixture.agentTargetKey, implementationIdentity: provider,
      endpointTemplateId: 'api', protocol: 'openai-responses' } as const;
    const source = { v: 1, kind: 'connected_pool', poolIncarnation: 'pool-incarnation',
      target: { kind: 'group', service, groupId: 'source-pool' } } as const;
    const signal = new AbortController().signal;
    const custody = createManagedProviderExplicitStartCustody({ machineId: fixture.machineId, happyHomeDir: homeDir,
      runtimeRegistryLease: fixture.lease, accountAuthority });
    const selection = { withRegistry: async <T>(read: (registry: typeof fixture.contributes) => T | Promise<T>) => await read(fixture.contributes),
      resolveBindingIntentSelection: owner.resolveBindingIntentSelection };
    const sourceOwner = createTeamCredentialBrokerSourceOwner({ machineId: fixture.machineId, custody,
      selectConnectedServicesSourceMember: createConnectedServicesBrokerSourceMemberSelect(selection),
      openConnectedServicesSource: createConnectedServicesBrokerSourceOpen({ ...selection, custody }),
      openProviderConnectionSource: unused });
    // An Agent opens more than one connection for the same Session or Run.
    const streams = Array.from({ length: third ? 4 : 3 }, () => createPrivateProviderBrokerStreamLifetime({ sourceOwner, application, operation }));
    // The Home admits each request against the member the sharer's Machine selected for it.
    const open = async (stream: (typeof streams)[number], input: string) => {
      const admittedSource = await sourceOwner.selectSourceMember({ source, application, signal });
      if (!admittedSource || !('sourceMember' in admittedSource)) throw new Error('Expected an owned pool member');
      const opened = await stream.acquireSource({ share: plainShare(source), resourceId: 'shared-pool', brokerMachineId: fixture.machineId,
        operation, expectedResourceRevision: 1, application, modelId: 'example', sourceRevision: 'revision-1', admittedSource });
      if (!opened || !('access' in opened)) throw new Error(`Pool source refused: ${JSON.stringify(opened)}`);
      return await opened.access.request({ method: 'POST', pathAndQuery: '/v1/responses',
        headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ model: 'example', input })) });
    };
    const send = async (stream: (typeof streams)[number]) => {
      const answer = await open(stream, 'hello');
      return { status: answer.status, body: await new Response(answer.body).text() };
    };
    const gateways = async () => (await readFile(join(homeDir, 'fixture', 'gateway-starts'), 'utf8')).trim().split('\n').map(Number);
    const runs = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    try {
      // This answer is still streaming when another connection's refusal moves the pool.
      const long = await open(streams[2]!, 'long answer');
      const reader = long.body!.getReader();
      const read = async () => { const { done, value } = await reader.read(); return done ? null : new TextDecoder().decode(value); };
      expect(await read()).toBe('begun ');
      expect(await send(streams[0]!)).toEqual({ status: 402, body: spentCredit });
      if (third) {
        expect(await send(streams[1]!)).toEqual({ status: 402, body: spentCredit });
      }
      expect(await send(streams[third ? 3 : 1]!)).toEqual({ status: 200, body: 'answered' });
      expect(await pool.readGroup()).toMatchObject({ activeConnectedAccountId: third ? 'third' : 'second' });
      finishLongAnswer();
      expect(await read()).toBe('finished');
      expect(await read()).toBeNull();
      expect(vendorKeys).toEqual(['Bearer key-first', 'Bearer key-first', 'Bearer key-second',
        ...(third ? ['Bearer key-third'] : [])]);

      // The first Account's gateway goes once nothing uses it any more.
      const pids = await gateways();
      const first = pids[0]!;
      const current = pids.at(-1)!;
      await streams[0]!.close();
      expect(runs(first)).toBe(true);
      await streams[2]!.close();
      await vi.waitFor(() => expect(runs(first)).toBe(false), { timeout: 5_000 });
      expect(runs(current)).toBe(true);

      // The borrowing side ending its Session or Run ends an answer at once, on either Account.
      const lateStream = createPrivateProviderBrokerStreamLifetime({ sourceOwner, application, operation });
      const late = (await open(lateStream, 'long answer')).body!.getReader();
      await late.read();
      await sourceOwner.retireOperation({ operation, application });
      await expect(late.read()).rejects.toBeDefined();
      await vi.waitFor(() => expect(runs(current)).toBe(false), { timeout: 5_000 });
    } finally {
      for (const stream of streams) await stream.retire();
      await close();
    }
  });
});

it.each(['pool', 'pool in a Session', 'gateway', 'Automatic standalone', 'Automatic attached',
  'Automatic owned', 'Automatic mixed', 'Automatic named default', 'Review named default',
  'Automatic named pool', 'Automatic detached named pool', 'Automatic named pool offering the Session model', 'Automatic named pool with a model',
  'Automatic named pool with an unavailable model', 'Automatic named pool from another Agent', 'Automatic inherited pool',
  'Automatic named mixed-member pool with a model',
  'Review named pool with a model', 'Named pool reopened', 'Named pool restored after restart', 'Named owned pool without a model'] as const)(
  'pays for a Run on the owner\'s %s with the shared account active in its pool', async road => {
  const reopensNamedPool = road === 'Named pool reopened' || road === 'Named pool restored after restart';
  const restartsService = road === 'Named pool restored after restart';
  const ownsUnpinnedPool = road === 'Named owned pool without a model';
  const automatic = reopensNamedPool || ownsUnpinnedPool || road.startsWith('Automatic') || road.startsWith('Review');
  const review = road.startsWith('Review');
  const namesPool = reopensNamedPool || ownsUnpinnedPool || (road.includes('named') && road.includes('pool'));
  const namesModel = road.endsWith('with a model');
  const keepsOwnedMember = road === 'Automatic named mixed-member pool with a model';
  const usesCliNamedPool = namesPool && !review;
  const named = road.endsWith('named default');
  const fromAnotherAgent = road === 'Automatic named pool from another Agent';
  const offersParentModel = road === 'Automatic named pool offering the Session model';
  const namesUnavailableModel = road === 'Automatic named pool with an unavailable model';
  const inheritsPool = road === 'Automatic inherited pool';
  const attachedNamedPool = reopensNamedPool || ownsUnpinnedPool || offersParentModel || namesUnavailableModel || inheritsPool
    || road === 'Automatic named pool' || road === 'Automatic named pool with a model' || fromAnotherAgent;
  const inheritedModelId = 'parent-only-model';
  const inheritedEffort = { optionId: 'reasoning_effort', value: 'high' };
  const owned = road === 'Automatic owned';
  const mixed = road === 'Automatic mixed';
  const sibling = createSavedPool(['first'], 'manual', siblingService, 'sibling-pool');
  let siblingReads = 0;
  const groupPath = '/v4/connect/qualified/group';
  const poolTarget = { kind: 'group', service, groupId: 'source-pool' } as const;
  let savedPurpose: unknown;
  let offered: ReturnType<typeof TeamCredentialProviderModelCatalogEntryV1Schema.parse>[] = [];
  let pool: ReturnType<typeof createSavedPool> | undefined;
  let shared = true;
  let savedGateway: unknown = null;
  const homeReads: string[] = [];
  const home = createServer(async (request, response) => {
    const path = request.url!.split('?')[0]!;
    homeReads.push(path);
    let discoveryBody = '';
    if (path === '/v1/teams/credential-resources/entitled/discover') {
      for await (const chunk of request) discoveryBody += String(chunk);
    } else request.resume();
    response.setHeader('content-type', 'application/json');
    if (path === groupPath) {
      const group = JSON.parse(new URL(request.url!, 'http://localhost').searchParams.get('group')!);
      if (mixed && group.groupId === 'sibling-pool') {
        siblingReads++;
        if (siblingReads > 1) { response.writeHead(503).end('{}'); return; }
        response.end(JSON.stringify({ group: await sibling.readGroup() }));
        return;
      }
      if (owned && homeReads.filter(read => read === groupPath).length > 1) {
        response.writeHead(503).end('{}');
        return;
      }
      response.end(JSON.stringify({ group: await pool!.readGroup() }));
      return;
    }
    if (path.endsWith('/connected-accounts/purposes')) {
      response.end(JSON.stringify({ status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{ purpose: savedPurpose, target: poolTarget }] } } } }));
      return;
    }
    if (path === '/v2/changes') {
      response.end(JSON.stringify({ changes: [], nextCursor: 0 }));
      return;
    }
    if (path === '/v2/account/settings') {
      response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
      return;
    }
    if (path === '/v1/account/encryption/currentness') { response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 })); return; }
    if (path === '/v1/account/encryption') {
      response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      return;
    }
    if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) { response.end(JSON.stringify({ status: 'present', revision: 1,
      content: { t: 'plain', v: savedGateway } })); return; }
    if (path.startsWith('/v1/teams/credential-resources/entitled/')) {
      const { applications } = discoveryBody ? JSON.parse(discoveryBody) as { applications?: typeof offered[number]['application'][] } : {};
      const resource = { id: 'team-account', teamId: 'team', displayName: null,
        sourceOwnerDisplayName: 'Colleague', resourceRevision: 4, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: null, providerModels: offered, connectedServiceSelections: [],
        sourcePresentation: { kind: 'connected_service', service } };
      response.end(JSON.stringify({ nextCursor: null, ...(discoveryBody ? { failures: !shared && automatic
        ? [{ teamId: 'team', error: 'not_found_or_not_visible' }] : [] } : {}),
        resources: shared ? [resource] : [],
        ...(applications ? { applicationPages: applications.map(application => ({ nextCursor: null, resources: shared ? [{
          ...resource, providerModels: offered.filter(row => row.application.endpointTemplateId === application.endpointTemplateId
            && row.application.protocol === application.protocol),
        }] : [] })) } : {}),
      }));
      return;
    }
    response.writeHead(404).end('{}');
  });
  const updates = new AccountUpdatesServer(home, { path: '/v1/updates' });
  home.listen(0, '127.0.0.1');
  await once(home, 'listening');
  const homeAddress = home.address();
  if (!homeAddress || typeof homeAddress === 'string') throw new Error('Expected a TCP Home');
  const homeUrl = `http://127.0.0.1:${homeAddress.port}`;
  const brokerBodies: string[] = [];
  const broker = createServer(async (request, response) => {
    if (request.url === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
      response.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }).end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += String(chunk);
    brokerBodies.push(body);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ output_text: review ? JSON.stringify({ findings: [], summary: 'The borrowed account answered.' })
      : automatic ? 'The borrowed account answered.' : 'answered' }));
  });
  broker.listen(0, '127.0.0.1');
  await once(broker, 'listening');
  const brokerAddress = broker.address();
  if (!brokerAddress || typeof brokerAddress === 'string') throw new Error('Expected a TCP broker');
  const releaseHome = publishServerHttpRuntimeOrigin(homeUrl, 'https', undefined, 'home');
  try {
    await withConfiguredDaemonTestHome({ prefix: 'pool-run-', env: { HAPPIER_SERVER_URL: homeUrl } }, async ({ homeDir }) => {
      const host = await openPoolHost(homeDir, false, false, false, undefined, false, false, automatic, mixed);
      pool = host.pool;
      host.spent.clear();
      const { fixture, owner, requestAuth, accountAuthority, vendorKeys } = host;
      // The control HTTP fixture and Session runner share a process, unlike the real daemon and runner.
      const daemonScope = new AsyncLocalStorage<true>();
      const runtimeRegistry = attachedNamedPool ? null : vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry')
        .mockReturnValue({ ...fixture.lease, release: async () => {} });
      const credentials = { token: homeToken, encryption: null } as const;
      const catalog = fixture.snapshot.providerConnectionsCatalog;
      if (catalog?.status !== 'ready') throw new Error('Expected the saved gateway');
      savedGateway = { ...catalog.catalog, connections: catalog.catalog.connections.map(connection => ({ ...connection,
        purposeBindingDefaults: { upstream: { kind: 'group', service, groupId: 'source-pool' } } })) };
      setActiveAccountSettingsSnapshot({ ...fixture.snapshot, source: 'network', rawSettings: {}, scopeKey: resolveAccountSettingsScopeKey(credentials) });
      if (named || namesPool) await writeCredentialsTokenOnly(credentials);
      if (named) {
        savedPurpose = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
          agentId: fixture.agentId, contributions: fixture.contributes,
          catalogEntry: fixture.contributes.catalogEntriesById[fixture.agentId],
        })?.authorizedPurposes[0]?.purpose;
        expect(savedPurpose).toBeDefined();
      }
      const getRuntimeState = pluginReloadController.getState.bind(pluginReloadController);
      const isRuntimeCurrent = pluginReloadController.isRuntimeRegistryCurrent.bind(pluginReloadController);
      const activeRuntime = vi.spyOn(pluginReloadController, 'getState').mockImplementation(() => {
        if (!attachedNamedPool) return { ...getRuntimeState(), activeRegistry: fixture.lease.registry };
        return daemonScope.getStore() && fixture.gateway ? fixture.gateway.controller.getState() : getRuntimeState();
      });
      const runtimeCurrent = vi.spyOn(pluginReloadController, 'isRuntimeRegistryCurrent').mockImplementation(registry => {
        if (!attachedNamedPool) return true;
        return daemonScope.getStore() && fixture.gateway
          ? fixture.gateway.controller.isRuntimeRegistryCurrent(registry)
          : isRuntimeCurrent(registry);
      });
      const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.lease.registry });
      const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({
        resolveAgentIdentity: () => ({ pluginId: 'acme.managed-run', localId: 'agent' }) });
      const template = resolveProviderSourceFacts(fixture.record).endpointTemplates.find(candidate => candidate.id === 'api')!;
      const application = { agentTargetKey: fixture.agentTargetKey, implementationIdentity: provider,
        endpointTemplateId: template.id, protocol: template.protocol };
      const borrowed = { teamId: 'team', resourceId: 'team-account', expectedResourceRevision: 4, deliveryMode: 'brokered' as const, modelId: 'example' };
      const facts = resolveProviderSourceFacts(fixture.record);
      const sourceFacts = ProviderModelBindingSourceV1Schema.parse({
        endpoint: { id: template.id, protocol: template.protocol, capabilities: template.capabilities },
        credential: facts.credential, compatibilityOverrides: facts.compatibilityOverrides,
      });
      const offer = (modelIds: string[]) => modelIds.map(modelId =>
        TeamCredentialProviderModelCatalogEntryV1Schema.parse({
          selection: { kind: 'team_credential_provider_model', agentTargetKey: fixture.agentTargetKey, ...borrowed, modelId },
          descriptor: { id: modelId, name: modelId }, application, sourceRevision: 'source-v1', availability: 'available', sourceFacts,
        }));
      if (automatic) {
        offered = offer(namesUnavailableModel ? [inheritedModelId]
          : namesModel ? ['alternative', 'example']
            : offersParentModel ? ['example', inheritedModelId] : ['example']);
      }
      const attached = road === 'Automatic attached' || attachedNamedPool || named ? createMutableApiSessionClientFixture({
        sessionId: 'parent-team-pool', metadata: createTestMetadata({ path: homeDir }),
        overrides: { enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }) },
      }) : undefined;
      let readHost: () => ExecutionRunHostBridge | null = () => null;
      const registrations: ReturnType<typeof readConnectedServiceChildSelectionsFromEnv>[] = [];
      const startDaemon = () => createPoolRunMaterializer({
        fixture, credentials, parentSessionId: attached?.sessionId ?? null,
        listAccounts: ({ service: requested }) => buildQualifiedPluginContributionKey(requested) === buildQualifiedPluginContributionKey(siblingService)
          ? sibling.listAccounts() : pool!.listAccounts(),
        nativeUrl: host.nativeUrl!,
        readHost: () => readHost(),
        withDaemonScope: operation => daemonScope.run(true, operation),
        onRegistered: env => registrations.push(readConnectedServiceChildSelectionsFromEnv(env)),
      });
      let daemon = automatic ? await startDaemon() : null;
      const stopDaemon = async () => {
        if (!daemon) return;
        const closed = daemon.close();
        daemon.server.closeAllConnections();
        daemon = null;
        await closed;
      };
      const opened: unknown[] = [];
      const readAccountSettingsSnapshot = createExecutionRunAccountSettingsSnapshotResolver({ machineId: fixture.machineId,
        serverHttpBaseUrl: homeUrl, readCredentials: async () => credentials, isOwnerCurrent: () => true, onSettings() {} });
      const readRegistry = async <T>(read: (registry: typeof fixture.contributes) => T | Promise<T>) => await read(fixture.contributes);
      const models = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => ({ ...fixture.lease, release: async () => {} }),
        getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
        resolveManagedPurposeBindingIntent: owner.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
        readPoolTeamModels: async ({ applications }) => (await pool!.readGroup()).activeConnectedAccountId ? null
          : applications.map(application => TeamCredentialProviderModelCatalogEntryV1Schema.parse({
            selection: { kind: 'team_credential_provider_model', resourceId: 'team-account', teamId: 'team', expectedResourceRevision: 4,
              deliveryMode: 'brokered', agentTargetKey: fixture.agentTargetKey, modelId: 'example' },
            descriptor: { id: 'example', name: 'Example' }, application, sourceRevision: 'source-v1', availability: 'available' })),
        modelSettingsMutation: unused });
      const inSession = road === 'pool in a Session' || road === 'Automatic attached';
      const openTeamBinding: ExecutionRunTeamCredentialProviderBindingPreparer = async ({ runId, selection }) => {
        if (!selection) return null;
        opened.push({ selection, attested: bridge.resolveLiveBrokerAuthority({ v: 1, executionRunId: runId, expectedOccurrenceId: null }) });
        const facts = resolveProviderSourceFacts(fixture.record);
        return await openSessionTeamCredentialProviderBinding({ consumer: { kind: 'execution_run', executionRunId: runId },
          machineId: fixture.machineId, agentId: fixture.agentId, agentTargetKey: selection.agentTargetKey, modelId: selection.modelId,
          binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: selection.resourceId, teamId: selection.teamId,
            expectedResourceRevision: selection.expectedResourceRevision, deliveryMode: selection.deliveryMode },
          lease: fixture.lease, materializationBaseDir: homeDir, signal: new AbortController().signal,
          readCatalog: usesCliNamedPool ? async (signal, exactApplication) => await readSessionTeamCredentialProviderModels({
            homeDomainAction: createAccountServerActionDeps({ credentials, token: credentials.token,
              serverId: 'home', serverHttpBaseUrl: homeUrl }).homeDomainAction!,
            lease: fixture.lease, agentId: fixture.agentId, agentTargetKey: selection.agentTargetKey,
            resourceId: selection.resourceId, teamId: selection.teamId, executionMachineId: fixture.machineId,
            deliveryMode: selection.deliveryMode, signal,
            ...(exactApplication ? { application: exactApplication } : {}),
          }) : async () => shared ? [{ selection, descriptor: { id: selection.modelId, name: 'Example' }, sourceRevision: 'source-v1',
            availability: 'available', application, sourceFacts: ProviderModelBindingSourceV1Schema.parse({
              endpoint: { id: template.id, protocol: template.protocol, capabilities: template.capabilities },
              credential: facts.credential, compatibilityOverrides: facts.compatibilityOverrides }) }]
            // What the real reader throws once the Home no longer lists the account for this person.
            : Promise.reject(new SessionTeamCredentialBindingRejectedError('access_removed')),
          openBroker: async request => ({ ok: true, authority: { payload: {
            v: 1, grantId: 'grant', aud: 'happier-provider-broker-route-v1', issuedAt: 1, expiresAt: 2, teamId: 'team',
            resourceId: request.resourceId, sourceRevision: request.sourceRevision, brokerPlacementFingerprint: 'c'.repeat(64), initiatorTokenEpoch: 0,
            initiator: { accountId: 'owner', machineId: fixture.machineId, endpointId: 'a'.repeat(64) },
            target: { custodianAccountId: 'colleague', machineId: 'broker', endpointId: 'b'.repeat(64) }, consumer: request.consumer, application: request.application,
          }, signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url: 'A'.repeat(4412) } },
            target: { custodianAccountId: 'colleague', brokerMachineId: 'broker', endpointId: 'b'.repeat(64), endpointRevision: 1,
              endpoint: { endpointId: 'b'.repeat(64) } } }),
          openTunnel: async () => ({ localPort: brokerAddress.port, localCapability: 'c'.repeat(64), observedPath: 'relay',
            retire: async () => {}, close: async () => {} }) });
      };
      // Send the attached Run's Provider requests through the actual retained daemon snapshot.
      const resolveRetainedProfileCatalog = async (
        target: Parameters<typeof resolveExecutionRunRuntimeBackendTarget>[0],
      ) => {
        if (!attached || !fixture.gateway) throw new Error('Expected an attached pool Run');
        const backendTarget = resolveExecutionRunRuntimeBackendTarget(target, fixture.contributes);
        const retainedAgent = fixture.lease.registry.agentRuntimesByAgentId.get(fixture.agentId)?.sessionRunnerFactoryBinding;
        if (!backendTarget || !retainedAgent) throw new Error('Expected the Agent snapshot binding');
        const sessionId = attached.sessionId;
        const context: Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[1] = {
          sessionId, runner: { pid: 123, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'pool-run' },
          retainedAgent, invocationContext: { cwd: homeDir, environment: {}, providerBindingActive: false },
          trackedSession: { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: sessionId },
          isCurrent: async () => true,
        };
        const snapshots = createRunnerExecutionRunSnapshots({ controller: fixture.gateway.controller,
          resolveProviderPreparation: async request => ({
            providerAccountId: 'owner', featureEnabled: true, happyHomeDir: homeDir,
            accountSettingsSnapshot: await readAccountSettingsSnapshot(),
            readCurrentnessRefusal: async () => null,
            ...(request.teamCredentialModel ? { prepareTeamCredentialProviderBinding: openTeamBinding } : {}),
          }),
        });
        const dispatch = async (operation: unknown, snapshotId?: string, signal?: AbortSignal) => {
          const response = AgentRuntimeDaemonServiceResponseV1Schema.parse(await snapshots.dispatch(
            AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
              context: { token: 'A'.repeat(43), sessionId, ...(snapshotId ? { executionRunSnapshotId: snapshotId } : {}) },
              operation }), { ...context, signal }));
          if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
          return response.result;
        };
        const acquired = await dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: readBackendTargetRefV2(backendTarget) });
        if (acquired.kind !== 'execution_run.snapshot') throw new Error('Expected the retained Run snapshot');
        const { snapshotId } = acquired;
        const providerLaunch: ExecutionRunProviderLaunchServices = {
          async prepareLaunch(request, signal) {
            const result = await dispatch({ kind: 'execution_run.provider.prepare_v1', ...request,
              backendTarget: readBackendTargetRefV2(request.backendTarget) }, snapshotId, signal);
            if (result.kind !== 'execution_run.provider.prepared') throw new Error('Expected Run Provider preparation');
            if (!result.ok) throw Object.assign(new Error(result.providerError.code), { code: result.providerError.code });
            return {
              environment: Object.fromEntries(result.environmentOverlay.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])),
              unsetEnvKeys: result.environmentOverlay.filter(entry => entry.value === null).map(entry => entry.name),
              providerBinding: result.providerBinding, connectedServices: result.connectedServices,
              additionalRedactionValues: result.additionalRedactionValues, sanitizeDiagnosticText: value => value,
              revalidateBeforeCommit: async signal => {
                const current = await dispatch({ kind: 'execution_run.provider.revalidate_v1' }, snapshotId, signal);
                if (current.kind !== 'execution_run.provider.revalidated') throw new Error('Expected Run Provider revalidation');
                return current.result;
              },
              cleanupOnExit: async () => { await dispatch({ kind: 'execution_run.provider.release_v1' }, snapshotId); },
            };
          },
        };
        const retainedAgentIds = new Set([acquired.agent?.descriptor.agentId, acquired.runnerAgent?.descriptor.agentId]);
        const runnerContributions = createResolvedContributionRegistry({
          agents: fixture.contributes.agents.filter(agent => retainedAgentIds.has(agent.id)),
        });
        return { profileCatalog, engineRegistry: { ...engineRegistry, contributions: runnerContributions }, providerLaunch,
          release: async () => { await dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId }); } };
      };
      const createBridge = (): ExecutionRunHostBridge => new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: homeDir, happyHomeDir: homeDir,
        machineId: fixture.machineId, runtimeAccountId: 'owner', sendAcp: async () => {},
        ...(attached ? { sessionInteractionHost: { session: attached, machineId: fixture.machineId,
          permissionHandler: new ProviderEnforcedPermissionHandler(attached, { logPrefix: '[Team pool fixture]' }),
          ...((namesPool || inheritsPool) ? { readAppliedChildSelection: () => ({ status: 'applied' as const,
            backendTarget: fromAnotherAgent ? { kind: 'builtInAgent' as const, agentId: 'codex' }
              : { kind: 'agent' as const, identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
            modelId: inheritedModelId, reasoningEffort: inheritedEffort,
            ...(inheritsPool ? { modelSelection: { providerConnectionId: null, agentTargetKey: fixture.agentTargetKey,
              modelId: inheritedModelId }, connectedServices } : { connectedServices: null }) }) } : {}),
          prepareRunTeamCredentialProviderBinding: async () => null,
        } } : {}),
        resolveAccountSettingsSnapshot: readAccountSettingsSnapshot,
        prepareManagedEndpoint: createExecutionRunManagedProviderEndpointPreparer({ machineId: fixture.machineId, accountId: 'owner',
          readAccountSettingsSnapshot: async () => await readAccountSettingsSnapshot(), resolveManagedPurposeBindingIntent: owner.resolveBindingIntent,
          openSource: createDaemonAccountConnectionManagedConsumerOpen({ homeId: 'home', accountId: 'owner', machineId: () => fixture.machineId,
            isHomeCurrent: () => true, custody: machineId => createManagedProviderExplicitStartCustody({ machineId, happyHomeDir: homeDir,
              runtimeRegistryLease: fixture.lease, accountAuthority }),
            withRegistry: readRegistry, projectModelsForAccount: models.projectModelsForAccount, openRemote: unused }) }),
        ...(inSession ? { readModelProjection: async (request, signal) => await models.projectModels(request, signal) } : {}),
        resolveProvidersFeatureEnabled: () => true,
        resolveManagedPurposeBindingIntent: owner.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
        managedProviderAccountAuthority: accountAuthority,
        connectedAccountProviderLaunch: { purposeBindings: owner, connectedAccountRequestAuth: requestAuth },
        // A Session's own process knows only its Agent, no provider.
        resolveExecutionRunProfileCatalog: async target => attachedNamedPool && target
          ? await resolveRetainedProfileCatalog(target)
          : { profileCatalog, engineRegistry: inSession ? { ...engineRegistry,
            contributions: { ...engineRegistry.contributions, providersByContributionKey: new Map() } } : engineRegistry },
        prepareRunTeamCredentialProviderBinding: openTeamBinding,
      });
      let bridge = createBridge();
      readHost = () => bridge;
      const choice = road === 'gateway' ? { providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), agentTargetKey: fixture.agentTargetKey, modelId: 'example' }
        : automatic ? { providerConnectionId: null, agentTargetKey: fixture.agentTargetKey, modelId: 'default' }
          : { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId: 'example' };
      // A gateway names its pool itself; the Run binds no Account.
      const connectedServices = { v: 2 as const, bindingsByServiceId: road === 'gateway' ? {} : {
        'acme.shared-registry/accounts': { source: 'connected' as const, selection: 'group' as const, groupId: 'source-pool' },
        ...(mixed ? { 'acme.managed-run/sibling': { source: 'connected' as const, selection: 'group' as const, groupId: 'sibling-pool' } } : {}) } };
      const started: string[] = [];
      const start = async (accountId: string, turn: string, direct?: TeamCredentialProviderModelSelectionV1) => {
        const request = { sessionId: attached?.sessionId ?? null, intent: review ? 'review' : 'agent', notifyParentOnCompletion: false,
        backendTarget: convertBackendTargetRefV2ToV1({ kind: 'backend', backendId: review ? 'acme.managed-run/engine' : fixture.agentId }),
        ...(review ? { runnerAgentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.managed-run', localId: 'agent' } } } : {}),
        ...(review ? { roleId: 'reviewer', resolvedRole: resolveExecutionRunRoleV1({
          roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} },
        })!, requestedBy: 'account_owner' as const } : {}),
        ...(!reopensNamedPool ? { instructions: turn } : {}),
        ...(direct ? { teamCredentialModel: direct } : inheritsPool ? {} : namesPool ? {
          connectedServices,
          ...((namesModel || namesUnavailableModel) ? { modelSelection: { providerConnectionId: null, agentTargetKey: fixture.agentTargetKey, modelId: 'example' } } : {}),
        } : { modelSelection: choice, ...(named
          ? { connectedServicesDefaultServiceIds: [buildQualifiedPluginContributionKey(service)] } : { connectedServices }) }),
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: automatic && !reopensNamedPool ? 'bounded' : 'long_lived',
        ...(reopensNamedPool ? { initialInput: { kind: 'deferred_session_pending' as const } } : {}),
        ioMode: 'request_response' } as const;
        const requesterWorkAttributionV1 = { serverId: 'home', accountId, machineId: fixture.machineId, installationId: 'installation' };
        let cliRequest: ReturnType<typeof ExecutionRunStartRequestSchema.parse> | undefined;
        if (usesCliNamedPool) {
          const path = ['session', 'run', 'start'];
          const command = await resolveAdmittedActionCliCommand(path);
          if (!command) throw new Error('Expected the Run start CLI command');
          const parsed = parseActionCliCommandInput(command, [...path, '--input-json', JSON.stringify({
            ...request, ...(attached ? {} : { cwd: homeDir }), modelSelection: undefined,
            ...(!direct ? {
              connectedServices: mixed ? connectedServices : 'acme.shared-registry/accounts:group:source-pool',
              ...((namesModel || namesUnavailableModel) ? { modelId: 'example' } : {}),
            } : {}),
          })]);
          if (!parsed.ok) throw new Error(JSON.stringify(parsed));
          const composed = composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
            wholeInputSchema: command.wholeInputSchema, callerSchema: command.callerSchema, bindInput: command.spec.cli?.bindInput,
            context: { actionId: command.actionId, invocationId: 'pool-run-fixture', commandPath: path } });
          if (!composed.ok) throw new Error(JSON.stringify(composed));
          cliRequest = ExecutionRunStartRequestSchema.parse(composed.input);
        }
        const run = await bridge.start({ ...(cliRequest ?? request), requesterWorkAttributionV1 });
        started.push(run.runId);
        return run;
      };
      const answered = async (count: number) => await vi.waitFor(() => expect(brokerBodies.length + vendorKeys.length,
        JSON.stringify({ runs: started.map(id => bridge.get(id)?.error ?? bridge.get(id)?.status), homeReads, opened })).toBe(count), { timeout: 15_000 });
      try {
        if (namesUnavailableModel) {
          pool.removeMember('first');
          pool.removeMember('second');
          pool.makeBorrowedActive();
          const { runId } = await start('owner', 'Ask for the explicitly selected model');
          await bridge.waitForTerminal(runId);
          expect(bridge.get(runId)?.error?.code).toBe('provider_model_not_found');
          expect(brokerBodies).toEqual([]);
          expect(vendorKeys).toEqual([]);
          return;
        }
        if (ownsUnpinnedPool) {
          const { runId } = await start('owner', 'Ask the Agent without selecting a model');
          await bridge.waitForTerminal(runId);
          expect(bridge.get(runId)).toMatchObject({ status: 'succeeded', summary: 'The owned account answered.' });
          expect(bridge.get(runId)?.launch).toMatchObject({
            modelId: inheritedModelId, sessionConfigOptionOverrides: { overrides: { [inheritedEffort.optionId]: { value: inheritedEffort.value } } },
          });
          expect(vendorKeys).toEqual(['Bearer key-first']);
          expect(brokerBodies).toEqual([]);
          return;
        }
        if (reopensNamedPool) {
          pool.makeBorrowedActive();
          const { runId } = await start('owner', '');
          expect(await bridge.send(runId, { message: 'Initial turn with no model' })).toMatchObject({ ok: true });
          const waitForIdleTurn = async (count: number) => {
            await answered(count);
            await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
          };
          await waitForIdleTurn(1);
          expect(brokerBodies.map(body => JSON.parse(body).model)).toEqual(['example']);

          if (restartsService) {
            await bridge.dispose();
            await stopDaemon();
            daemon = await startDaemon();
            bridge = createBridge();
            offered = offer([inheritedModelId, 'alternative', 'example']);
            const reopened = await bridge.send(runId, { message: 'Reopen from the retained Run', resume: true });
            expect(reopened, JSON.stringify(reopened)).toMatchObject({ ok: true });
            await waitForIdleTurn(2);
            expect(brokerBodies.map(body => JSON.parse(body).model)).toEqual(['example', 'example']);
            await bridge.stop(runId);
            await bridge.waitForTerminal(runId);
            offered = offer(['alternative']);
            expect(await bridge.send(runId, { message: 'Reopen with the retained model unavailable', resume: true }))
              .toMatchObject({ ok: false, errorCode: 'provider_model_not_found' });
            expect(brokerBodies).toHaveLength(2);
            expect(vendorKeys).toEqual([]);
            return;
          }

          await bridge.stop(runId);
          await bridge.waitForTerminal(runId);
          offered = offer([inheritedModelId, 'alternative', 'example']);
          const reopened = await bridge.send(runId, { message: 'First turn after reopen', resume: true });
          expect(reopened, JSON.stringify(reopened)).toMatchObject({ ok: true });
          await waitForIdleTurn(2);
          expect(await bridge.send(runId, { message: 'Second turn after reopen' })).toMatchObject({ ok: true });
          await waitForIdleTurn(3);
          expect(brokerBodies.map(body => JSON.parse(body).model)).toEqual(Array(3).fill('example'));
          expect(vendorKeys).toEqual([]);
          expect(bridge.getPublic(runId)?.resolvedSelection).toMatchObject({ connectedServices, modelSelection: {
            providerConnectionId: null, agentTargetKey: fixture.agentTargetKey, modelId: 'example',
          } });
          return;
        }
        if (owned) {
          const run = await start('owner', 'Ask the owned account');
          await bridge.waitForTerminal(run.runId);
          expect(homeReads.filter(read => read === groupPath)).toHaveLength(1);
          expect(bridge.get(run.runId)).toMatchObject({ status: 'succeeded', summary: 'The owned account answered.' });
          expect(vendorKeys).toEqual(['Bearer key-first']);
          expect(opened).toEqual([]);
          return;
        }
        if (automatic) {
          if (!keepsOwnedMember) pool.removeMember('first');
          pool.removeMember('second');
          pool.makeBorrowedActive();
          const run = await start('owner', 'Ask the borrowed account');
          await bridge.waitForTerminal(run.runId);
          if (mixed) {
            expect(siblingReads, JSON.stringify({ homeReads, error: bridge.getPublic(run.runId)?.error })).toBe(1);
            expect(registrations).toHaveLength(1);
            expect([...registrations[0]!.keys()]).toEqual([buildQualifiedPluginContributionKey(siblingService)]);
            expect([...registrations[0]!.values()]).toMatchObject([{ groupId: 'sibling-pool', activeProfileId: 'first' }]);
          }
          expect(bridge.get(run.runId), JSON.stringify({ homeReads, error: bridge.getPublic(run.runId)?.error })).toMatchObject({
            status: 'succeeded', summary: 'The borrowed account answered.',
          });
          expect(homeReads.filter(read => read === groupPath)).toHaveLength(mixed ? 2 : 1);
          const modelId = offersParentModel ? inheritedModelId : 'example';
          expect(brokerBodies.map(body => JSON.parse(body))).toEqual([
            expect.objectContaining({ input: expect.stringContaining('Ask the borrowed account'), model: modelId }),
          ]);
          expect(bridge.getPublic(run.runId)?.resolvedSelection).toMatchObject({ connectedServices });
          expect(bridge.getPublic(run.runId)?.resolvedSelection?.teamCredentialModel).toBeUndefined();
          expect(vendorKeys).toEqual([]);
          expect(opened).toEqual([{ selection: expect.objectContaining({ ...borrowed, modelId }), attested: expect.objectContaining({ status: 'current',
            teamCredentialProviderModel: { resourceId: 'team-account', deliveryMode: 'brokered' } }) }]);
          shared = false;
          siblingReads = 0;
          const refused = await start('owner', 'After withdrawal');
          await bridge.waitForTerminal(refused.runId);
          const refusal = bridge.getPublic(refused.runId)?.error;
          expect(refusal).toMatchObject({
            code: 'session_team_credential_binding_rejected', details: { reason: 'access_removed' },
          });
          if (offersParentModel) {
            homeReads.length = 0;
            const picked = await start('owner', 'Pick the unshared model directly', offer([modelId])[0]!.selection);
            await bridge.waitForTerminal(picked.runId);
            const directRefusal = bridge.getPublic(picked.runId)?.error;
            expect(directRefusal).toMatchObject({ code: refusal?.code, details: refusal?.details });
            expect(describeTeamCredentialRefusal(directRefusal?.code, directRefusal?.details))
              .toBe('You no longer have access to this shared model. Choose another model.');
            expect(homeReads).toContain('/v1/teams/credential-resources/entitled/list');
            expect(homeReads).not.toContain(groupPath);
          }
          expect(brokerBodies).toHaveLength(1);
          return;
        }
        const { runId } = await start('owner', 'own first');
        await answered(1);
        const send = async (message: string, count: number) => {
          await expect(bridge.send(runId, { message })).resolves.toMatchObject({ ok: true });
          await answered(count);
        };
        await send('own second', 2);
        expect(vendorKeys).toEqual(['Bearer key-first', 'Bearer key-first']);
        expect(opened).toEqual([]);

        const reopen = async (turn: string, reopened = runId) => {
          await bridge.stop(reopened);
          await bridge.waitForTerminal(reopened);
          return await bridge.send(reopened, { message: turn, resume: true });
        };
        pool.makeBorrowedActive();
        await expect(reopen('borrowed first')).resolves.toMatchObject({ ok: true });
        await answered(3);
        await send('borrowed second', 4);
        expect(brokerBodies.map(body => JSON.parse(body).input)).toEqual(['borrowed first', 'borrowed second']);
        expect(vendorKeys).toHaveLength(2);
        // The Home asks this Run's owner which account it may use; the person's choice stays the pool.
        expect(opened).toEqual([{ selection: expect.objectContaining(borrowed), attested: expect.objectContaining({ status: 'current',
          teamCredentialProviderModel: { resourceId: 'team-account', deliveryMode: 'brokered' } }) }]);
        expect(bridge.getPublic(runId)?.resolvedSelection).toMatchObject({ modelSelection: choice, connectedServices });
        expect(bridge.getPublic(runId)?.resolvedSelection).not.toHaveProperty('teamCredentialModel');
        expect(bridge.get(runId)?.launch?.teamCredentialModel).toMatchObject(borrowed);

        pool.makeOwnActive();
        await expect(reopen('own again first')).resolves.toMatchObject({ ok: true });
        await answered(5);
        await send('own again second', 6);
        expect(vendorKeys).toEqual(Array(4).fill('Bearer key-first'));
        expect(brokerBodies).toHaveLength(2);
        expect(bridge.get(runId)?.launch).not.toHaveProperty('teamCredentialModel');
        expect(bridge.get(runId)?.launch?.modelSelection).toEqual(choice);

        // Another person's Run decides nothing about this pool.
        pool.makeBorrowedActive();
        homeReads.length = 0;
        await start('guest', 'guest').then(guest => bridge.waitForTerminal(guest.runId), () => undefined);
        expect(homeReads.filter(path => path.includes('/qualified/group') || path.includes('/credential-resources/'))).toEqual([]);
        expect(opened).toHaveLength(1);

        // The same shared account picked directly, without the pool.
        const direct = await start('owner', 'direct', { kind: 'team_credential_provider_model', agentTargetKey: fixture.agentTargetKey, ...borrowed });
        await answered(7);

        shared = false;
        const refusal = { ok: false, errorCode: 'session_team_credential_binding_rejected', details: { reason: 'access_removed' } };
        expect(await reopen('fourth')).toMatchObject(refusal);
        expect(await reopen('direct again', direct.runId)).toMatchObject(refusal);
        const refused = await start('owner', 'fifth');
        await bridge.waitForTerminal(refused.runId);
        expect(bridge.getPublic(refused.runId)?.error).toMatchObject({ code: 'session_team_credential_binding_rejected',
          details: { reason: 'access_removed' } });
        expect(brokerBodies.length + vendorKeys.length).toBe(7);
      } finally {
        await bridge.dispose();
        await stopDaemon();
        resetActiveAccountSettingsSnapshotForTests();
        runtimeRegistry?.mockRestore();
        activeRuntime.mockRestore();
        runtimeCurrent.mockRestore();
        await host.close();
      }
    });
  } finally {
    releaseHome();
    updates.disconnectSockets(true);
    home.closeAllConnections();
    await updates.close();
    for (const server of [broker]) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});
