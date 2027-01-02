import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageSendActionResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourceSummaryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialUsageQueryResultV1Schema } from '@happier-dev/protocol/teams/credentials/usageV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { projectProviderConnectionBrokerApplication } from '../../../../apps/cli/src/providers/broker/providerConnectionBrokerApplication';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'providers-team-broker' });
type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

async function action(account: Pick<Account, 'execute'>, actionId: ActionId, input: unknown) {
  const result = await account.execute(actionId, input, { presentUserConfirmation: { actionId } });
  if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
  return result.result;
}

it.each([
  { placement: 'machine', description: 'answers through the custodian’s brokered custom Responses connection for a different Account' },
  { placement: 'pool', description: 'selects the highest-priority eligible Pool broker for the requester and refuses an outsider' },
  { placement: 'personal-session', description: 'reopens an OpenCode Session using a personally lent brokered model and honors withdrawal' },
  { placement: 'team-session', description: 'reopens an OpenCode Session using a Team brokered model' },
  { placement: 'child', description: 'answers in an attached OpenCode Run as the Team requester and refuses an outsider' },
] as const)('$description', async ({ placement }) => {
  const testDir = run.testDir(placement);
  const personal = placement === 'personal-session';
  const reopen = personal || placement === 'team-session';
  const agent = reopen || placement === 'child' ? 'opencode' : 'codex';
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const deliveryMode = 'brokered';
  const modelId = reopen ? 'fixture' : 'gpt-5.4';
  const continuationPrompts = ['Second brokered input', 'Brokered input after reopen'];
  const controlPrompt = 'Run the Team Provider fixture.';
  const childPrompt = 'Run the Team Provider child fixture.';
  const expectedReply = 'The synthetic Team upstream answered.';
  const nativeModelId = 'opencode/native-model';
  const providerKey = 'synthetic-team-provider-key';
  const upstreamRequests: { model: string; inputKind: 'parent' | 'child' | 'other' }[] = [];
  const upstream = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses'
      || request.headers.authorization !== `Bearer ${providerKey}`) {
      response.writeHead(401).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body) as { model: string; input: string };
    const inputKind = parsed.input.includes(childPrompt) ? 'child' : parsed.input.includes(controlPrompt) ? 'parent' : 'other';
    upstreamRequests.push({ model: parsed.model, inputKind });
    const turn = continuationPrompts.indexOf(parsed.input);
    const answer = reopen && turn >= 0 ? `Brokered answer ${turn + 2}.` : expectedReply;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'resp_team_fixture', object: 'response', status: 'completed', model: parsed.model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }],
      usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
    }));
  });
  upstream.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve())));
  await once(upstream, 'listening');
  const address = upstream.address();
  if (address === null || typeof address === 'string') throw new Error('Missing fixture upstream port');

  const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
  for (const app of ['cli', 'server']) {
    stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
  }
  const postgres = reopen ? null : await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  if (postgres) onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: postgres ? 'postgres' : 'sqlite',
    personActionSurface: 'coreAction', serverEnv: {
      ...(postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : {}),
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      ...(personal ? { HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' } : {}),
    } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('provider-custodian');
  const member = await fixture.createAccount('provider-requester');
  const { baseUrl } = fixture.server;
  const [ownerId, memberId] = await Promise.all([owner, member].map(account => fetchAccountId(baseUrl, account.auth.token)));
  expect(memberId).not.toBe(ownerId);
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  const team = personal ? null : TeamCreationResultV1Schema.parse(await action(owner, 'teams.create', {
    v: 1, name: 'Team Provider fixture', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
  }));
  const teamId = team?.id ?? null;
  if (team) {
    await action(owner, 'teams.members.add', { v: 1, teamId, accountId: memberId,
      role: 'member', historyAccess: 'all_existing' });
  } else {
    await setUsername(baseUrl, owner.auth.token, 'provider_lender');
    await setUsername(baseUrl, member.auth.token, 'provider_borrower');
    await addFriend(baseUrl, owner.auth.token, memberId);
    await addFriend(baseUrl, member.auth.token, ownerId);
  }

  let native;
  if (agent === 'opencode') {
    await writeOpenCodeResponsesBoundary(testDir, { keepConversations: reopen, nativeReply: { modelId: nativeModelId, text: 'Native child answered.' } });
    native = { env: {
      HAPPIER_OPENCODE_BACKEND_MODE: 'server',
      HAPPIER_OPENCODE_PATH: join(testDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
      PATH: testDir + delimiter + (process.env.PATH ?? ''),
    } };
  } else {
    const executable = await writeFakeCodexAppServerScript({
      dir: testDir, requestLogPath: join(testDir, 'native-requests.jsonl'),
      answerFromConfiguredResponses: true,
    });
    native = { env: { HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable,
      HAPPIER_CODEX_BACKEND_MODE: 'appServer' } };
  }
  const primary = await fixture.enrollDaemon(owner, native);
  const worker = await fixture.enrollDaemon(member, native);
  const preferredBroker = placement === 'pool' ? await fixture.enrollDaemon(owner, native) : primary;
  let brokerPlacement: { kind: 'machine'; machineId: string } | { kind: 'machine_pool'; poolId: string } =
    { kind: 'machine', machineId: primary.target.machineId };
  if (placement === 'pool') {
    const poolId = randomUUID();
    await action(owner, 'machines.pools.create', { poolId, name: 'Broker priority fixture',
      audience: { kind: 'team', teamId }, members: [
        { machineId: primary.target.machineId, priorityTier: 1, enabled: true },
        { machineId: preferredBroker.target.machineId, priorityTier: 0, enabled: true },
      ],
    });
    brokerPlacement = { kind: 'machine_pool', poolId };
  }

  const { secretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await action(owner, 'secrets.create', {
    name: 'Synthetic Team Provider credential', kind: 'apiKey', value: providerKey,
  }));
  const primaryActions = await owner.actionsFromEnrolledCli(primary);
  async function configureProvider(actionId: ActionId, input: unknown, actions = primaryActions) {
    const result = await actions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`Custodian ${actionId} refused: ${result.errorCode}`);
    expect(result.result, `${actionId} must settle before sharing`).toMatchObject({ status: 'success' });
  }
  const connectionId = ProviderConnectionIdSchema.parse('pc_team_broker_journey');
  const upstreamUrl = `http://127.0.0.1:${address.port}/v1`;
  await configureProvider('providers.connections.create_custom', {
    action: 'createCustom', connectionId, savedSecretId: secretId, enable: true, machineId: primary.target.machineId,
    template: normalizeCustomProviderTemplateV1({ name: 'Team custom fixture', protocol: 'openai-responses',
      baseUrl: upstreamUrl, credentialStyle: 'bearer', catalog: 'manual' }), manualModels: [{ id: modelId }],
  });
  await configureProvider('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine',
    enabled: true, connectionId, machineId: primary.target.machineId });
  if (placement === 'pool') {
    await configureProvider('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine',
      enabled: true, connectionId, machineId: preferredBroker.target.machineId },
      await owner.actionsFromEnrolledCli(preferredBroker));
  }
  const described = DaemonProviderConnectionsDescribeResponseV1Schema.parse(await action(primaryActions, 'providers.connections.describe', {
    connectionId, machineId: primary.target.machineId,
  }));
  if (described.status !== 'success') throw new Error(`Custodian Provider source refused: ${described.error.code}`);
  const offer = described.connections.find(connection => connection.connectionId === connectionId)?.teamCredentialSourceOffer;
  if (!offer) throw new Error('Missing custodian Provider offer');
  const resourceId = randomUUID();
  const name = 'Shared Responses fixture';
  const displayName = personal ? await prepareCliPrivateLabel({
    endpoint: owner.serverHttpBaseUrl, token: owner.auth.token, accountId: ownerId,
    accountMode: owner.accountEncryptionMode,
    owner: { kind: 'account_audience', resourceId, accountIds: [memberId] },
    readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
    recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: name,
  }) : name;
  const resource = TeamCredentialResourceSummaryV1Schema.parse(await action(owner, 'teams.credentials.create', {
    teamId, resourceId, displayName,
    source: { v: 1, kind: 'provider_connection', connectionId, connectionSecurityFingerprint: offer.connectionSecurityFingerprint,
      credentialSlotId: offer.credentialSlotId },
    deliveryPolicy: { preferredAllowedModes: [deliveryMode] },
    brokerPlacement, sessionUsePolicy: personal ? 'personal_allowed' : 'team_context_required',
    requestPolicy: null, allMembersAllowedRoutes: personal ? null : [deliveryMode], groupGrants: [], memberGrants: [], usageLimits: [],
    ...(personal ? { accountGrants: [{ accountId: memberId, allowedRoutes: [deliveryMode] }] } : {}),
  }));
  const spawnOptions = { executionTarget: worker.target, directory: { kind: 'path', path: worker.workspaceDir },
    ...(team ? { primaryTeamId: team.id } : {}), agentTarget, permissionMode: 'read-only',
    terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} } };
  const application = projectProviderConnectionBrokerApplication({
    registry: readCurrentContributionRegistry(), agentTargetKey, protocol: 'openai-responses',
  });
  if (!application) throw new Error('Missing qualified Team Provider application');
  const catalog = async (id: string) => (personal ? TeamCredentialResourceDiscoveryPageV1Schema : TeamCredentialResourceEntitledPageV1Schema)
    .parse(await action(member, 'teams.credentials.entitled.list', {
      ...(personal ? { teamIds: [], resourceIds: [id], includeAccountShares: true } : { teamId, resourceId: id }),
      executionMachineId: worker.target.machineId, application,
    }));
  let modelSelection: SessionModelSelectionV2 | undefined;
  await waitFor(async () => {
    const offered = (await catalog(resource.id)).resources[0];
    const selected = offered?.providerModels.find(row =>
      row.selection.modelId === modelId && row.selection.deliveryMode === deliveryMode && row.availability === 'available');
    if (!selected) {
      const readiness = offered?.readiness;
      const reason = readiness && 'reason' in readiness ? readiness.reason : undefined;
      const states = offered?.providerModels.map(row => row.availability).join(',') || 'none';
      throw new Error(`Offer unavailable: ${readiness?.kind ?? 'absent'} / ${reason ?? 'none'}, material ${offered?.directMaterialState ?? 'absent'}, model states ${states}`);
    }
    const { kind: _kind, ...offer } = selected.selection;
    expect(offer.teamId).toBe(teamId);
    expect(selected.application).toEqual(application);
    modelSelection = { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...offer } };
    return true;
  }, { context: 'Recipient receives the application-qualified offer', timeoutMs: 60_000 });
  if (!modelSelection) throw new Error('Missing selected Team Provider model');
  const startMs = Date.now();
  const executeSpawn = reopen || placement === 'child' ? (await member.actionsFromAccountCli()).execute : member.executeAsPerson;
  const started = await joinSessionStart(member, worker.target.serverId,
    await executeSpawn('session.spawn_new', { ...spawnOptions, modelSelection }));
  if (!started.ok) {
    const details = SessionSpawnNewActionResultV1Schema.safeParse(started.details);
    const refusal = details.success && details.data.type === 'error' ? details.data : undefined;
    const launchError = refusal && 'launchError' in refusal ? refusal.launchError : undefined;
    throw new Error(`Team Session launch refused: ${JSON.stringify({
      actionCode: started.errorCode, actionCause: started.failureCause,
      spawnCode: refusal?.code,
      spawnCause: refusal && 'failureCause' in refusal ? refusal.failureCause : undefined,
      providerCode: refusal && 'providerError' in refusal ? refusal.providerError?.code : undefined,
      launchCode: launchError?.code, launchCause: launchError?.failureCause,
      exitCode: launchError?.childExit?.code,
      committed: refusal && 'sessionId' in refusal ? refusal.sessionId !== undefined : false,
    })}`);
  }
  const launched = SessionSpawnNewActionResultV1Schema.parse(started.result);
  if (launched.type !== 'success') throw new Error(`Team Session launch returned ${launched.type}`);
  const { sessionId } = launched;
  const { token } = member.auth;
  const crypto = await member.readSessionCrypto(sessionId);
  const secret = crypto.selectedSecret;
  if (!secret) throw new Error('Missing Team requester Session content key');
  const executeSessionControl = await fixture.resolveSessionControlExecute(member, worker);
  const send = await executeSessionControl('session.message.send', { sessionId, message: controlPrompt, reply: 'none' });
  expect(send, JSON.stringify(send)).toMatchObject({ ok: true, result: { status: 'accepted' } });
  await waitForAssistantMessageContaining({ baseUrl, token, sessionId, secret,
    encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy', requiredSubstring: expectedReply, timeoutMs: 45_000 });
  expect(upstreamRequests).toEqual([{ model: modelId, inputKind: 'parent' }]);
  if (reopen) {
    const readSession = () => fetchSessionV2(baseUrl, token, sessionId);
    const sendContinuation = async (input: string, answer: string) => {
      const sent = await executeSessionControl('session.message.send', { sessionId, message: input, reply: 'none' });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      await waitForAssistantMessageContaining({ baseUrl, token, sessionId, secret,
        encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy', requiredSubstring: answer, timeoutMs: 60_000 });
    };
    await sendContinuation(continuationPrompts[0], 'Brokered answer 2.');
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { context: 'the second turn completed', timeoutMs: 60_000 });
    await member.withPersonActionClient(execute => action({ execute }, 'session.stop',
      { sessionId, stopIntent: 'explicit_stop' }), { surface: 'coreAction' });
    await waitFor(async () => !(await readSession()).active, { context: 'the borrower Session stopped', timeoutMs: 60_000 });
    await member.withPersonActionClient(execute => action({ execute }, 'session.open',
      { sessionId, intent: 'resume' }), { surface: 'coreAction' });
    await waitFor(async () => (await readSession()).active, { context: 'the same borrower Session reopened', timeoutMs: 60_000 });
    await sendContinuation(continuationPrompts[1], 'Brokered answer 3.');
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { context: 'the reopened turn completed', timeoutMs: 60_000 });
    expect(upstreamRequests.map(request => request.model)).toEqual([modelId, modelId, modelId]);

    if (personal) {
      await action(owner, 'teams.credentials.audience.set', { resourceId, expectedRevision: resource.revision,
        allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] });
      const sent = SessionMessageSendActionResultV1Schema.parse(await action({ execute: executeSessionControl },
        'session.message.send', { sessionId, message: 'A request after the lender withdrew the loan', reply: 'none' }));
      if (!('status' in sent) || sent.status !== 'accepted') throw new Error('Expected the input to enter Pending');
      await waitFor(async () => {
        const { status, data } = await fetchJson<{ pending: { localId: string; deliveryStatus: PendingDeliveryStatusV1 }[] }>(
          `${baseUrl}/v2/sessions/${encodeURIComponent(sessionId)}/pending`, { headers: { Authorization: `Bearer ${token}` } });
        expect(status).toBe(200);
        const delivery = data.pending.find(input => input.localId === sent.localId)?.deliveryStatus;
        if (delivery?.status !== 'blocked') return false;
        expect(delivery).toMatchObject({ reason: 'team_access_removed',
          runtimeIssueV1: { failureCause: { providerErrorCode: 'access_removed' } } });
        return true;
      }, { context: 'the withdrawn loan is refused before the model is called', timeoutMs: 60_000 });
      expect(upstreamRequests).toHaveLength(3);
    }
    return;
  }
  async function expectUsage(breakdown: 'broker_machine' | 'member', key: string, count = 1) {
    await waitFor(async () => {
      const usage = TeamCredentialUsageQueryResultV1Schema.parse(await action(owner, 'teams.credentials.usage.query', {
        resourceId: resource.id, startMs, endMs: Date.now(), breakdown,
      }));
      if (usage.coverage.requestAdmissionCount < count) return false;
      expect(usage).toMatchObject({ coverage: { requestAdmissionCount: count }, breakdown: [{ key, totals: { requestCount: count } }] });
      return true;
    }, { context: `Home attributes the request by ${breakdown}`, timeoutMs: 30_000 });
  }
  if (placement === 'child') {
    const requesterActions = { execute: executeSessionControl };
    const localInputId = randomUUID();
    const childInput = { sessionId, intent: 'agent', backendTarget: agentTarget,
      instructions: childPrompt, permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response', localInputId };
    const outsider = await fixture.createAccount('provider-outsider');
    const outsiderExecute = await fixture.resolveSessionControlExecute(outsider, worker);
    expect(await outsiderExecute('execution.run.start', childInput)).toMatchObject({ ok: false });
    expect(upstreamRequests).toHaveLength(1);
    const { runId } = ExecutionRunStartResponseSchema.parse(await action(requesterActions, 'execution.run.start', childInput));
    const { run: child } = ExecutionRunGetResponseSchema.parse(await action(requesterActions, 'execution.run.get', {
      sessionId, runId, waitForInputId: localInputId,
    }));
    expect(child, child.error?.code).toMatchObject({
      resolvedSelection: { source: 'inherited', modelId },
      inputTurns: { last: { inputIds: [localInputId], state: 'completed' } },
    });
    expect(upstreamRequests).toEqual([{ model: modelId, inputKind: 'parent' }, { model: modelId, inputKind: 'child' }]);
    await expectUsage('member', memberId, 2);
    expect(await requesterActions.execute('execution.run.stop', { sessionId, runId })).toMatchObject({ ok: true });

    const nativeInputId = randomUUID();
    const nativeInput = { ...childInput, instructions: 'Use the explicit native model.', localInputId: nativeInputId,
      modelSelection: null, modelId: nativeModelId };
    const nativeAudit = join(testDir, 'native-opencode-isolation.log');
    expect(await outsiderExecute('execution.run.start', nativeInput)).toMatchObject({ ok: false });
    await expect(readFile(nativeAudit, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const { runId: nativeRunId } = ExecutionRunStartResponseSchema.parse(await action(requesterActions, 'execution.run.start', nativeInput));
    const { run: nativeChild } = ExecutionRunGetResponseSchema.parse(await action(requesterActions, 'execution.run.get', {
      sessionId, runId: nativeRunId, waitForInputId: nativeInputId,
    }));
    expect(nativeChild, nativeChild.error?.code).toMatchObject({
      resolvedSelection: { source: 'explicit', modelId: nativeModelId },
      inputTurns: { last: { inputIds: [nativeInputId], state: 'completed' } },
    });
    const auditRows = (await readFile(nativeAudit, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(auditRows).toEqual([{ modelId: nativeModelId, providerEnvironmentPresent: false }]);
    expect(upstreamRequests).toHaveLength(2);
    expect(await requesterActions.execute('execution.run.stop', { sessionId, runId: nativeRunId })).toMatchObject({ ok: true });
    return;
  }
  await expectUsage('broker_machine', preferredBroker.target.machineId);
  if (placement === 'pool') {
    await expectUsage('member', memberId);
    const outsider = await fixture.createAccount('provider-outsider');
    expect(await outsider.execute('teams.credentials.entitled.list', { teamId,
      resourceId: resource.id, executionMachineId: worker.target.machineId, application }))
      .toMatchObject({ ok: false, errorCode: 'not_found_or_not_visible' });
    expect(upstreamRequests).toHaveLength(1);
  }
});
