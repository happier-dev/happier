import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { connectUiPersonActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary, mountUiWorkflowEnginePicker, pressUiWorkflowStart, submitUiSessionSpawnNew } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { projectApplicationEndpoint } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import type { PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageSendActionResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionSpawnNewActionResultV1Schema, SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { projectProviderConnectionBrokerApplication } from '../../../../apps/cli/src/providers/broker/providerConnectionBrokerApplication';
import { createDeferred } from '../../../../apps/cli/src/testkit/async/deferred';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, type FakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'providers-team-guest-restricted' });
type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

async function action(account: Pick<Account, 'execute'>, actionId: ActionId, input: unknown) {
  const result = await account.execute(actionId, input, { presentUserConfirmation: { actionId } });
  if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
  return result.result;
}

async function filesContaining(directory: string, values: readonly string[]) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
  const found = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    return values.some(value => bytes.includes(value)) ? path : null;
  }));
  return found.filter(path => path !== null);
}

it.each([
  { deliveryMode: 'brokered', accessClass: 'restricted', loan: 'Team', exercise: 'restart' },
  { deliveryMode: 'brokered', accessClass: 'restricted', loan: 'Team', exercise: 'workflow-replay' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'Team', exercise: 'workflow-replay' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'Team', exercise: 'workflow-withdrawn' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'Team', exercise: 'reopen' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'personal', exercise: 'reopen' },
  { deliveryMode: 'brokered', accessClass: 'restricted', loan: 'personal', exercise: 'reopen' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'Team', exercise: 'switch' },
  { deliveryMode: 'direct', accessClass: 'full', loan: 'Team', exercise: 'switch' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'personal', exercise: 'claude-effort' },
  { deliveryMode: 'direct', accessClass: 'restricted', loan: 'Team', exercise: 'claude-effort' },
  { deliveryMode: 'brokered', accessClass: 'restricted', loan: 'personal', exercise: 'claude-effort' },
  { deliveryMode: 'brokered', accessClass: 'restricted', loan: 'Team', exercise: 'claude-effort' },
] as const)("runs an encrypted member's $deliveryMode $loan model on a $accessClass computer of somebody outside the Team ($exercise)", async ({ deliveryMode, accessClass, loan, exercise }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const personal = loan === 'personal';
  const testDir = run.testDir(`${deliveryMode}-${accessClass}-${loan}-${exercise}`);
  // A key that goes to the member's device needs a declared Provider. OpenAI's is offered over Chat, which OpenCode speaks.
  const direct = deliveryMode === 'direct';
  const claudeEffort = exercise === 'claude-effort';
  const withdrawn = exercise === 'workflow-withdrawn';
  const workflowReplay = exercise === 'workflow-replay' || withdrawn;
  const claude = claudeEffort ? await createIsolatedFakeClaudeControlShim({
    testDir, captureEnvironmentKeys: [], logFullStdin: false, keepLaunchConfigDir: true,
  }) : null;
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[
    claudeEffort ? 'claude' : direct ? 'opencode' : 'codex'
  ] } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const modelId = claudeEffort ? 'claude-opus-5-5' : 'gpt-5.4';
  const providerKey = `synthetic-team-provider-key-${randomUUID()}`;
  const replacementModelId = 'gpt-5.4-mini';
  const replacementKey = `synthetic-team-provider-key-${randomUUID()}`;
  const answeredModels: string[] = [];
  const releaseFirstAnswer = createDeferred<void>();
  const misdirected: string[] = [];
  const upstream = createServer(async (request, response) => {
    if (claudeEffort && request.method === 'GET' && request.url === '/v1/models?limit=1000') {
      if (request.headers['x-api-key'] !== providerKey) {
        misdirected.push('unexpected credential for model discovery');
        response.writeHead(401).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        data: [{ id: modelId, capabilities: { effort: { supported: true, low: { supported: true }, high: { supported: true } } } }],
      }));
      return;
    }
    // OpenCode speaks both forms, and its own order decides which one a start takes.
    if ((exercise === 'reopen' || (direct && workflowReplay)) && request.method === 'GET' && request.url === '/v1/models') {
      if (request.headers.authorization !== `Bearer ${providerKey}`) {
        misdirected.push('unexpected credential for model discovery');
        response.writeHead(401).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        object: 'list', data: [{ id: modelId, object: 'model', created: 0, owned_by: 'openai' }],
      }));
      return;
    }
    const chat = request.url === '/v1/chat/completions';
    if (request.method !== 'POST' || (!chat && request.url !== '/v1/responses')) {
      misdirected.push(`${request.method} ${request.url}`);
      response.writeHead(401).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model } = JSON.parse(body) as { model: string };
    const expectedKey = model === modelId ? providerKey
      : direct && model === replacementModelId ? replacementKey : undefined;
    if (!expectedKey || request.headers.authorization !== `Bearer ${expectedKey}`) {
      misdirected.push(`unexpected model or credential for ${model}`);
      response.writeHead(401).end();
      return;
    }
    const answered = answeredModels.push(model);
    if (exercise === 'switch' && accessClass === 'restricted' && answered === 1) await releaseFirstAnswer.promise;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(chat
      ? { choices: [{ message: { role: 'assistant', content: `Team answer ${answered}.` } }] } : {
      id: `resp_team_guest_${answered}`, object: 'response', status: 'completed', model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Team answer ${answered}.` }] }],
      usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
    }));
  });
  upstream.listen(0, '127.0.0.1');
  onTestFinished(() => {
    releaseFirstAnswer.resolve();
    return new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  });
  await once(upstream, 'listening');
  const address = upstream.address();
  if (address === null || typeof address === 'string') throw new Error('Missing fixture upstream port');

  if (deliveryMode === 'brokered') {
    const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
    for (const app of ['cli', 'server']) {
      stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
    }
  }
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    ...(workflowReplay && { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' }),
  } });
  onTestFinished(() => fixture.stop());
  const { baseUrl } = fixture.server;
  const custodian = await fixture.createAccount('team-custodian');
  const host = await fixture.createAccount('computer-owner');
  const guest = await fixture.createAccount('team-member');
  const [custodianId, hostId, guestId] = await Promise.all([custodian, host, guest].map(account => fetchAccountId(baseUrl, account.auth.token)));
  // They share no Team: being friends is what lets the owner share the computer.
  await setUsername(baseUrl, host.auth.token, 'computer_owner');
  await setUsername(baseUrl, guest.auth.token, 'team_member');
  await addFriend(baseUrl, host.auth.token, guestId);
  await addFriend(baseUrl, guest.auth.token, hostId);
  if (personal) {
    await setUsername(baseUrl, custodian.auth.token, 'model_lender');
    await addFriend(baseUrl, custodian.auth.token, guestId);
    await addFriend(baseUrl, guest.auth.token, custodianId);
  }
  expect((await fixture.claimHomeOwner(custodian)).result.status).toBe('claimed');
  const team = personal ? null : TeamCreationResultV1Schema.parse(await action(custodian, 'teams.create', {
    v: 1, name: 'Team model fixture', initialOwnerAccountId: custodianId, requestKey: randomUUID() }));
  if (team) TeamMembershipAdmissionV1Schema.parse(await action(custodian, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' }));
  const teamId = team?.id ?? null;

  const executable = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: join(testDir, 'native-requests.jsonl'),
    answerFromConfiguredResponses: true });
  if (direct && !claude) await writeOpenCodeResponsesBoundary(testDir, { keepConversations: true });
  const native = { env: claude ? { HAPPIER_CLAUDE_PATH: claude.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: claude.configDir }
    : direct ? { HAPPIER_OPENCODE_BACKEND_MODE: 'server', PATH: testDir + delimiter + (process.env.PATH ?? '') }
    : { HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable, HAPPIER_CODEX_BACKEND_MODE: 'appServer' } };
  const source = await fixture.enrollDaemon(custodian, native);
  const machine = await fixture.enrollDaemon(host, native);
  const hostInPerson = { execute: host.executeAsPerson };
  expect(await action(hostInPerson, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: guestId } })).toMatchObject({ kind: 'saved' });
  expect(await action(hostInPerson, 'machines.access.prepareKeys', machine.target)).toMatchObject({ kind: 'prepared' });

  const sourceActions = await custodian.actionsFromEnrolledCli(source);
  const configureProvider = async (actionId: ActionId, input: unknown) => {
    const result = await sourceActions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`Custodian ${actionId} refused: ${result.errorCode}`);
    expect(result.result, `${actionId} must settle before sharing`).toMatchObject({ status: 'success' });
  };
  const registry = readCurrentContributionRegistry();
  const contributionKey = claude ? 'happier.agent.claude/anthropic' : 'happier.provider.openai/openai';
  const provider = registry.providersByContributionKey.get(contributionKey);
  const application = !direct ? projectProviderConnectionBrokerApplication({ registry, agentTargetKey,
    protocol: claude ? 'anthropic' : 'openai-responses' })
    : provider && projectApplicationEndpoint({ agentTargetKey, implementationIdentity: provider.identity,
      endpointTemplates: provider.definition.endpointTemplates, protocol: claude ? 'anthropic' : 'openai-chat' });
  if (!application) throw new Error('Missing qualified Team Provider application');
  const shareModel = async (connectionKey: string, modelId: string, providerKey: string) => {
    const { secretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await action(custodian, 'secrets.create', {
      name: 'Synthetic Team Provider credential', kind: 'apiKey', value: providerKey }));
    const connectionId = ProviderConnectionIdSchema.parse(connectionKey);
    const onSource = { connectionId, machineId: source.target.machineId };
    const describe = async () => {
      const described = DaemonProviderConnectionsDescribeResponseV1Schema.parse(await action(sourceActions, 'providers.connections.describe', onSource));
      if (described.status !== 'success') throw new Error(`Custodian Provider source refused: ${described.error.code}`);
      const connection = described.connections.find(candidate => candidate.connectionId === connectionId);
      if (!connection) throw new Error('Missing custodian Provider connection');
      return connection;
    };
    const upstreamUrl = `http://127.0.0.1:${address.port}${claude ? '' : '/v1'}`;
    if (direct || claude) {
      await configureProvider('providers.connections.create_contribution', { action: 'createContribution', ...onSource, enable: false,
        contributionKey, displayName: claude ? 'Lender Anthropic fixture' : 'Team OpenAI fixture', savedSecretId: secretId });
      for (const endpointTemplateId of claude ? ['anthropic'] : ['openai-chat', 'openai-responses']) {
        await configureProvider('providers.connections.endpoint.set', { action: 'setEndpointOverride', connectionId,
          expectedRevision: (await describe()).revision, scope: 'account', endpointTemplateId, baseUrl: upstreamUrl });
      }
      if (!claude) await configureProvider('providers.models.manual.add', { action: 'manualAdd', connectionId,
        expectedConnectionRevision: (await describe()).revision, models: [{ id: modelId }] });
    } else {
      await configureProvider('providers.connections.create_custom', { action: 'createCustom', ...onSource, savedSecretId: secretId, enable: true,
        template: normalizeCustomProviderTemplateV1({ name: 'Team custom fixture', protocol: 'openai-responses',
          baseUrl: upstreamUrl, credentialStyle: 'bearer', catalog: 'manual' }), manualModels: [{ id: modelId }] });
    }
    await configureProvider('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, ...onSource });
    if (claude) await configureProvider('providers.models.refresh', { ...onSource, forceRefresh: true });
    const offer = (await describe()).teamCredentialSourceOffer;
    if (!offer) throw new Error('Missing custodian Provider offer');
    const resourceId = randomUUID();
    const name = 'Shared Responses fixture';
    const displayName = personal ? await prepareCliPrivateLabel({
      endpoint: custodian.serverHttpBaseUrl, token: custodian.auth.token, accountId: custodianId,
      accountMode: custodian.accountEncryptionMode,
      owner: { kind: 'account_audience', resourceId, accountIds: [guestId] },
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(custodian.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: name,
    }) : name;
    return TeamCredentialCreateActionOutputV1Schema.parse(await action(custodian, 'teams.credentials.create', {
      teamId, resourceId, displayName,
      source: { v: 1, kind: 'provider_connection', connectionId, connectionSecurityFingerprint: offer.connectionSecurityFingerprint,
        credentialSlotId: offer.credentialSlotId },
      deliveryPolicy: { preferredAllowedModes: [deliveryMode] },
      brokerPlacement: deliveryMode === 'brokered' ? { kind: 'machine', machineId: source.target.machineId } : null, sessionUsePolicy: 'personal_allowed',
      requestPolicy: null, allMembersAllowedRoutes: personal ? null : [deliveryMode], groupGrants: [], memberGrants: [], usageLimits: [],
      ...(personal ? { accountGrants: [{ accountId: guestId, allowedRoutes: [deliveryMode] }] } : {}) }));
  };
  const pickModel = async (resourceId: string, modelId: string) => {
    let selection;
    await waitFor(async () => {
      const catalog = personal ? TeamCredentialResourceDiscoveryPageV1Schema : TeamCredentialResourceEntitledPageV1Schema;
      const offered = catalog.parse(await action(guest, 'teams.credentials.entitled.list', {
        ...(personal ? { teamIds: [], resourceIds: [resourceId], includeAccountShares: true } : { teamId, resourceId }),
        executionMachineId: machine.target.machineId, application })).resources[0];
      const selected = offered?.providerModels.find(row => row.selection.modelId === modelId && row.selection.deliveryMode === deliveryMode
        && row.availability === 'available');
      if (!selected) throw new Error(`Offer unavailable: ${JSON.stringify({ readiness: offered?.readiness, material: offered?.directMaterialState,
        models: offered?.providerModels.map(row => row.availability) })}`);
      selection = selected.selection;
      return true;
    }, { context: 'The member sees the Team model for that computer', timeoutMs: 60_000 });
    return TeamCredentialProviderModelSelectionV1Schema.parse(selection);
  };
  const initialResource = await shareModel('pc_team_guest_journey', modelId, providerKey);
  const preparedSelection = await pickModel(initialResource.id, modelId);
  if (accessClass === 'full') {
    // Change Team policy without rotating the source connection or its prepared recipient envelope.
    let expectedRevision = preparedSelection.expectedResourceRevision;
    for (const sessionUsePolicy of ['team_context_required', 'personal_allowed'] as const) {
      await expect(action(custodian, 'teams.credentials.update', {
        resourceId: initialResource.id, expectedRevision, sessionUsePolicy,
      })).resolves.toMatchObject({ resourceId: initialResource.id, revision: expectedRevision + 1 });
      expectedRevision++;
    }
  }
  const initialSelection = accessClass === 'full' ? await pickModel(initialResource.id, modelId) : preparedSelection;
  if (accessClass === 'full') expect(initialSelection.expectedResourceRevision).toBeGreaterThan(preparedSelection.expectedResourceRevision);
  expect(initialSelection.teamId).toBe(teamId);
  const { kind: _kind, ...picked } = initialSelection;
  const modelSelection: SessionModelSelectionV2 = { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...picked } };
  const replacement = exercise === 'switch' && accessClass === 'restricted'
    ? await pickModel((await shareModel('pc_team_guest_replacement', replacementModelId, replacementKey)).id, replacementModelId)
    : null;

  // The Team's key is in no file of that computer, whichever way the model is reached; neither is an Account key of the member.
  const accountSecrets = [deriveAccountContentRootV2(guest.auth.accountSigningSeed)];
  const secrets = [providerKey, replacementKey, ...[guest.auth.accountSigningSeed, ...accountSecrets]
    .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)))];
  const keepsNoKey = async () => expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);

  if (workflowReplay) {
    const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
    type Ui = Awaited<ReturnType<typeof connectUiPersonActionClient>>;
    type GuestAction = (actionId: ActionId, input: unknown) => Promise<unknown>;
    const withGuestApp = async <T,>(useApp: (ui: Ui, act: GuestAction) => Promise<T>) => {
      const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl, accountSecret: guest.auth.accountSigningSeed });
      try { return await useApp(ui, (actionId, input) => actionForGuest(ui, actionId, input)); }
      finally { await ui.close(); }
    };
    async function actionForGuest(ui: Ui, actionId: ActionId, input: unknown) {
      const result = await ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: fixture.serverId,
        actionRequestId: randomUUID(), externalActionTarget: { kind: 'machine', machineId: project.machineId, project } });
      if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode} ${JSON.stringify(result.failureCause ?? null)}`);
      return result.result;
    }
    const invocations = async (act: GuestAction, runId: string) => WorkflowInvocationListResultV1Schema.parse(
      await act('workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
    const started = await withGuestApp(async (ui, act) => {
      const picker = await mountUiWorkflowEnginePicker({ serverId: ui.serverId, ...project,
        values: { agentTarget, permissionMode: 'read-only', conversation: { kind: 'fresh' } } });
      try {
        expect(await picker.waitForModelRow(initialSelection)).toMatchObject({ disabled: false });
        const defaults = await picker.chooseModel(initialSelection);
        expect(defaults.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model')).toMatchObject({
          teamId, resourceId: initialResource.id, expectedResourceRevision: initialSelection.expectedResourceRevision,
          deliveryMode, providerModelSelection: { agentTargetKey, modelId, ...(direct ? {} : { application, executionMachineId: project.machineId }) },
        });
        const document = (text: string) => ({ text, references: [], attachments: [] });
        const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
          definitionId: randomUUID(), metadata: { title: 'Team model on a Restricted computer' },
          definition: { version: 1, defaults, blocks: [
            { kind: 'step', id: 'ask', document: document('Reply using the Team model.'), input: [], result: { kind: 'text' } },
            { kind: 'wait', id: 'approve', document: document('Approve a second turn on the Team model.') },
            { kind: 'step', id: 'continue', document: document('Continue in the approved conversation.'), input: [],
              execution: { conversation: { kind: 'from_step', producer: { blockId: 'ask', scope: { kind: 'current' } } } },
              result: { kind: 'text' } },
          ] },
        }));
        const reopened = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.get', { definitionId: saved.definitionId }));
        await picker.reopen(reopened.definition.defaults ?? {});
        expect(await picker.waitForModelRow(initialSelection, { selected: true })).toMatchObject({ disabled: false, selected: true });
        const pressed = await pressUiWorkflowStart({ definitionId: reopened.definitionId, definition: reopened.definition,
          runId: randomUUID(), executionTarget: { kind: 'detached_run' }, project, confirmed: true, refusal: 'inline' });
        expect(pressed.run, JSON.stringify(pressed.refusal)).not.toBeNull();
        if (!pressed.run) throw new Error('The saved Workflow did not start');
        const runId = pressed.run.run.id;
        const waiting = await act('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] });
        const held = await invocations(act, runId);
        const first = held.find(row => row.progress.invocationPath.blockId === 'ask');
        const gate = held.find(row => row.progress.invocationPath.blockId === 'approve');
        const child = first?.progress.execution;
        expect(waiting, JSON.stringify(first?.progress.reason)).toMatchObject({ observation: 'needs_attention',
          run: { ownerAccountId: guestId, machineId: project.machineId } });
        expect(first).toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: 'Team answer 1.' } });
        expect(gate).toMatchObject({ index: { lifecycle: 'waiting_for_review' } });
        expect(held.some(row => row.progress.invocationPath.blockId === 'continue')).toBe(false);
        if (!gate || child?.kind !== 'detached_run') throw new Error('The held Run did not publish its child and approval');
        expect(answeredModels).toEqual([modelId]);
        return { runId, child, gateId: gate.index.id };
      } finally { await picker.close(); }
    });

    await machine.restart();
    // The restarted service holds the signed start with the member's key again. Only the Home's current offer says it may not be used.
    if (withdrawn) await action(custodian, 'teams.credentials.audience.set', {
      resourceId: initialResource.id, expectedRevision: initialSelection.expectedResourceRevision,
      allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
    });
    await withGuestApp(async (_ui, act) => {
      const { runId, child, gateId } = started;
      const held = await invocations(act, runId);
      const gate = held.find(row => row.index.id === gateId);
      expect(held.find(row => row.progress.invocationPath.blockId === 'ask')?.progress.execution).toEqual(child);
      expect(gate).toMatchObject({ index: { lifecycle: 'waiting_for_review' } });
      if (!gate) throw new Error('The same approval was not available after restart');
      await act('workflow.run.invocations.complete_review', { runId, invocation: { recordId: gateId },
        expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
      const finished = await act('workflow.run.wait', { runId, conditions: ['terminal', 'attention'] });
      const continued = (await invocations(act, runId)).find(row => row.progress.invocationPath.blockId === 'continue');
      if (withdrawn) {
        expect(continued?.index.lifecycle, JSON.stringify(finished)).not.toBe('completed');
        expect(continued?.progress.reason).toMatchObject({ code: 'session_team_credential_binding_rejected' });
        expect(answeredModels).toEqual([modelId]);
        return;
      }
      expect(finished, JSON.stringify(continued?.progress.reason)).toMatchObject({ observation: 'terminal',
        run: { state: 'succeeded', ownerAccountId: guestId, machineId: project.machineId } });
      expect(continued).toMatchObject({ index: { lifecycle: 'completed' }, progress: {
        execution: { kind: 'detached_run', runId: child.runId }, result: 'Team answer 2.',
      } });
      if (continued?.progress.execution?.kind !== 'detached_run') throw new Error('The continued child did not publish its input');
      expect(continued.progress.execution.localInputId).not.toBe(child.localInputId);
    });
    expect(answeredModels).toEqual(withdrawn ? [modelId] : [modelId, modelId]);
    expect(misdirected).toEqual([]);
    expect(await filesContaining(machine.homeDir, [guest.credentials.token])).toEqual([]);
    await keepsNoKey();
    return;
  }

  // One App at a time: the other two act between the guest's own steps.
  type OpenSession = Parameters<Parameters<Account['withPersonActionClient']>[0]>[2];
  const asGuest = <Result,>(steps: (guest: ReturnType<typeof guestSteps>) => Promise<Result>) => guest.withPersonActionClient(
    (execute, _compose, openSession) => steps(guestSteps(execute, openSession)));
  const guestSteps = (execute: Account['executeAsPerson'], openSession: OpenSession) => {
    const act = (actionId: ActionId, input: unknown) => action({ execute }, actionId, input);
    const start = async () => {
      const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
        approvalProfileId: null, terminal: { mode: 'plain' }, modelSelection }));
      const session = started.ok ? SessionSpawnNewActionResultV1Schema.safeParse(started.result).data : undefined;
      if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
      return session.sessionId;
    };
    const transcript = async (sessionId: string) => JSON.stringify(await act('session.transcript.get', { sessionId }));
    const send = async (sessionId: string) => {
      await act('session.message.send', { sessionId, message: `Ask the Team model ${randomUUID()}`, reply: 'none' });
    };
    const expectAnswer = async (sessionId: string, before: number, expectedModelId: string) => {
      const next = `Team answer ${before + 1}.`;
      let seen = '';
      await waitFor(async () => (seen = await transcript(sessionId)).includes(next), { timeoutMs: 60_000, context: next })
        .catch(async cause => {
          const notes = await readFile(join(testDir, 'native-opencode-failures.log'), 'utf8').catch(() => '');
          const boundaryFailures = notes.split('\n').filter(note =>
            /^(missing_provider|fetch_failed|provider_response_unavailable|Synthetic upstream (?:refused with status [0-9]{3}|response is not JSON|response lacks the selected protocol text))$/.test(note));
          throw new Error(`${next} never came (routing: ${[...misdirected, ...boundaryFailures].join(', ')})`, { cause });
        });
      expect(answeredModels.slice(before)).toEqual([expectedModelId]);
    };
    const say = async (sessionId: string, expectedModelId: string) => {
      const before = answeredModels.length;
      await send(sessionId);
      await expectAnswer(sessionId, before, expectedModelId);
    };
    return { act, start, send, say, expectAnswer, openSession };
  };

  if (accessClass === 'full' || claude) {
    const chosenAt = modelSelection.updatedAt + 1;
    const prompt = 'Answer with the directly shared Team model';
    const action = await submitUiSessionSpawnNew({
      serverUrl: fixture.actionServerApiUrl, addressAnchorUrl: baseUrl,
      accountSecret: guest.auth.accountSigningSeed, machineHomeDir: machine.homeDir,
      userAttemptId: `new-session-attempt-${randomUUID()}`,
      input: { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget, permissionMode: 'read-only', approvalProfileId: null,
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' }, modelSelection, initialInput: { text: prompt },
        ...(claude ? { agentModeId: 'plan', configuration: {
          mode: { value: 'plan', updatedAtMs: chosenAt },
          model: { value: modelId, updatedAtMs: modelSelection.updatedAt, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs: chosenAt },
          options: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'low', updatedAtMs: chosenAt } },
        } } : {}) },
    });
    if (!action.ok) throw new Error(`New Session refused: ${action.errorCode}`);
    const started = SessionSpawnNewResultV1Schema.parse(action.result);
    if (started.type === 'error') {
      throw new Error(`New Session refused: ${[started.code, 'launchError' in started && started.launchError?.code,
        'providerError' in started && started.providerError?.code,
        'failureCause' in started && started.failureCause?.phase].filter(Boolean).join(' / ')}`);
    }
    if (started.type !== 'success') throw new Error(`New Session returned ${started.type}`);
    expect(started.initialInput?.status).toMatch(/^(accepted|alreadyAccepted)$/);
    if (claude) {
      const sessionId = started.sessionId;
      const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      const invocations = async () => (await readFakeClaudeLogEvents(claude.logPath))
        .filter((event): event is FakeClaudeInvocation => event.type === 'invocation' && event.mode === 'sdk'
          && Array.isArray(event.argv) && event.argv.includes('--model'));
      await waitFor(async () => (await invocations()).length >= 1 && (await readSession()).latestTurnStatus === 'completed',
        { timeoutMs: 60_000, context: 'the first Claude turn completed' });
      const first = (await invocations())[0];
      expect(first?.argv).toEqual(expect.arrayContaining(['--model', modelId, '--permission-mode', 'plan']));
      expect(first?.argv).not.toContain('--resume');
      await asGuest(async ({ act, openSession, send }) => {
        await openSession(sessionId);
        await act('session.stop', { sessionId, stopIntent: 'explicit_stop' });
        await waitFor(async () => !(await readSession()).active,
          { timeoutMs: 60_000, context: 'the first Claude runtime stopped' });
        await act('session.config_option.set', { sessionId, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, valueId: 'high' });
        await send(sessionId);
      });
      await waitFor(async () => (await invocations()).some(event => event.argv.includes('--resume')),
        { timeoutMs: 60_000, context: 'Claude resumed the same Session' });
      const resumed = (await invocations()).find(event => event.argv.includes('--resume'));
      const launchOption = (event: FakeClaudeInvocation | undefined, flag: string) => {
        const index = event?.argv.indexOf(flag) ?? -1;
        return index < 0 ? null : event?.argv[index + 1];
      };
      expect({ first: launchOption(first, '--effort'), resumed: launchOption(resumed, '--effort') })
        .toEqual({ first: 'low', resumed: 'high' });
      return;
    }
    await asGuest(async ({ act, expectAnswer }) => {
      await expectAnswer(started.sessionId, 0, modelId);
      await act('session.stop', { sessionId: started.sessionId });
    });
    await keepsNoKey();
    return;
  }

  if (exercise === 'reopen') {
    const sessionId = await asGuest(async ({ act, start, say, openSession }) => {
      const sessionId = await start();
      await openSession(sessionId);
      await say(sessionId, modelId);
      await say(sessionId, modelId);
      const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
        { timeoutMs: 60_000, context: 'the second turn completed' });
      await act('session.stop', { sessionId, stopIntent: 'explicit_stop' });
      await waitFor(async () => !(await readSession()).active,
        { timeoutMs: 60_000, context: 'the original Session is stopped' });
      await act('session.open', { sessionId, intent: 'resume' });
      await waitFor(async () => (await readSession()).active,
        { timeoutMs: 60_000, context: 'the same Session is open again' });
      await say(sessionId, modelId);
      await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
        { timeoutMs: 60_000, context: 'the reopened turn completed' });
      expect(answeredModels).toEqual([modelId, modelId, modelId]);
      expect(misdirected).toEqual([]);
      await keepsNoKey();
      return sessionId;
    });
    if (personal) {
      await action(custodian, 'teams.credentials.audience.set', {
        resourceId: initialResource.id, expectedRevision: initialSelection.expectedResourceRevision,
        allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [],
      });
      await asGuest(async ({ act, openSession }) => {
        await openSession(sessionId);
        const result = SessionMessageSendActionResultV1Schema.parse(await act('session.message.send', {
          sessionId, message: 'A request after the lender withdrew the loan', reply: 'none',
        }));
        if (!('status' in result) || result.status !== 'accepted') throw new Error('Expected the input to enter Pending');
        await waitFor(async () => {
          const { status, data } = await fetchJson<{ pending: { localId: string; deliveryStatus: PendingDeliveryStatusV1 }[] }>(
            `${baseUrl}/v2/sessions/${encodeURIComponent(sessionId)}/pending`, { headers: { Authorization: `Bearer ${guest.auth.token}` } });
          expect(status).toBe(200);
          const delivery = data.pending.find(input => input.localId === result.localId)?.deliveryStatus;
          if (delivery?.status !== 'blocked') return false;
          expect(delivery).toMatchObject({ reason: 'team_access_removed',
            runtimeIssueV1: { failureCause: { providerErrorCode: 'access_removed' } } });
          return true;
        }, { timeoutMs: 60_000, context: 'the withdrawn loan is refused before the model is called' });
        expect(answeredModels).toEqual([modelId, modelId, modelId]);
      });
    }
    return;
  }

  const sessionId = await asGuest(async ({ act, start, send, say, expectAnswer, openSession }) => {
    const sessionId = await start();
    if (replacement) {
      try {
        await openSession(sessionId);
        await send(sessionId);
        await waitFor(() => answeredModels.length === 1, { timeoutMs: 60_000, context: 'Model A begins its turn' });
        expect(await act('session.model.set', { sessionId, teamCredentialModel: replacement })).toMatchObject({
          status: 'intent_updated',
        });
      } finally {
        releaseFirstAnswer.resolve();
      }
      await expectAnswer(sessionId, 0, modelId);
      await say(sessionId, replacementModelId);
    } else {
      await say(sessionId, modelId);
    }
    await keepsNoKey();
    const currentModelId = replacement?.modelId ?? modelId;
    // The Agent is stopped and the next message opens the Session again.
    await act('session.stop', { sessionId });
    await say(sessionId, currentModelId);
    if (replacement) {
      // The member can choose a fresh grant even after Stop. The retired initial grant is not available.
      await act('session.stop', { sessionId });
      expect(await act('session.model.set', { sessionId, teamCredentialModel: initialSelection })).toMatchObject({
        status: 'intent_updated',
      });
      await say(sessionId, modelId);
    }
    // The computer's Happier restarts while the Session is open.
    await machine.restart();
    await say(sessionId, modelId);
    expect(await filesContaining(machine.homeDir, [guest.credentials.token])).toEqual([]);
    if (replacement) {
      expect(await act('session.model.set', { sessionId, teamCredentialModel: replacement })).toMatchObject({
        status: 'intent_updated',
      });
    }
    return sessionId;
  });

  if (replacement) {
    await action(custodian, 'teams.credentials.audience.set', {
      resourceId: replacement.resourceId, expectedRevision: replacement.expectedResourceRevision,
      allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
    });
    await asGuest(async ({ act, expectAnswer, openSession, say }) => {
      await openSession(sessionId);
      const before = answeredModels.length;
      const result = SessionMessageSendActionResultV1Schema.parse(await act('session.message.send', {
        sessionId, message: 'A request after the Team withdrew B', reply: 'none',
      }));
      if (!('status' in result) || result.status !== 'accepted') throw new Error('Expected the input to enter Pending');
      const { localId } = result;
      const pendingUrl = `${baseUrl}/v2/sessions/${encodeURIComponent(sessionId)}/pending`;
      await waitFor(async () => {
        const { status, data } = await fetchJson<{ pending: { localId: string; deliveryStatus: PendingDeliveryStatusV1 }[] }>(
          pendingUrl, { headers: { Authorization: `Bearer ${guest.auth.token}` } });
        expect(status).toBe(200);
        const row = data.pending.find(input => input.localId === localId);
        if (row?.deliveryStatus.status !== 'blocked') return false;
        expect(row.deliveryStatus).toMatchObject({
          reason: 'team_access_removed',
          runtimeIssueV1: { failureCause: { providerErrorCode: 'access_removed' } },
        });
        return true;
      }, { timeoutMs: 60_000, context: 'B was withdrawn before the next input' });
      expect(answeredModels).toHaveLength(before);
      expect(await act('session.model.set', { sessionId, teamCredentialModel: initialSelection })).toMatchObject({
        status: 'intent_updated',
      });
      expect(await act('session.pending.sendAsNew', { sessionId, localId })).toMatchObject({ newLocalId: expect.any(String) });
      await expectAnswer(sessionId, before, modelId);
      await say(sessionId, modelId);
      await keepsNoKey();
    });
  }
}, 900_000);
