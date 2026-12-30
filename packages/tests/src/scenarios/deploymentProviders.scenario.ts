import { PluginDiagnosticDataV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { connectFreshVercelThroughDeploymentUi, connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { expect } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DatabaseReadStatementInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema,
  DeploymentTargetLinkResultV1Schema, DeploymentReceiptResultV1Schema,
  DeploymentReceiptGetResultV1Schema, DeploymentReceiptListResultV1Schema,
  DeploymentDomainMutationResultV1Schema, DeploymentLogsReadResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DeploymentTargetLinkContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readFiniteActionOperationAddress, readFiniteActionOutcome } from '../../../../apps/cli/src/cli/actions/finiteOutcome';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import type { TeamSetupFFixture } from '../testkit/teamSetupF';
import type { DeploymentJourneyProvider, DeploymentProvidersHttp } from '../testkit/deploymentProvidersHttp';
import { createIsolatedFakeClaudeControlShim } from '../testkit/fakeClaude';
import { fetchAccountId } from '../testkit/socialFriends';
import { waitFor } from '../testkit/timing';
import { mutationResult as NeonProjectResultSchema } from '../../../plugins/deployment-neon/src/data/schemas';

/** A fresh person enrolls the real daemon before beginning provider Connect. */
export async function prepareFreshDeploymentProviderAccount(fixture: TeamSetupFFixture,
  provider: DeploymentJourneyProvider, boundary: DeploymentProvidersHttp) {
  const account = await fixture.createAccount(`${provider}-journey-${randomUUID()}`);
  const machine = await fixture.enrollDaemon(account, { env: deploymentProviderEnv(fixture, boundary) });
  return { account, machine };
}

export type PreparedDeploymentProviderAccount = Awaited<ReturnType<typeof prepareFreshDeploymentProviderAccount>>;

function deploymentProviderEnv(fixture: TeamSetupFFixture, boundary: DeploymentProvidersHttp) {
  return { ...boundary.env,
    NODE_OPTIONS: `${fixture.sourceOptions} --import ${new URL('../testkit/deploymentProvidersHttpPreload.mjs', import.meta.url).href}` };
}

function describeConnectRefusal(attempt: ReturnType<typeof ConnectedAccountAttemptResponseSchema.parse>) {
  if (!('code' in attempt)) return '';
  const diagnostic = attempt.status === 'unavailable' ? PluginDiagnosticDataV1Schema.safeParse(attempt.diagnostic) : undefined;
  const message = diagnostic?.success ? diagnostic.data.message : undefined;
  return ` (${attempt.code}${message ? `: ${message}` : ''})`;
}

function deploymentProviderInvoker({ account, machine }: PreparedDeploymentProviderAccount) {
  return async (actionId: ActionId, input: unknown,
    context: Parameters<typeof account.executeWithApproval>[3] = {}) => {
    const result = await account.executeWithApproval(actionId, input, async (_artifactId, _signal, decide) => {
      const decision = await decide('approve');
      if (!decision.ok) throw new Error(`Journey approval refused (${decision.errorCode})`);
      return decision;
    }, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId },
      ...context,
    });
    if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
    return result.result;
  };
}

async function settleProviderDeployment<Input extends { serverId: string; environmentId: string }>(
  invoke: ReturnType<typeof deploymentProviderInvoker>, machine: PreparedDeploymentProviderAccount['machine'], input: Input,
  context?: Parameters<ReturnType<typeof deploymentProviderInvoker>>[2]) {
  const submitted = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', input, context));
  if (!submitted.ok || !('kind' in submitted)) return submitted;
  // The pending receipt carries the daemon's enrolled profile ID. The requester routes through the Home identity.
  const operation = await readFiniteActionOperationAddress({ serverId: machine.cliServerId }, submitted);
  if (!operation || operation.machineId !== machine.target.machineId) throw new Error('Pending Deploy omitted its controller operation address');
  const observationInput = { ...operation, serverId: input.serverId, environmentId: input.environmentId, waitForTerminal: true };
  return DeploymentReceiptResultV1Schema.parse(await readFiniteActionOutcome({
    actionId: 'action.operations.get', input: observationInput, result: await invoke('action.operations.get', observationInput, context),
  }));
}

/** Starts before the credential exists. Both setup and provider verification use
 * public Actions rather than injecting a credential or prepared provider result. */
export async function runFreshDeploymentProviderConnect(fixture: TeamSetupFFixture,
  provider: DeploymentJourneyProvider, boundary: DeploymentProvidersHttp, prepared?: PreparedDeploymentProviderAccount,
  surface: 'ui' | 'actions' = 'ui') {
  const { account, machine } = prepared ?? await prepareFreshDeploymentProviderAccount(fixture, provider, boundary);
  const invoke = deploymentProviderInvoker({ account, machine });
  const service = provider === 'vercel' ? { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }
    : { pluginId: provider === 'cloudflare' ? 'happier.deploy.cloudflare' : 'happier.deploy.neon', localId: provider };
  const empty = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.list'].parse(
    await invoke('connectedServices.accounts.list', { service }));
  expect(empty.accounts).toEqual([]);
  const token = `${provider}-journey-only-fixture-token`;
  let credentialRef;
  if (provider === 'vercel' && surface === 'ui') {
    credentialRef = await connectFreshVercelThroughDeploymentUi({ serverUrl: fixture.server.baseUrl,
      credentials: account.uiCredentials, teamId: boundary.vercel.teamId, token, providerFetch: boundary.fetch });
  } else {
    const values = {
      vercel: { teamId: boundary.vercel.teamId },
      cloudflare: { accountId: boundary.cloudflare.accountId, features: ['Workers'], tokenOwner: 'user' },
      neon: { organizationId: boundary.neon.organizationId },
    }[provider];
    let begun = ConnectedAccountAttemptResponseSchema.parse(await invoke('connectedServices.authentication.beginConnect', {
      service, modeId: 'token', machineId: machine.target.machineId,
    }));
    if (begun.status === 'configurationRequired') {
      const configuration = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(
        await invoke('connectedServices.configuration.replace', { target: { kind: 'attempt', attemptId: begun.attemptId },
          expectedRevision: null, values, secretValues: {} }));
      begun = ConnectedAccountAttemptResponseSchema.parse(await invoke('connectedServices.authentication.continueConnect', {
        attemptId: begun.attemptId, expectedConfigurationRevision: configuration.revision,
      }));
    }
    expect(begun, `${provider} Connect must reach its manual credential continuation${describeConnectRefusal(begun)}`)
      .toMatchObject({ status: 'awaitingManual' });
    if (begun.status !== 'awaitingManual') throw new Error(`${provider} Connect did not await credentials (${begun.status})`);
    const connected = ConnectedAccountAttemptResponseSchema.parse(await invoke('connectedServices.authentication.submitManual', {
      attemptId: begun.attemptId, fields: { token },
    }));
    expect(connected, `${provider} provider verification must settle Connected${describeConnectRefusal(connected)}`)
      .toMatchObject({ status: 'connected' });
    if (connected.status !== 'connected') throw new Error(`${provider} Connect did not settle (${connected.status})`);
    credentialRef = connected.account;
  }
  const saved = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.list'].parse(
    await invoke('connectedServices.accounts.list', { service }));
  expect(saved.accounts).toEqual([expect.objectContaining({ account: expect.objectContaining({ ref: credentialRef, status: 'connected' }) })]);
  expect(JSON.stringify(saved)).not.toContain(token);
  expect(boundary.entries().some(entry => entry.authorizationFingerprint !== null)).toBe(true);
  return { account, machine, credentialRef, invoke };
}

async function createProviderEnvironment(fixture: TeamSetupFFixture, provider: DeploymentJourneyProvider,
  machine: PreparedDeploymentProviderAccount['machine'], invoke: ReturnType<typeof deploymentProviderInvoker>, teamId?: string) {
  const source = ProjectSourcesReadOutputV1Schema.parse(await invoke('projects.sources.create', { serverId: fixture.serverId,
    ...(teamId ? { owner: { kind: 'team', teamId } } : {}),
    name: `${provider} first app`, requestKey: randomUUID(), defaultRef: 'main', repository: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'journey/app', cloneUrl: 'https://github.com/journey/app.git' }, protocol: 'https',
    } }));
  if (!source.ok) throw new Error(`${provider} Source creation: ${source.error}`);
  // The Environment Action owns preparation and sealing of the authored repository.
  const environment = DeploymentEnvironmentCreateResultV1Schema.parse(await invoke('deployments.environments.create', {
    serverId: fixture.serverId, projectSourceId: source.source.id, requestKey: randomUUID(), protection: 'nonProduction',
    purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.target.machineId,
    name: `${provider} first environment`, retainPreviousDeployments: 1, definition: { from: 'repository', ref: 'main' },
  }));
  if (!environment.ok) throw new Error(`${provider} Environment creation: ${environment.error}`);
  const address = { serverId: fixture.serverId, environmentId: environment.environmentId };
  return { source, environment, address };
}

async function prepareEnvironment(fixture: TeamSetupFFixture, provider: DeploymentJourneyProvider, boundary: DeploymentProvidersHttp,
  prepared?: PreparedDeploymentProviderAccount) {
  const connected = await runFreshDeploymentProviderConnect(fixture, provider, boundary, prepared);
  return { ...connected, ...await createProviderEnvironment(fixture, provider, connected.machine, connected.invoke) };
}

async function prepareProviderEnvironment(fixture: TeamSetupFFixture, provider: 'vercel' | 'cloudflare', boundary: DeploymentProvidersHttp) {
  const prepared = await prepareEnvironment(fixture, provider, boundary);
  const { account, credentialRef, invoke, source, environment, address } = prepared;
  const pluginId = provider === 'vercel' ? 'happier.deploy.vercel' : 'happier.deploy.cloudflare';
  const localId = provider === 'vercel' ? 'project-create' : 'workers-inspect';
  const principal = { kind: 'account' as const, accountId: readAccountIdFromToken(account.credentials.token),
    purpose: { consumer: { pluginId, localId }, purpose: 'deploy.manage' }, target: { kind: 'account' as const, account: credentialRef } };
  const repository = { kind: 'github', deployment: 'https://github.com', repository: 'journey/app' };
  const target = provider === 'vercel' ? { targetId: `${pluginId}/runtime`, targetKind: 'vercel',
    source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
    providerCreate: { credentialRef, credentialPrincipal: principal, providerAccountId: boundary.vercel.teamId,
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, resourceName: boundary.vercel.name, sourceMethod: 'gitIntegration',
      repository, productionBranch: 'main' } }
    : { targetId: `${pluginId}/workers`, targetKind: 'cloudflare-workers',
      source: { kind: 'plugin', contribution: { pluginId, localId: 'workers' } },
      provider: DeploymentTargetLinkContentV1Schema.parse(await invoke('action.invoke', { action: { pluginId, localId }, input: {
        v: 1, ...address, expectedRevision: environment.revision, credentialRef, credentialPrincipal: principal,
        providerAccountId: boundary.cloudflare.accountId, providerEnvironment: { kind: 'native',
          selection: { kind: 'script', scriptName: boundary.cloudflare.name, workerTag: boundary.cloudflare.projectId } },
        triggerUuid: boundary.cloudflare.triggerUuid, repository, sourceMethod: 'gitIntegration',
      } }, { presentUserConfirmation: undefined })) };
  const link = DeploymentTargetLinkResultV1Schema.parse(await invoke('deployments.targets.link', { ...address,
    expectedRevision: environment.revision, requestKey: randomUUID(), role: 'runtime', machines: [], ...target }));
  if (!link.ok || !('targetLinkId' in link)) throw new Error(`${provider} target did not link`);
  const deploy = { ...address, targetLinkId: link.targetLinkId, sourceMethod: 'gitIntegration', requestKey: randomUUID(),
    sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: source.source.revision, sha: '1'.repeat(40) } };
  return { ...prepared, targetLinkId: link.targetLinkId, link, deploy };
}

/** One uninterrupted fresh-account path from Connect to verified retirement. */
export async function runDeploymentProviderJourney(fixture: TeamSetupFFixture, provider: 'vercel' | 'cloudflare', boundary: DeploymentProvidersHttp) {
  const prepared = await prepareProviderEnvironment(fixture, provider, boundary);
  const { invoke, address, deploy } = prepared;
  const deployed = await settleProviderDeployment(invoke, prepared.machine, deploy);
  expect(deployed).toMatchObject({ ok: true });
  if (!deployed.ok || !('deploymentId' in deployed)) throw new Error(`${provider} deployment admission did not produce a receipt`);
  const observed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.receipts.observe', { ...address, deploymentId: deployed.deploymentId }));
  expect(observed).toMatchObject({ ok: true, state: 'succeeded', deploymentId: deployed.deploymentId });
  const retained = await invoke('deployments.receipts.get', { ...address, deploymentId: deployed.deploymentId });
  expect(retained).toMatchObject({ ok: true, deployment: { id: deployed.deploymentId, state: 'succeeded' } });
  const verified = await attachProviderDomain(provider, boundary, invoke, address, prepared.targetLinkId);
  const { teardown, proof } = await teardownProviderEnvironment(fixture, provider, boundary, prepared.account, invoke, address, prepared.targetLinkId);
  return { deployed, observed, verified, teardown, proof };
}

async function attachProviderDomain(provider: 'vercel' | 'cloudflare', boundary: DeploymentProvidersHttp,
  invoke: ReturnType<typeof deploymentProviderInvoker>, address: { serverId: string; environmentId: string }, targetLinkId: string) {
  const current = DeploymentEnvironmentGetResultV1Schema.parse(await invoke('deployments.environments.get', address));
  if (!current.ok) throw new Error(`${provider} Environment read failed: ${current.error}`);
  const link = current.targetLinks.find(row => row.id === targetLinkId);
  if (!link) throw new Error(`${provider} created TargetLink was not retained`);
  const domainAddress = { ...address, domainId: randomUUID() };
  const added = DeploymentDomainMutationResultV1Schema.parse(await invoke('deployments.domains.add', {
    ...domainAddress, targetLinkId: link.id, expectedRevision: current.environment.revision,
    expectedTargetLinkRevision: link.revision, requestKey: randomUUID(),
    content: { hostname: 'journey.example.test', target: { kind: 'provider',
      ...(provider === 'cloudflare' ? { zone: { zoneId: boundary.cloudflare.zoneId, name: 'example.test' } } : {}) } } }));
  expect(added).toMatchObject({ ok: true, domain: { id: domainAddress.domainId, provider: true } });
  if (!added.ok) throw new Error(`${provider} Domain Add failed: ${added.error}`);
  if (provider === 'vercel') boundary.completeVercelDomainVerification();
  const verified = DeploymentDomainMutationResultV1Schema.parse(await invoke('deployments.domains.verify', {
    ...domainAddress, expectedRevision: added.revision, expectedDomainRevision: added.domain.revision, requestKey: randomUUID(),
  }));
  expect(verified).toMatchObject({ ok: true, domain: { id: domainAddress.domainId, provider: true, state: 'active' } });
  expect(boundary.isDomainAbsent(provider)).toBe(false);
  return verified;
}

async function teardownProviderEnvironment(fixture: TeamSetupFFixture, provider: 'vercel' | 'cloudflare', boundary: DeploymentProvidersHttp,
  account: PreparedDeploymentProviderAccount['account'], invoke: ReturnType<typeof deploymentProviderInvoker>,
  address: { serverId: string; environmentId: string }, targetLinkId: string, removeEnvironment = false) {
  const teardown = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.teardown', {
    ...address, targetLinkId, reason: 'manual', providerRemoval: 'delete', ...(removeEnvironment ? { removeEnvironment: true } : {}),
  }));
  expect(teardown).toMatchObject({ ok: true, state: 'succeeded', ...(removeEnvironment ? { environmentRemoved: true } : {}) });
  if (!teardown.ok || !('deploymentId' in teardown)) throw new Error(`${provider} teardown did not produce a receipt`);
  const proof = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', { ...address, deploymentId: teardown.deploymentId }));
  expect(proof).toMatchObject({ ok: true, deployment: { id: teardown.deploymentId, state: 'succeeded' } });
  if (!proof.ok) throw new Error(`${provider} teardown receipt was not retained`);
  const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
    addressAnchorUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
  try {
    const detail = await ui.readDeploymentReceipt(address.environmentId, teardown.deploymentId);
    if (!detail.ok) throw new Error(`${provider} teardown proof unavailable: ${detail.failure.code}`);
    expect(detail.value.content.platform?.observation).toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
  } finally { await ui.close(); }
  expect(boundary.isAbsent(provider), `${provider} provider resource must be absent after teardown verification`).toBe(true);
  expect(boundary.isDomainAbsent(provider), `${provider} attached Domain must be absent after teardown`).toBe(true);
  return { teardown, proof };
}

/** A distinct requester's real Session settles the Team custodian's provider deployment. */
export async function runBrokeredVercelDeploymentJourney(fixture: TeamSetupFFixture, boundary: DeploymentProvidersHttp, testDir: string) {
  const custodian = await prepareFreshDeploymentProviderAccount(fixture, 'vercel', boundary);
  const claimed = await fixture.claimHomeOwner(custodian.account);
  expect(claimed.result).toMatchObject({ status: 'claimed' });
  const connected = await runFreshDeploymentProviderConnect(fixture, 'vercel', boundary, custodian, 'actions');
  const requester = await fixture.createAccount('deployment requester');
  const requesterId = await fetchAccountId(fixture.server.baseUrl, requester.credentials.token);
  const team = TeamSummaryV1Schema.parse(await connected.invoke('teams.create', { v: 1, name: 'Brokered deployment',
    initialOwnerAccountId: claimed.targetAccountId, requestKey: randomUUID() }));
  await connected.invoke('teams.members.add', { v: 1, teamId: team.id, accountId: requesterId,
    role: 'admin', historyAccess: 'all_existing' });
  const sources = TeamCredentialSourceCandidateListOutputV1Schema.parse(await connected.invoke('teams.credentials.sources.list', { teamId: team.id }));
  const sourceCandidate = sources.candidates.find(row => row.source.kind === 'connected_account'
    && row.source.target.account.accountId === connected.credentialRef.accountId);
  if (!sourceCandidate) throw new Error('The custodian Vercel connection was unavailable for sharing');
  const resourceId = randomUUID();
  await connected.invoke('teams.credentials.create', { teamId: team.id, resourceId, displayName: 'Team Vercel',
    source: sourceCandidate.source, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
    sessionUsePolicy: 'personal_allowed', brokerPlacement: { kind: 'machine', machineId: custodian.machine.target.machineId },
    requestPolicy: null, allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [] });

  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'brokered-agent'), invocationId: 'brokered-deploy',
    captureEnvironmentKeys: [], logFullStdin: false });
  const machine = await fixture.enrollDaemon(requester, { env: { ...deploymentProviderEnv(fixture, boundary),
    HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const invoke = deploymentProviderInvoker({ account: requester, machine });
  expect(await requester.executeAsPerson('machines.access.grant.set', {
    ...machine.target, principal: { kind: 'team', teamId: team.id }, level: 'admin',
  })).toMatchObject({ ok: true, result: { kind: 'saved' } });
  const session = await fixture.assertKnownGoodSessionControl(requester, machine);
  const resources = TeamCredentialResourceEntitledPageV1Schema.parse(await invoke('teams.credentials.entitled.list', {
    teamId: team.id, resourceId, executionMachineId: machine.target.machineId,
  }));
  const selection = resources.resources.find(row => row.id === resourceId)?.connectedServiceSelections
    .find(row => row.deliveryMode === 'brokered');
  if (!selection) throw new Error('The requester had no brokered Vercel selection');
  const credentialRef = { teamId: team.id, selection };
  const { address, environment, source } = await createProviderEnvironment(fixture, 'vercel', machine, connected.invoke, team.id);
  const pluginId = 'happier.deploy.vercel';
  const link = DeploymentTargetLinkResultV1Schema.parse(await invoke('deployments.targets.link', { ...address,
    expectedRevision: environment.revision, requestKey: randomUUID(), role: 'runtime', machines: [],
    targetId: `${pluginId}/runtime`, targetKind: 'vercel', source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
    providerCreate: { credentialRef,
      credentialPrincipal: { kind: 'team', teamId: team.id, selection, purpose: {
        consumer: { pluginId, localId: 'project-create' }, purpose: 'deploy.manage',
      } },
      providerAccountId: boundary.vercel.teamId, providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      resourceName: boundary.vercel.name, sourceMethod: 'gitIntegration',
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'journey/app' }, productionBranch: 'main' },
  }));
  if (!link.ok || !('targetLinkId' in link)) throw new Error('Brokered TargetLink was not created');
  const requesterApp = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
    addressAnchorUrl: fixture.server.baseUrl, accountSecret: requester.auth.accountSigningSeed });
  try {
    const opened = await requesterApp.readDeploymentEnvironment(address.environmentId);
    expect(opened).toMatchObject({ ok: true, value: {
      environment: { owner: { kind: 'team', teamId: team.id }, createdByAccountId: claimed.targetAccountId,
        controllerMachineId: machine.target.machineId },
      content: { definition: { kind: 'repository' } },
      targetLinks: expect.arrayContaining([expect.objectContaining({ targetLink: { id: link.targetLinkId },
        content: { credentialPrincipal: { kind: 'team', teamId: team.id } } })]),
    } });
  } finally { await requesterApp.close(); }
  const lifetime = new AbortController();
  const deploy = async (sha: string) => {
    const requestKey = randomUUID();
    boundary.holdNextVercelDeployment();
    const settlement = settleProviderDeployment(invoke, machine, {
      ...address, targetLinkId: link.targetLinkId, sourceMethod: 'gitIntegration', requestKey,
      sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: source.source.revision, sha },
    }, { signal: lifetime.signal });
    // History shows the admitted receipt while the operation is still settling
    // and the provider reports BUILDING.
    let deploymentId: string | undefined;
    await Promise.race([settlement.then(() => {
      throw new Error('Brokered deployment settled before the provider was released');
    }), waitFor(async () => {
      const history = DeploymentReceiptListResultV1Schema.parse(await invoke('deployments.receipts.list', address,
        { signal: lifetime.signal }));
      if (!history.ok) throw new Error(`Brokered history refused (${history.error})`);
      deploymentId = history.items.find(row => row.requestKey === requestKey && row.state === 'running')?.id;
      return deploymentId !== undefined;
    }, { failFast: true, context: 'running brokered deployment receipt' })]);
    if (!deploymentId) throw new Error('Brokered deploy did not produce a running receipt');
    return { receipt: { ...address, deploymentId }, settlement };
  };

  try {
    const first = await deploy('1'.repeat(40));
    const pending = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', first.receipt));
    expect(pending).toMatchObject({ ok: true, deployment: { state: 'running', requestedByAccountId: requesterId,
      acceptedExecution: { controller: { machineId: machine.target.machineId } } } });
    const outsider = await fixture.createAccount('unrelated Account');
    const denied = await outsider.execute('deployments.receipts.get', first.receipt);
    expect(denied).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
    const observeAsAgent = () => fixture.executeSessionMcpAction(requester, { sessionId: session.sessionId, logPath: agent.logPath },
      'deployments.receipts.observe', first.receipt);
    expect(await observeAsAgent()).toMatchObject({ ok: true, result: { ok: true, state: 'running', deploymentId: first.receipt.deploymentId } });
    boundary.releaseVercelDeployments();
    expect(await observeAsAgent()).toMatchObject({ ok: true, result: { ok: true, state: 'succeeded', deploymentId: first.receipt.deploymentId } });
    expect(await first.settlement).toMatchObject({ ok: true, state: 'succeeded', deploymentId: first.receipt.deploymentId });
    const logs = DeploymentLogsReadResultV1Schema.parse(await invoke('deployments.logs.read', {
      ...first.receipt, targetLinkId: link.targetLinkId, kind: 'build',
    }));
    expect(logs).toMatchObject({ ok: true, logs: { kind: 'page', page: { text: 'Journey build artifact published\n' } } });

    const second = await deploy('2'.repeat(40));
    const cancellable = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', second.receipt));
    expect(cancellable).toMatchObject({ ok: true, cancellable: true });
    if (!cancellable.ok) throw new Error(`Second receipt unavailable (${cancellable.error})`);
    await invoke('deployments.cancel', { ...second.receipt, expectedReceiptRevision: cancellable.deployment.revision });
    expect(await invoke('deployments.receipts.get', second.receipt))
      .toMatchObject({ ok: true, deployment: { id: second.receipt.deploymentId, state: 'cancelled' } });
    expect(boundary.vercelDeploymentStates()).toEqual(['READY', 'CANCELED']);

    await attachProviderDomain('vercel', boundary, invoke, address, link.targetLinkId);
    await teardownProviderEnvironment(fixture, 'vercel', boundary, requester, invoke, address, link.targetLinkId, true);
  } finally { lifetime.abort(); }
}

/** A real Neon create captures the application's database URL into shared
 * secret custody, then the database Action selects that same managed branch. */
export async function runNeonDeploymentDataJourney(fixture: TeamSetupFFixture, boundary: DeploymentProvidersHttp,
  freshAccount: PreparedDeploymentProviderAccount) {
  const prepared = await prepareEnvironment(fixture, 'neon', boundary, freshAccount);
  const { account, invoke, machine, address, source, environment, credentialRef } = prepared;
  const pluginId = 'happier.deploy.neon';
  const accountId = readAccountIdFromToken(account.credentials.token);
  const principal = (localId: string) => ({ kind: 'account' as const, accountId,
    purpose: { consumer: { pluginId, localId }, purpose: 'deploy-manage' }, target: { kind: 'account' as const, account: credentialRef } });
  const project = NeonProjectResultSchema.parse(await invoke('action.invoke', { action: { pluginId, localId: 'projects-provision' }, input: {
    v: 1, ...address, expectedRevision: environment.revision, credentialRef, credentialPrincipal: principal('projects-provision'),
    providerAccountId: boundary.neon.organizationId, providerEnvironment: { kind: 'native', selection: { branchId: boundary.neon.branchId } },
    id: 'database', purpose: 'data.connection', database: 'neondb', role: 'owner',
    labels: { DATABASE_URL: 'Application database', DIRECT_URL: 'Migration database' }, audience: { accountGrants: [accountId] },
    rolePasswordLabel: 'Generated Neon password', name: 'Journey Neon project', regionId: 'aws-eu-central-1', requestKey: randomUUID(),
  } }, { presentUserConfirmation: undefined }));
  expect(project).toMatchObject({ status: 'provisioned', ready: true, providerProjectId: boundary.neon.projectId,
    branchId: boundary.neon.branchId, connectionSave: { status: 'complete', incomplete: [], connections: {
      DATABASE_URL: { ref: expect.any(String), resourceRevision: expect.any(Number) },
      DIRECT_URL: { ref: expect.any(String), resourceRevision: expect.any(Number) },
    } } });
  if (!project.providerIdentity || !project.providerEnvironment || !project.connectionSave?.connections.DATABASE_URL) {
    throw new Error('Neon provision omitted its selected project or application connection');
  }
  expect(JSON.stringify(project)).not.toContain('postgresql://');
  const link = DeploymentTargetLinkResultV1Schema.parse(await invoke('deployments.targets.link', { ...address,
    expectedRevision: environment.revision, requestKey: randomUUID(), role: 'data', machines: [],
    targetId: `${pluginId}/database`, targetKind: 'neon', source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } },
    provider: { credentialPrincipal: principal('projects-link'), providerIdentity: project.providerIdentity,
      providerEnvironment: project.providerEnvironment, providerResourceOrigin: project.providerResourceOrigin,
      data: { engine: 'postgres', ...(project.providerConsole ? { providerConsole: project.providerConsole } : {}) } },
  }));
  if (!link.ok || !('targetLinkId' in link)) throw new Error('Neon selected data project did not link');
  const applicationConnection = project.connectionSave.connections.DATABASE_URL;
  const bound = await account.executeAsPerson('deployments.bindings.set', { ...address, expectedRevision: link.revision,
    set: [{ purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime',
      source: { kind: 'secret', ref: applicationConnection.ref, resourceRevision: applicationConnection.resourceRevision } }], remove: [] },
    { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
  if (!bound.ok) throw new Error(`Neon bindings: ${JSON.stringify(bound)}`);
  const binding = bound.result;
  expect(binding).toMatchObject({ ok: true });
  // The application's login can write, so it never opens reads: a person first sets up a read-only login.
  const read = await account.executeAsPerson('action.invoke', {
    action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1) },
    input: DatabaseReadStatementInputV1Schema.parse({ operation: 'statement.run', mode: 'read',
      target: { kind: 'managed_deployment', environment: { ...address, projectSourceId: source.source.id }, targetLinkId: link.targetLinkId,
        contribution: { pluginId, contributionId: 'database' }, platformProjectId: project.providerProjectId,
        branchId: project.branchId, database: 'neondb' },
      statement: { sql: 'SELECT 1', parameters: [] },
    }),
  }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
  expect(read).toMatchObject({ ok: false, errorCode: 'read_role_setup_required' });
  return { project, link, binding };
}
