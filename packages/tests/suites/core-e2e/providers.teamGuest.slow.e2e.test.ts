import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { projectApplicationEndpoint } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { parsePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { projectProviderConnectionBrokerApplication } from '../../../../apps/cli/src/providers/broker/providerConnectionBrokerApplication';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { repoRootDir } from '../../src/testkit/paths';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { AccountEncryptionCurrentnessResponseSchema, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { fetchJson } from '../../src/testkit/http';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'providers-team-guest' });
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
  { name: "runs an encrypted member's brokered Team model", deliveryMode: 'brokered', stopped: false, plain: false },
  { name: "runs an encrypted member's direct Team model", deliveryMode: 'direct', stopped: false, plain: false },
  { name: 'switches a stopped encrypted guest Session between own and shared models', deliveryMode: 'brokered', stopped: true, plain: false },
  { name: 'switches a stopped plain guest Session between own and shared models', deliveryMode: 'brokered', stopped: true, plain: true },
  { name: 'refuses a different model from the same Provider after using a Team model', deliveryMode: 'brokered', stopped: true, plain: false },
  { name: 'reopens on a Team model after the former saved key is deleted', deliveryMode: 'brokered', stopped: true, plain: false },
  { name: 'leaves a disconnected model account for a Team model on a stopped guest Session', deliveryMode: 'brokered', stopped: true, plain: false },
] as const)('$name on the computer of somebody outside the Team', async ({ name, deliveryMode, stopped, plain }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(name);
  const deletesBeforeTeamReopen = name.startsWith('reopens on a Team model');
  const connectedModel = name.startsWith('leaves a disconnected');
  const unchosenModel = name.startsWith('refuses a different model');
  // A key that goes to the member's device needs a declared Provider. OpenAI's is offered over Chat, which OpenCode speaks.
  const direct = deliveryMode === 'direct';
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[direct ? 'opencode' : 'codex'] } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const modelId = stopped ? 'gpt-6-sol' : 'gpt-5.4';
  const ownModelId = 'standin-1';
  const alternateOwnModelId = 'guest-other-model';
  const ownKey = `synthetic-guest-provider-key-${randomUUID()}`;
  const repliedModels: string[] = [];
  const providerKey = `synthetic-team-provider-key-${randomUUID()}`;
  let answered = 0;
  let modelLists = 0;
  const misdirected: string[] = [];
  const upstream = createServer(async (request, response) => {
    // OpenCode speaks both forms, and its own order decides which one a start takes.
    const chat = request.url === '/v1/chat/completions';
    const ownProvider = stopped && request.headers.authorization === `Bearer ${ownKey}`;
    const hasKey = ownProvider || request.headers.authorization === `Bearer ${providerKey}`;
    const listModels = request.method === 'GET' && request.url === '/v1/models';
    const inference = request.method === 'POST' && (chat || request.url === '/v1/responses');
    if (!hasKey || (!listModels && !inference)) {
      misdirected.push(`${request.method} ${request.url}, the Team's key ${hasKey ? 'sent' : 'missing'}`);
      response.writeHead(401).end();
      return;
    }
    if (listModels) {
      modelLists += 1;
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        object: 'list', data: [{ id: ownProvider ? ownModelId : modelId, object: 'model' }],
      }));
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    if (stopped) {
      const { model } = JSON.parse(body);
      if (ownProvider ? model !== ownModelId && model !== alternateOwnModelId : model !== modelId) {
        misdirected.push('Model sent to the wrong Provider');
        response.writeHead(400).end();
        return;
      }
      repliedModels.push(model);
    }
    answered += 1;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(chat
      ? { choices: [{ message: { role: 'assistant', content: `Team answer ${answered}.` } }] } : {
      id: `resp_team_guest_${answered}`, object: 'response', status: 'completed', model: (JSON.parse(body) as { model: string }).model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Team answer ${answered}.` }] }],
      usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
    }));
  });
  upstream.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve())));
  await once(upstream, 'listening');
  const address = upstream.address();
  if (address === null || typeof address === 'string') throw new Error('Missing fixture upstream port');

  if (deliveryMode === 'brokered') {
    const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
    for (const app of ['cli', 'server']) {
      stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
    }
  }
  // A loopback-only run can keep Home and its SQLite database inside one network namespace.
  const dbProvider = process.env.HAPPIER_E2E_DB_PROVIDER === 'sqlite' ? 'sqlite' : 'postgres';
  const postgres = dbProvider === 'postgres' ? await startDatabaseWorkbenchPostgres({ preloadStatistics: false }) : null;
  if (postgres) onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider, personActionSurface: 'coreAction',
    ...(plain ? { daemonAuthentication: 'existing-terminal' as const } : {}), serverEnv: {
    ...(postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : {}),
    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    ...(plain ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
  } });
  onTestFinished(() => fixture.stop());
  const { baseUrl } = fixture.server;
  const accountOptions = plain ? { encryptionMode: 'plain' as const } : undefined;
  const custodian = await fixture.createAccount('team-custodian', accountOptions);
  const host = await fixture.createAccount('computer-owner', accountOptions);
  const guest = await fixture.createAccount('team-member', accountOptions);
  const [custodianId, hostId, guestId] = await Promise.all([custodian, host, guest].map(account => fetchAccountId(baseUrl, account.auth.token)));
  // They share no Team: being friends is what lets the owner share the computer.
  await setUsername(baseUrl, host.auth.token, 'computer_owner');
  await setUsername(baseUrl, guest.auth.token, 'team_member');
  await addFriend(baseUrl, host.auth.token, guestId);
  await addFriend(baseUrl, guest.auth.token, hostId);
  expect((await fixture.claimHomeOwner(custodian)).result.status).toBe('claimed');
  const team = TeamCreationResultV1Schema.parse(await action(custodian, 'teams.create', {
    v: 1, name: 'Team model fixture', initialOwnerAccountId: custodianId, requestKey: randomUUID() }));
  const membership = TeamMembershipAdmissionV1Schema.parse(await action(custodian, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' }));

  const executable = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: join(testDir, 'native-requests.jsonl'),
    answerFromConfiguredResponses: true, persistThreadRollouts: stopped });
  if (direct) await writeOpenCodeResponsesBoundary(testDir, { keepConversations: true });
  const native = { env: direct ? { HAPPIER_OPENCODE_BACKEND_MODE: 'server', PATH: testDir + delimiter + (process.env.PATH ?? '') }
    : { HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable, HAPPIER_CODEX_BACKEND_MODE: 'appServer' } };
  const source = await fixture.enrollDaemon(custodian, native);
  const connectedKey = 'sk-or-v1-' + randomUUID();
  const vendor = connectedModel ? await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: ['openrouter.ai'], pinnedHttpsHost: 'openrouter.ai',
    responseForRequest(request) {
      if (request.connectTarget !== 'openrouter.ai:443'
        || request.authorizationFingerprint !== 'sha256:' + createHash('sha256').update(connectedKey).digest('hex')) {
        misdirected.push('Model request used a different connected account');
        return { statusCode: 401, body: {} };
      }
      if (request.method === 'GET' && request.path === '/api/v1/key') {
        return { statusCode: 200, body: { data: { usage: 0, limit: 100 } } };
      }
      if (request.method === 'GET' && request.path.startsWith('/api/v1/models')) {
        return { statusCode: 200, body: { data: [{ id: ownModelId, name: ownModelId, context_length: 128000 }] } };
      }
      if (request.method !== 'POST' || !request.path.startsWith('/api/v1/')) {
        return { statusCode: 404, body: {} };
      }
      const { model, stream } = JSON.parse(request.body);
      if (model !== ownModelId) {
        misdirected.push('Wrong model on the connected account');
        return { statusCode: 400, body: {} };
      }
      repliedModels.push(model);
      answered += 1;
      const content = `Team answer ${answered}.`;
      if (!stream) return { statusCode: 200, body: {
        id: 'guest-model-test', created: 1, model, object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      } };
      const rawBody = [[{ role: 'assistant', content }, null], [{}, 'stop']].map(([delta, finish]) =>
        `data: ${JSON.stringify({ id: 'guest-model-test', created: 1, model,
          object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`).join('')
        + 'data: [DONE]\n\n';
      return { statusCode: 200, body: null, headers: { 'content-type': 'text/event-stream' }, rawBody };
    },
  }) : null;
  if (vendor) onTestFinished(() => vendor.stop());
  const preload = vendor ? await writeConnectedAccountTlsProxyPreload(testDir, vendor, ['openrouter.ai'], 'happier-cliproxyapi-managed') : null;
  const hostDaemonOptions = preload && vendor ? { env: { ...native.env,
    NODE_OPTIONS: `${fixture.sourceOptions} --import ${preload}`,
    HTTPS_PROXY: vendor.url, https_proxy: vendor.url, HTTP_PROXY: vendor.url, http_proxy: vendor.url,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    SSL_CERT_FILE: vendor.caCertPath, NODE_EXTRA_CA_CERTS: vendor.caCertPath, NODE_USE_ENV_PROXY: '1',
  } } : native;
  const machine = await fixture.enrollDaemon(host, hostDaemonOptions);
  const ownCatalogMachine = connectedModel ? await fixture.enrollDaemon(guest, hostDaemonOptions) : undefined;
  if (connectedModel) {
    const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
      join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/openrouter.json'),
    ));
    onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
      packageName: '@happier-dev/plugins-openrouter', packageVersion: manifest.version, manifest, artifactGraphs: [],
    })]));
  }
  const hostInPerson = { execute: host.executeAsPerson };
  expect(await action(hostInPerson, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: guestId } })).toMatchObject({ kind: 'saved' });
  if (!plain) expect(await action(hostInPerson, 'machines.access.prepareKeys', machine.target)).toMatchObject({ kind: 'prepared' });

  const { secretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await action(custodian, 'secrets.create', {
    name: 'Synthetic Team Provider credential', kind: 'apiKey', value: providerKey }));
  const sourceActions = await custodian.actionsFromEnrolledCli(source);
  const configureProvider = async (actionId: ActionId, input: unknown) => {
    const result = await sourceActions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`Custodian ${actionId} refused: ${result.errorCode}`);
    expect(result.result, `${actionId} must settle before sharing`).toMatchObject({ status: 'success' });
  };
  const connectionId = ProviderConnectionIdSchema.parse('pc_team_guest_journey');
  const onSource = { connectionId, machineId: source.target.machineId };
  const describe = async () => {
    const described = DaemonProviderConnectionsDescribeResponseV1Schema.parse(await action(sourceActions, 'providers.connections.describe', onSource));
    if (described.status !== 'success') throw new Error(`Custodian Provider source refused: ${described.error.code}`);
    const connection = described.connections.find(candidate => candidate.connectionId === connectionId);
    if (!connection) throw new Error('Missing custodian Provider connection');
    return connection;
  };
  const upstreamUrl = `http://127.0.0.1:${address.port}/v1`;
  if (direct) {
    await configureProvider('providers.connections.create_contribution', { action: 'createContribution', ...onSource, enable: false,
      contributionKey: 'happier.provider.openai/openai', displayName: 'Team OpenAI fixture', savedSecretId: secretId });
    for (const endpointTemplateId of ['openai-chat', 'openai-responses']) {
      await configureProvider('providers.connections.endpoint.set', { action: 'setEndpointOverride', connectionId,
        expectedRevision: (await describe()).revision, scope: 'account', endpointTemplateId, baseUrl: upstreamUrl });
    }
    await configureProvider('providers.models.manual.add', { action: 'manualAdd', connectionId,
      expectedConnectionRevision: (await describe()).revision, models: [{ id: modelId }] });
  } else {
    await configureProvider('providers.connections.create_custom', { action: 'createCustom', ...onSource, savedSecretId: secretId, enable: true,
      template: normalizeCustomProviderTemplateV1({ name: 'Team custom fixture', protocol: 'openai-responses',
        baseUrl: upstreamUrl, credentialStyle: 'bearer', catalog: 'manual' }), manualModels: [{ id: modelId }] });
  }
  await configureProvider('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, ...onSource });
  const offer = (await describe()).teamCredentialSourceOffer;
  if (!offer) throw new Error('Missing custodian Provider offer');
  const resource = TeamCredentialCreateActionOutputV1Schema.parse(await action(custodian, 'teams.credentials.create', {
    teamId: team.id, resourceId: randomUUID(), displayName: 'Shared Responses fixture',
    source: { v: 1, kind: 'provider_connection', connectionId, connectionSecurityFingerprint: offer.connectionSecurityFingerprint,
      credentialSlotId: offer.credentialSlotId },
    deliveryPolicy: { preferredAllowedModes: [deliveryMode] },
    brokerPlacement: deliveryMode === 'brokered' ? { kind: 'machine', machineId: source.target.machineId } : null, sessionUsePolicy: 'personal_allowed',
    requestPolicy: null, allMembersAllowedRoutes: [deliveryMode], groupGrants: [], memberGrants: [], usageLimits: [] }));
  const registry = readCurrentContributionRegistry();
  const openAi = registry.providersByContributionKey.get('happier.provider.openai/openai');
  const application = !direct ? projectProviderConnectionBrokerApplication({ registry, agentTargetKey, protocol: 'openai-responses' })
    : openAi && projectApplicationEndpoint({ agentTargetKey, implementationIdentity: openAi.identity,
      endpointTemplates: openAi.definition.endpointTemplates, protocol: 'openai-chat' });
  if (!application) throw new Error('Missing qualified Team Provider application');
  const readOffer = async (account: Pick<Account, 'execute'>) => TeamCredentialResourceEntitledPageV1Schema.parse(await action(account, 'teams.credentials.entitled.list', {
    teamId: team.id, resourceId: resource.id, executionMachineId: machine.target.machineId, application,
  })).resources[0];
  let modelSelection: SessionModelSelectionV2 | undefined;
  let sharedModel: NonNullable<Awaited<ReturnType<typeof readOffer>>['providerModels'][number]['selection']> | undefined;
  await waitForApi(async () => {
    const offered = await readOffer(guest);
    const selected = offered?.providerModels.find(row => row.selection.modelId === modelId && row.selection.deliveryMode === deliveryMode
      && row.availability === 'available');
    if (!selected) throw new Error(`Offer unavailable: ${JSON.stringify({ readiness: offered?.readiness, material: offered?.directMaterialState,
      models: offered?.providerModels.map(row => row.availability) })}`);
    sharedModel = selected.selection;
    const { kind: _kind, ...picked } = selected.selection;
    modelSelection = { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...picked } };
    return true;
  }, { context: 'The member sees the Team model for that computer', timeoutMs: 60_000 });

  if (stopped) {
    await guest.withPersonActionClient(async (execute, compose) => {
      const act = (id: ActionId, input: unknown) => action({ execute }, id, input);
      const ownConnectionId = ProviderConnectionIdSchema.parse('pc_guest_stopped_journey');
      const { machineId } = machine.target;
      const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
      const accountId = 'guest-model-source';
      const ref = { service, accountId };
      let credentialRevision: string | undefined;
      let savedSecretId: string | undefined;
      if (connectedModel) {
        const { token } = guest.credentials;
        const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
          new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, baseUrl).href,
          { headers: { authorization: `Bearer ${token}` } },
        )).data);
        const material = resolveCliAccountScopedCryptoMaterial(guest.credentials);
        if (currentness.mode !== 'e2ee' || !material) throw new Error('Expected encrypted guest Account');
        const content = sealQualifiedConnectedAccountContentEnvelope({
          writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
          kind: 'credential', accountMode: currentness.mode, material, randomBytes,
          payload: projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'token',
            payload: { v: 1, values: { token: connectedKey } }, metadata: {}, now: Date.now() }),
        });
        const saved = await fetchJson<{ credentialRevision?: string }>(`${baseUrl}/v4/connect/qualified/credential`, {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ ref, authenticationModeId: 'token', expectedCredentialRevision: null, content, metadata: {} }),
        });
        expect(saved).toMatchObject({ status: 200, data: { success: true } });
        credentialRevision = saved.data.credentialRevision;
      } else {
        const { secretId, secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await act('secrets.create', {
          name: 'Guest Provider credential', kind: 'apiKey', value: ownKey,
        }));
        savedSecretId = secretId;
        expect(await act('providers.connections.create_custom', { action: 'createCustom', connectionId: ownConnectionId,
          savedSecretId: secretRef, enable: false, manualModels: [{ id: ownModelId }, { id: alternateOwnModelId }],
          template: normalizeCustomProviderTemplateV1({ name: 'Guest Responses fixture', protocol: 'openai-responses',
            baseUrl: upstreamUrl, credentialStyle: 'bearer', catalog: 'manual' }),
        })).toMatchObject({ status: 'success' });
        expect(await act('providers.connections.enabled.set', {
          action: 'setEnabled', scope: 'machine', enabled: true, connectionId: ownConnectionId, machineId,
        })).toMatchObject({ status: 'success' });
      }
      const connectedServices = { v: 2, bindingsByServiceId: connectedModel ? {
        [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: accountId },
      } : {} } as const;
      const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await act('providers.models.projection', {
        machineId: ownCatalogMachine?.target.machineId ?? machineId, agentTargetKey, ...(connectedModel ? { connectedServices } : { sourceConnectionId: ownConnectionId }), mode: 'picker',
      }));
      const ownModel = projection.status === 'success' && projection.groups.flatMap(group => group.rows).find(row =>
        row.ref.modelId === ownModelId && (connectedModel ? 'source' in row.ref && row.ref.source === 'connected_account'
          : 'providerConnectionId' in row.ref && row.ref.providerConnectionId === ownConnectionId));
      if (!ownModel || !sharedModel) throw new Error(`The guest’s own and shared models must be offered: ${JSON.stringify(projection)}`);
      const ownRef = 'source' in ownModel.ref ? ownModel.ref
        : { source: 'account_provider_connection' as const, agentTargetKey, providerConnectionId: ownConnectionId, modelId: ownModelId };
      const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
        approvalProfileId: null, terminal: { mode: 'plain' }, connectedServices,
        modelSelection: { v: 2, updatedAt: Date.now(), ref: ownRef },
      }));
      const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : null;
      if (session?.type !== 'success') throw new Error(`Own Provider start failed: ${JSON.stringify(started)}`);
      const { sessionId } = session;
      async function sendAndRead(model: string) {
        const before = repliedModels.length;
        const reply = `Team answer ${answered + 1}.`;
        await compose(sessionId, `Ask ${model} ${randomUUID()}`);
        await waitForApi(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(reply),
          { timeoutMs: 60_000, context: `Answer from ${model}` }).catch(async cause => {
          const pending = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId });
          const delivery = pending.data.pending?.map(row => parsePendingDeliveryStatusV1('deliveryStatus' in row ? row.deliveryStatus : undefined));
          throw new Error(`Send to ${model}: ${JSON.stringify({ delivery, misdirected })}`, { cause });
        });
        expect(repliedModels.slice(before)).toEqual([model]);
      }
      async function stop() {
        await act('session.stop', { sessionId });
        await waitForApi(async () => !(await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active,
          { timeoutMs: 60_000, context: 'Session is stopped before choosing another model' });
      }
      await sendAndRead(ownModelId);
      await stop();
      if (connectedModel) {
        if (!credentialRevision) throw new Error('Missing credential revision');
        const deletion = await fetchJson(`${baseUrl}/v4/connect/qualified/credential?${new URLSearchParams({
          ref: JSON.stringify(ref), expectedCredentialRevision: credentialRevision,
          cleanupGroupReferences: 'false', emergencyRevoke: 'true',
        })}`, { method: 'DELETE', headers: { authorization: `Bearer ${guest.auth.token}` } });
        expect(deletion.status).toBe(200);
      }
      expect(await act('session.model.set', { sessionId, teamCredentialModel: sharedModel })).toMatchObject({ status: 'intent_updated' });
      await sendAndRead(modelId);
      if (connectedModel) return;
      await stop();
      if (!deletesBeforeTeamReopen) {
        expect(await act('session.model.set', { sessionId,
          modelId: unchosenModel ? alternateOwnModelId : ownModelId, providerConnectionId: ownConnectionId,
        })).toMatchObject({ status: 'intent_updated' });
        if (unchosenModel) {
          const before = repliedModels.length;
          await compose(sessionId, `Ask for another model in the same Provider ${randomUUID()}`);
          let delivery: unknown;
          await waitForApi(async () => {
            const pending = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId });
            delivery = pending.data.pending?.map(row => parsePendingDeliveryStatusV1('deliveryStatus' in row ? row.deliveryStatus : undefined));
            return JSON.stringify(delivery).includes('team_credential_provider_binding_unavailable') || repliedModels.length > before;
          }, { timeoutMs: 60_000, context: 'Refusal of a model other than the protected start’s selection' });
          expect(repliedModels.slice(before)).toEqual([]);
          expect(JSON.stringify(delivery)).toContain('team_credential_provider_binding_unavailable');
          return;
        }
        await sendAndRead(ownModelId);
        if (plain || !savedSecretId) return;

        await stop();
        expect(await act('session.model.set', { sessionId, teamCredentialModel: sharedModel })).toMatchObject({ status: 'intent_updated' });
        await sendAndRead(modelId);
        await stop();
        expect(await act('session.model.set', { sessionId, modelId: ownModelId, providerConnectionId: ownConnectionId })).toMatchObject({ status: 'intent_updated' });
      }
      if (!savedSecretId) throw new Error('Missing former Provider’s Saved Secret');
      // Release the catalog reference before deleting the old key.
      const { secretRef: replacementRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await act('secrets.create', {
        name: 'Replacement guest Provider credential', kind: 'apiKey', value: `synthetic-replacement-key-${randomUUID()}`,
      }));
      expect(await act('providers.connections.secrets.bind', { action: 'bindSecret', scope: 'account',
        connectionId: ownConnectionId, credentialSlotId: 'apiKey', savedSecretId: replacementRef,
      })).toMatchObject({ status: 'success' });
      const { secrets: [saved] } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(
        await act('secrets.list', { secretId: savedSecretId }));
      if (!saved) throw new Error('The saved credential must exist before deleting it');
      expect(await act('secrets.delete', { secretId: saved.secretId, expectedUpdatedAt: saved.updatedAt })).toEqual({ deleted: true });
      if (deletesBeforeTeamReopen) {
        await sendAndRead(modelId);
        await stop();
        expect(await act('session.model.set', { sessionId, modelId: ownModelId, providerConnectionId: ownConnectionId }))
          .toMatchObject({ status: 'intent_updated' });
      }
      const before = repliedModels.length;
      await compose(sessionId, `Ask after deleting the saved key ${randomUUID()}`);
      await waitForApi(async () => {
        expect(await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).toMatchObject({
          active: false, pendingActivationFailureDetails: { reason: 'spawn-rejected', runtimeReason: 'saved_secret_unavailable' },
        });
        return true;
      }, { timeoutMs: 60_000, context: 'The current Session grant refuses the deleted saved key' });
      expect(repliedModels.slice(before)).toEqual([]);
    });
    return;
  }

  // A key the member's own device opens needs the lender's computer no more.
  if (direct) await source.daemon.stop();
  const modelListsBeforeStart = modelLists;

  // The Team's key is in no file of that computer, whichever way the model is reached; neither is an Account key of the member.
  const secrets = [providerKey, ...[guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]
    .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)))];
  const keepsNoKey = async () => expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);

  // One App at a time: the other two act between the guest's own steps.
  const asGuest = (steps: (guest: ReturnType<typeof guestSteps>) => Promise<void>) => guest.withPersonActionClient(execute => steps(guestSteps(execute)));
  const guestSteps = (execute: Account['executeAsPerson']) => {
    const act = (actionId: ActionId, input: unknown) => action({ execute }, actionId, input);
    const start = async () => {
      const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
        approvalProfileId: null, terminal: { mode: 'plain' }, modelSelection }));
      const session = started.ok ? SessionSpawnNewActionResultV1Schema.safeParse(started.result).data : undefined;
      if (session?.type !== 'success') {
        throw Object.assign(new Error(`Session start: ${JSON.stringify(started)}`), {
          code: started.ok ? undefined : started.failureCause?.errorCode,
        });
      }
      return session.sessionId;
    };
    const transcript = async (sessionId: string) => JSON.stringify(await act('session.transcript.get', { sessionId }));
    const say = async (sessionId: string) => {
      const next = `Team answer ${answered + 1}.`;
      await act('session.message.send', { sessionId, message: `Ask the Team model ${randomUUID()}`, reply: 'none' });
      let seen = '';
      await waitForApi(async () => (seen = await transcript(sessionId)).includes(next), { timeoutMs: 60_000, context: next })
        .catch(cause => { throw new Error(`${next} never came (refused: ${misdirected.join('; ')}): ${seen}`, { cause }); });
    };
    return { act, execute, start, transcript, say };
  };

  let sessionId = '';
  const signIn = [guest.credentials.token];
  await asGuest(async ({ act, execute, start, say }) => {
    sessionId = await start().catch(async cause => {
      const beforeRead = modelLists - modelListsBeforeStart;
      const offer = direct ? await readOffer({ execute }).then(offered => ({
        material: offered?.directMaterialState ?? null, readiness: offered?.readiness ?? null,
        deliveryUnavailableReason: offered?.deliveryUnavailableReason ?? null,
        models: offered?.providerModels.map(row => ({ id: row.selection.modelId, availability: row.availability })) ?? [],
      }), () => null) : null;
      const launchError = new Error(`Session start after model selection (authenticated model lists: ${beforeRead}, refused requests: ${misdirected.join(', ')}, current direct offer: ${JSON.stringify(offer)})`, { cause });
      if (direct && cause instanceof Error && 'code' in cause && cause.code === 'provider_model_not_found') {
        // Keep the offline launch failure and exercise removal with the custodian available.
        expect.soft(cause.code, launchError.message).toBeUndefined();
        return null;
      }
      throw launchError;
    }) ?? '';
    // The lent key and the picked model are enough: nobody has to be online to list models.
    if (direct && sessionId) expect(modelLists).toBe(modelListsBeforeStart);
    if (!sessionId) {
      await source.restart();
      sessionId = await start();
    }
    await say(sessionId);
    await keepsNoKey();
    // The Agent is stopped and the next message opens the Session again.
    await act('session.stop', { sessionId });
    await say(sessionId);
    // The computer's Happier restarts while the Session is open.
    await machine.restart();
    await say(sessionId);
    // The Agent kept running, so a new conversation in it answers too while they have access.
    await act('session.message.send', { sessionId, message: '/clear', reply: 'none' });
    await say(sessionId);
    await keepsNoKey();
    expect((await filesContaining(machine.homeDir, signIn)).filter(path => path.endsWith('.log'))).toEqual([]);

    await act('session.stop', { sessionId });
  });
  // Let the Action present its exact review before the member confirms the deletion.
  await guest.withPersonActionClient(async execute => {
    const deleted = await execute('session.delete', { sessionId });
    if (!deleted.ok) throw new Error(`Session deletion refused: ${JSON.stringify(deleted)}`);
    // The computer no longer keeps the member's sign-in for that Session.
    await waitFor(async () => (await filesContaining(machine.homeDir, signIn)).length === 0,
      { timeoutMs: 60_000, context: 'the kept sign-in is gone with its Session' });
  }, { confirmation: 'presented' });

  // Out of the Team, the next request is refused.
  let last = '';
  await asGuest(async ({ start, say }) => {
    last = await start();
    await say(last);
  });
  const before = answered;
  await action({ execute: custodian.executeAsPerson }, 'teams.members.remove', { v: 1, teamId: team.id, membershipId: membership.id });
  await asGuest(async ({ execute, start, transcript }) => {
    const localId = randomUUID();
    // Send through Home, then observe the delivery of this exact input while the Agent is still running.
    const result = await execute('session.message.send', { sessionId: last, localId,
      message: `Ask after leaving the Team ${localId}`, reply: 'none' });
    if (result.ok) {
      const receipt = SessionMessageSendResultV1Schema.parse(result.result);
      if (receipt.status === 'accepted' || receipt.status === 'alreadyAccepted') {
        expect(receipt.localId).toBe(localId);
        let delivery: ReturnType<typeof parsePendingDeliveryStatusV1> = null;
        await waitFor(async () => {
          if (answered !== before) return true;
          const pending = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId: last });
          if (pending.status !== 200) throw new Error(`Pending read returned HTTP ${pending.status}`);
          const row = pending.data.pending?.find(candidate => candidate.localId === localId);
          delivery = parsePendingDeliveryStatusV1(row && 'deliveryStatus' in row ? row.deliveryStatus : undefined);
          return delivery?.status === 'blocked';
        }, { timeoutMs: 60_000, intervalMs: 1_000, context: 'the next input after removal' })
          .catch(cause => { throw new Error(`Delivery for ${localId}: ${JSON.stringify(delivery)}`, { cause }); });
        expect(answered, 'Provider calls for the next input after removal').toBe(before);
        expect.soft(delivery).toMatchObject({ status: 'blocked', reason: 'team_access_removed' });
      } else {
        expect.soft(receipt).toMatchObject({ status: 'failed', localId, runtimeIssueV1: {
          failureCause: { providerErrorCode: 'access_removed' },
        } });
      }
    } else {
      expect.soft(result).toMatchObject({ errorCode: 'team_access_removed', details: { admission: { localId } } });
    }
    await expect(start()).rejects.toThrow('Session start');
    expect(await transcript(last)).not.toContain(`Team answer ${before + 1}.`);
    expect(answered).toBe(before);
  });
}, 900_000);
