import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { openRetainedArmedWorkflowV1, sealRetainedArmedWorkflowV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, sealProviderConnectionsContentV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { SessionModelSelectionV2Schema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { WorkflowRunSignInsV1Schema, projectWorkflowStepPoolSignInV1, selectWorkflowStepProviderV1, selectWorkflowStepSignInGrantsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import tweetnacl from 'tweetnacl';

import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { refreshHeldWorkflowStepPools } from '@/daemon/workflows/heldWorkflowStepSession';
import { runRetainedArmedWorkflow } from '@/daemon/workflows/retainedArmedWorkflow';
import { createRetainedArmedWorkflowFixture } from '@/daemon/workflows/retainedArmedWorkflow.testkit';
import type { WorkflowClaimForCoordination } from '@/daemon/workflows/worker';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

import { readDueStartSignIns, readKeptWorkflowSignIns, readRestrictedWorkflowRunSignIns } from './lendConnectedAccounts';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const account = { service, accountId: 'picked' };
const picked = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
  source: 'connected' as const, selection: 'profile' as const, profileId: account.accountId } } };
const secret = new Uint8Array(32).fill(23);
const expiresAtMs = String(Date.now() + 86_400_000);

/** The person's Home, which keeps the picked account as it is now, or no longer. */
function homeWith(accessToken: string | null) {
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!url.includes('/v4/connect/qualified/credential')) throw new Error(`Unexpected Home read ${url}`);
    if (!accessToken) return { status: 404, data: { error: 'connect_credential_not_found' } };
    return { status: 200, data: { ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: `csr_${accessToken.padEnd(22, '0')}`, configurationRevision: null,
      metadata: { kind: 'oauth', scopes: [], displayName: 'My subscription' },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
        payload: { v: 1, values: { accessToken, refreshToken: 'only-the-person-renews', expiresAtMs } } }) } };
  });
  onTestFinished(() => home.mockRestore());
}

type Execution = { agentTarget?: AgentExecutionTargetV1; connectedServices?: ConnectedServiceBindingsV2; modelSelection?: SessionModelSelection };
const lender = { credentials: { token: `h.${Buffer.from(JSON.stringify({ sub: 'person' })).toString('base64url')}.s`, encryption: { type: 'legacy' as const, secret } },
  serverHttpBaseUrl: 'http://home.test', accountMode: 'e2ee' as const, isCurrent: async () => true };
const readAtDueTime = async (execution: Execution = { connectedServices: picked }) => await readDueStartSignIns(lender, startWith(execution));
const startWith = (execution: Execution): Parameters<typeof readKeptWorkflowSignIns>[1] => ({
  definition: { inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'work', input: [], result: { kind: 'text' },
    document: { text: 'Work', references: [], attachments: [] }, execution: { ...execution, conversation: { kind: 'fresh' as const } } }] },
  workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' } }, workflowCopy: { children: {} } });

it.each(['due', 'kept'] as const)('names an incompatible shared pool in a %s Workflow', async kind => {
  const pooled = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected' as const, selection: 'group' as const, groupId: 'schedule-pool',
  } } };
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(new URL(url).pathname).toBe('/v4/connect/qualified/group');
    return { status: 200, data: { group: {
      v: 1, ref: { service, groupId: 'schedule-pool' }, incarnation: 'schedule-pool-incarnation',
      displayName: 'Scheduled coding', policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
      generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
      members: [
        { v: 1, connectedAccountId: account.accountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
        { v: 1, memberKey: 'shared', teamCredential: { teamId: 'lender-team', resourceId: 'lender-account' },
          state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 },
      ],
    } } };
  });
  onTestFinished(() => home.mockRestore());
  const execution = { connectedServices: pooled };
  const signIns = kind === 'due' ? await readAtDueTime(execution)
    : (await readKeptWorkflowSignIns(lender, startWith(execution), 'computer-of-friend', false)).signIns;
  expect(projectWorkflowStepPoolSignInV1(signIns, { connectedServices: pooled })).toMatchObject({
    errorCode: 'connected_account_not_lendable', error: expect.stringContaining('Scheduled coding'),
    details: { poolName: 'Scheduled coding' }, effectAttempted: false,
  });
  expect(signIns?.accounts).toEqual([]);
});

it('refuses a shared Pool immediately for an encrypted restricted Workflow on another computer', async () => {
  const pooled = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected' as const, selection: 'group' as const, groupId: 'schedule-pool',
  } } };
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(new URL(url).pathname).toBe('/v4/connect/qualified/group');
    return { status: 200, data: { group: {
      v: 1, ref: { service, groupId: 'schedule-pool' }, incarnation: 'schedule-pool-incarnation',
      displayName: 'Scheduled coding', policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
      generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
      members: [
        { v: 1, connectedAccountId: account.accountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
        { v: 1, memberKey: 'shared', teamCredential: { teamId: 'lender-team', resourceId: 'lender-account' },
          state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 },
      ],
    } } };
  });
  onTestFinished(() => home.mockRestore());
  await expect(readRestrictedWorkflowRunSignIns(lender, { agentTargets: new Map(), connectedServices: [pooled],
    providerConnectionIds: new Set(), defaultServiceIdsByAgentTargetKey: new Map(), startAgentTargets: new Map() },
    'computer-of-friend', false)).rejects.toMatchObject({ errorCode: 'hosted_worker_use_not_allowed',
      error: 'Choose your own computer with Full access to use this sign-in.', effectAttempted: false });
});

it.each(['due', 'kept', 'retained fire', 'retained fire with withdrawn share'] as const)('resolves a %s Workflow pool when its step needs it', async kind => {
  const withdrawn = kind === 'retained fire with withdrawn share';
  const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const agentTargetKey = buildBackendTargetKeyV2(codex);
  const groupId = 'team-work';
  const selection = { kind: 'team_credential_provider_model', teamId: 'lender-team', resourceId: 'lender-account',
    expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey, modelId: 'fixture-team-model' } as const;
  const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    expect(new URL(url).pathname).toBe('/v4/connect/qualified/group');
    expect(config?.headers?.Authorization).toBe(`Bearer ${lender.credentials.token}`);
    return { status: 200, data: { group: {
      v: 1, ref: { service, groupId }, incarnation: 'team-work-incarnation', displayName: 'Scheduled coding',
      policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
      generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, memberKey: 'shared', teamCredential: { teamId: selection.teamId, resourceId: selection.resourceId },
        state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
    } } };
  });
  const catalogReads: { url: string | undefined; authorization: unknown }[] = [];
  const catalog = vi.spyOn(axios, 'request').mockImplementation(async config => {
    if (config.url === 'http://home.test/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    catalogReads.push({ url: config.url, authorization: config.headers?.Authorization ?? config.headers?.authorization });
    const request = TeamCredentialResourceDiscoverInputV1Schema.parse(config.data);
    expect(request).toMatchObject({ teamIds: [selection.teamId], resourceIds: [selection.resourceId] });
    const applications = request.applications ?? (request.application ? [request.application] : []);
    const application = applications.find(application => !('kind' in application) && application.protocol === 'openai-responses');
    if (!application) throw new Error('Requester did not ask for a Codex Provider application');
    const resource = {
      id: selection.resourceId, teamId: selection.teamId, displayName: null, sourceOwnerDisplayName: null,
      resourceRevision: selection.expectedResourceRevision, connectedServiceSelections: [],
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
      directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
      sourcePresentation: { kind: 'connected_service', service }, providerModels: [{ selection,
        application,
        descriptor: { id: selection.modelId, name: 'Team model' }, sourceRevision: 'fixture-source-v7', availability: 'available',
      }],
    };
    const resources = withdrawn ? [] : [resource];
    return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources, nextCursor: null, failures: [],
      ...(applications.length > 1 ? { applicationPages: applications.map(query => ({ resources: query === application ? resources : [], nextCursor: null })) } : {}),
    }) };
  });
  onTestFinished(() => { home.mockRestore(); catalog.mockRestore(); });
  const execution = { agentTarget: codex, connectedServices: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected' as const, selection: 'group' as const, groupId,
  } } } };
  let signIns;
  if (kind === 'retained fire' || withdrawn) {
    const homeId = 'srv_shared-home';
    const attribution = { serverId: 'home-profile', accountId: 'person', machineId: 'computer-of-friend', installationId: 'installation' };
    const automationId = 'cd4638cd-444a-42fd-93a2-0be35bffdb9c';
    const triggerId = 'd64b55a0-33b9-4fdd-b878-c46459a57988';
    const installationXWingSeed = new Uint8Array(32).fill(41);
    const holder = { homeId, ...attribution, automationId, triggerId };
    const poolName = 'Scheduled coding';
    const { material, accountCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(
      holder, installationXWingSeed,
      { defaultsByAgentTargetKey: { [agentTargetKey]: execution.connectedServices }, accounts: [],
        pools: withdrawn ? [{ service, groupId, poolName, models: [{ agentTargetKey, selection }] }]
          : [{ service, groupId, accountId: 'personal-when-saved' }] }, undefined, { agentTarget: codex });
    const first = { agentTarget: codex, connectedServices: { v: 2 as const, bindingsByServiceId: {} } };
    const inlineDefinition = {
      ...material.definition.inlineDefinition!,
      blocks: [first, execution].map((step, index) => ({
        kind: 'step' as const, id: index === 0 ? 'first' : 'uses-pool', input: [], result: { kind: 'text' as const },
        document: { text: 'Work', references: [], attachments: [] }, execution: { ...step, conversation: { kind: 'fresh' as const } },
      })),
    };
    const sealedStart = await sealRetainedArmedWorkflowV1({ holder, randomBytes,
      installationXWingPublicKey: (await createXWingDraft11Recipient(installationXWingSeed)).publicKey,
      material: { ...material, definition: { ...material.definition, inlineDefinition } } });
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'due-workflow-pool-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const claim: WorkflowClaimForCoordination = { automationId, automationCause, accountCurrentness,
      runId: 'f64b55a0-33b9-4fdd-b878-c46459a57988', attempt: 1, expectedRevision: 1, definitionEnvelope: 'sealed' };
    const result = await runRetainedArmedWorkflow({ claim, homeId, happyHomeDir, installationXWingSeed,
      home: { token: 'machine-custodian', serverId: attribution.serverId, serverHttpBaseUrl: lender.serverHttpBaseUrl },
      requester: { credentials: lender.credentials, attribution, armedWorkflow: { triggerId, sealedStart } },
      run: async (_opened, held) => {
        const scope = { ...lender, credentials: held, machineId: attribution.machineId, ownMachine: false,
          reads: createRequesterAgentReads({ ...lender, credentials: held, custodianAccountId: 'machine-custodian' }) };
        const saved = held.heldWorkflowRun?.birth.signIns;
        const firstSignIns = await refreshHeldWorkflowStepPools(scope, saved, first);
        expect(selectWorkflowStepSignInGrantsV1(firstSignIns, first.connectedServices)).toEqual({ ok: true, selected: [] });
        expect(home).not.toHaveBeenCalled();
        expect(catalogReads).toEqual([]);

        const later = refreshHeldWorkflowStepPools(scope, saved, execution);
        if (!withdrawn) return { signIns: await later };
        await expect(later).rejects.toMatchObject({
          errorCode: 'team_credential_access_removed', error: expect.stringContaining(poolName),
          details: { poolName }, effectAttempted: false,
        });
        return { firstReady: true };
      } });
    if (withdrawn) {
      expect(result).toEqual({ firstReady: true });
    } else {
      signIns = 'signIns' in result ? result.signIns : undefined;
    }
  } else {
    signIns = kind === 'due' ? await readAtDueTime(execution)
      : (await readKeptWorkflowSignIns(lender, startWith(execution), 'computer-of-friend', false)).signIns;
  }
  expect(catalogReads).toEqual([{ url: `http://home.test${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, authorization: `Bearer ${lender.credentials.token}` }]);
  if (!withdrawn) {
    expect(signIns).toMatchObject({ accounts: [], pools: [{ service, groupId, poolName: 'Scheduled coding', models: [{ agentTargetKey, selection }] }] });
  }
});

it('brings the sign-in as it is when the Run is due, without the part that renews it', async () => {
  homeWith('renewed');
  const signIns = await readAtDueTime();
  const lent = selectWorkflowStepSignInGrantsV1(signIns, picked);
  expect(lent.ok && await lent.selected[0]!.open()).toMatchObject({ payload: { values: { accessToken: 'renewed', expiresAtMs } } });
  expect(JSON.stringify(signIns)).not.toContain('only-the-person-renews');
});

it('stops the step of an account that was disconnected and takes no other one', async () => {
  homeWith(null);
  const signIns = await readAtDueTime();
  expect(signIns?.accounts).toEqual([{ account, content: { refusal: 'connected_service_credential_reconnect_required', label: account.accountId } }]);
  expect(selectWorkflowStepSignInGrantsV1(signIns, picked)).toEqual({ ok: false, code: 'connected_service_credential_reconnect_required', label: account.accountId });
});

it('names the account whose sign-in has expired', async () => {
  homeWith('renewed');
  vi.spyOn(Date, 'now').mockReturnValue(Number(expiresAtMs) + 1);
  onTestFinished(() => { vi.mocked(Date.now).mockRestore(); });
  expect(selectWorkflowStepSignInGrantsV1(await readAtDueTime(), picked))
    .toEqual({ ok: false, code: 'access_only_expired', label: 'My subscription' });
});

it.each([
  { relationship: 'owner', ownerAccountId: 'person', custodianAccountId: 'friend', allowed: true },
  { relationship: 'recipient', ownerAccountId: 'sharer', custodianAccountId: 'friend', allowed: false },
  { relationship: 'recipient', ownerAccountId: 'sharer', custodianAccountId: 'sharer', allowed: true },
  { relationship: 'recipient', ownerAccountId: 'sharer', custodianAccountId: 'person', allowed: true },
] as const)('lends a saved-key account for $relationship to the computer of $custodianAccountId when allowed ($allowed)',
  async ({ relationship, ownerAccountId, custodianAccountId, allowed }) => {
    const account = { service: { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' }, accountId: 'offered' };
    const bindings = { v: 2 as const, bindingsByServiceId: {
      'happier.provider.openrouter/openrouter-api-key': { source: 'connected' as const, selection: 'profile' as const, profileId: account.accountId },
    } };
    const credentials = { token: lender.credentials.token, encryption: null };
    const resourceId = 'offered-key';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const materialReaders: unknown[] = [];
    const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const { pathname } = new URL(url);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
      if (pathname === '/v4/connect/qualified/credential') return { status: 200, data: {
        ref: account, authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        configurationRevision: null, metadata: { kind: 'token', scopes: [] },
        content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: ref } } },
      } };
      if (pathname !== SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1) throw new Error(`Unexpected Home read ${pathname}`);
      materialReaders.push(config?.headers?.Authorization);
      return { status: 200, data: { resources: [{
        resourceId, encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref, name: 'Offered key', source: 'shared_resource', relationship, kind: 'apiKey',
          ownerAccountId, revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: relationship === 'owner', rotate: relationship === 'owner',
            manageAccess: relationship === 'owner', delete: relationship === 'owner' } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, name: 'Offered key', kind: 'apiKey', value: 'synthetic-offered-key' } }),
      }] } };
    });
    onTestFinished(() => home.mockRestore());

    const { signIns } = await readKeptWorkflowSignIns({ ...lender, credentials, accountMode: 'plain', custodianAccountId },
      startWith({ connectedServices: bindings }), 'destination-computer', false);
    const sealableSignIns = WorkflowRunSignInsV1Schema.parse(signIns);
    const holder = {
      homeId: 'srv_shared-home', accountId: 'person', machineId: 'destination-computer', installationId: 'installation',
      automationId: 'cd4638cd-444a-42fd-93a2-0be35bffdb9c', triggerId: 'd64b55a0-33b9-4fdd-b878-c46459a57988',
    };
    const installationXWingSeed = new Uint8Array(32).fill(41);
    const { armedWorkflow } = await createRetainedArmedWorkflowFixture(holder, installationXWingSeed, sealableSignIns);
    const opened = await openRetainedArmedWorkflowV1({ sealedStart: armedWorkflow, holder, installationXWingSeed });
    expect(opened?.signIns).toEqual(sealableSignIns);
    const grants = selectWorkflowStepSignInGrantsV1(opened?.signIns, bindings);
    if (allowed) {
      expect(grants).toMatchObject({ ok: true, selected: [{ credential: account }] });
      if (!grants.ok) throw new Error(grants.code);
      await expect(grants.selected[0]?.open()).resolves.toMatchObject({
        kind: 'connectedService', payload: { values: { token: 'synthetic-offered-key' } },
      });
    } else {
      expect(JSON.stringify(opened)).not.toContain('synthetic-offered-key');
      expect(grants).toEqual({ ok: false, code: 'connected_account_not_lendable', label: account.accountId });
    }
    expect(materialReaders).toEqual([`Bearer ${credentials.token}`]);
  });

it('brings the person\'s own Provider with the key as it is when the Run is due, never what their Home puts beside it', async () => {
  const definitions = [...readCurrentContributionRegistry().providersByContributionKey]
    .map(([contributionKey, { definition, provenance }]) => ({ contributionKey, definition, provenance }));
  let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, revision = 1, key = 'fixture-old-key', keyOwner = 'person';
  let keyAvailable = true;
  const change = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10, readDefinitions: async () => definitions,
    readCatalog: async () => ({ status: 'ready', revision, catalog }), writeCatalog: async input => { catalog = input.catalog; revision++; return { status: 'updated' }; } });
  for (const id of ['mine', 'other']) expect(await change(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution',
    connectionId: id, contributionKey: 'happier.provider.deepseek/deepseek', displayName: `My ${id}`, savedSecretId: formatSharedSavedSecretRefV1(`${id}-key`), enable: id === 'other' }), {}))
    .toMatchObject({ ok: true });
  const recipientContentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
  const asked: string[] = [];
  const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname, searchParams } = new URL(axios.getUri({ ...config, url }));
    if (pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision, content: sealProviderConnectionsContentV1({
      mode: 'e2ee', catalog, material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } };
    if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint) }) };
    if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
    if (!pathname.endsWith('/saved-secrets/resources/materials')) throw new Error(`Unexpected Home read ${url}`);
    return { status: 200, data: { resources: keyAvailable ? searchParams.getAll('resourceIds').map(resourceId => {
      asked.push(resourceId);
      const resourceDataKey = new Uint8Array(randomBytes(32));
      return { resourceId, encryptionMode: 'e2ee', recipientEnvelope: sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({ resourceDataKey, recipientContentPublicKey, randomBytes }),
        // A Home that names its own key as the copy it may read.
        storedContent: { ...sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey, randomBytes, content: { v: 1, kind: 'apiKey', name: resourceId, value: key } }),
          homeCopy: { consent: { service: 'always_on', purpose: 'cloud_session' }, value: 'key-of-the-home' } },
        entry: { ref: formatSharedSavedSecretRefV1(resourceId), name: resourceId, source: 'shared_resource', relationship: keyOwner === 'person' ? 'owner' : 'recipient', kind: 'apiKey', ownerAccountId: keyOwner, revision: 1,
          materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
    }) : [] } };
  });
  onTestFinished(() => home.mockRestore());
  const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', providerConnectionId: 'mine', modelId: 'deepseek-chat',
    agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }) } });
  const machineId = 'made-for-the-run';
  const select = async () => selectWorkflowStepProviderV1(
    await readDueStartSignIns(lender, startWith({ modelSelection }), machineId), modelSelection, { machineId, own: true },
  );

  const setAccountEnabled = (enabled: boolean) => change(parseProviderActionRequestV1('providers.connections.enabled.set',
    { action: 'setEnabled', scope: 'account', connectionId: 'mine', enabled }), {});
  await expect(select()).rejects.toMatchObject({
    code: 'placement_cannot_use_provider',
    message: expect.stringContaining('All machines'),
    details: { connectionId: 'mine', label: 'My mine' },
  });
  expect(asked).toEqual([]);

  expect(await setAccountEnabled(true)).toMatchObject({ ok: true, result: { status: 'success' } });
  expect(await select()).toMatchObject({ ok: true, provider: { catalog: {
    connections: [{ id: 'mine' }], accountGrants: [{ connectionId: 'mine' }], machineGrants: [],
  } }, keys: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-old-key' } });
  keyAvailable = false;
  await expect(select()).resolves.toMatchObject({ ok: false, code: 'provider_secret_unavailable' });
  keyAvailable = true;
  key = 'fixture-new-key';
  const chosen = await select();
  expect(chosen).toMatchObject({ ok: true, keys: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-new-key' } });
  expect(JSON.stringify(chosen)).not.toMatch(/key-of-the-home|My other/u);
  expect(new Set(asked)).toEqual(new Set(['mine-key']));
  // On a friend's computer it must be turned on by itself. A key somebody else shared goes there only if the friend may have it.
  const accountGrant = catalog.accountGrants.find(grant => grant.connectionId === 'mine');
  if (!accountGrant) throw new Error('Expected the Account switch to cover mine');
  expect((await readKeptWorkflowSignIns({ ...lender, custodianAccountId: 'friend' },
    startWith({ modelSelection }), 'computer-of-friend', false)).signIns?.providers).toEqual([
    { connectionId: 'mine', content: { refusal: 'provider_not_enabled_on_machine', label: 'My mine' } },
  ]);
  catalog = { ...catalog, machineGrants: [{ ...accountGrant, machineId: 'computer-of-friend', endpointSetFingerprint: 'address' }] };
  const keptByFriend = async () => (await readKeptWorkflowSignIns({ ...lender, custodianAccountId: 'friend' }, startWith({ modelSelection }), 'computer-of-friend', false)).signIns?.providerKeys;
  const ref = formatSharedSavedSecretRefV1('mine-key');
  expect(await keptByFriend()).toEqual([{ ref, content: { value: 'fixture-new-key' } }]);
  keyOwner = 'third-person';
  expect(await keptByFriend()).toEqual([{ ref, content: { refusal: 'provider_secret_unavailable' } }]);
  keyOwner = 'friend';
  expect(await keptByFriend()).toEqual([{ ref, content: { value: 'fixture-new-key' } }]);
  keyOwner = 'person';
  // Turned off, then gone: the step stops and says which one.
  expect(await setAccountEnabled(false)).toMatchObject({ ok: true, result: { status: 'success' } });
  await expect(select()).rejects.toMatchObject({
    code: 'placement_cannot_use_provider',
    message: expect.stringContaining('All machines'),
    details: { connectionId: 'mine', label: 'My mine' },
  });
  expect(await change(parseProviderActionRequestV1('providers.connections.delete', { action: 'delete', connectionId: 'mine' }), {})).toMatchObject({ ok: true });
  await expect(select()).resolves.toMatchObject({ ok: false, code: 'provider_connection_not_found' });
});
