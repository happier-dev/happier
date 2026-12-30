import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { join } from 'node:path';
import axios from 'axios';
import { AccountSettingsSchema, FeaturesResponseSchema, ProviderSettingsV1Schema, SessionModelSelectionV1Schema,
  formatSharedSavedSecretRefV1, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { openExternalActionResponseV2, prepareRecipientSealedExternalActionTransportV2,
  sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { attachSavedProviderDescribeV1, projectExternalActionRequesterInvocationV1, savedProviderDescribeTargetV1,
  sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readSavedSecretValueForSelectedProvider } from '@/providers/settings/selectedProviderCredentials';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { openSelectedProviderCredentialsV1, projectSelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { createProviderProbeHttpClient, type ProviderProbeTransportRequest } from '@/providers/probe/client';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DaemonProviderBindingStatusResponseV1Schema, DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelProjectionResponseV1Schema,
  DaemonProviderModelsResponseV1Schema, DaemonProviderProbeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
  ProviderConnectionsCatalogV1Schema, ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createRuntimeProviderModelManagementServices, createProviderAccountOperationScope } from '@/providers/modelManagement/runtimeServices';
import { createRuntimeProviderConnectionServices } from '@/providers/connections/runtimeServices';
import { resolveProviderSpawnAuthorization } from '@/providers/spawn/resolve';
import { resolveProviderConnectionForMachine, resolveProviderContributionRegistryView } from '@/providers/registry';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { decodeStoredCredentials, encodeRequesterCredentials, encodeRequesterCustodyCredentials } from '@/persistence';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessRequestFixture, createAccountSealCurrentnessFixture, createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { artifactKindListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey, openResourceDataKeyEnvelope, withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { buildSessionApprovalConsentsHeaderV1, SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Only the daemon's OS listener is substituted. The installed requester opener,
// credentialed Action factory, provider projector and external plugin stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([
  ['providers.models.projection', 'requester'],
  ['providers.models.refresh', 'requester'],
  ['providers.models.refresh', 'requester naming no connection'],
  ['providers.connections.describe', 'requester'],
  ['providers.connections.describe', 'Machine draft'],
  ['providers.connections.describe', 'Machine draft with withheld Settings'],
  ['providers.connections.describe', 'saved Machine connection'],
  ['providers.connections.describe', 'saved Machine connection owned by custodian'],
  ['providers.connections.describe', 'saved Machine connection absent on both Accounts'],
  ['providers.connections.describe', 'saved Machine connection with withheld Settings'],
  ['providers.connections.describe', 'saved Machine connection with an admitted Provider row'],
  ['providers.connections.describe', 'saved Machine connection with explicit UI Ask'],
  ['providers.connections.describe', 'saved Machine connection with a mismatched Provider row'],
  ['providers.connections.describe', 'saved Machine connection with Settings that changed after the request'],
  ['providers.connections.enabled.set', 'requester'],
  ['providers.connections.enabled.set', 'custodian only'],
  ['providers.models.list', 'requester'],
  ['providers.models.list', 'custodian only'],
  ['providers.probe', 'requester'],
  ['providers.probe', 'custodian only'],
  ['providers.probe', 'requester before saving'],
  ['providers.models.load', 'requester'],
  ['providers.models.load', 'switched E2EE Agent Session Load and Cancel'],
  ['providers.models.load', 'Agent Session Load Ask sealed to the requester Account'],
  ['providers.models.load', 'Agent Session Load Ask from a requester without its own seal key'],
  ['providers.models.load', 'Agent Session Load Ask from a rotated requester on a shared Machine'],
  ['providers.models.load', 'Agent Session Load Ask when the Home proof names another key'],
  ['providers.models.load', 'Agent Session Load Ask carrying an outsider Account sign-in'],
  ['providers.models.load', 'Agent Session Load Ask required by the Session profile'],
  ['providers.models.load', 'Agent Session Load Ask without the Session approval facts'],
  ['providers.models.cancel_load', 'agent Session requester'],
  ['providers.binding.status', 'requester'],
  ['providers.binding.status', 'agent Session requester'],
  ['providers.binding.status', 'withdrawn grant'],
  ['providers.binding.status', 'custodian only'],
  ['sessions.spawn.connected_services.list', 'requester'],
  ['session.runtime.refresh', 'exact Provider restart'],
] as const)('uses requester Account policy through the real daemon factory (%s, %s)', async (actionId, catalogOwner) => {
  const draft = catalogOwner === 'Machine draft' || catalogOwner === 'Machine draft with withheld Settings';
  const absentOnBothAccounts = catalogOwner === 'saved Machine connection absent on both Accounts';
  const unavailableToRequester = absentOnBothAccounts || catalogOwner === 'saved Machine connection owned by custodian';
  const mismatchedProviderRow = catalogOwner === 'saved Machine connection with a mismatched Provider row';
  const settingsChangedAfterRequest = catalogOwner === 'saved Machine connection with Settings that changed after the request';
  const explicitDescribeAsk = catalogOwner === 'saved Machine connection with explicit UI Ask';
  const scopedDescribe = catalogOwner === 'saved Machine connection with an admitted Provider row'
    || explicitDescribeAsk || mismatchedProviderRow || settingsChangedAfterRequest;
  const saved = scopedDescribe || unavailableToRequester || catalogOwner === 'saved Machine connection'
    || catalogOwner === 'saved Machine connection with withheld Settings';
  // Without the Session's own Allow, the shared outward Load asks in the requester's Account.
  const rotatedSharedRequester = catalogOwner === 'Agent Session Load Ask from a rotated requester on a shared Machine';
  const loadAsk = rotatedSharedRequester || catalogOwner === 'Agent Session Load Ask sealed to the requester Account'
    || catalogOwner === 'Agent Session Load Ask from a requester without its own seal key'
    || catalogOwner === 'Agent Session Load Ask when the Home proof names another key'
    || catalogOwner === 'Agent Session Load Ask carrying an outsider Account sign-in'
    || catalogOwner === 'Agent Session Load Ask required by the Session profile'
    || catalogOwner === 'Agent Session Load Ask without the Session approval facts';
  // The Session's inherited profile asks even though the person allowed Load for this Session.
  const profileAsk = catalogOwner === 'Agent Session Load Ask required by the Session profile';
  const switchedModelLoad = loadAsk || catalogOwner === 'switched E2EE Agent Session Load and Cancel';
  const withheld = switchedModelLoad || catalogOwner === 'Machine draft with withheld Settings'
    || catalogOwner === 'saved Machine connection with withheld Settings';
  const exactRestart = actionId === 'session.runtime.refresh';
  // Test in the form for a new Provider: nothing is saved, the form names the requester's key.
  const unsaved = catalogOwner === 'requester before saving';
  const inventory = actionId === 'sessions.spawn.connected_services.list';
  const enable = actionId === 'providers.connections.enabled.set';
  const bindingStatus = actionId === 'providers.binding.status';
  const modelLoad = actionId === 'providers.models.load' || actionId === 'providers.models.cancel_load';
  // Inventory consumes the executing daemon's active Agent declaration.
  const controller = inventory ? pluginReloadController : createPluginReloadController();
  const fixture = await createManagedRunLaunchFixture({ controller, physicalGateway: !switchedModelLoad, includeBundledDeclarations: draft,
    ...(switchedModelLoad ? { externalProvider: true, probeCatalog: true, modelLoad: { endpointTemplateId: 'responses', path: '/models/load',
      request: 'json-model-id-v1', confirmation: 'refresh-catalog-load-state', preflightPolicy: 'advisory' } } : {}),
    ...(inventory ? { connectedAccounts: [{ purpose: 'inference', service: 'accounts', materializationKinds: ['httpHeaders'] as const }] } : {}) });
  const homeId = 'srv_requester_provider';
  const endpoint = 'https://requester-provider.test';
  const features = FeaturesResponseSchema.parse({ features: { providers: { enabled: true } },
    capabilities: { serverIdentity: { serverIdentityId: homeId } } });
  // The requester, rather than the worker, supplies the Action approval policy.
  const requesterSettings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
    actions: explicitDescribeAsk ? { [actionId]: { approvalRequiredSurfaces: ['ui'] } } : {},
    approvalWaivedSurfaces: { 'providers.models.refresh': ['ui'], 'providers.connections.enabled.set': ['ui'],
      'providers.probe': ['ui'], 'providers.binding.status': ['agent'],
      'providers.models.load': ['ui', 'agent'], 'providers.models.cancel_load': ['agent'] } } });
  const authentication = saved && !explicitDescribeAsk
    ? { kind: 'terminal', tokenEpoch: 0 } as const : { kind: 'account', tokenEpoch: 0 } as const;
  const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'requester-a', tokenEpoch: authentication.tokenEpoch,
    provenance: { v: 1, kind: authentication.kind, authority: readExternalActionBindingAuthority({ authentication }) } })).toString('base64url')}.signature`;
  const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'worker-b' })).toString('base64url')}.signature`;
  const encryptedRequester = withheld || scopedDescribe ? { token: requesterToken, encryption: { type: 'legacy' as const, secret: randomBytes(32) } } : null;
  const readEncrypted = encryptedRequester && createAccountEncryptionCurrentnessRequestFixture(encryptedRequester);
  let requesterSettingsReads = 0;
  let requesterSecretMaterialReads = 0;
  let authorizationAccepted = true;
  let purposeReachable = true;
  let privateCustodianReads = 0;
  let requesterCatalogReads = 0;
  let requesterSourceReads = 0;
  let providerDispatches = 0;
  const providerTransportVisits: string[] = [];
  const requesterFixturePaths = new Set<string>();
  let bindingSession: ReturnType<typeof createCurrentSessionProjectionRecordFixture> | undefined;
  const sessionCaller = switchedModelLoad || catalogOwner === 'agent Session requester'
    ? { sessionId: 'requester-source-session', machineId: 'requester-source-machine' }
    : undefined;
  // The installation-sealed requester credential. An older requester carries no own seal key.
  // Another person's sign-in and keys, sealed under requester-a's signed root.
  const outsiderToken = `e30.${Buffer.from(JSON.stringify({ sub: 'outsider-c' })).toString('base64url')}.signature`;
  const outsider = catalogOwner === 'Agent Session Load Ask carrying an outsider Account sign-in'
    ? { token: outsiderToken, encryption: { type: 'legacy' as const, secret: randomBytes(32) } } : null;
  const sealedRequesterCredentials = encryptedRequester ? await (async () => {
    const encoded = await encodeRequesterCredentials(outsider ?? encryptedRequester);
    if (catalogOwner !== 'Agent Session Load Ask from a requester without its own seal key' ) return encoded;
    const { accountXWingPublicKey: _withheld, ...rest } = encoded;
    return rest;
  })() : null;
  // requester-a's own Session stays readable with its own key even when an outsider sign-in is sealed.
  const sourceSessionCredentials = encryptedRequester ? await encodeRequesterCustodyCredentials(encryptedRequester, true) : null;
  const createOwnedSession = (id: string, metadata: Record<string, unknown>) => {
    if (switchedModelLoad && encryptedRequester) {
      // The signed source Session predates the Account write switch. Its metadata uses
      // the predecessor key that the requester's own computer keeps.
      const credentials = decodeStoredCredentials(sourceSessionCredentials);
      if (credentials?.encryption?.type !== 'dataKey') throw new Error('Expected predecessor Session custody');
      const fields = buildSessionMetadataEnvelopeCreateFields({ credentials,
        accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: credentials.encryption.machineKey,
        encryptionVariant: 'dataKey', metadata, agentState: null,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      });
      const session = createCurrentSessionProjectionRecordFixture({ id, encryptionMode: 'e2ee',
        metadata: fields.sharedMetadata.ciphertext, metadataLayoutVersion: fields.metadataLayoutVersion,
        ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, dataEncryptionKey: null, share: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
      expect(tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: 'e2ee',
        rawSession: V2SessionByIdResponseSchema.parse({ session }).session })).toMatchObject({ machineId: metadata.machineId });
      return session;
    }
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected valid owner metadata');
    return createCurrentSessionProjectionRecordFixture({ id, encryptionMode: 'plain',
      metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })), metadataLayoutVersion: 1, share: null,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  };
  const callerSession = sessionCaller && createOwnedSession(sessionCaller.sessionId,
    createTestMetadata({ machineId: sessionCaller.machineId }));
  const callerConsent = await (async () => {
    if (loadAsk || !switchedModelLoad || !encryptedRequester || !sessionCaller) return null;
    // A Full requester receives its own Session's explicit Allow for the
    // external effect. The shared Machine never reads the broad Account waiver.
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact',
      credentials: encryptedRequester, mode: 'e2ee' });
    if (resource.mode !== 'e2ee') throw new Error('Expected encrypted Session consent');
    const encrypt = (value: unknown) => encodeBase64(encryptWithDataKey(value, resource.dataKey));
    return { id: 'requester-session-consent', ownerAccountId: 'requester-a', access: 'owner',
      encryptionMode: 'e2ee', publicAudience: 'none', kind: 'other', kindHint: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
      dataEncryptionKey: resource.dataEncryptionKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encrypt(buildSessionApprovalConsentsHeaderV1(sessionCaller.sessionId)),
      body: encrypt({ body: JSON.stringify({ v: 1, kind: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
        sessionId: sessionCaller.sessionId,
        rows: [{ actionId: 'providers.models.load', audience: 'agent', mode: 'allowed' },
          { actionId: 'providers.models.cancel_load', audience: 'agent', mode: 'allowed' }],
      }) }),
    };
  })();
  const snapshot = fixture.snapshot.providerConnectionsCatalog;
  if (snapshot?.status !== 'ready') throw new Error('Expected fixture catalog');
  // A requester without this connection still owns a valid empty catalog. Do
  // not retain grants or other rows that reference the removed fixture row.
  let requesterCatalog = unavailableToRequester || catalogOwner === 'custodian only'
    ? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1
    : { ...snapshot.catalog, machineGrants: enable || catalogOwner === 'withdrawn grant' ? [] : snapshot.catalog.machineGrants };
  const scopedDisplayName = 'Selected requester connection';
  if (scopedDescribe) {
    const [selected] = requesterCatalog.connections;
    if (!selected) throw new Error('Expected requester Provider connection');
    requesterCatalog = ProviderConnectionsCatalogV1Schema.parse({ ...requesterCatalog, connections: [
      { ...selected, displayName: scopedDisplayName, displayNameMode: 'custom' },
      { ...selected, id: 'pc_requester_decoy', role: 'named', displayName: 'Unrelated requester connection', displayNameMode: 'custom' },
    ] });
  }
  const resourceId = 'requester-model-load-key';
  const secretValue = 'requester-only-model-load-credential';
  const resourceRef = formatSharedSavedSecretRefV1(resourceId);
  const selectedEndpoint = 'http://127.0.0.2:12341/v1';
  if (switchedModelLoad) {
    const selected = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings,
      connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
        endpointOverrides: [{ endpointTemplateId: 'responses', baseUrl: selectedEndpoint }] })),
      machineGrants: [], secretBindingsByConnectionId: { 'run-gateway': { account: { apiKey: resourceRef } } },
    });
    const source = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
      providerSettings: selected, registry: fixture.contributes,
      dnsEvidenceByEndpointUrl: new Map() });
    if (source.status !== 'resolved') throw new Error('Expected the requester endpoint');
    requesterCatalog = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({ ...selected, machineGrants: [{
      v: 1, connectionId: 'run-gateway', machineId: fixture.machineId, confirmedAt: 1,
      endpointSetFingerprint: source.record.endpointSetFingerprint,
      connectionSecurityFingerprint: source.record.connectionSecurityFingerprint,
    }] })).catalog;
  }
  const postStarted = Promise.withResolvers<ProviderProbeTransportRequest>();
  const releasePost = Promise.withResolvers<void>();
  let catalogRevision = 1;
  const custodianCatalog = absentOnBothAccounts
    ? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1
    : splitProviderSettingsV1(ProviderSettingsV1Schema.parse({
      ...fixture.providerSettings, connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
        displayName: 'Private B source', displayNameMode: 'custom' })),
    })).catalog;
  const ambient = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(custodianToken),
    providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: custodianCatalog } };
  setActiveAccountSettingsSnapshot(ambient);
  const profileFor = (authorization: unknown) => authorization === `Bearer ${outsiderToken}` ? 'outsider-c' : 'requester-a';
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    requesterFixturePaths.add(path);
    if (path === '/v1/account/profile') return Response.json({ id: profileFor(new Headers(init?.headers).get('authorization')) });
    if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
    throw new Error('Unexpected requester fetch');
  }));
  let encryptedResource: unknown;
  let sealProof: Awaited<ReturnType<typeof createAccountSealCurrentnessFixture>> | undefined;
  const createdAsks: Record<string, unknown>[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    if (options?.headers?.Authorization === `Bearer ${custodianToken}`) privateCustodianReads++;
    const path = new URL(String(url)).pathname;
    requesterFixturePaths.add(path);
    if (path === '/v1/account/profile') return { status: 200, data: { id: profileFor(options?.headers?.Authorization) } };
    if (callerConsent && path === '/v1/artifacts') {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      const consentSessions = new URL(String(url)).searchParams.get('approvalSessionIds');
      const { body: _body, ...header } = callerConsent;
      return { status: 200, data: artifactKindListResponse(
        consentSessions === JSON.stringify([sessionCaller?.sessionId]) ? [header] : [],
      ) };
    }
    if (path === '/v1/account/saved-secrets/resources/materials') {
      requesterSecretMaterialReads++;
      if (unsaved) return { status: 200, data: { resources: [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, kind: 'apiKey', name: 'Model load', value: secretValue } }),
        entry: { ref: resourceRef, name: 'Model load', source: 'shared_resource', relationship: 'owner', kind: 'apiKey',
          ownerAccountId: 'requester-a', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } };
      if (!(switchedModelLoad && encryptedRequester)) return { status: 200, data: { resources: [] } };
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      expect(options?.params).toEqual({ resourceIds: [resourceId] });
      if (encryptedResource) return { status: 200, data: { resources: [encryptedResource] } };
      const recipientContentPublicKey = tweetnacl.box.keyPair.fromSecretKey(
        resolveAccountContentSecretKey((outsider ?? encryptedRequester).encryption),
      ).publicKey;
      const resourceDataKey = randomBytes(32);
      encryptedResource = { resourceId, encryptionMode: 'e2ee',
        recipientEnvelope: sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({ resourceDataKey,
          recipientContentPublicKey, randomBytes }),
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey, randomBytes,
          content: { v: 1, kind: 'apiKey', name: 'Model load', value: secretValue } }),
        entry: { ref: resourceRef, name: 'Model load', source: 'shared_resource', relationship: 'owner', kind: 'apiKey',
          ownerAccountId: 'requester-a', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      };
      return { status: 200, data: { resources: [encryptedResource] } };
    }
    if (loadAsk && encryptedRequester && path === '/v1/account/encryption/currentness'
      && new URL(String(url)).searchParams.get('recipient') === 'seal') {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      // A Home proof for requester-a that names a key its own custody does not hold.
      const proofCustody = catalogOwner === 'Agent Session Load Ask when the Home proof names another key'
        ? { token: requesterToken, encryption: { type: 'legacy' as const, secret: randomBytes(32) } } : encryptedRequester;
      sealProof ??= await createAccountSealCurrentnessFixture(proofCustody, homeId);
      return { status: 200, data: { ...sealProof, settingsVersion: 1, accountScopedWriteV2At: 1 } };
    }
    if (path === '/v1/account/encryption/currentness' && readEncrypted) {
      return { status: 200, data: { ...(await readEncrypted()).data,
        settingsVersion: settingsChangedAfterRequest ? 2 : 1, accountScopedWriteV2At: 1 } };
    }
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, settingsVersion: 1, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (path === '/v2/sessions/binding-session' && bindingSession) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: bindingSession }) };
    }
    if (callerSession && path === `/v2/sessions/${callerSession.id}`) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: callerSession }) };
    }
    if (path === '/v2/account/settings') {
      requesterSettingsReads++;
      if (withheld || scopedDescribe) throw new Error('Shared Machine must not load the encrypted requester Settings');
      return { status: 200, data: { version: 1, content: { t: 'plain', v: requesterSettings } } };
    }
    if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
      if (draft || saved) expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      requesterCatalogReads++;
      if (scopedDescribe) throw new Error('Shared Machine must not load the encrypted requester catalog');
      return { status: 200, data: { status: 'present', revision: catalogRevision,
        content: { t: 'plain', v: requesterCatalog } } };
    }
    if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
      if (inventory) expect(options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('admitted-provider-root');
      else expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      requesterSourceReads++;
      if (!purposeReachable) return { status: 503, data: { error: 'gateway down' } };
      return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
    }
    if (path === '/v4/connect/qualified/accounts') {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      requesterSourceReads++;
      const service = { pluginId: fixture.gateway!.pluginId, localId: 'accounts' };
      return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
        ref: { service, accountId: 'upstream-account' }, status: 'connected', authenticationModeId: 'manual',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true, configurationRevision: null, scopes: [],
      }] }) };
    }
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected requester read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    if (String(url).endsWith('/execution-authorization/verify')) {
      return { status: authorizationAccepted ? 200 : 401, data: { ok: authorizationAccepted } };
    }
    const path = new URL(String(url)).pathname;
    requesterFixturePaths.add(path);
    if (loadAsk && path === '/v1/artifacts') {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      const created = body as Record<string, unknown>;
      createdAsks.push(created);
      // The Home keeps the Ask; this fixture stops at the write so the Load settles without a decision.
      return { status: 409, data: { error: 'conflict' } };
    }
    if (switchedModelLoad && path === '/v1/artifacts/read') {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      return artifactReadResponse(body, id => id === callerConsent?.id ? callerConsent : null);
    }
    if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && enable) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
      expect(mutation.expectedRevision).toBe(catalogRevision);
      if (mutation.content?.t !== 'plain') throw new Error('Expected Plain requester catalog');
      requesterCatalog = mutation.content.v;
      catalogRevision += 1;
      return { status: 200, data: { status: 'updated', revision: catalogRevision, cursor: catalogRevision } };
    }
    throw new Error(`Unexpected requester write: ${path}`);
  });
  const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
    happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
    getAccountSettingsSnapshot: () => { privateCustodianReads++; return ambient; },
    acquireRuntimeLease: async () => {
      const lease = controller.tryAcquireRuntimeRegistry();
      if (!lease) throw new Error('Expected external plugin registry');
      return lease;
    }, resolveRegistry: async () => {
      const lease = controller.tryAcquireRuntimeRegistry();
      if (!lease) throw new Error('Expected external plugin registry');
      try { return resolveProviderContributionRegistryView(lease.registry.contributes,
        lease.registry.generation, lease.registry.readPluginOccurrenceId); }
      finally { await lease.release(); }
    }, ...(switchedModelLoad || unsaved ? { resolveAddresses: async () => ['93.184.216.34'],
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['93.184.216.34'], transport: async request => {
        providerTransportVisits.push(`${request.method} ${new URL(request.url).pathname}`);
        expect(request.headers.authorization).toBe(`Bearer ${secretValue}`);
        if (request.method === 'POST') {
          postStarted.resolve(request);
          await releasePost.promise;
        }
        return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(unsaved ? { data: [{ id: 'model-a' }] } : { models: [{ id: 'model-a' }],
          loadStates: [{ modelId: 'model-a', loadState: 'unloaded' }] })) };
      } }),
    } : {}), modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected model mutation'); },
  });
  const resolveConnectionsRegistry = async () => {
    const lease = controller.tryAcquireRuntimeRegistry();
    if (!lease) throw new Error('Expected external plugin registry');
    try { return resolveProviderContributionRegistryView(lease.registry.contributes,
      lease.registry.generation, lease.registry.readPluginOccurrenceId); }
    finally { await lease.release(); }
  };
  const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.happyHomeDir,
    activeServerDir: join(fixture.happyHomeDir, 'servers', homeId), serverId: homeId, serverHttpBaseUrl: endpoint,
    machineId: fixture.machineId, custodianAccountId: 'worker-b', credentials: { token: custodianToken, encryption: null },
    connectedServicesMaterializationBaseDir: join(fixture.happyHomeDir, 'connected-services'), registry: new ConnectedServiceRuntimeRegistry(),
    trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    startup: { pluginRuntimeController: controller, projectProviderModelsForAccount: (...args) => {
      providerDispatches++;
      return services.projectModelsForAccount(...args);
    },
      describeProviderForRequester: async (machineId, projection, signal) => {
        providerDispatches++;
        const installed = createRuntimeProviderConnectionServices({ machineId: fixture.machineId,
          happyHomeDir: fixture.happyHomeDir, credentials: { token: custodianToken, encryption: null },
          featureGate: { isEnabled: id => id === 'providers' }, resolveRegistry: resolveConnectionsRegistry,
          runtimeSummary: async () => { throw new Error('Scoped Describe must not inspect the installed runtime'); },
        });
        return installed.describeForRequester(machineId, projection, signal);
      },
      executeProviderForAccount: async (request, context) => {
        providerDispatches++;
        const scope = createProviderAccountOperationScope(context);
        if (request.actionId === 'providers.models.list') {
          const account = context.managedRuntimeAccount;
          if (!account) throw new Error('Expected admitted requester managed Account');
          expect(await account.connectedAccountsOwner.getBinding({
            purpose: { consumer: { pluginId: fixture.gateway!.pluginId, localId: 'gateway' }, purpose: 'upstream' },
            serviceRefs: [{ pluginId: fixture.gateway!.pluginId, localId: 'accounts' }],
            signal: context.signal,
          })).toBeNull();
          return services.models(request.input, context.signal, scope);
        }
        if (modelLoad && 'action' in request.input && (request.input.action === 'load' || request.input.action === 'cancel')) {
          return services.modelLoadForAccount(request.input, context);
        }
        if (request.actionId === 'providers.probe') {
          return services.probeForAccount(request.input, context);
        }
        if (request.actionId === 'providers.binding.status') {
          return services.resolveBindingStatusForAccount(request.input, context);
        }
        if (request.actionId !== 'providers.connections.enabled.set' && request.actionId !== 'providers.connections.describe') {
          throw new Error(`Unexpected requester Provider Action: ${request.actionId}`);
        }
        if (!context.savedSecretOperationContext) throw new Error('Expected admitted requester custody');
        const connections = createRuntimeProviderConnectionServices({ machineId: fixture.machineId,
          happyHomeDir: fixture.happyHomeDir, credentials: context.savedSecretOperationContext.credentials,
          operationContext: context.savedSecretOperationContext, featureGate: { isEnabled: id => id === 'providers' },
          // Resolve the public draft at the DNS boundary without contacting the vendor.
          ...(draft ? { resolveAddresses: async () => ['1.1.1.1'] } : {}),
          runtimeSummary: input => services.summary(input, scope),
          resolveManagedPurposeBindingIntent: context.resolveManagedPurposeBindingIntent,
          resolveRegistry: resolveConnectionsRegistry,
        });
        const machineId = request.input.machineId ?? fixture.machineId;
        if (request.actionId === 'providers.connections.enabled.set') {
          return connections.mutateConnection({ ...request.input, machineId });
        }
        return connections.describeConnections({ ...request.input, machineId }, context.signal);
      },
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: fixture.machineId, serverIdentityId: homeId }) } });
  const channel = await createRequesterCurrentnessSocketHarness();
  try {
    privateCustodianReads = 0;
    const installation = host.installation;
    const prepare = host.runtime.externalActionIngressOwner?.prepareRequesterAccountContext;
    if (!installation || !prepare) throw new Error('Expected real daemon Account ingress');
    const input = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, mode: 'management',
      sourceConnectionId: 'run-gateway' } as const;
    const bindingSelection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
      ref: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: 'run-gateway', modelId: 'example' } });
    if (bindingStatus) {
      if (fixture.record.deployment.kind !== 'managedLocal' || !fixture.gateway) throw new Error('Expected managed Gateway fixture');
      const managedProviderRuntime = await fixture.lease.registry.acquireManagedProviderRuntime?.(
        fixture.record.deployment.implementationIdentity,
      );
      const authorization = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
        selection: bindingSelection,
        machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey,
        agentId: fixture.agentId,
        accountSettings: fixture.snapshot.settings,
        providerSettings: fixture.providerSettings,
        registry: fixture.contributes,
        dnsEvidenceByEndpointUrl: new Map(),
        lease: fixture.lease,
        managedPurposeBindingSnapshot: fixture.gateway.purposeBindings,
        ...(managedProviderRuntime ? { managedProviderRuntime } : {}),
      }));
      if (!authorization.ok) throw new Error(`Expected fixture launch binding: ${JSON.stringify(authorization)}`);
      const metadata = { ...createTestMetadata({ machineId: fixture.machineId }),
        providerBindingV1: authorization.authorization.sessionBindingMetadata,
        modelSelectionIntentV2: { v: 2 as const, updatedAt: bindingSelection.updatedAt,
          ref: { ...bindingSelection.ref, source: 'account_provider_connection' as const, providerConnectionId: 'run-gateway' } } };
      bindingSession = createOwnedSession('binding-session', metadata);
    }
    const target = { kind: 'machine', machineId: fixture.machineId } as const;
    if (switchedModelLoad) {
      if (!encryptedRequester || !sessionCaller) throw new Error('Expected switched Agent Session custody');
      const ingress = host.runtime.externalActionIngressOwner!;
      const transport = prepareRecipientSealedExternalActionTransportV2({ foreignCustodian: true, accountEncryptionMode: 'e2ee' }, randomBytes);
      if (!transport) throw new Error('Expected installation-sealed invocation');
      const selected = projectSelectedProviderConnectionV1({ machineId: fixture.machineId,
        connectionId: 'run-gateway', snapshot: { status: 'ready', revision: catalogRevision, catalog: requesterCatalog } });
      if (!selected) throw new Error('Expected selected requester connection');
      // The requester's own computer opens the key where they enabled the Provider, as its sender does.
      const selectedProviderConnection = loadAsk ? { ...selected, credentials: [{ ref: resourceRef, value: secretValue }] }
        : await openSelectedProviderCredentialsV1({ selectedProviderConnection: selected }, ref => readSavedSecretValueForSelectedProvider(ref,
          { credentials: encryptedRequester, serverHttpBaseUrl: endpoint }));
      const dispatch = async (operation: 'load' | 'cancel',
        requesterCredentials = sealedRequesterCredentials!, requestSuffix = '') => {
        const actionId = operation === 'load' ? 'providers.models.load' : 'providers.models.cancel_load';
        const input = { action: operation, machineId: fixture.machineId, connectionId: 'run-gateway', modelId: 'model-a' };
        const requestId = `agent-model-${operation}${requestSuffix}`;
        const binding = { serverIdentityId: homeId, accountId: 'requester-a', authentication, actionId, requestId, target } as const;
        const envelope = sealExternalActionRequestV2({ binding, input, ...transport, randomBytes,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
        const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1,
          caller: { kind: 'session', sessionId: sessionCaller.sessionId, starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'requester-source-turn', callerPermissionMode: null, requestId });
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-provider-root', binding: {
          ...binding, machineId: fixture.machineId, installationId: installation.installationId,
          custodianAccountId: 'worker-b', admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), sessionActionOrigin,
          sessionActionSource: { machineId: sessionCaller.machineId, installationId: 'requester-source-installation' },
          ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        } });
        // The source computer reads the calling Session's own approval facts. This computer cannot open that Session.
        const allowed = !loadAsk || profileAsk;
        const sessionApproval = catalogOwner === 'Agent Session Load Ask without the Session approval facts' ? {} : {
          approvalProfileId: profileAsk ? 'session-asks-first' : null,
          ...(profileAsk ? { approvalProfileTeamOrGroupDerived: true, approvalProfile: {
            profile: { id: 'session-asks-first', name: 'Ask first', actions: { [actionId]: { approvalRequiredSurfaces: ['agent' as const] } } },
            resolution: { status: 'available' as const, requestedId: 'session-asks-first' } } } : {}),
          sessionApprovalConsents: { sessionId: sessionCaller.sessionId, rows: allowed ? [{ actionId, audience: 'agent' as const, mode: 'allowed' as const }] : [] },
        };
        const invocation = projectExternalActionRequesterInvocationV1({ actionId, target, authentication,
          account: { accountId: binding.accountId, serverId: homeId }, context: { surface: 'agent', ...sessionApproval,
            authority: 'account_automation', actionCaller: { kind: 'session', sessionId: sessionCaller.sessionId, starterDepth: 0, turnDepth: 0 } },
          requesterPolicy: { requestId, input, settings: requesterSettings.actionsSettingsV1, settingsVersion: 1 },
        });
        if (!invocation || 'ok' in invocation) throw new Error(`Could not project Agent Session ${actionId}`);
        expect(invocation.requesterPolicy).toMatchObject({ approvalRequired: profileAsk });
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
          ...await readOwnInstallationRecipient(installation), randomBytes,
          credentials: requesterCredentials,
          invocation: operation === 'load' ? { ...invocation, selectedProviderConnection } : invocation,
          transportMaterial: transport.material,
        });
        const outcome = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization: authorization,
          principal: { accountId: binding.accountId, authentication, authority: 'account_automation', sessionActionOrigin },
          currentMachineId: fixture.machineId, currentAccountId: 'worker-b', currentServerId: homeId,
          currentServerHttpBaseUrl: endpoint, currentInstallationId: installation.installationId,
          externalActionMachineRequestPrivateKey: installation.privateKey, executor: ingress.executor,
          prepareRequesterAccountContext: async request => {
            const prepared = await prepare(request);
            if (prepared) expect(prepared.invocation?.requesterPolicy).toMatchObject({ approvalRequired: profileAsk });
            return prepared;
          },
          resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption,
          verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
            installationId: installation.installationId, privateKey: installation.privateKey, serverHttpBaseUrl: endpoint }),
        });
        return outcome.kind === 'response'
          ? openExternalActionResponseV2({ envelope: outcome.response, request: envelope, binding, material: transport.material })
          : outcome;
      };
      let fixtureMaterialError: string | undefined;
      const observation = await runWithServerHttpBaseUrl(endpoint, async () => {
        const source = createInvocationSavedSecretOperationContextV1({ credentials: encryptedRequester,
          serverHttpBaseUrl: endpoint, isCurrent: async () => true,
          machineAdmission: { actorAccountId: 'requester-a', custodianAccountId: 'worker-b', role: 'use' },
          // Load needs the list that this same sent connection and key observed.
          selectedProviderConnection,
          snapshot: { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(requesterToken),
            providerConnectionsCatalog: { status: 'ready', revision: catalogRevision, catalog: requesterCatalog } },
        });
        try {
          return await services.probeForAccount({ machineId: fixture.machineId, connectionId: 'run-gateway' }, {
            getAccountSettingsSnapshot: source.readSnapshot,
            savedSecretOperationContext: source,
            signal: new AbortController().signal,
            isCurrent: () => source.isCurrent(),
            resolveManagedPurposeBindingIntent: async (): Promise<never> => { throw new Error('Expected external Provider'); },
          });
        } catch (error) {
          fixtureMaterialError = error instanceof Error ? error.message : String(error);
          return { status: 'fixture_material_error' as const };
        } finally {
          source.withdrawCatalog();
        }
      });
      const materialsBeforeLoad = requesterSecretMaterialReads;
      if (loadAsk) {
        const rotatedCredentials = rotatedSharedRequester ? await encodeRequesterCredentials({ token: requesterToken,
          // The rotated sign-in holds the content root that the Home's current proof names.
          encryption: { type: 'rotatedContent', recoveryLocator: randomBytes(32),
            contentRoot: withResourceContentRoot(encryptedRequester.encryption, root => root.slice()) },
        }) : undefined;
        if (rotatedSharedRequester) expect(rotatedCredentials).toEqual({ token: requesterToken, accountXWingPublicKey: expect.any(String) });
        const outcome = await dispatch('load', rotatedCredentials);
        // Nothing reaches the Provider before the Ask is answered.
        expect(providerTransportVisits.filter(visit => visit.startsWith('POST'))).toEqual([]);
        expect(providerDispatches).toBe(0);
        expect(privateCustodianReads).toBe(0);
        if (catalogOwner === 'Agent Session Load Ask without the Session approval facts') {
          // A missing fact is not "no profile": nothing runs and nothing is asked.
          expect(createdAsks).toEqual([]);
          expect(outcome).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
        } else if (profileAsk || rotatedSharedRequester || catalogOwner === 'Agent Session Load Ask sealed to the requester Account') {
          // The guest sealed the Ask's key to the requester's own Account, which opens it with its own custody.
          const [ask] = createdAsks;
          expect(createdAsks).toHaveLength(1);
          const askKey = await openResourceDataKeyEnvelope({ credentials: encryptedRequester,
            dataEncryptionKey: String(ask?.dataEncryptionKey), purpose: 'artifact' });
          if (!askKey) throw new Error('Expected the requester to open their Ask');
          // The request brought the Provider key. What waits for the answer names the Provider and has no key.
          for (const part of [ask?.header, ask?.body]) {
            expect(JSON.stringify(decryptWithDataKey(decodeBase64(String(part), 'base64'), askKey))).not.toContain(secretValue);
          }
          expect(JSON.stringify(decryptWithDataKey(decodeBase64(String(ask?.body), 'base64'), askKey))).toContain('run-gateway');
          expect(outcome).toMatchObject({ ok: false });
        } else if (catalogOwner === 'Agent Session Load Ask from a requester without its own seal key') {
          expect(createdAsks).toEqual([]);
          expect(outcome).toMatchObject({ ok: false, errorCode: 'approvals_not_supported',
            failureCause: { nativeErrorReason: 'requester_sign_in_required' }, effectAttempted: false });
          await dispatch('load', await encodeRequesterCredentials(encryptedRequester), '-readmitted');
          expect(createdAsks).toHaveLength(1);
          expect(await openResourceDataKeyEnvelope({ credentials: encryptedRequester,
            dataEncryptionKey: String(createdAsks[0]?.dataEncryptionKey), purpose: 'artifact' })).toBeInstanceOf(Uint8Array);
          expect(providerDispatches).toBe(0);
        } else if (outsider) {
          // Another person's sign-in never becomes requester-a's context, so nothing is asked or run.
          expect(createdAsks).toEqual([]);
          expect(outcome).toMatchObject({ kind: 'invalid_request',
            failureCause: { nativeErrorReason: 'requester_prepare_refused' } });
        } else {
          // A proof for another key is refused before anything is written.
          expect(createdAsks).toEqual([]);
          expect(outcome).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable',
            details: { reason: 'encryption_inconsistent' } });
        }
        return;
      }
      const load = dispatch('load');
      try {
        const submitted = await Promise.race([postStarted.promise, load]);
        const observationFailure = observation.status === 'error'
          ? JSON.stringify({ code: observation.error.code, cause: observation.error.failureCause })
          : fixtureMaterialError ?? observation.status;
        expect(submitted, `Requester catalog before Load: ${observationFailure}; vendor calls: ${providerTransportVisits.join(', ')}; dispatches: ${providerDispatches}; Home reads: ${[...requesterFixturePaths].join(', ')}`)
          .toMatchObject({ method: 'POST', url: new URL('/models/load', selectedEndpoint).toString() });
        expect(observation).toMatchObject({ status: 'success' });
        const post = await postStarted.promise;
        expect(post.signal.aborted).toBe(false);
        // The guest's own device sent the key. This computer asks Home for none.
        expect(requesterSecretMaterialReads).toBe(materialsBeforeLoad);
        expect(await dispatch('cancel')).toMatchObject({ ok: true, result: { status: 'cancelled' } });
        expect(post.signal.aborted).toBe(true);
        releasePost.resolve();
        expect(await load).toMatchObject({ ok: true, result: { status: 'cancelled' } });
        expect(privateCustodianReads).toBe(0);
        expect(requesterSettingsReads).toBe(0);
        expect(requesterCatalogReads).toBe(0);
        expect(requesterSecretMaterialReads).toBe(materialsBeforeLoad);
      } finally {
        releasePost.resolve();
        await load;
      }
      return;
    }
    if ((draft || saved) && actionId === 'providers.connections.describe') {
      const ingress = host.runtime.externalActionIngressOwner!;
      const preview = { connectionId: 'pc_openrouter', contributionKey: 'happier.provider.openrouter/openrouter',
        displayName: null, selectedCandidateId: null };
      const connectionId = 'run-gateway';
      const input = draft ? { machineId: fixture.machineId, authoringPreview: preview }
        : { machineId: fixture.machineId, connectionId };
      const binding = { serverIdentityId: homeId, accountId: 'requester-a', authentication, actionId,
        requestId: draft ? 'explicit-machine-draft' : 'explicit-saved-machine-connection', target } as const;
      const transport = encryptedRequester ? prepareRecipientSealedExternalActionTransportV2({
        foreignCustodian: true, accountEncryptionMode: 'e2ee',
      }, randomBytes) : undefined;
      if (encryptedRequester && !transport) throw new Error('Expected installation-sealed invocation');
      const envelope = transport
        ? sealExternalActionRequestV2({ input, binding, ...transport, randomBytes,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })
        : ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target, input });
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-provider-root', binding: {
        ...binding, machineId: fixture.machineId, installationId: installation.installationId,
        custodianAccountId: 'worker-b', admittedMachineRole: saved ? 'use' : 'manage',
        accountEncryptionMode: encryptedRequester ? 'e2ee' : 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...('machineRuntimeDemand' in envelope && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
      } });
      // Project a current decision on the requester device. The receiving installation cannot read its Settings.
      const requesterPolicy = { requestId: binding.requestId,
        input: mismatchedProviderRow ? { machineId: fixture.machineId, connectionId: 'pc_requester_decoy' } : input,
        settings: requesterSettings.actionsSettingsV1, settingsVersion: 1 };
      const surface = explicitDescribeAsk ? 'ui' : 'cli';
      const invocation = projectExternalActionRequesterInvocationV1({ actionId, target, authentication,
        account: { accountId: binding.accountId, serverId: homeId },
        context: { surface, authority: 'present_user', actionCaller: { kind: 'host' } },
        requesterPolicy,
      });
      if (!invocation || 'ok' in invocation) throw new Error('Requester could not project the Machine describe decision');
      if (explicitDescribeAsk) expect(invocation.requesterPolicy?.approvalRequired).toBe(true);
      const recipient = { authorization: root, ...installationRecipientFixture({ publicKey: decodeBase64(installation.publicKey, 'base64url'),
        secretKey: decodeBase64(installation.privateKey, 'base64url') }, installation.installationId), randomBytes };
      const operand = savedProviderDescribeTargetV1({ actionId, target, input: requesterPolicy.input });
      if (scopedDescribe && (!operand || !transport)) throw new Error('Expected scoped saved Describe');
      const authorization = scopedDescribe && operand && transport
        ? sealManagedControllerActionCodecV1({ ...recipient, material: transport.material,
          invocation: attachSavedProviderDescribeV1(invocation, requesterCatalog, operand) })
        : sealExternalActionRequesterAccountContextV1({ ...recipient, purpose: { kind: 'external_action' },
          credentials: encryptedRequester ? await encodeRequesterCredentials(encryptedRequester) : { token: requesterToken },
          ...(transport ? { invocation, transportMaterial: transport.material } : {}),
        });
      const outcome = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization: authorization,
        principal: { accountId: binding.accountId, authentication, authority: readExternalActionBindingAuthority(root.binding) }, surface,
        currentMachineId: fixture.machineId, currentAccountId: 'worker-b', currentServerId: homeId,
        currentServerHttpBaseUrl: endpoint, currentInstallationId: installation.installationId,
        externalActionMachineRequestPrivateKey: installation.privateKey, executor: ingress.executor,
        prepareRequesterAccountContext: prepare, resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          installationId: installation.installationId, privateKey: installation.privateKey, serverHttpBaseUrl: endpoint }),
      });
      expect(privateCustodianReads).toBe(0);
      expect(outcome.kind).toBe('response');
      if (outcome.kind !== 'response') throw new Error('Machine describe refused before the installed executor');
      if (transport && envelope.v === 2) {
        const result = openExternalActionResponseV2({ envelope: outcome.response, request: envelope, binding, material: transport.material });
        if (explicitDescribeAsk) {
          // This restricted host cannot create an Ask. It refuses before Provider work.
          expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported', effectAttempted: false,
            failureCause: { phase: 'approval.artifact_create', nativeErrorReason: 'request_creation_unavailable' } });
          expect(providerDispatches).toBe(0);
          expect(requesterSourceReads).toBe(0);
        } else if (mismatchedProviderRow) {
          expect(result).toMatchObject({ ok: false, errorCode: 'provider_authorization_changed', effectAttempted: false });
          expect(providerDispatches).toBe(0);
        } else if (scopedDescribe) {
          expect(result?.ok, result?.ok === false ? result.errorCode : undefined).toBe(true);
          if (!result?.ok) throw new Error('Expected admitted requester Provider row');
          const response = DaemonProviderConnectionsDescribeResponseV1Schema.parse(result.result);
          expect(response.status, response.status === 'error' ? response.error.code : undefined).toBe('success');
          if (response.status !== 'success') throw new Error('Expected successful Provider description');
          expect(response.connections.map(({ connectionId, displayName, authorized, authorizationError, grants, runtime }) => ({
            connectionId, displayName, authorized, authorizationError, machineGrant: grants.machineState, health: runtime.health,
          }))).toEqual([{ connectionId, displayName: scopedDisplayName, authorized: false,
            authorizationError: expect.objectContaining({ code: 'provider_own_machine_required' }),
            machineGrant: 'valid', health: 'not_checked' }]);
          expect(response.available).toHaveLength(0);
          expect(response.availableTruncated).toBe(true);
        } else {
          expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
            details: { requirement: 'requester_account_settings' },
            failureCause: { phase: 'requester.settings', nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } });
          expect(providerDispatches).toBe(0);
        }
        expect(requesterSettingsReads).toBe(0);
        expect(requesterCatalogReads).toBe(0);
        expect(requesterSecretMaterialReads).toBe(0);
      } else if (unavailableToRequester) {
        expect(outcome.response).toEqual(expect.objectContaining({
          execution: expect.objectContaining({ ok: true, result: {
            status: 'error',
            error: createProviderErrorV1('provider_connection_not_found', { connectionId, machineId: fixture.machineId }),
          } }),
        }));
        expect(requesterCatalogReads).toBeGreaterThan(0);
      } else {
        expect(outcome.response).toMatchObject({ execution: { ok: true, result: { status: 'success',
          connections: [{ connectionId, authorized: true }],
          ...(draft ? { authoringPreview: { status: 'resolved', connectionId: preview.connectionId,
            contributionKey: preview.contributionKey } } : {}),
        } } });
        expect(requesterCatalogReads).toBeGreaterThan(0);
      }
      return;
    }
    {
      const purpose = { consumer: { pluginId: fixture.gateway!.pluginId, localId: 'gateway' }, purpose: 'upstream' };
      const actionInput = exactRestart ? { sessionId: 'binding-session', machineId: fixture.machineId, mode: 'force_current_cli',
        connectedAccountModel: { modelRef: { source: 'connected_account', purpose, endpointTemplateId: 'http',
          agentTargetKey: fixture.agentTargetKey, modelId: 'example' }, binding: { purpose,
          target: { kind: 'account', account: { service: { pluginId: fixture.gateway!.pluginId, localId: 'accounts' },
            accountId: 'upstream-account' } } } } } : inventory ? { machineId: fixture.machineId, agentId: fixture.agentId, includeDefaults: true }
        // Without a named connection the refresh covers the requester's own list, never the Machine owner's.
        : actionId === 'providers.models.refresh' ? { machineId: input.machineId, agentTargetKey: input.agentTargetKey, mode: input.mode,
          forceRefresh: true as const, ...(catalogOwner === 'requester naming no connection' ? {} : { sourceConnectionId: input.sourceConnectionId }) }
        : enable ? { action: 'setEnabled', enabled: true, scope: 'machine', machineId: fixture.machineId, connectionId: 'run-gateway' }
        : bindingStatus ? { machineId: fixture.machineId, sessionId: 'binding-session' }
        : modelLoad ? { machineId: fixture.machineId, connectionId: 'run-gateway', modelId: 'example',
          action: actionId === 'providers.models.load' ? 'load' : 'cancel' }
        : actionId === 'providers.models.projection' ? input
        : unsaved ? { kind: 'draft', draftConnectionId: 'pc_unsaved', machineId: fixture.machineId, savedSecretId: resourceRef,
          template: normalizeCustomProviderTemplateV1({ name: 'Mine', protocol: 'openai-chat', baseUrl: 'https://gateway.example/v1',
            credentialStyle: 'bearer', catalog: 'probe' }) }
        : { machineId: fixture.machineId, connectionId: 'run-gateway' };
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: actionId, target, input: actionInput });
      const sessionActionOrigin = sessionCaller ? SessionActionRpcOriginV1Schema.parse({
        v: 1, caller: { kind: 'session', sessionId: sessionCaller.sessionId, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'requester-source-turn', callerPermissionMode: null, requestId: envelope.requestId,
      }) : undefined;
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-provider-root', binding: {
        accountId: 'requester-a', custodianAccountId: 'worker-b', authentication, accountEncryptionMode: 'plain',
        serverIdentityId: homeId, machineId: fixture.machineId, installationId: installation.installationId,
        actionId, requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(sessionActionOrigin && sessionCaller ? { sessionActionOrigin,
          sessionActionSource: { machineId: sessionCaller.machineId, installationId: 'requester-source-installation' } } : {}),
      } });
      const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
        ...await readOwnInstallationRecipient(installation), credentials: { token: requesterToken },
        randomBytes: length => new Uint8Array(randomBytes(length)) });
      authorizationAccepted = false;
      await expect(prepare({ authorization })).rejects.toMatchObject({
        code: 'action_forbidden', response: { status: 401 },
      });
      expect(privateCustodianReads).toBe(0);
      expect(requesterSourceReads).toBe(0);
      expect(providerDispatches).toBe(0);
      authorizationAccepted = true;
      if (exactRestart) {
        const ingress = host.runtime.externalActionIngressOwner!;
        const verifiedTargets: string[] = [];
        const execution = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization: authorization,
          principal: { accountId: root.binding.accountId, authentication, authority: 'present_user' },
          currentMachineId: fixture.machineId, currentAccountId: 'worker-b', currentServerId: homeId,
          currentServerHttpBaseUrl: endpoint, currentInstallationId: installation.installationId,
          externalActionMachineRequestPrivateKey: installation.privateKey, surface: 'ui',
          executor: ingress.executor, resolveTarget: ingress.resolveTarget, prepareRequesterAccountContext: prepare,
          verifyExecutionAuthorization: async ({ target }) => {
            if (target.kind !== 'session') return false;
            verifiedTargets.push(target.sessionId);
            return authorizationAccepted && target.sessionId === 'binding-session';
          } });
        expect(verifiedTargets).toEqual(['binding-session']);
        expect(execution).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: {
          ok: false, sessionId: 'binding-session', status: 'runner_not_active', reasonCode: 'no_tracked_process',
        } } } });
        expect(privateCustodianReads).toBe(0);
        return;
      }
      const admitted = await prepare({ authorization });
      expect(admitted).not.toBeNull();
      if (!admitted) throw new Error('Expected admitted requester Account');
      try {
        const operation = new AbortController();
        const execute = () => admitted.executor.execute(actionId, actionInput, {
          ...(sessionActionOrigin ? { surface: 'agent', authority: 'account_automation', actionCaller: sessionActionOrigin.caller,
            defaultSessionId: sessionActionOrigin.caller.sessionId, readSessionActionRpcOrigin: () => sessionActionOrigin } as const
            : { surface: 'ui', authority: 'present_user' } as const),
          serverId: homeId, defaultSessionMachineId: fixture.machineId, actionRequestId: envelope.requestId,
          externalActionExecutionAuthorization: admitted.authorization, externalActionTarget: target, signal: operation.signal });
        const result = await execute();
        if (modelLoad) {
          expect(result).toMatchObject({ ok: true, result: actionId === 'providers.models.load'
            ? { status: 'not_supported', reason: 'descriptor_absent' }
            : { status: 'cancelled', providerMayContinue: true } });
          expect(privateCustodianReads).toBe(0);
          if (actionId === 'providers.models.cancel_load') {
            // Cancel uses the admitted load entry without reopening the requester's catalog.
            expect(requesterCatalogReads).toBe(0);
          } else {
            expect(requesterCatalogReads).toBeGreaterThan(0);
          }
          expect(providerDispatches).toBe(1);
          return;
        }
        if (catalogOwner === 'custodian only') {
          expect(result).toMatchObject({ ok: true, result: {
            status: bindingStatus ? 'connection_missing' : 'error', error: { code: 'provider_connection_not_found' },
          } });
          expect(catalogRevision).toBe(1);
          expect(privateCustodianReads).toBe(0);
          expect(requesterCatalogReads).toBeGreaterThan(0);
          return;
        }
        if (catalogOwner === 'withdrawn grant') {
          expect(result).toMatchObject({ ok: true, result: {
            status: 'disabled', error: { code: 'provider_not_enabled_on_machine' },
          } });
          expect(privateCustodianReads).toBe(0);
          return;
        }
        const expected = inventory ? { supportedServiceIds: ['acme.managed-run/accounts'], items: [] }
          : actionId === 'providers.connections.describe' ? { connections: [{ connectionId: 'run-gateway', authorized: true }] }
          : enable ? { action: 'setEnabled', connection: { connectionId: 'run-gateway', authorized: true,
            grants: { enabledMachineIds: [fixture.machineId], machineState: 'valid' } } }
          : actionId === 'providers.models.list' ? { connectionId: 'run-gateway', models: [{ id: 'example', source: 'static' }],
            sourceCatalogs: [{ purpose: 'upstream', catalogObserved: false, models: [] }] }
          : unsaved ? { models: [{ id: 'model-a' }] }
          : actionId === 'providers.probe' ? {}
          : bindingStatus ? {}
          : { groups: [{ connectionName: 'Gateway', rows: [{ descriptor: { id: 'example' } }] }] };
        expect(result, JSON.stringify({ actionId, result })).toMatchObject({ ok: true,
          result: { ...(inventory ? {} : { status: bindingStatus ? 'current'
            : actionId === 'providers.probe' && !unsaved ? 'not_supported' : 'success' }), ...expected } });
        if (!result.ok) throw new Error('Expected successful Provider Action');
        if (actionId === 'providers.models.projection' || actionId === 'providers.models.refresh') {
          DaemonProviderModelProjectionResponseV1Schema.parse(result.result);
        } else if (actionId === 'providers.models.list') {
          DaemonProviderModelsResponseV1Schema.parse(result.result);
        } else if (actionId === 'providers.probe') {
          DaemonProviderProbeResponseV1Schema.parse(result.result);
        } else if (bindingStatus) {
          DaemonProviderBindingStatusResponseV1Schema.parse(result.result);
        }
        expect(privateCustodianReads).toBe(0);
        if (!inventory) expect(requesterCatalogReads).toBeGreaterThan(0);
        if (enable) {
          expect(catalogRevision).toBe(2);
          expect(requesterCatalog.machineGrants).toEqual([expect.objectContaining({ connectionId: 'run-gateway', machineId: fixture.machineId,
            connectionSecurityFingerprint: fixture.record.connectionSecurityFingerprint, endpointSetFingerprint: fixture.record.endpointSetFingerprint })]);
        } else if (actionId !== 'providers.probe') {
          expect(requesterSourceReads).toBeGreaterThan(0);
        }
        if (inventory) {
          purposeReachable = false;
          expect(await execute()).toMatchObject({ ok: false, errorCode: 'connected_services_default_unavailable',
            details: { source: 'account_default', phase: 'purpose_binding', catalogReason: 'unreachable' } });
          purposeReachable = true;
          expect(await execute()).toMatchObject({ ok: true, result: expected });
          expect(privateCustodianReads).toBe(0);
        }
        const sourceReadsBeforeStop = requesterSourceReads;
        const providerDispatchesBeforeStop = providerDispatches;
        operation.abort();
        await expect(execute()).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(privateCustodianReads).toBe(0);
        expect(requesterSourceReads).toBe(sourceReadsBeforeStop);
        expect(providerDispatches).toBe(providerDispatchesBeforeStop);
      } finally { await admitted.dispose(); }
    }
  } finally {
    try { await host.dispose(); } finally { try { await channel.close(); } finally { await fixture.cleanup(); } }
  }
});
