import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { mergeTeamCredentialCatalogResourcesV1 } from '@happier-dev/protocol/teams';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceSummaryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { getBundledAgentDeclaration } from '../../../../apps/ui/sources/agents/catalog/catalog';
import { buildSessionModelPickerSections } from '../../../../apps/ui/sources/components/sessions/modelPicker/buildSessionModelPickerSections';
import { isTeamCredentialProviderModelPickerValue } from '../../../../apps/ui/sources/components/sessions/modelPicker/sessionModelSelectionKey';
import { resolveAccountAgentTeamCredentialDemand } from '../../../../apps/ui/sources/providers/catalog/accountProviderDeclarations';
import { MUSE_MSP_PLAYBACK_SCRIPT, readMuseLoginRecording } from '../../../plugins/muse/src/agent/testkit/mspProcess';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { createCliMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'muse-lent-models' });
const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
const modelId = 'muse-spark-1.3-contributor';
const inferenceKey = 'synthetic-muse-lender-key';
const accountToken = 'synthetic-muse-lender-sign-in';
const agents = ['pi', 'opencode', 'codex', 'copilot', 'kilo', 'oh-my-pi', 'claude', 'grok'] as const;

type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;

async function action(account: Account, actionId: ActionId, input: unknown) {
  const result = await account.executeAsPerson(actionId, input);
  if (!result.ok) throw new Error(`${actionId}: ${result.errorCode}`);
  return result.result;
}

it('offers the custodian’s Muse models to a friend and a Team member', async () => {
  const testDir = run.testDir('account-and-team');
  const nativeHome = join(testDir, 'muse-home');
  await mkdir(nativeHome, { recursive: true });
  const script = join(nativeHome, 'muse.cjs');
  await writeFile(script, [
    "if (process.argv.includes('--version')) { console.log('1.4.15'); process.exit(0); }",
    `const playback = ${JSON.stringify(await readMuseLoginRecording())};`,
    `for (const row of playback.rows) {
      const models = row.message?.result?.models;
      if (Array.isArray(models) && process.env.META_API_KEY === ${JSON.stringify(inferenceKey)}) {
        const base = models.find(model => model.modelId === 'muse-spark-1.3');
        models.push({ ...base, modelId: ${JSON.stringify(modelId)}, displayLabel: ${JSON.stringify(modelId)}, isDefault: false });
      }
    }`,
    'process.env.MUSE_TEST_RECORDING = JSON.stringify(playback);',
    "process.env.MUSE_TEST_SCHEMA = '{}';",
    MUSE_MSP_PLAYBACK_SCRIPT,
  ].join('\n'));
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const muse = writeExecutableShimSync({ dir: nativeHome, fileName: process.platform === 'win32' ? 'muse.cmd' : 'muse',
    contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n` });

  const fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
      HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('muse-lender');
  const member = await fixture.createAccount('muse-recipient');
  const outsider = await fixture.createAccount('muse-outsider');
  const { baseUrl } = fixture.server;
  const [ownerId, memberId] = await Promise.all([owner, member].map(account => fetchAccountId(baseUrl, account.auth.token)));
  expect(memberId).not.toBe(ownerId);
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  await setUsername(baseUrl, owner.auth.token, 'muse_lender');
  await setUsername(baseUrl, member.auth.token, 'muse_borrower');
  await addFriend(baseUrl, owner.auth.token, memberId);
  await addFriend(baseUrl, member.auth.token, ownerId);
  const hub = await fixture.enrollDaemon(owner, { env: { [resolveAgentCliOverrideEnvKey('muse')]: muse, META_API_KEY: '' } });
  const worker = await fixture.enrollDaemon(member, { env: { META_API_KEY: '' } });
  expect(worker.target.machineId).not.toBe(hub.target.machineId);
  const ref = { service, accountId: randomUUID() };
  const authenticationModeId = 'native-import';
  const metadata = { displayName: 'Fixture Muse', providerIdentity: { accountId: ref.accountId },
    accessMode: 'subscription' as const, includesApiKey: true as const };
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId,
    payload: { v: 1, values: {
      credentialMode: 'native', inferenceKey, accountToken, nativeMechanism: '"oauth"',
      nativeApiBaseUrl: 'https://api.meta.ai/v1', nativeObtainedVia: 'native-import', nativeSubsActive: 'true',
    } }, metadata, now: Date.now() });
  const content = sealQualifiedConnectedAccountContentEnvelope({
    writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token: owner.auth.token }), kind: 'credential', accountMode: 'e2ee',
    material: owner.credentials.encryption, payload, randomBytes });
  const imported = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, { method: 'POST',
    headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId, content, metadata, expectedCredentialRevision: null })),
  });
  expect(imported.status).toBe(200);
  QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(imported.data);
  const share = async (teamId: string | null) => {
    const { candidates } = TeamCredentialSourceCandidateListOutputV1Schema.parse(await action(owner, 'teams.credentials.sources.list', { teamId }));
    const candidate = candidates.find(({ source }) => source.kind === 'connected_account' &&
      source.target.account.accountId === ref.accountId);
    if (!candidate) throw new Error('The lender did not publish the imported account as a share source');
    const resourceId = randomUUID();
    const displayName = await prepareCliPrivateLabel({
      endpoint: baseUrl, token: owner.auth.token, accountId: ownerId, accountMode: 'e2ee', homeId: fixture.serverId,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      owner: teamId === null ? { kind: 'account_audience', resourceId, accountIds: [memberId] } : { kind: 'team', teamId },
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'Shared Muse',
    });
    return TeamCredentialResourceSummaryV1Schema.parse(await action(owner, 'teams.credentials.create', {
      teamId, resourceId, displayName, source: candidate.source,
      deliveryPolicy: { preferredAllowedModes: ['brokered'] },
      brokerPlacement: { kind: 'machine', machineId: hub.target.machineId },
      sessionUsePolicy: 'personal_allowed', requestPolicy: null,
      allMembersAllowedRoutes: teamId === null ? null : ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
      ...(teamId === null ? { accountGrants: [{ accountId: memberId, allowedRoutes: ['brokered'] }] } : {}),
    }));
  };

  const friend = await share(null);
  const friendDiscovery = { teamIds: [], includeAccountShares: true };
  const discover = async (account: Account, input: unknown) => TeamCredentialResourceDiscoveryPageV1Schema.parse(
    await action(account, 'teams.credentials.entitled.list', input));
  expect((await discover(outsider, { teamIds: [], includeAccountShares: true })).resources).toEqual([]);
  expect((await discover(member, friendDiscovery)).resources).toMatchObject([
    { id: friend.id, teamId: null, mayBroker: true, providerModels: [] },
  ]);

  const rpc = createCliMachineRpcClient({ credentials: member.credentials, serverUrl: baseUrl });
  const receiverProjection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(unwrapDataKeyRpcResult(
    await rpc.call(`${worker.target.machineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`,
      { machineId: worker.target.machineId }), 'recipient Machine declarations',
  )).projection;
  const declarationContext = { kind: 'machine' as const, projection: receiverProjection };

  async function checkAgent(agent: typeof agents[number], teamId: string | null, resourceId: string) {
    const declaration = getBundledAgentDeclaration(agent);
    if (!declaration) throw new Error(`No bundled declaration for ${agent}`);
    const agentTarget = { kind: 'agent' as const, identity: declaration.identity };
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const personal = DaemonProviderModelProjectionResponseV1Schema.parse(await action(owner, 'providers.models.projection', {
      machineId: hub.target.machineId, agentTargetKey, connectedAccountTarget: { kind: 'account', account: ref },
    }));
    expect(personal, agent + ' own').toMatchObject({ status: 'success', groups: expect.arrayContaining([
      expect.objectContaining({ rows: expect.arrayContaining([expect.objectContaining({ ref: expect.objectContaining({ modelId }) })]) }),
    ]) });
    const demand = resolveAccountAgentTeamCredentialDemand(agentTargetKey, declarationContext);
    expect(demand.applications.length).toBeGreaterThan(0);
    const discovery = teamId === null ? friendDiscovery : { teamIds: [teamId] };
    if (agent === 'pi' && teamId === null) {
      const denied = await discover(outsider, { ...friendDiscovery, applications: demand.applications });
      expect(denied.applicationPages?.flatMap(entry => entry.resources)).toEqual([]);
    }
    const page = await discover(member, { ...discovery,
      applications: demand.applications, executionMachineId: worker.target.machineId });
    const audience = teamId === null ? 'friend' : 'Team';
    expect(page.applicationPages, agent + ' ' + audience + ' application pages').toHaveLength(demand.applications.length);
    const pages = page.applicationPages?.map(entry => entry.resources) ?? [];
    expect(pages.flat(), agent + ' ' + audience + ' lender publication').toContainEqual(expect.objectContaining({
      id: resourceId,
      providerModels: expect.arrayContaining([expect.objectContaining({ selection: expect.objectContaining({ modelId }) })]),
    }));
    const resources = [...mergeTeamCredentialCatalogResourcesV1([{ unqualifiedResources: page.resources }, ...pages],
      demand.connectedServiceKeys, { requireProviderModels: true, providerApplications: demand.applications }).values()];
    expect(resources, agent + ' ' + audience + ' lender catalog').toMatchObject([{ id: resourceId,
      providerModels: expect.arrayContaining([expect.objectContaining({ selection: expect.objectContaining({ modelId }) })]),
    }]);
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await action(member, 'providers.models.projection', {
      machineId: worker.target.machineId, agentTargetKey, teamCredentialResources: resources,
    }));
    if (projection.status !== 'success') throw new Error(`${agent} ${audience}: ${projection.error.code}`);
    expect(JSON.stringify({ page, projection })).not.toContain(inferenceKey);
    expect(JSON.stringify({ page, projection })).not.toContain(accountToken);
    const options = buildSessionModelPickerSections({ declarationContext, agentTargetKey,
      nativeModels: [], providerGroups: projection.groups, hiddenNativeModelKeys: new Set(),
      providerProjectionAuthoritative: true, teamCredentialResources: projection.teamCredentialResources ?? [],
    }).flatMap(section => section.options);
    const option = options.find(({ value }) => isTeamCredentialProviderModelPickerValue(value) && value.modelId === modelId);
    if (!option || !isTeamCredentialProviderModelPickerValue(option.value)) {
      throw new Error(`${agent} ${audience}: selected model was absent from the recipient picker`);
    }
    expect(option.disabled, agent + ' ' + audience + ' picker').not.toBe(true);
    const { kind: _kind, ...offer } = option.value;
    return {
      executionTarget: worker.target, directory: { kind: 'path', path: worker.workspaceDir },
      agentTarget, modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...offer } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    };
  }

  const piFriend = await checkAgent('pi', null, friend.id);
  for (const agent of agents.slice(1)) await checkAgent(agent, null, friend.id);
  await action(owner, 'teams.credentials.audience.set', { resourceId: friend.id, expectedRevision: friend.revision,
    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [],
  });
  const withdrawn = await joinSessionStart(member, worker.target.serverId,
    await member.executeAsPerson('session.spawn_new', piFriend));
  expect(withdrawn).toMatchObject({ ok: false, errorCode: 'session_team_credential_binding_rejected',
    details: { reason: 'access_removed' },
  });
  const { id: teamId } = TeamSummaryV1Schema.parse(await action(owner, 'teams.create', {
    v: 1, name: 'Muse test Team', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
  }));
  await action(owner, 'teams.members.add', { v: 1, teamId, accountId: memberId, role: 'member', historyAccess: 'all_existing' });
  const team = await share(teamId);
  for (const agent of agents) await checkAgent(agent, teamId, team.id);
});
