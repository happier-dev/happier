import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  installBundledPluginUiDeclarationsForTests,
  installPersonFirstUseAnswerBoundary,
  installPersonTransientConfirmationBoundary,
  saveUiConnectedAccountCredential,
} from '@happier-tests/ui-action-client';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import { projectApplicationEndpoint } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createQualifiedConnectedAccountGroup } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, action: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const answer = await person.executeAsPerson(action, input);
  if (!answer.ok) throw new Error(`${action} refused: ${JSON.stringify(answer)}`);
  return answer.result;
}

const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;
const serviceKey = buildQualifiedPluginContributionKey(service);
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

async function startGuestComputer() {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const declarations = await Promise.all(['codex', 'openai'].map(plugin => {
    const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
      join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests', `${plugin}.json`)));
    return projectBundledPluginUiDeclaration({
      packageName: `@happier-dev/plugins-${plugin}`, packageVersion: manifest.version, manifest, artifactGraphs: [],
    });
  }));
  onTestFinished(installBundledPluginUiDeclarationsForTests(declarations));
  const requests: { authorization: string | undefined; input: string }[] = [];
  const vendor = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; });
    request.on('end', () => {
      if (request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          data: [{ id: 'gpt-5.4', object: 'model', owned_by: 'fixture' }],
        }));
        return;
      }
      if (request.url !== '/v1/responses') {
        response.writeHead(404).end('{}');
        return;
      }
      const { input } = JSON.parse(body);
      requests.push({ authorization: request.headers.authorization, input });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ output: [{ content: [{ text: 'Ready.' }] }] }));
    });
  });
  vendor.listen(0, '127.0.0.1');
  await once(vendor, 'listening');
  onTestFinished(() => new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())));
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Expected the loopback vendor to listen');
  const vendorBaseUrl = `http://127.0.0.1:${address.port}/v1`;
  const testDir = createRunDirs({ runLabel: 'codex-guest-account-pick' }).testDir(randomUUID());
  const features = {
    HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    HAPPIER_FEATURE_TEAMS__ENABLED: '1',
    HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
  };
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: features,
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner');
  const guest = await fixture.createAccount('guest');
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: readAccountIdFromToken(owner.auth.token), requestKey: randomUUID() }));
  const guestId = readAccountIdFromToken(guest.auth.token);
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' });

  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  const script = await writeFakeCodexAppServerScript({ dir: agentDir, requestLogPath: join(agentDir, 'requests.jsonl'),
    persistThreadRollouts: true, answerFromConfiguredResponses: true,
    responsesFixtureUrl: `${vendorBaseUrl}/responses`,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { ...features,
    CODEX_HOME: join(agentDir, 'codex'), HAPPIER_CODEX_APP_SERVER_BIN: script, HAPPIER_CODEX_PATH: script,
  } });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
  });
  await accept(owner, 'machines.access.prepareKeys', machine.target);
  return { fixture, owner, guest, machine, requests, vendorBaseUrl, testDir, team };
}

async function openCodexSession(execute: Parameters<Parameters<Person['withPersonActionClient']>[0]>[0],
  machine: Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>, connectedServices: unknown) {
  const updatedAtMs = Date.now();
  const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget, permissionMode: 'read-only', approvalProfileId: null, connectedServices, terminal: { mode: 'plain' },
    configuration: { mode: { value: null, updatedAtMs },
      model: { value: 'gpt-5.4', updatedAtMs, selectionSource: 'explicit' },
      permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
  }));
  const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
  if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
  return session.sessionId;
}

it.each(['running', 'stopped'] as const)('uses the Team model after a guest replaces the Codex pool (%s)', async state => {
  const { fixture, owner, guest, machine, requests, vendorBaseUrl, team } = await startGuestComputer();
  const modelId = 'gpt-5.4';
  const baseUrl = fixture.server.baseUrl;
  const { secretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await accept(owner,
    'secrets.create', { name: 'Team Provider fixture key', kind: 'apiKey', value: 'fixture-team' }));
  const sourceActions = await owner.actionsFromEnrolledCli(machine);
  const configure = async (actionId: Parameters<Person['executeAsPerson']>[0], input: unknown) => {
    const changed = await sourceActions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true, result: { status: 'success' } });
  };
  const connectionId = ProviderConnectionIdSchema.parse('pc_guest_codomodel');
  const target = { connectionId, machineId: machine.target.machineId };
  const describe = async () => {
    const answer = await sourceActions.execute('providers.connections.describe', target);
    if (!answer.ok) throw new Error(`Provider describe: ${answer.errorCode}`);
    const value = DaemonProviderConnectionsDescribeResponseV1Schema.parse(answer.result);
    if (value.status !== 'success') throw new Error(`Provider describe: ${value.error.code}`);
    const connection = value.connections.find(candidate => candidate.connectionId === connectionId);
    if (!connection) throw new Error('Missing Provider connection');
    return connection;
  };
  await configure('providers.connections.create_contribution', { ...target, action: 'createContribution', enable: false,
    contributionKey: 'happier.provider.openai/openai', displayName: 'Team OpenAI fixture', savedSecretId: secretId });
  for (const endpointTemplateId of ['openai-chat', 'openai-responses']) {
    await configure('providers.connections.endpoint.set', { action: 'setEndpointOverride', connectionId,
      expectedRevision: (await describe()).revision, scope: 'account', endpointTemplateId, baseUrl: vendorBaseUrl });
  }
  await configure('providers.models.manual.add', { action: 'manualAdd', connectionId,
    expectedConnectionRevision: (await describe()).revision, models: [{ id: modelId }] });
  await configure('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, ...target });
  const offer = (await describe()).teamCredentialSourceOffer;
  if (!offer) throw new Error('Missing Provider offer');
  const resource = TeamCredentialCreateActionOutputV1Schema.parse(await accept(owner, 'teams.credentials.create', {
    teamId: team.id, resourceId: randomUUID(), displayName: 'Shared Responses fixture',
    source: { v: 1, kind: 'provider_connection', connectionId, connectionSecurityFingerprint: offer.connectionSecurityFingerprint,
      credentialSlotId: offer.credentialSlotId },
    deliveryPolicy: { preferredAllowedModes: ['direct'] }, brokerPlacement: null, sessionUsePolicy: 'personal_allowed',
    requestPolicy: null, allMembersAllowedRoutes: ['direct'], groupGrants: [], memberGrants: [], usageLimits: [],
  }));
  const provider = readCurrentContributionRegistry().providersByContributionKey.get('happier.provider.openai/openai');
  const application = provider && projectApplicationEndpoint({ agentTargetKey: buildBackendTargetKeyV2(agentTarget),
    implementationIdentity: provider.identity, endpointTemplates: provider.definition.endpointTemplates, protocol: 'openai-responses' });
  if (!application) throw new Error('Missing Team Codex application');
  let model: TeamCredentialProviderModelSelectionV1 | undefined;
  await waitForApi(async () => {
    const entitled = TeamCredentialResourceEntitledPageV1Schema.parse(await accept(guest, 'teams.credentials.entitled.list',
      { teamId: team.id, resourceId: resource.id, executionMachineId: machine.target.machineId, application }));
    model = entitled.resources[0]?.providerModels.find(row => row.availability === 'available' && row.selection.modelId === modelId)?.selection;
    if (!model) throw new Error(`Missing Team model: ${JSON.stringify(entitled.resources.map(row => ({ readiness: row.readiness, models: row.providerModels.map(model => model.availability) })))}`);
    return true;
  }, { context: 'the guest sees the Team model', timeoutMs: 60_000 });
  if (!model) throw new Error('Missing Team model');

  await guest.withPersonActionClient(async (execute, compose) => {
    for (const accountId of ['pool-primary', 'pool-fallback']) {
      await saveUiConnectedAccountCredential({ service, accountId }, 'api-key', { v: 1, values: { token: `fixture-${accountId}` } });
    }
    const groupId = 'guest-pool';
    await createQualifiedConnectedAccountGroup({ serverBaseUrl: baseUrl, authToken: guest.auth.token,
      legacyServiceId: 'openai', groupId, activeConnectedAccountId: 'pool-primary', memberConnectedAccountIds: ['pool-primary', 'pool-fallback'],
      preTurnProbeMode: 'never' });
    const sessionId = await openCodexSession(execute, machine, { v: 2, bindingsByServiceId: {
      [serviceKey]: { source: 'connected', selection: 'group', groupId },
    } });
    const session = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
    const send = async (text: string, credential: string) => {
      expect(await compose(sessionId, text)).toMatchObject({ type: 'success' });
      await waitForApi(async () => requests.some(request => request.input.includes(text))
        && (await session()).latestTurnStatus === 'completed', { context: 'the selected Provider answers', timeoutMs: 90_000 });
      expect(requests.filter(request => request.input.includes(text)).map(request => request.authorization)).toEqual([`Bearer ${credential}`]);
    };
    await send(`Pool prompt ${randomUUID()}`, 'fixture-pool-primary');
    if (state === 'stopped') {
      expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
      await waitForApi(async () => !(await session()).active, { context: 'the Session is stopped', timeoutMs: 60_000 });
    }
    const selected = await execute('session.model.set', { sessionId, teamCredentialModel: model });
    expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true });
    if (state === 'stopped') expect(await execute('session.open', { sessionId, intent: 'resume' })).toMatchObject({ ok: true });
    await send(`Team prompt ${randomUUID()}`, 'fixture-team');
  });
});
