import { randomBytes } from 'node:crypto';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';
import {
  EmailTransportsContributionProtocolV1, EmailTransportSubmitRawInputV1Schema, type EmailTransportSubmitRawInputV1,
} from '@happier-dev/email-transports-protocol/v1';
import type { ConversationDeliveryResultV1 } from '@happier-dev/channels-protocol/v1';
import { preparePluginAccountCollectionContractV1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { createHttpCollectionBoundary } from '@/plugins/runtime/context/accountPluginDataStorage.testkit';
import { loadBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { createMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { CHANNEL_STATE_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { CHANNELS_PLUGIN } from '../../../../../packages/plugins/channels/src/manifest';
import { createCurrentConversationConnectionFixture } from '../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { emailPlugin } from '../../../../../packages/plugins/channel-email/src/plugin';
import { notificationSettingsFixture } from './activityNotification.testkit';

type CollectionBoundary = ReturnType<typeof createHttpCollectionBoundary>;

/** The real Channels and Email plugins with one connected mailbox. Only the Home's Collection HTTP and the SMTP/IMAP transport are replaced. */
export function createConnectedEmailChannelFixture({ credentials, serverHttpBaseUrl, serverIdentityId, machineId, selectCollection, refuseSubmission }: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  serverIdentityId: string;
  machineId: string;
  /** Another Account's Collections, chosen by the Authorization header of the request. */
  selectCollection?: (authorization: unknown) => CollectionBoundary | undefined;
  refuseSubmission?: (submission: EmailTransportSubmitRawInputV1) => boolean;
}>) {
  const settings = notificationSettingsFixture({ notificationsSettingsV1: { pushEnabled: false } });
  const scopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials));
  const collection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
  const mailbox = 'report@example.com';
  const endpoint = { kind: 'direct', audience: 'direct', id: mailbox } as const;
  const transportId = 'test.email-digest-smtp';
  const ops = EmailTransportsContributionProtocolV1.operations;
  const sent: EmailTransportSubmitRawInputV1[] = [];
  const transport = definePlugin({ id: transportId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: {
    submit: { surfaces: ops.submitRaw.declaration.surfaces, dangerLevel: ops.submitRaw.declaration.dangerLevel,
      inputSchema: ops.submitRaw.declaration.input.schema.jsonSchema,
      resultSchema: ops.submitRaw.declaration.resultSchema.jsonSchema, title: 'Submit fixture SMTP mail', run(input): ConversationDeliveryResultV1 {
        const submission = EmailTransportSubmitRawInputV1Schema.parse(input);
        if (refuseSubmission?.(submission)) return { kind: 'notDelivered', retry: 'safe' };
        sent.push(submission);
        return { kind: 'delivered', providerMessageIds: [submission.messageId] };
      } },
    poll: { surfaces: ops.listSince.declaration.surfaces, dangerLevel: ops.listSince.declaration.dangerLevel,
      inputSchema: ops.listSince.declaration.input.schema.jsonSchema,
      resultSchema: ops.listSince.declaration.resultSchema.jsonSchema, title: 'Poll fixture IMAP inbox',
      run: () => ({ kind: 'batch', refs: [], checkpointAfterBatch: {} }) },
    fetch: { surfaces: ops.fetchRaw.declaration.surfaces, dangerLevel: ops.fetchRaw.declaration.dangerLevel,
      inputSchema: ops.fetchRaw.declaration.input.schema.jsonSchema,
      resultSchema: ops.fetchRaw.declaration.resultSchema.jsonSchema, title: 'Fetch fixture IMAP mail',
      run: () => { throw new Error('Empty fixture inbox'); } },
    test: { surfaces: ops.connectionTest.declaration.surfaces, dangerLevel: ops.connectionTest.declaration.dangerLevel,
      inputSchema: ops.connectionTest.declaration.input.schema.jsonSchema,
      resultSchema: ops.connectionTest.declaration.resultSchema.jsonSchema, title: 'Test fixture mailbox',
      run: () => ({ kind: 'ready', mailbox }) },
  }, contributesTo: { [emailPlugin.manifest.id]: { transports: { synthetic: EmailTransportsContributionProtocolV1.contribute({ operations: {
    submitRaw: ops.submitRaw.bind('submit'), listSince: ops.listSince.bind('poll'), fetchRaw: ops.fetchRaw.bind('fetch'),
    connectionTest: ops.connectionTest.bind('test'),
  } }) } } } });
  const connection = createCurrentConversationConnectionFixture({ connectionId: 'email-connection', authority: {
    providerPluginId: emailPlugin.manifest.id, providerContributionSelection: { contributionId: 'email-provider' },
    providerSetupInput: {}, credentialRef: null, providerConnectionKey: `email:${mailbox}`,
    providerConfig: { mailbox, transport: { pluginId: transportId, contributionId: 'synthetic' }, transportConfig: {},
      trustStrategy: { kind: 'authenticationResults', authservId: 'mx.example.com' } },
    routingIdentityKey: 'd'.repeat(43), integrationPrincipal: { id: mailbox }, authorityEpoch: 1,
    transportOrigin: { serverIdentityId, machineId },
  } });
  const contribution = projectPluginAccountCollectionDeclaration(CHANNEL_STATE_COLLECTION.id, CHANNEL_STATE_COLLECTION);
  const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: CHANNELS_PLUGIN.manifest.id, contribution });
  const row = encodePluginCollectionLogicalValueV1({ contract, value: connection, encryptionMode: 'plain', material: null,
    isValidLogicalValue: compilePluginJsonSchema(contract.schema), writePolicy: null, randomBytes });
  if (row.status !== 'encoded') throw new Error(`Unable to seed the connected mailbox: ${row.reason}`);
  const bundledManifests = new Map<string, unknown>([
    [CHANNELS_PLUGIN.manifest.id, CHANNELS_PLUGIN.manifest],
    [emailPlugin.manifest.id, emailPlugin.manifest],
  ]);
  const pluginIds = [...bundledManifests.keys(), transportId];
  return {
    settings, scopeKey, mailbox, sent,
    channelId: `${emailPlugin.manifest.id}/alerts`,
    destination: { connectionId: connection.id, endpoint, newThread: { recipients: [mailbox], subject: 'Board digest' } },
    seedConnection: (boundary: CollectionBoundary = collection) => boundary.http.post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, JSON.stringify({
      pluginId: contract.pluginId, collectionId: contract.collectionId, operations: [{ kind: 'put', rowId: row.rowId,
        expectedRevision: 'absent', expectedAbsenceEpoch: 0, content: row.content, projection: row.projection }],
      writerContext: { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest },
    })),
    start: () => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: transport.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: transport.activate }) }],
      async resolveContributes(happyHomeDir) {
        // The fixture runs the source plugins, so admit the declarations from those same modules.
        const locators = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.flatMap(({ manifestRelativePath: _asset, ...locator }) => {
          const manifest = bundledManifests.get(locator.pluginId);
          return manifest ? [{ ...locator, manifest }] : [];
        });
        const { loadedPlugins, admittedGraph } = loadBundledPluginLocatorResult(locators);
        const bundled = projectLoadedPluginContributes({
          loadResult: { loadedPlugins, diagnosticsByPluginId: {} }, provenance: 'first_party', admittedGraph,
        });
        const installed = await resolvePluginContributes({ happyHomeDir, pluginIds: [transportId], referenceGraph: admittedGraph });
        return createMergedContributionRegistry(installed, bundled);
      },
      runtimeOptions: { pluginIds,
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }),
        accountStorageDependencies: { http: { get: collection.http.get, post(url, body, { headers }) {
          const authorization = headers && typeof headers === 'object' && 'Authorization' in headers ? headers.Authorization : undefined;
          return (selectCollection?.(authorization) ?? collection).http.post(url, body);
        } }, readCredentials: async () => credentials,
          resolveBaseUrl: () => serverHttpBaseUrl, isCurrentAccount: () => true, resolveAccountScopeKey: () => scopeKey,
          resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) },
      },
    })),
  };
}
