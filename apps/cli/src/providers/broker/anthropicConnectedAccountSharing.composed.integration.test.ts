import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { deriveMlDsa65PublicKey } from '@happier-dev/protocol/crypto/mlDsa65';
import { Agent, fetch as fetchWithDispatcher } from 'undici';
import { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, ProviderBrokerRequestAdmissionResponseV1Schema, type ProviderBrokerOpenRequestV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { DaemonExecutionRunBrokerAuthorityRequestV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import { type ActionExecutorDeps, AccountSettingsSchema, QualifiedConnectedAccountCredentialPayloadV1Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { ANTHROPIC_API_KEY_ENV, ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { projectAgentProviderBrokerApplications } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readTeamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import {
  QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupResponseV4Schema, readActiveConnectedAccountPoolMemberV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams';
import {
  computeTeamCredentialSourceMemberKeyV1, materializeTeamCredentialDirectMaterialV1,
  TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, TeamCredentialDirectMaterialMineResponseV1Schema,
  TeamCredentialDirectMaterialPreparationResponseV1Schema,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { selectActivePoolTeamModelV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceMutationResultV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createSavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { registerMachineProviderRpcHandlers } from '@/api/machine/rpcHandlers.providers';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { prepareTeamCredentialDirectMaterial } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialProducer';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { prepareCliBorrowedBackgroundRunModel } from '@/daemon/connectedServices/sessionGrants/lendConnectedAccounts';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { createAgentProviderCatalogObservationService } from '@/providers/probe/agentCatalogObservation';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import { createProviderProbeScheduler } from '@/providers/probe/scheduler';
import { openPinnedHttpStream } from '@/network/pinnedHttp';
import { createConnectedServicesBrokerSourceMemberSelect, createConnectedServicesBrokerSourceOpen } from './connectedServicesSource';
import type { ProviderConnectionRegistryReader } from './providerConnectionSource';
import { createProviderConnectionHttpTransport } from './providerConnectionHttpTransport';
import { createTeamCredentialBrokerSourceOwner } from './teamCredentialBrokerSourceOwner';
import { startDaemonProviderBrokerRuntime } from './daemonProviderBrokerRuntime';
import { admitProviderBrokerTestStream } from './providerBroker.testkit';
import { MachineCarrierError } from '@/daemon/peer/iroh/machineCarrier';
import { createProviderBrokerMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { openSessionTeamCredentialProviderBinding } from './sessionTeamCredentialProviderBinding';
import { createConnectedAccountTeamCredentialSourceSnapshot } from './teamCredentialSourceSnapshot';
import { createTeamCredentialExternalModelCatalog } from './teamCredentialModelCatalog';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { PLUGIN_MANIFEST as OPENAI_PROVIDER_MANIFEST } from '../../../../../packages/plugins/openai-models/src/manifest';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { parseCodexProviderBindingEngineConfigV1 } from '../../../../../packages/plugins/codex/src/agent/providerBinding/runtimeConfig';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/claude/src/manifest';
import { anthropicConnectedAccountRuntime } from '../../../../../packages/plugins/claude/src/connectedAccounts/anthropicRuntime';
import { readSessionTeamCredentialApplications, readSessionTeamCredentialProviderModels } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { CLAUDE_MODEL_SOURCE_ACCOUNTS } from '../../../../../packages/plugins/claude/src/agent/runtime/connectedAccountKeys';
import { CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/claude/src/agent/providerBinding/adapter';
import { recordedShareAdmission, shareEntry } from './teamCredentialShareAdmission.testkit';

const server = '../../../../server/sources/';
const { createLightSqliteHarness }: typeof import('../../../../server/sources/testkit/lightSqliteHarness') = await import(server + 'testkit/lightSqliteHarness');
const { db }: typeof import('../../../../server/sources/storage/db') = await import(server + 'storage/db');
const { createAuthenticatedTestApp }: typeof import('../../../../server/sources/app/api/testkit/sqliteFastify') = await import(server + 'app/api/testkit/sqliteFastify');
const { homeDomainActionPathForMethod }: typeof import('../../../../server/sources/app/api/routes/actions/homeDomainActionRoute') = await import(server + 'app/api/routes/actions/homeDomainActionRoute');
const { registerTeamCredentialResourceRoutes }: typeof import('../../../../server/sources/app/teams/credentials/registerTeamCredentialResourceRoutes') = await import(server + 'app/teams/credentials/registerTeamCredentialResourceRoutes');
const { registerQualifiedConnectedAccountCredentialRoutesV4 }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4') = await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4');
const { registerAccountSettingsRoutes }: typeof import('../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes') = await import(server + 'app/api/routes/account/registerAccountSettingsRoutes');
const { registerAccountEncryptionRoutes }: typeof import('../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes') = await import(server + 'app/api/routes/account/registerAccountEncryptionRoutes');
const { registerConnectedAccountConfigurationRowsRoutes }: typeof import('../../../../server/sources/app/account/connectedAccounts/registerConfigurationRowsRoutes') = await import(server + 'app/account/connectedAccounts/registerConfigurationRowsRoutes');
const { createEnrolledE2eeFixtureAccount }: typeof import('../../../../server/sources/testkit/accountEncryption') = await import(server + 'testkit/accountEncryption');
const { plainPrivateLabel, prepareCurrentE2eePrivateLabelForAccount }: typeof import('../../../../server/sources/testkit/privateLabelFixture') = await import(server + 'testkit/privateLabelFixture');
const { mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository') = await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository');

const { inTx }: typeof import('../../../../server/sources/storage/inTx') = await import(server + 'storage/inTx');
const { TEST_AUTHENTICATION }: typeof import('../../../../server/sources/app/teams/credentials/sessionBinding.testkit') = await import(server + 'app/teams/credentials/sessionBinding.testkit');
const { writeSessionTeamCredentialBindingsInTx }: typeof import('../../../../server/sources/app/teams/credentials/sessionBinding') = await import(server + 'app/teams/credentials/sessionBinding');
const { openTeamCredentialProviderBroker, admitTeamCredentialProviderBrokerRequest, authorizeTeamCredentialProviderModelCatalog }: typeof import('../../../../server/sources/app/teams/credentials/providerBrokerAdmission') = await import(server + 'app/teams/credentials/providerBrokerAdmission');
const { projectTeamCredentialSourceCatalogQuery }: typeof import('../../../../server/sources/app/teams/credentials/providerModelProjection') = await import(server + 'app/teams/credentials/providerModelProjection');
const { applySessionTurnMutation }: typeof import('../../../../server/sources/app/session/sessionWriteService') = await import(server + 'app/session/sessionWriteService');

const { createExecutionRunBrokerCurrentnessResolver }: typeof import('../../../../server/sources/app/teams/credentials/executionRunBrokerAuthorityResolver') = await import(server + 'app/teams/credentials/executionRunBrokerAuthorityResolver');

const { setMachineAccessGrantInTx }: typeof import('../../../../server/sources/app/machines/machineAccess') = await import(server + 'app/machines/machineAccess');
const { verifyProviderBrokerRouteGrantSignatureV1 }: typeof import('../../../../server/sources/app/machines/peer/mediation/signProviderBrokerRouteGrantV1') = await import(server + 'app/machines/peer/mediation/signProviderBrokerRouteGrantV1');

const contributionContractVersion = 'fixture-api-key';
const unexpected = async (): Promise<never> => { throw new Error('Unexpected credential operation'); };

it.each([
  { name: 'Anthropic', agentId: 'claude', agentPluginId: PLUGIN_MANIFEST.id,
    service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, protocol: 'anthropic', manifest: PLUGIN_MANIFEST,
    origin: 'https://api.anthropic.com', catalogPath: '/v1/models?limit=1000', modelId: 'claude-haiku-4-5',
    adapter: CLAUDE_PROVIDER_BINDING_ADAPTER_V1 },
  { name: 'OpenAI', agentId: 'codex', agentPluginId: 'happier.agent.codex',
    service: OPENAI_CONNECTED_ACCOUNT_SERVICE, protocol: 'openai-responses', manifest: OPENAI_PROVIDER_MANIFEST,
    origin: 'https://api.openai.com', catalogPath: '/v1/models', modelId: 'gpt-5.4',
    adapter: CODEX_PROVIDER_BINDING_ADAPTER_V1 },
] as const)('uses the active shared $name Pool member in a Session and detached Run on a foreign Machine and refuses another Run request after withdrawal', async ({
  name, agentId, agentPluginId, service, protocol, manifest, origin, catalogPath, modelId, adapter,
}) => {
  const agentTargetKey = `agent:${agentPluginId}/${agentId}`;
  const token = 'sk-' + 'fixture-connected-account';
  const account = { service, accountId: 'key' };
  const isAnthropic = protocol === 'anthropic';
  const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-anthropic-share-', initAuth: true, initEncrypt: true, env: {
    HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
  } });
  onTestFinished(harness.close);
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-anthropic-broker-'));
  onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
  const encryptedLender = isAnthropic ? null : await createEnrolledE2eeFixtureAccount();
  const lender = encryptedLender ?? await db.account.create({ data: { encryptionMode: 'plain' } });
  const encryptedRecipient = isAnthropic ? null : await createEnrolledE2eeFixtureAccount();
  const recipient = encryptedRecipient ?? await db.account.create({ data: { encryptionMode: 'plain' } });
  const requesterCredentials = encryptedRecipient ? {
    token: `fixture.${Buffer.from(JSON.stringify({ sub: recipient.id })).toString('base64url')}.fixture`,
    credentialProvenance: 'stored_session' as const, encryption: encryptedRecipient.cliEncryption,
  } : null;
  const workerOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
  const workerToken = 'sk-' + 'fixture-machine-owner-account';
  const credentials = {
    token: `fixture.${Buffer.from(JSON.stringify({ sub: lender.id })).toString('base64url')}.fixture`,
    encryption: encryptedLender?.cliEncryption ?? null,
  };
  const accountCrypto = resolveCliAccountScopedCryptoMaterial(credentials);
  const accountMode = encryptedLender ? 'e2ee' : 'plain';
  const writeV2At = encryptedLender ? (await db.account.findUniqueOrThrow({
    where: { id: lender.id }, select: { accountScopedWriteV2At: true },
  })).accountScopedWriteV2At : null;
  const secretResourceId = crypto.randomUUID();
  const secretRef = formatSharedSavedSecretRefV1(secretResourceId);
  const secretDataKey = tweetnacl.randomBytes(32);
  const secretName = 'OpenAI API key';
  const savedSecrets = createSavedSecretMaterializerV1({
    accountSettings: {}, settingsSecretsReadKeys: [], resourceCatalogState: 'ready',
    resources: encryptedLender ? [{
      resourceId: secretResourceId, resourceDataKey: secretDataKey, displayName: secretName, ownerAccountId: lender.id,
      relationship: 'owner', capabilities: { use: true }, kind: 'apiKey', encryptionMode: 'e2ee', revision: 1,
      materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId: secretResourceId, mode: 'e2ee', resourceDataKey: secretDataKey, randomBytes: tweetnacl.randomBytes,
        content: { v: 1, kind: 'apiKey', name: secretName, value: token },
      }),
    }] : [],
  });
  const readSavedSecret = async (ref: string) => {
    const resolved = savedSecrets.resolve(ref);
    return resolved.status === 'ready' ? resolved.value : null;
  };
  const team = await db.team.create({ data: { name: 'Team' } });
  await db.teamMembership.create({ data: { teamId: team.id, accountId: lender.id, role: 'owner' } });
  await db.teamMembership.create({ data: { teamId: team.id, accountId: workerOwner.id, role: 'member' } });
  const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
  const broker = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: lender.id,
    metadata: '{}', kind: 'persistent', active: true, operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] },
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } },
  } });
  const workerEndpointId = 'a'.repeat(64);
  const worker = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: workerOwner.id, installationId: crypto.randomUUID(),
    metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
    kind: 'persistent', active: true, operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId } },
  } });
  await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
    actorAccountId: workerOwner.id, machineId: worker.id,
    principal: { kind: 'account', accountId: recipient.id }, level: 'view',
  }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
  await expect(mutateQualifiedConnectedServiceCredential({
    accountId: workerOwner.id, ref: account, authenticationModeId: 'api-key', expectedCredentialRevision: null,
    content: { t: 'plain', v: { v: 1, values: { token: workerToken } } },
    metadata: { kind: 'token', scopes: [] }, contributionContractVersion,
  })).resolves.toMatchObject({ status: 'written' });
  expect(await mutateQualifiedConnectedServiceCredential({
    accountId: lender.id, ref: account, authenticationModeId: 'api-key', expectedCredentialRevision: null,
    content: accountCrypto ? sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential', accountMode: 'e2ee', material: accountCrypto,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writeV2At?.getTime() ?? null }),
      randomBytes: tweetnacl.randomBytes, payload: { v: 1, values: {}, secretRefs: { token: secretRef } },
    }) : { t: 'plain', v: { v: 1, values: { token } } },
    metadata: { kind: 'token', scopes: [] },
    directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, contributionContractVersion,
  })).toMatchObject({ status: 'written' });
  const readCredential = async () => {
    const read = await readQualifiedConnectedServiceCredential({ accountId: lender.id, ref: account });
    if (read.status !== 'resolved') throw new Error('Missing fixture key');
    return read.credential;
  };
  const admitted = await createAdmittedPluginRuntimeFixture({ happyHomeDir,
    ...(isAnthropic ? {} : { controller: pluginReloadController }), runtimeOptions: {
    pluginIds: [...new Set([manifest.id, agentPluginId, service.pluginId,
      ...(!isAnthropic ? ['happier.agent.pi', 'happier.agent.opencode'] : [])])],
  } });
  onTestFinished(admitted.dispose);
  const registry = admitted.registry.contributes;
  const provider = registry.providersByContributionKey.get(`${manifest.id}/${manifest.contributes.providers[0]?.id}`);
  if (!provider) throw new Error('Missing Provider');
  const [application] = projectAgentProviderBrokerApplications({
    providers: [provider], agentTargetKey, acceptedProtocols: [protocol],
  });
  if (!application) throw new Error('Missing Provider application');
  const upstreamRequests: { path: string | undefined; key: string | string[] | undefined }[] = [];
  const requestPath = isAnthropic ? '/v1/messages' : '/v1/responses';
  const upstreamKey = isAnthropic ? token : `Bearer ${token}`;
  const reply = `Hello from the shared ${name} account`;
  let catalogOnline = true;
  const upstream = createServer(async (request, response) => {
    const key = request.headers[isAnthropic ? 'x-api-key' : 'authorization'];
    upstreamRequests.push({ path: request.url, key });
    if (key !== upstreamKey) {
      response.writeHead(401).end();
      return;
    }
    if (request.method === 'POST' && request.url === requestPath) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.model !== modelId || (isAnthropic ? body.messages?.[0]?.content : body.input) !== 'Hello') {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(isAnthropic ? {
        id: 'msg_1', type: 'message', role: 'assistant', model: modelId, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: reply }], usage: { input_tokens: 2, output_tokens: 5 },
      } : {
        id: 'resp_1', object: 'response', status: 'completed', model: modelId,
        output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: reply, annotations: [] }] }],
      }));
      return;
    }
    if (request.url === catalogPath) {
      if (!catalogOnline) {
        response.writeHead(503).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(isAnthropic
          ? { data: [{ id: modelId, display_name: modelId }], has_more: false }
          : { object: 'list', data: [{ id: modelId, object: 'model', created: 0, owned_by: 'standin' }] }));
      return;
    }
    response.writeHead(404).end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  onTestFinished(async () => { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); });
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing fake upstream');
  const localOrigin = `http://127.0.0.1:${address.port}`;
  const client = createProviderProbeHttpClient({
    resolveAddresses: async () => ['93.184.216.34'],
    transport: async ({ url, method, headers, signal }) => {
      const target = new URL(url);
      expect(target.origin).toBe(origin);
      const response = await fetch(localOrigin + target.pathname + target.search, { method, headers, signal, redirect: 'error' });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) };
    },
  });
  const inventory = vi.fn<NonNullable<Parameters<typeof createRuntimeProviderModelManagementServices>[0]['listProviderConnectedAccountProfiles']>>(
    async (_signal, ref) => {
      if (ref?.pluginId !== service.pluginId || ref.localId !== service.localId) return [];
      const stored = await readCredential();
      return [QualifiedConnectedAccountProfileV4Schema.parse({
        ref: account, status: 'connected', kind: 'token', authenticationModeId: stored.authenticationModeId,
        revisionSemantics: 'revisioned', credentialRevision: stored.credentialRevision,
        configurationReady: true, configurationRevision: null, scopes: [],
      })];
    },
  );
  const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: admitted.controller, credentials, getAccountEncryptionMode: async () => accountMode,
    readCredential: async ({ ref }) => {
      const read = await readQualifiedConnectedServiceCredential({ accountId: lender.id, ref });
      return read.status === 'resolved' ? QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, ...read.credential }) : null;
    },
    readConfiguration: async () => null,
    configuration: { read: async () => null, secrets: {
      admit: async refs => {
        expect(refs).toEqual([secretRef]);
        return { read: readSavedSecret };
      },
      read: unexpected, has: async ref => savedSecrets.inspect(ref).status === 'ready',
    } },
  });
  const purposeRuntime = createDaemonConnectedAccountPurposeBindingRuntime({
    credentialOwnerAccountId: lender.id, establishedRuntimeOwner: established, reloadController: admitted.controller,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    qualifiedApi: {
      listAccounts: async (service, signal) => ({ service, accounts: await inventory(signal, service) }),
      listAccountsForServices: async (services, signal) => ({
        services, accounts: (await Promise.all(services.map(service => inventory(signal, service)))).flat(),
      }),
      listGroups: async () => ({ groups: [] }), readGroup: async () => null,
    },
    store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
  });
  const purposes = purposeRuntime.owner;
  const requestAuth = createConnectedAccountRequestAuthService({
    ...createDaemonQualifiedRequestAuthCallbacks({}), refreshAfterAuthFailure: unexpected, reportQuotaFailure: unexpected,
  });
  const observation = createAgentProviderCatalogObservationService({
    activatePurposeBindings: purposes.activatePurposeBindings, readBindingObservation: purposes.readBindingObservation,
    requestAuth, createRedactionLease: () => createProviderRedactionLease({ values: [] }),
    client, scheduler: createProviderProbeScheduler(),
  });
  const observeAccount = vi.fn(observation.observe);
  const settings = AccountSettingsSchema.parse({});
  const shareAdmission = recordedShareAdmission();
  const models = createRuntimeProviderModelManagementServices({
    machineId: broker.id, happyHomeDir, featureGate: { isEnabled: () => true }, client,
    getAccountSettingsSnapshot: () => ({
      source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    }),
    acquireRuntimeLease: () => admitted.controller.acquireRuntimeRegistry(), modelSettingsMutation: unexpected,
    resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
    observeConnectedAccountSourceModels: observeAccount,
    listProviderConnectedAccountProfiles: inventory,
    teamCredentialShareAdmission: shareAdmission,
    observeConnectedAccountTargetAvailability: purposeRuntime.observeTargetAvailability,
  });
  if (isAnthropic) {
    const personalPicker = (bindingsByServiceId: Record<string, unknown>) => models.projectModels(
      DaemonProviderModelProjectionRequestV1Schema.parse({
        machineId: broker.id, agentTargetKey, connectedServices: { v: 2, bindingsByServiceId },
      }),
    );
    const unselected = await personalPicker({});
    expect(inventory).not.toHaveBeenCalled();
    expect(unselected).toMatchObject({ status: 'success', groups: [] });
    const ownKey = await personalPicker({
      [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: account.accountId },
    });
    expect(ownKey).toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
    expect(upstreamRequests).toEqual([]);
    expect(observeAccount).not.toHaveBeenCalled();
  }
  const sessionId = crypto.randomUUID();
  const executionRunId = crypto.randomUUID();
  const occurrenceId = crypto.randomUUID();
  const serverIdentityId = 'test-home';
  const app = createAuthenticatedTestApp();
  onTestFinished(() => app.close());
  app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [{
    data: { clientType: 'machine-scoped', userId: lender.id, machineId: broker.id },
  }] }) };
  type ModelRpc = (request: unknown, context: RpcHandlerContext) => Promise<unknown>;
  const rpcHandlers = new Map<string, ModelRpc>();
  registerMachineProviderRpcHandlers({
    rpcHandlerManager: { registerHandler: (method: string, handler: ModelRpc) => rpcHandlers.set(method, handler) } as unknown as RpcHandlerManager,
    machineId: broker.id,
    featureGate: { isEnabled: () => true },
    services: {
      ...models, refreshUsage: unexpected, models: unexpected, probe: unexpected, probeDraft: unexpected,
      describeConnections: unexpected, mutateConnection: unexpected,
      previewProfileMigration: unexpected, confirmProfileMigration: unexpected, confirmProfileMigrationConflict: unexpected,
    },
  });
  let runSelection: Pick<TeamCredentialProviderModelSelectionV1, 'resourceId' | 'deliveryMode'> | undefined;
  app.forwardRpcForUser = async ({ userId, method, params }) => {
    if (method === `${worker.id}:${RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE}`) {
      const currentness = DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(params);
      expect(userId).toBe(workerOwner.id);
      if (!runSelection) throw new Error('Missing accepted Run model selection');
      expect(currentness).toMatchObject({ serverIdentityId, requestingAccountId: recipient.id,
        workerMachineId: worker.id, executionRunId });
      return { ok: true, result: { status: 'current', requestNonce: currentness.requestNonce,
        serverIdentityId, requestingAccountId: recipient.id, workerMachineId: worker.id, executionRunId,
        occurrenceId, parentSessionId: null, intent: 'agent', runtimeState: 'active_turn',
        activeTurnId: 'run-turn', teamCredentialProviderModel: runSelection } };
    }
    expect(userId).toBe(lender.id);
    if (method === `${broker.id}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`) {
      const request = DaemonProviderModelProjectionRequestV1Schema.parse(params);
      expect(request.connectedAccountSourcePurpose).toBeUndefined();
    }
    const handler = method.startsWith(`${broker.id}:`) ? rpcHandlers.get(method.slice(broker.id.length + 1)) : undefined;
    if (!handler) return { ok: false, error: 'offline' };
    return { ok: true, result: await handler(params, {
      signal: new AbortController().signal,
      authorization: { kind: 'machine.read.serverOrigin', accountId: lender.id, machineId: broker.id },
    }) };
  };
  registerTeamCredentialResourceRoutes(app);
  registerQualifiedConnectedAccountCredentialRoutesV4(app);
  if (requesterCredentials) {
    app.addHook('onRequest', async request => {
      if (request.headers.authorization === `Bearer ${requesterCredentials.token}`) {
        request.headers['x-test-user-id'] = recipient.id;
      }
    });
    registerAccountSettingsRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerConnectedAccountConfigurationRowsRoutes(app);
  }
  const homeUrl = requesterCredentials ? await app.listen({ host: '127.0.0.1', port: 0 }) : null;
  const post = (url: string, userId: string, payload: object) =>
    app.inject({ method: 'POST', url, headers: { 'x-test-user-id': userId }, payload });
  const homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']> = async ({ actionId, input }) => {
    expect(actionId).toBe('teams.credentials.entitled.list');
    if (!input || typeof input !== 'object') throw new Error('Missing catalog request');
    const url = 'teamIds' in input ? TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 : homeDomainActionPathForMethod(actionId, 'POST');
    return (await post(url, recipient.id, input)).json();
  };

  const candidates = await post('/v1/teams/credential-resources/sources/list', lender.id, { teamId: team.id });
  expect(candidates.statusCode, candidates.body).toBe(200);
  const [candidate] = TeamCredentialSourceCandidateListOutputV1Schema.parse(candidates.json()).candidates;
  if (!candidate) throw new Error('Missing share candidate');
  const { source } = candidate;
  expect(source).toMatchObject({ kind: 'connected_account', credentialIncarnation: expect.any(String) });
  expect(source).not.toHaveProperty('providerPurpose');
  if (source.kind !== 'connected_account') throw new Error('Expected the ordinary account choice');
  const resourceId = crypto.randomUUID();
  const displayName = encryptedLender ? await prepareCurrentE2eePrivateLabelForAccount(lender.id,
    { entity: 'team_credential_resource', field: 'displayName', id: resourceId }, secretName, { teamIds: [team.id] })
    : plainPrivateLabel(`${name} API key`);
  const created = await post('/v1/teams/credential-resources/create', lender.id, {
    resourceId, teamId: team.id, displayName, source,
    deliveryPolicy: { preferredAllowedModes: ['brokered'] },
    brokerPlacement: { kind: 'machine', machineId: broker.id }, sessionUsePolicy: 'personal_allowed',
    requestPolicy: null, allMembersAllowedRoutes: null, groupGrants: [],
    memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ['brokered'] }], usageLimits: [],
  });
  expect(created.statusCode, created.body).toBe(200);
  shareAdmission.replace([shareEntry({ teamId: team.id, resourceId, source })]);
  if (!isAnthropic) {
    const lenderProjection = async (forceRefresh: boolean) => {
      const projection = await app.forwardRpcForUser!({
        userId: lender.id, method: `${broker.id}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`,
        params: {
          machineId: broker.id, agentTargetKey, sourceCatalog: true, application,
          ...(forceRefresh ? { forceRefresh: true } : {}),
          ...projectTeamCredentialSourceCatalogQuery(source),
        },
      });
      if (!projection.ok) throw new Error('Missing lender model projection');
      return DaemonProviderModelProjectionResponseV1Schema.parse(projection.result);
    };
    const initialProjection = await lenderProjection(false);
    expect(initialProjection).toMatchObject({
      status: 'success', groups: [{ rows: [{ descriptor: { id: modelId }, catalog: { stale: false } }] }],
    });
    await expect(lenderProjection(false)).resolves.toEqual(initialProjection);
    expect(upstreamRequests).toEqual([{ path: catalogPath, key: upstreamKey }]);
    catalogOnline = false;
    expect(await lenderProjection(true)).toMatchObject({
      status: 'success', groups: [{ rows: [{ descriptor: { id: modelId }, catalog: { stale: true } }] }],
    });
    catalogOnline = true;
    for (const agent of ['codex', 'pi', 'opencode']) {
      const target = `agent:happier.agent.${agent}/${agent}`;
      const applications = readSessionTeamCredentialApplications({
        lease: admitted.lease, agentId: agent, agentTargetKey: target,
      });
      expect(applications.length).toBeGreaterThan(1);
      const picker = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
        teamIds: [team.id], includeAccountShares: true, applications, executionMachineId: worker.id,
      });
      expect(picker.statusCode, picker.body).toBe(200);
      const pages = TeamCredentialResourceDiscoveryPageV1Schema.parse(picker.json()).applicationPages ?? [];
      expect(pages.flatMap(page => page.resources).flatMap(resource => resource.providerModels)).toEqual(expect.arrayContaining([
        expect.objectContaining({ selection: expect.objectContaining({ resourceId, agentTargetKey: target, modelId, deliveryMode: 'brokered' }) }),
      ]));
      expect(picker.body).not.toContain(token);
    }
  }
  const teamCredential = { teamId: team.id, resourceId };
  const createdPool = await post('/v4/connect/qualified/groups', recipient.id, { service, group: { groupId: 'borrowed-model' } });
  expect(createdPool.statusCode, createdPool.body).toBe(200);
  const { group } = QualifiedConnectedAccountGroupResponseV4Schema.parse(createdPool.json());
  const addedToPool = await post('/v4/connect/qualified/group/members', recipient.id, {
    group: group.ref, expectedGeneration: group.generation, expectedIncarnation: group.incarnation, teamCredential,
  });
  expect(addedToPool.statusCode, addedToPool.body).toBe(200);
  const startSavedRun = requesterCredentials && homeUrl ? async () => {
    const prepared = await prepareCliBorrowedBackgroundRunModel({
      credentials: requesterCredentials, serverHttpBaseUrl: homeUrl, accountMode: 'e2ee',
      isCurrent: async () => true, custodianAccountId: workerOwner.id,
    }, { backendTarget: { kind: 'agent', identity: { pluginId: agentPluginId, localId: agentId } },
      sessionId: null, instructions: 'Hello' }, worker.id);
    return TeamCredentialProviderModelSelectionV1Schema.parse(prepared.input?.teamCredentialModel);
  } : undefined;
  if (requesterCredentials) {
    const { settingsVersion, accountScopedWriteV2At } = await db.account.findUniqueOrThrow({
      where: { id: recipient.id }, select: { settingsVersion: true, accountScopedWriteV2At: true },
    });
    const material = resolveCliAccountScopedCryptoMaterial(requesterCredentials);
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
    const ownAccount = { service, accountId: 'own-key' };
    await expect(mutateQualifiedConnectedServiceCredential({
      accountId: recipient.id, ref: ownAccount, authenticationModeId: 'api-key', expectedCredentialRevision: null,
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material,
        writePolicy, randomBytes: tweetnacl.randomBytes, payload: { v: 1, values: { token: 'fixture-own-key' } } }),
      metadata: { kind: 'token', scopes: [] }, contributionContractVersion,
    })).resolves.toMatchObject({ status: 'written' });
    const { group: active } = QualifiedConnectedAccountGroupResponseV4Schema.parse(addedToPool.json());
    const ownMember = await post('/v4/connect/qualified/group/members', recipient.id, {
      group: active.ref, expectedGeneration: active.generation, expectedIncarnation: active.incarnation,
      connectedAccountId: ownAccount.accountId,
    });
    expect(ownMember.statusCode, ownMember.body).toBe(200);
    const savedPool = await post(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, recipient.id, {
      expectedRevision: 'absent', sourceSettingsVersion: settingsVersion,
      content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', material, writePolicy,
        record: { key: 'purposes', value: { v: 1, bindings: [{
          purpose: { consumer: { pluginId: agentPluginId, localId: agentId }, purpose: 'openai-api-key' },
          target: { kind: 'group', service, groupId: active.ref.groupId },
        }] } },
      }),
    });
    expect(savedPool.json(), savedPool.body).toMatchObject({ status: 'updated' });
  }
  const params = new URLSearchParams({ group: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, group.ref) });
  const reopenedPool = await app.inject({ method: 'GET', url: `/v4/connect/qualified/group?${params}`,
    headers: { 'x-test-user-id': recipient.id } });
  expect(reopenedPool.statusCode, reopenedPool.body).toBe(200);
  const member = readActiveConnectedAccountPoolMemberV4(QualifiedConnectedAccountGroupResponseV4Schema.parse(reopenedPool.json()).group);
  expect(member).toMatchObject({ kind: 'shared', teamCredential });
  if (member?.kind !== 'shared') throw new Error('Missing active shared Pool member');
  const catalog = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
    teamIds: [member.teamCredential.teamId], resourceIds: [member.teamCredential.resourceId],
    applications: [application], executionMachineId: worker.id,
  });
  expect(catalog.statusCode, catalog.body).toBe(200);
  const discovered = TeamCredentialResourceDiscoveryPageV1Schema.parse(catalog.json());
  expect(discovered.applicationPages, JSON.stringify(discovered.applicationPages)).toMatchObject([{ resources: [{ id: resourceId,
    providerModels: [{ selection: { modelId, deliveryMode: 'brokered' }, application }],
  }] }]);
  expect(catalog.body).not.toContain(token);
  expect(upstreamRequests).toContainEqual({ path: catalogPath, key: upstreamKey });
  const resource = discovered.applicationPages?.[0]?.resources[0];
  const row = resource?.providerModels[0];
  if (!resource || !row || !('implementationIdentity' in row.application)) throw new Error('Missing broker model');
  const { selection } = selectActivePoolTeamModelV1({ resource, agentTargetKey, modelId, allowDirect: false });
  expect(selection).toMatchObject({ ...teamCredential, modelId, agentTargetKey, deliveryMode: 'brokered' });
  if (!selection || selection.deliveryMode !== 'brokered' || !selection.teamId) throw new Error('Missing active Pool broker model');
  const runModel = startSavedRun ? await startSavedRun() : selection;
  expect(runModel).toEqual(selection);
  runSelection = { resourceId: runModel.resourceId, deliveryMode: runModel.deliveryMode };
  const modelIntent = (model: TeamCredentialProviderModelSelectionV1) => ({
    v: 1, slot: { kind: 'provider_model' }, resourceId: model.resourceId, teamId: model.teamId,
    expectedResourceRevision: model.expectedResourceRevision, deliveryMode: model.deliveryMode,
  }) as const;
  const intent = modelIntent(selection);
  const session = await db.session.create({ data: { id: sessionId, tag: crypto.randomUUID(),
    accountId: recipient.id, metadata: '{}', active: true } });
  await db.accessKey.create({ data: { accountId: recipient.id, machineId: worker.id, sessionId: session.id, data: '{}' } });
  expect(await inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
    accountId: recipient.id, sessionId: session.id, authentication: TEST_AUTHENTICATION,
    intents: [intent],
  }))).toEqual({ ok: true });
  expect(await applySessionTurnMutation({
    actorUserId: recipient.id, authentication: TEST_AUTHENTICATION,
    mutation: { v: 1, sessionId: session.id, mutationId: 'begin', turnId: 'turn', action: 'begin', observedAt: 1 },
  })).toMatchObject({ ok: true, didApply: true });
  const signingSeed = tweetnacl.randomBytes(32);
  const signingKey = { publicKey: deriveMlDsa65PublicKey(signingSeed), secretKey: signingSeed };
  const trustRoot = { keyId: 'home', publicKey: Buffer.from(signingKey.publicKey).toString('base64url') };
  const trustRoots = [trustRoot];
  const resolveExecutionRunCurrentness = createExecutionRunBrokerCurrentnessResolver({
    app, resolveServerIdentityId: async () => serverIdentityId, createNonce: () => crypto.randomUUID(),
  });
  const verifyAuthority = (authority: Parameters<typeof authorizeTeamCredentialProviderModelCatalog>[0]['authority']) =>
    verifyProviderBrokerRouteGrantSignatureV1({
      authority, nowMs: 150, trustRoots: [{ ...trustRoot, expiresAt: null }],
    });
  const openBroker = async (request: ProviderBrokerOpenRequestV1) => {
    const opened = await openTeamCredentialProviderBroker({
      actorAccountId: recipient.id, authentication: { ...TEST_AUTHENTICATION, tokenEpoch: 0 },
      request, resolveExecutionRunCurrentness, verifyRefreshAuthority: verifyAuthority,
      readCurrentPresence: async () => ({ initiatorPresence: { state: 'partial', machineIds: new Set([worker.id]) },
        brokerPresence: { state: 'partial', machineIds: new Set([broker.id]) } }),
      nowMs: 100, grantId: crypto.randomUUID(), signingKey: { keyId: 'home', secretKey: signingKey.secretKey },
      readProviderProjection: async sourceRequest => models.projectModels({
        machineId: sourceRequest.brokerMachineId, agentTargetKey: sourceRequest.agentTargetKey,
        sourceCatalog: true, application: sourceRequest.application, ...projectTeamCredentialSourceCatalogQuery(sourceRequest.source),
      }),
    });
    if (opened.ok) {
      expect(opened.authority.payload.initiator).toMatchObject({ accountId: recipient.id, machineId: worker.id });
      expect(opened.authority.payload.target.custodianAccountId).toBe(lender.id);
      expect(JSON.stringify(opened)).not.toContain(token);
    }
    return opened;
  };

  const observed = await models.readSourceModelCatalogs({ machineId: broker.id,
    source, application: row.application });
  expect(observed.status).toBe('success');
  if (observed.status !== 'success') throw new Error(observed.error.code);
  const modelCatalog = createTeamCredentialExternalModelCatalog(observed.catalogs);
  if (!modelCatalog) throw new Error('Missing broker model policy');

  const withRegistry: ProviderConnectionRegistryReader = async read => read(registry);
  const sourceDependencies = {
    withRegistry,
    resolveBindingIntentSelection: purposes.resolveBindingIntentSelection,
  };
  const custody = { acquire: unexpected, retire: unexpected };
  const sourceOwner = createTeamCredentialBrokerSourceOwner({ machineId: broker.id, custody,
    selectConnectedServicesSourceMember: createConnectedServicesBrokerSourceMemberSelect(sourceDependencies),
    openConnectedServicesSource: createConnectedServicesBrokerSourceOpen({
      ...sourceDependencies, custody, purposeBindings: purposes, requestAuth,
      resolveAddresses: async () => ['93.184.216.34'],
      transport: createProviderConnectionHttpTransport({ openHttp: request => {
        const target = new URL(request.url);
        expect(target.origin).toBe(origin);
        return openPinnedHttpStream({ ...request, url: localOrigin + target.pathname + target.search,
          validatedAddresses: ['127.0.0.1'] });
      } }),
    }),
    openProviderConnectionSource: unexpected,
  });
  const runtime = await startDaemonProviderBrokerRuntime({ shareAdmission, machineId: broker.id,
    sourceOwner, nowMs: () => 150, createRequestId: () => crypto.randomUUID(), resolveTrustRoots: () => trustRoots,
    resolveRequestPolicy: async () => ({ resourceRevision: row.selection.expectedResourceRevision,
      sourceRevision: row.sourceRevision, source, application, modelCatalog, policy: null }),
    admitRequest: async request => ProviderBrokerRequestAdmissionResponseV1Schema.parse(
      await admitTeamCredentialProviderBrokerRequest({ authenticatedBrokerAccountId: lender.id,
        request: { v: 1, authority: request.authority, expectedResourceRevision: request.expectedResourceRevision,
          sourceMemberKey: request.sourceMemberKey, requestId: request.requestId, requestFacts: request.requestFacts },
        observedAt: new Date(), verifyAuthority, resolveExecutionRunCurrentness,
      })),
    authorizeModelCatalog: async request => {
      if (request.authorization.kind !== 'private') throw new Error('Expected private broker authority');
      return authorizeTeamCredentialProviderModelCatalog({
        authenticatedBrokerAccountId: lender.id, authority: request.authorization.authority,
        ...(request.expectedResourceRevision === undefined ? { includeRequestPolicy: true }
          : { expectedResourceRevision: request.expectedResourceRevision }),
        verifyAuthority,
      });
    },
  });
  onTestFinished(runtime.close);
  for (const consumer of [{ kind: 'session', sessionId }, { kind: 'execution_run', executionRunId }] as const) {
    const model = consumer.kind === 'execution_run' ? runModel : selection;
    const binding = await openSessionTeamCredentialProviderBinding({
      consumer, machineId: worker.id, agentId, agentTargetKey: model.agentTargetKey, modelId: model.modelId,
      lease: admitted.lease, materializationBaseDir: happyHomeDir, signal: new AbortController().signal,
      binding: modelIntent(model),
      readCatalog: (signal, application) => readSessionTeamCredentialProviderModels({
        homeDomainAction, lease: admitted.lease, agentId, agentTargetKey, resourceId, teamId: team.id, deliveryMode: 'brokered',
        executionMachineId: worker.id, signal, application, ...(consumer.kind === 'session' ? { brokerModelId: modelId } : {}),
      }),
      openBroker,
      openTunnel: createProviderBrokerMachineCarrierTunnelOpen({
        accountId: recipient.id, localMachineId: worker.id, resolveTrustRoots: () => trustRoots, nowMs: () => 150,
        runtime: {
          endpoint: { endpointId: workerEndpointId },
          async openHttpTunnel(transport) {
            if (transport.flow !== 'provider_broker' || !transport.handshakeProvider) throw new Error('Missing broker handshake');
            const handshakeProvider = transport.handshakeProvider;
            // Substitute the native carrier socket. The real initiator chooses the
            // fresh authority and real peer admission opens the authenticated stream.
            const sockets = new Set<Socket>();
            const carrier = createTcpServer(client => {
              sockets.add(client);
              client.once('close', () => sockets.delete(client));
              void handshakeProvider().then(handshake => admitProviderBrokerTestStream(runtime, handshake, trustRoots, 150)).then(target => {
                if (client.destroyed) return;
                const remote = connect({ host: '127.0.0.1', port: target.port }, () => {
                  remote.write(target.localCapability, 'ascii');
                  client.pipe(remote).pipe(client);
                });
                client.once('error', () => remote.destroy());
                client.once('close', () => remote.destroy());
                remote.once('error', () => client.destroy());
              }).catch(error => {
                if (!(error instanceof MachineCarrierError) || !error.httpRefusal) {
                  client.destroy();
                  return;
                }
                const { responseBody, responseHeaders } = error.httpRefusal;
                const headers = Object.entries(responseHeaders ?? {}).map(([name, value]) => `${name}: ${value}`);
                const httpResponse = ['HTTP/1.1 403 Forbidden', 'Content-Type: application/json', 'Connection: close',
                  `Content-Length: ${Buffer.byteLength(responseBody)}`, ...headers, '', responseBody];
                client.once('data', () => client.end(httpResponse.join('\r\n')));
              });
            });
            carrier.listen(0, '127.0.0.1');
            await once(carrier, 'listening');
            const bound = carrier.address();
            if (!bound || typeof bound === 'string') throw new Error('Missing local carrier');
            return { localPort: bound.port, localCapability: 'c'.repeat(64), remoteEndpointId: transport.remoteEndpointId,
              observedPath: 'direct',
              close: async () => {
                for (const socket of sockets) socket.destroy();
                await new Promise<void>(resolve => carrier.close(() => resolve()));
              },
            };
          },
        },
      }),
    });
    if (!binding) throw new Error('Missing broker binding');
    try {
      expect(JSON.stringify(binding)).not.toContain(token);
      expect(JSON.stringify(binding)).not.toContain(workerToken);
      const env = new Map(binding.environmentOverlay.map(entry => [entry.name, entry.value]));
      const headers = new Headers({ 'content-type': 'application/json', connection: 'close' });
      const boundModel = binding.providerBinding.model.id;
      let url: string;
      let body: object;
      if (isAnthropic) {
        const base = env.get('ANTHROPIC_BASE_URL');
        if (!base) throw new Error('Missing Claude endpoint');
        for (const line of env.get('ANTHROPIC_CUSTOM_HEADERS')?.split('\n') ?? []) {
          const separator = line.indexOf(':');
          headers.set(line.slice(0, separator), line.slice(separator + 1).trim());
        }
        const apiKey = env.get('ANTHROPIC_API_KEY');
        if (apiKey) headers.set('x-api-key', apiKey);
        const authToken = env.get('ANTHROPIC_AUTH_TOKEN');
        if (authToken) headers.set('authorization', `Bearer ${authToken}`);
        url = `${base.replace(/\/$/u, '')}${requestPath}`;
        body = { model: boundModel, max_tokens: 32, messages: [{ role: 'user', content: 'Hello' }] };
      } else {
        const config = parseCodexProviderBindingEngineConfigV1(binding.providerBinding);
        const provider = config?.config[`model_providers.${config.modelProvider}`];
        if (!provider || typeof provider !== 'object') throw new Error('Missing Codex endpoint');
        for (const [header, envKey] of Object.entries(provider.env_http_headers ?? {})) {
          headers.set(header, env.get(envKey) ?? '');
        }
        if (provider.env_key) headers.set('authorization', `Bearer ${env.get(provider.env_key) ?? ''}`);
        url = `${provider.base_url.replace(/\/$/u, '')}/responses`;
        body = { model: boundModel, input: 'Hello' };
      }
      const answer = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
      const response = await answer.text();
      expect(answer.status, response).toBe(200);
      expect(response).toContain(reply);
      expect(response).not.toContain(token);
      if (consumer.kind === 'execution_run') {
        const requestsBeforeWithdrawal = upstreamRequests.length;
        const withdrawal = await post(homeDomainActionPathForMethod('teams.credentials.audience.set', 'POST'), lender.id, {
          resourceId, expectedRevision: row.selection.expectedResourceRevision, allMembersAllowedRoutes: null,
          groupGrants: [], memberGrants: [],
        });
        expect(withdrawal.statusCode, withdrawal.body).toBe(200);
        expect(TeamCredentialResourceMutationResultV1Schema.parse(withdrawal.json())).toEqual({
          resourceId, revision: row.selection.expectedResourceRevision + 1,
        });
        if (startSavedRun) {
          const refusal = await startSavedRun().then(() => null, parseActionExecuteFailure);
          expect(refusal).toMatchObject({ ok: false, effectAttempted: false });
          expect(readTeamCredentialRefusalCodeV1(refusal?.errorCode)).toBe('access_removed');
          expect(upstreamRequests).toHaveLength(requestsBeforeWithdrawal);
        }
        // A separate local stream exercises the next admission after withdrawal.
        const newStream = new Agent();
        try {
          const refused = await fetchWithDispatcher(url, {
            method: 'POST', headers: Object.fromEntries(headers), body: JSON.stringify(body), dispatcher: newStream,
          });
          const refusal = await refused.json();
          expect(upstreamRequests).toHaveLength(requestsBeforeWithdrawal);
          expect(refused.headers.get(PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER)).toBe('access_removed');
          expect(refusal).toMatchObject({ error: { code: 'access_removed' } });
        } finally {
          await newStream.close();
        }
      }
    } finally {
      await binding.cleanup();
    }
  }
  expect(upstreamRequests.filter(request => request.path === requestPath)).toEqual([
    { path: requestPath, key: upstreamKey }, { path: requestPath, key: upstreamKey },
  ]);

  if (!isAnthropic) return;
  const directId = crypto.randomUUID();
  const directCreated = await post('/v1/teams/credential-resources/create', lender.id, {
    resourceId: directId, teamId: team.id, displayName: plainPrivateLabel('Direct Anthropic API key'), source,
    deliveryPolicy: { preferredAllowedModes: ['direct'] }, brokerPlacement: null, sessionUsePolicy: 'personal_allowed',
    requestPolicy: null, allMembersAllowedRoutes: null, groupGrants: [],
    memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ['direct'] }], usageLimits: [],
  });
  expect(directCreated.statusCode, directCreated.body).toBe(200);
  const stored = await readCredential();
  if (!stored.credentialRevision || stored.content.t !== 'plain') throw new Error('Missing direct credential');
  const snapshot = createConnectedAccountTeamCredentialSourceSnapshot({
    source, authenticationKind: 'manual', isPersistedSourceCurrent: () => true,
    material: { credential: QualifiedConnectedAccountCredentialPayloadV1Schema.parse(stored.content.v),
      credentialRevision: stored.credentialRevision, authenticationModeId: 'api-key',
      configuration: null, configurationRevision: null, contributionContractVersion,
      directExport: { contractVersion: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1 },
      readCurrentness: async () => 'current', isCurrent: async () => true },
  });
  if (!snapshot) throw new Error('Missing direct material snapshot');
  const path = `/v2/teams/${team.id}/credential-resources/${directId}/direct-material`;
  const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(snapshot.currentness.sourceMember);
  const preparing = await app.inject({ method: 'GET', url: `${path}?view=preparation&sourceMemberKey=${encodeURIComponent(sourceMemberKey)}`,
    headers: { 'x-test-user-id': lender.id } });
  expect(preparing.statusCode, preparing.body).toBe(200);
  const preparation = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(preparing.json());
  const recipientPreparation = preparation.recipients.find(candidate => candidate.recipientAccountId === recipient.id);
  if (!recipientPreparation) throw new Error('Missing direct recipient');
  const material = await prepareTeamCredentialDirectMaterial({
    sourceSnapshot: snapshot, recipientAccountId: recipient.id, homeServerIdentityId: preparation.homeServerIdentityId,
    teamId: preparation.teamId, resourceId: preparation.resourceId,
    expected: { sourceMember: preparation.sourceMember, publishedSourceVersion: preparation.publishedSourceVersion,
      expectedResourceRevision: preparation.resourceRevision, expectedStoredSourceVersion: recipientPreparation.expectedStoredSourceVersion,
      recipientMode: recipientPreparation.recipientMode, recipientContentPublicKeyFingerprint: recipientPreparation.recipientContentPublicKeyFingerprint },
  });
  if (!material.ok) throw new Error(material.reason);
  const published = await app.inject({ method: 'PUT', url: path, headers: { 'x-test-user-id': lender.id },
    payload: { items: [material.item] } });
  expect(published.statusCode, published.body).toBe(200);
  expect(published.json()).toMatchObject({ results: [{ status: 'stored', recipientAccountId: recipient.id }] });

  const directPurpose = CLAUDE_MODEL_SOURCE_ACCOUNTS.find(candidate =>
    candidate.service.localId === service.localId && candidate.service.pluginId === service.pluginId);
  if (!directPurpose) throw new Error('Missing Claude sign-in purpose');
  const slot = { kind: 'connected_service_purpose', purpose: { consumer: { pluginId: manifest.id, localId: 'claude' },
    purpose: directPurpose.purpose } } as const;
  const directSession = await db.session.create({ data: { accountId: recipient.id, tag: crypto.randomUUID(),
    metadata: '{}', encryptionMode: 'plain', active: true } });
  expect(await inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
    accountId: recipient.id, sessionId: directSession.id, authentication: TEST_AUTHENTICATION,
    intents: [{ v: 1, slot, resourceId: directId, teamId: team.id,
      expectedResourceRevision: preparation.resourceRevision, deliveryMode: 'direct' }],
  }))).toEqual({ ok: true });
  const openedDirect = await post(path, recipient.id, { resourceId: directId, slot,
    disclosedMember: account, consumer: { kind: 'session', sessionId: directSession.id } });
  expect(openedDirect.statusCode, openedDirect.body).toBe(200);
  const direct = TeamCredentialDirectMaterialMineResponseV1Schema.parse(openedDirect.json());
  if (direct.status !== 'ready') throw new Error(direct.reason);
  const payload = materializeTeamCredentialDirectMaterialV1(direct);
  if (payload?.material.kind !== 'qualified_connected_account') throw new Error('Missing admitted direct Anthropic credential');
  const credential = payload.material.credential;
  type Context = Parameters<typeof anthropicConnectedAccountRuntime.materialize>[1];
  const directEnv = await anthropicConnectedAccountRuntime.materialize({
    kind: 'environment', keys: [ANTHROPIC_API_KEY_ENV],
  }, { credentials: { get: async (key: string) => {
    const value = credential.values[key];
    return typeof value === 'string' ? value : null;
  } }, signal: new AbortController().signal } as Context);
  if (directEnv.kind !== 'environment') throw new Error('Missing Claude sign-in environment');
  const answer = await fetch(`${localOrigin}/v1/messages`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': directEnv.env[ANTHROPIC_API_KEY_ENV] ?? '' },
    body: JSON.stringify({ model: modelId, max_tokens: 32, messages: [{ role: 'user', content: 'Hello' }] }) });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toMatchObject({ content: [{ type: 'text', text: reply }] });
}, 180_000);
