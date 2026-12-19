import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionDaemonDispatchRequestSchema,
  ExternalActionExecutionAuthorizationVerifyRequestV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import {
  DaemonProviderConnectionMutationResponseV1Schema,
  DaemonProviderConnectionsDescribeResponseV1Schema,
} from '@happier-dev/protocol/rpc/providers';
import { isSocketRpcActionApiServerOriginAuthorizationContext, SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { expect, it, onTestFinished } from 'vitest';

import { enrollProjectDaemonHome, startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'providers-saved-requester-machine' });
const describeActionId = 'providers.connections.describe';
const describeVerificationPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(describeActionId);

function parseObservedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readRelayedDescribe(message: string, machineId: string) {
  // Engine.IO message, Socket.IO event, then the optional ACK id and event arguments.
  const prefix = /^42\d*/u.exec(message)?.[0];
  if (!prefix || !message.startsWith(`[${JSON.stringify(SOCKET_RPC_EVENTS.REQUEST)},`, prefix.length)) return;
  const packet = parseObservedJson(message.slice(prefix.length));
  if (!Array.isArray(packet)) return;
  const rpc = readRecord(packet[1]);
  if (rpc.method !== `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`
    || !isSocketRpcActionApiServerOriginAuthorizationContext(rpc.authorization)) return;
  const dispatch = ExternalActionDaemonDispatchRequestSchema.safeParse(rpc.params);
  if (!dispatch.success || dispatch.data.actionId !== describeActionId || dispatch.data.envelope.v !== 2) return;
  const authorization = dispatch.data.executionAuthorization;
  if (!authorization || authorization.binding.requestId !== dispatch.data.envelope.requestId) return;
  const wireAuthorization = readRecord(readRecord(rpc.params).executionAuthorization);
  return {
    binding: authorization.binding,
    installationOnly: wireAuthorization.providerDescribeCodec === true && !('invocationTransportKey' in wireAuthorization),
  };
}

it('describes the signed requester saved Provider on another person\'s Full Use Machine', async () => {
  const testDir = run.testDir('encrypted-saved-describe');
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', personActionSurface: 'coreAction', advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureUpgradedMessages: true,
      captureRequestBody: request => request.method === 'POST' && request.path === describeVerificationPath,
    },
    serverEnv: {
      DATABASE_URL: postgres.homeDatabaseUrl,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_TEAMS__ENABLED: '1',
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('machine-owner');
  const requester = await fixture.createAccount('provider-requester');
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  const requesterAccountId = await fetchAccountId(fixture.server.baseUrl, requester.auth.token);
  const ownerAccountId = await fetchAccountId(fixture.server.baseUrl, owner.auth.token);
  expect(requesterAccountId).not.toBe(ownerAccountId);
  async function personAction(actionId: ActionId, input: unknown) {
    const result = await owner.executeAsPerson(actionId, input);
    if (!result.ok) throw new Error(`Fixture ${actionId} refused (${result.errorCode})`);
    return result.result;
  }
  const team = TeamSummaryV1Schema.parse(await personAction('teams.create', {
    v: 1, name: 'Provider Describe fixture', initialOwnerAccountId: ownerAccountId, requestKey: randomUUID(),
  }));
  await personAction('teams.members.add', { v: 1, teamId: team.id, accountId: requesterAccountId,
    role: 'member', historyAccess: 'all_existing' });
  const machine = await fixture.enrollDaemon(owner);
  const upgradePath = buildMachineContentRootUpgradePathV1(machine.target.machineId);
  const requests = fixture.requestProxy;
  if (!requests) throw new Error('Missing fixture Home request observer');
  await waitFor(() => requests.entries().some(request => request.method === 'POST'
    && request.path === upgradePath && request.statusCode === 200), { context: 'ready E2EE receiver publication' });

  const requesterHome = join(testDir, 'requester-cli');
  const requesterEnrollment = await enrollProjectDaemonHome({
    testDir: requesterHome, homeDir: requesterHome, serverUrl: fixture.actionServerApiUrl,
    webappUrl: fixture.server.baseUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions, account: requester,
  });
  const ownerActions = await owner.actionsFromEnrolledCli(machine);
  const requesterActions = await requester.actionsFromEnrolledCli({
    homeDir: requesterHome, cliServerId: requesterEnrollment.serverId,
    target: { serverId: fixture.serverId, machineId: requesterEnrollment.machineId },
  });
  const connectionId = ProviderConnectionIdSchema.parse('pc_requester_scope_fixture');
  const contributionKey = 'happier.provider.openrouter/openrouter';
  const describeConnection = async (actions: typeof requesterActions, machineId?: string) => {
    const result = await actions.execute(describeActionId, { connectionId, ...(machineId ? { machineId } : {}) });
    const placement = machineId ? 'Full Use Machine' : 'Account';
    if (!result.ok) {
      const relayed = machineId && requests.upgradedMessages().some(message => readRelayedDescribe(message, machineId));
      const verified = requests.entries().filter(entry => entry.method === 'POST' && entry.path === describeVerificationPath);
      throw new Error(`${placement} Describe refused (${result.errorCode}), relay=${!!relayed}, verification statuses=${verified.map(entry => entry.statusCode).join(',')}`);
    }
    const response = DaemonProviderConnectionsDescribeResponseV1Schema.parse(result.result);
    expect(response.status, response.status === 'success' ? placement : `${placement} Describe failed (${response.error.code})`).toBe('success');
    if (response.status !== 'success') throw new Error('Unreachable failed Describe');
    return response.connections;
  };
  async function reviewed(actions: typeof requesterActions, actionId: ActionId, input: unknown) {
    const result = await actions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`Fixture ${actionId} refused (${result.errorCode})`);
    return result.result;
  }
  async function save(actions: typeof requesterActions, displayName: string) {
    const { secretId: savedSecretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
      await reviewed(actions, 'secrets.create', { name: `${displayName} key`, kind: 'apiKey', value: 'synthetic-describe-key' }));
    const previewInput = { connectionId, contributionKey, displayName, selectedCandidateId: null };
    const draftResult = await actions.execute(describeActionId, { authoringPreview: previewInput });
    if (!draftResult.ok) throw new Error(`Provider draft refused (${draftResult.errorCode})`);
    const draft = DaemonProviderConnectionsDescribeResponseV1Schema.parse(draftResult.result);
    if (draft.status !== 'success' || draft.authoringPreview?.status !== 'resolved') {
      throw new Error('Provider draft did not resolve to an Account destination');
    }
    const { candidateId, fingerprint, revision } = draft.authoringPreview;
    expect(candidateId).toBeNull();
    const saved = await reviewed(actions, 'providers.connections.create_contribution', {
      action: 'createContribution', connectionId, contributionKey, displayName, savedSecretId, enable: false,
      authoringReview: { candidateId, fingerprint, revision },
    });
    expect(DaemonProviderConnectionMutationResponseV1Schema.parse(saved)).toMatchObject({ status: 'success' });
  }
  const ownerLabel = 'Owner saved Provider';
  const requesterLabel = 'Requester saved Provider';
  await save(ownerActions, ownerLabel);
  await save(requesterActions, requesterLabel);
  const expectedRequesterRow = {
    connectionId, contributionKey, displayName: requesterLabel,
    credential: { accountBound: true }, grants: { accountEnabled: false },
  };
  expect(await describeConnection(ownerActions)).toMatchObject([{ ...expectedRequesterRow, displayName: ownerLabel }]);
  expect(await describeConnection(requesterActions)).toMatchObject([expectedRequesterRow]);
  const { machineId } = machine.target;
  expect(requests.upgradedMessages().some(message => readRelayedDescribe(message, machineId)),
    'Account-local Describe never reached the owner Machine').toBe(false);

  expect(await personAction('machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: requesterAccountId }, level: 'view', accessClass: 'full',
  })).toMatchObject({ kind: 'saved', grant: { accessClass: 'full', level: 'view' } });
  expect(await personAction('machines.access.prepareKeys', machine.target)).toMatchObject({ kind: 'prepared' });
  const access = await requester.executeAsPerson('machines.access.grants.list', { ...machine.target, includeAccessClass: true });
  expect(access).toMatchObject({ ok: true, result: { access: {
    role: 'use', resourceMode: 'e2ee', accessState: 'ready', effectiveAccessClass: 'full',
  } } });
  const firstRemoteRequest = requests.entries().length;
  expect(await describeConnection(requesterActions, machineId)).toMatchObject([expectedRequesterRow]);
  // A bound slot is a display fact. No secret value is needed to describe it.
  expect(requests.entries().slice(firstRemoteRequest).filter(entry =>
    entry.path === '/v1/account/saved-secrets/resources/materials').map(entry => entry.method)).toEqual([]);
  const relay = requests.upgradedMessages()
    .map(message => readRelayedDescribe(message, machineId))
    .find(entry => entry?.binding.accountId === requesterAccountId && entry.binding.custodianAccountId === ownerAccountId
      && entry.binding.machineId === machineId && entry.binding.admittedMachineRole === 'use' && 'authentication' in entry.binding);
  if (!relay) throw new Error('Full Use Machine Describe had no signed requester relay to the owner Machine');
  expect(relay.installationOnly, 'installation codec without a requester credential transport key').toBe(true);
  const admittedDescribe = relay.binding;

  // The receiving installation signed this verification for the same relayed request.
  const verifiedByMachine = requests.entries().some(request => {
    if (request.method !== 'POST' || request.path !== describeVerificationPath || request.statusCode !== 200
      || request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] !== 'v1'
      || !request.body?.complete || request.body.truncated) return false;
    const frame = decodeExternalActionHttpBodyV1(parseObservedJson(request.body.text));
    if (!frame?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) return false;
    const verified = ExternalActionExecutionAuthorizationVerifyRequestV1Schema.safeParse(frame.body);
    if (!verified.success || !verified.data.binding || verified.data.providerDescribeSettingsVersion !== true) return false;
    const binding = verified.data.binding;
    return binding.requestId === admittedDescribe.requestId && binding.installationId === admittedDescribe.installationId
      && binding.accountId === requesterAccountId && binding.custodianAccountId === ownerAccountId
      && binding.machineId === machineId;
  });
  expect(verifiedByMachine, 'Home accepted the owner Machine signature for this requester Describe').toBe(true);

  // Only the requester removes its connection. The Machine owner still has the same ID.
  const removed = await reviewed(requesterActions, 'providers.connections.delete', { action: 'delete', connectionId });
  expect(DaemonProviderConnectionMutationResponseV1Schema.parse(removed)).toMatchObject({
    status: 'success', action: 'delete', deletedConnectionId: connectionId,
  });
  const describeAfterDeletion = async (id: typeof connectionId) => {
    const result = await requesterActions.execute(describeActionId, { connectionId: id, machineId });
    if (!result.ok) throw new Error(`Full Use Machine Describe refused (${result.errorCode})`);
    return DaemonProviderConnectionsDescribeResponseV1Schema.parse(result.result);
  };
  expect(await describeAfterDeletion(connectionId)).toMatchObject({
    status: 'success', connections: [], deletedConnection: { connectionId, lastDisplayName: requesterLabel },
  });
  expect(await describeAfterDeletion(ProviderConnectionIdSchema.parse('pc_never_saved'))).toMatchObject({
    status: 'error', error: { code: 'provider_connection_not_found' },
  });
  expect(await describeConnection(ownerActions)).toMatchObject([{ ...expectedRequesterRow, displayName: ownerLabel }]);
}, 0);
