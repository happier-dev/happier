import { expect, it, onTestFinished, vi } from 'vitest';
import {
  buildProviderAccountUsageRecordId, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupActiveAccountV4Schema,
  QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema, QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountRefSchema,
  type ProviderAccountUsageRecordKeyV1,
} from '@happier-dev/protocol';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import axios from 'axios';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

import type { startDaemonControlServer } from '@/daemon/controlServer';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Replace only the listener. The callback comes from the real daemon startup.
vi.mock('@/daemon/controlServer', async original => ({
  ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

it('follows the current pool account when a reattached Session reports an older sign-in before registering', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const groupId = 'main';
  const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
  const members = ['first', 'second'];
  const group = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service, groupId }, incarnation: 'main-1', displayName: 'Main',
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
    activeConnectedAccountId: 'second', generation: 2, runtimeStateRevision: 1, state: {},
    createdAt: 1, updatedAt: 2,
    members: members.map((connectedAccountId, index) => ({
      v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 2,
    })),
  });
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service, accounts: members.map(accountId => ({
      ref: { service, accountId }, status: 'connected', authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
      configurationRevision: null, scopes: [],
    })),
  });
  const fixture = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, undefined, {
    ordinaryAccountSession: true, reattachedFromDiskMarker: true,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    readAdditionalHttpResponse: async url => {
      const { pathname } = new URL(url);
      if (pathname === '/v4/connect/qualified/group') return { status: 200, data: { group } };
      if (pathname === '/v4/connect/qualified/accounts') return { status: 200, data: accounts };
      return undefined;
    },
  });
  expect(fixture.connectedServiceRuntimeRegistry.getBySessionId(fixture.sessionId)).toBeFalsy();

  const authorize = boundary.control?.authorizeConnectedServiceRuntimeAuthFailure;
  const classification = sanitizeConnectedServiceRuntimeFailureClassification({
    kind: 'auth_expired', serviceId: buildQualifiedPluginContributionKey(service), profileId: 'first', groupId,
    source: 'stable_provider_message',
  });
  if (!authorize || !classification) throw new Error('Missing daemon refusal intake');
  await expect(authorize({ sessionId: fixture.sessionId, classification })).resolves.toMatchObject({
    status: 'authorized',
    replacementGeneration: { status: 'observed_generation', activeProfileId: 'second', generation: 2, credentialRevision: revision },
  });
});

async function createSavedKeyPoolFixture(owner: boolean) {
  const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
  const serviceId = buildQualifiedPluginContributionKey(service);
  const groupId = 'saved-keys';
  const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
  const members = ['first', 'second'];
  const custodian = owner ? 'requester' : 'computer-owner';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: custodian,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
  })).toString('base64url')}.fixture`, encryption: null };
  const resourceId = 'saved-key';
  const ref = formatSharedSavedSecretRefV1(resourceId);
  let group = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service, groupId }, incarnation: 'saved-keys-1', displayName: 'Saved keys',
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true },
    activeConnectedAccountId: 'first', generation: 1, runtimeStateRevision: 1, state: {},
    createdAt: 1, updatedAt: 1,
    members: members.map((connectedAccountId, index) => ({
      v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1,
    })),
  });
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service, accounts: members.map(accountId => ({
      ref: { service, accountId }, status: 'connected', authenticationModeId: 'token',
      revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
      configurationRevision: null, scopes: [],
    })),
  });
  const resources = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Saved key', kind: 'apiKey',
      ownerAccountId: 'requester', revision: 1, materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { v: 1, name: 'Saved key', kind: 'apiKey', value: 'synthetic-saved-key' } }),
  }] });
  const materialReaders: Array<string | null> = [];
  const previous = getActiveAccountSettingsSnapshot();
  onTestFinished(() => {
    if (previous) setActiveAccountSettingsSnapshot(previous);
    else clearActiveAccountSettingsSnapshot();
  });
  const fixture = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, undefined, {
    credentials, additionalPluginIds: [service.pluginId],
    ...(owner ? { ordinaryAccountSession: true, externalActionAccountId: custodian,
      accountActionCredentials: credentials, useInstalledConnectedServiceCredentialApi: true }
      : { freshRequesterCustody: true, externalActionAccountId: custodian,
        machineAccess: { custodianAccountId: custodian, role: 'use', admitted: true } }),
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    readAdditionalHttpResponse: async (url, request) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1) {
        const bearer = request?.headers?.Authorization;
        const reader = typeof bearer === 'string' ? readAccountIdFromToken(bearer.slice('Bearer '.length)) : null;
        materialReaders.push(reader);
        return { status: 200, data: reader === 'requester' ? resources : { resources: [] } };
      }
      if (pathname === '/v4/connect/qualified/group') return { status: 200, data: { group } };
      if (pathname === '/v4/connect/qualified/accounts') return { status: 200, data: accounts };
      if (pathname !== '/v4/connect/qualified/credential') return undefined;
      const account = QualifiedConnectedAccountRefSchema.parse(JSON.parse(searchParams.get('ref') ?? 'null'));
      return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account, authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationRevision: null, metadata: { scopes: [], providerIdentity: {
          accountId: `vendor-${account.accountId}`, organizationId: `org-${account.accountId}`,
        } },
        content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: ref } } },
      }) };
    },
  });
  const settings = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force',
    publication: 'invocation', expectedAccountEncryptionMode: 'plain' });
  setActiveAccountSettingsSnapshot(settings);
  expect(fixture.tracked.scopedSessionRequester).toBeUndefined();

  const bindings = { v: 2 as const, bindingsByServiceId: {
    [serviceId]: { source: 'connected' as const, selection: 'group' as const, groupId },
  } };
  fixture.tracked.spawnOptions = { ...fixture.tracked.spawnOptions!, connectedServices: bindings };
  fixture.connectedServiceRuntimeRegistry.registerTarget({
    pid: fixture.tracked.pid, sessionId: fixture.sessionId, agentId: fixture.retainedAgent.agentId,
    requesterWorkAttributionV1: fixture.tracked.requesterWorkAttributionV1,
    connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: {
      [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
        kind: 'group', serviceId, groupId, activeProfileId: 'first', fallbackProfileId: 'first', generation: 1, credentialRevision: revision, policy: null,
      }]),
    },
  });
  const commits: string[] = [];
  if (!owner) {
    const post = vi.mocked(axios.post).getMockImplementation()!;
    const updateRuntimeState = vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
      if (new URL(url).pathname !== '/v4/connect/qualified/group/runtime-state') throw new Error('Unexpected Home patch');
      expect(readAccountIdFromToken(String(request?.headers?.Authorization).slice('Bearer '.length))).toBe('requester');
      const { runtimeState } = QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(body);
      group = QualifiedConnectedAccountGroupV4Schema.parse({ ...group, runtimeStateRevision: group.runtimeStateRevision + 1,
        state: runtimeState.state ?? group.state, members: group.members.map(member => ({
          ...member, state: runtimeState.memberStates?.find(update => 'connectedAccountId' in member
            && 'connectedAccountId' in update && update.connectedAccountId === member.connectedAccountId)?.state ?? member.state,
        })),
      });
      return { status: 200, data: { group } };
    });
    vi.mocked(axios.post).mockImplementation(async (url, body, request) => {
      if (new URL(url).pathname !== '/v4/connect/qualified/group/active-account') return post(url, body, request);
      const mutation = QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(body);
      if (!('connectedAccountId' in mutation)) throw new Error('Expected an owned pool member');
      expect(mutation.expectedGeneration).toBe(group.generation);
      expect(readAccountIdFromToken(String(request?.headers?.Authorization).slice('Bearer '.length))).toBe('requester');
      commits.push(mutation.connectedAccountId);
      group = { ...group, generation: group.generation + 1,
        activeConnectedAccountId: mutation.connectedAccountId, runtimeStateRevision: group.runtimeStateRevision + 1 };
      return { status: 200, data: { group } };
    });
    onTestFinished(() => { updateRuntimeState.mockRestore(); vi.mocked(axios.post).mockImplementation(post); });
  }
  return { ...fixture, groupId, serviceId, materialReaders, commits };
}

it.each(['Full guest', 'computer owner'] as const)('records usage for a saved-reference key as %s', async role => {
  const fixture = await createSavedKeyPoolFixture(role === 'computer owner');
  const record = boundary.control?.handleProviderAccountUsageSnapshot;
  if (!record) throw new Error('Missing daemon usage intake');
  const accountSubjectId = 'provisional:runtime-sample';
  const recordKey: ProviderAccountUsageRecordKeyV1 = { providerId: fixture.serviceId, accountSubjectId, subjectKind: 'unknown', quotaScope: 'account' };
  const now = Date.now();
  const source = { bindingKind: 'group_member', serviceId: fixture.serviceId,
    groupId: fixture.groupId, profileId: 'first', groupGeneration: 1 } as const;
  const recordId = buildProviderAccountUsageRecordId({
    providerId: fixture.serviceId, accountSubjectId: 'vendor-first', subjectKind: 'account',
    quotaScope: 'organization', quotaScopeId: 'org-first',
  });
  await expect(record({
    sessionId: fixture.sessionId, source, deriveCredentialFingerprintFromSource: true,
    snapshot: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: recordKey.providerId,
      accountSubject: { kind: 'provisionalLocalSubject', id: accountSubjectId }, observedAtMs: now, fetchedAtMs: now,
      staleAfterMs: 300_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data', meters: [],
    },
  })).resolves.toMatchObject({ qualifiedSource: source, recordId });
  expect(fixture.materialReaders).toContain('requester');
  expect(fixture.materialReaders).not.toContain('computer-owner');
});

it('moves the Full guest pool once after a limit on its saved-reference key', async () => {
  const fixture = await createSavedKeyPoolFixture(false);
  const recover = boundary.control?.handleConnectedServiceRuntimeAuthFailure;
  const authorize = boundary.control?.authorizeConnectedServiceRuntimeAuthFailure;
  const classification = sanitizeConnectedServiceRuntimeFailureClassification({
    kind: 'usage_limit', source: 'structured_provider_error', limitCategory: 'usage_limit', quotaScope: 'account',
    serviceId: fixture.serviceId, groupId: fixture.groupId, profileId: null, sourceProviderAccountId: 'vendor-first',
    resetsAtMs: Date.now() + 60_000,
  });
  if (!authorize || !recover || !classification) throw new Error('Missing daemon limit intake');
  const input = { sessionId: fixture.sessionId, classification };
  const authorization = await authorize(input);
  expect(authorization).toMatchObject({ status: 'authorized', sourceBinding: { profileId: 'first', groupId: fixture.groupId } });
  if (authorization.status !== 'authorized') throw new Error('Missing authorized source');
  const result = await recover({ ...input, sourceAuthorization: authorization, switchesThisTurn: 0 });
  expect(result).toMatchObject({ status: 'switch_attempted' });
  expect(fixture.commits).toEqual(['second']);
  expect(fixture.materialReaders).toContain('requester');
  expect(fixture.materialReaders).not.toContain('computer-owner');
});
