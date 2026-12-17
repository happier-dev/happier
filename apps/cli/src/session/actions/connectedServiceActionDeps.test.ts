import { createPortableConnectedAccountAuthenticationHttpFixture } from '@/testkit/connectedAccountAuthentication';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createConnectedAccountAttemptTransactionApi } from '@/api/client/connectedAccountAttemptTransactionApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import nacl from 'tweetnacl';
import { createServer } from 'node:http';
import { once } from 'node:events';
import Fastify from 'fastify';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate as activateGemini, manifest as geminiManifest } from '@happier-dev/plugins-gemini';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { openQualifiedConnectedAccountContentEnvelope, resolveQualifiedConnectedAccountCredentialValuesV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { API_TOKEN_FULL_GRANT_V1, AccountSettingsV2UpdateRequestSchema, ConnectedServiceCredentialRevisionV1Schema, accountSettingsParse, buildRecoveryCreditConsumeIdempotencyKey, createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps, type ApprovalRequest } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, ConnectedAccountAuthenticationCommandRequestSchema, ConnectedAccountAuthenticationReadRequestV1Schema, ConnectedAccountControlCommandRequestSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowMutationV1Schema, openConnectedAccountCatalogContentV1, sealConnectedAccountCatalogContentV1, type ConnectedPurposeCatalogV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/compatibilityProjectionV1';
import { createPackageAssetArchiveV1 } from '@happier-dev/protocol/plugins/availability/packageAssetV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionInputV1Schema, PluginAvailabilityIntentReadActionOutputV1Schema, normalizePluginReleaseFactsV1 } from '@happier-dev/protocol/plugins/availability';
import type { ConnectedPresentationRecordV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1,
  verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import type { StoredCredentials } from '@/persistence';
import { createCliConnectedServiceAction } from './connectedServiceActionDeps';
import { logger } from '@/ui/logger';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createCliConnectedMetadataStore } from '@/settings/connected/connectedMetadataStore';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerActionHttpBodyBoundary } from './widgetApproval.testkit';

// History admission also reads independent catalog authorities. This HTTP
// fixture represents an absent Profile control and unsupported unrelated rows.
function unrelatedHistoryAuthorityResponse(path: string) {
  if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
  if ([PROMPT_LIBRARY_ROWS_ROUTE_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ACP_CATALOG_ROWS_ROUTE_V1,
    MCP_SERVER_CATALOG_ROWS_ROUTE_V1, REMOTE_HOST_ROWS_ROUTE_V1, NOTIFICATION_CHANNELS_ROUTE_V1,
    `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`].includes(path)) {
    return { status: 404, data: { error: 'unsupported' } };
  }
  return undefined;
}

const promotePath = homeDomainActionTransportV1('secrets.shared.promote').path;
function directKeyAccount(subject: string) {
  const token = `header.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;
  const credentials: StoredCredentials = { token, encryption: null };
  return { token, credentials, operationContext: (home: string, isCurrent: () => Promise<boolean> = async () => true) =>
    createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home, isCurrent,
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } }) };
}
// The Saved Secret catalog boundary of a plain Home with no existing resources.
function serveEmptySavedSecretCatalog(server: ReturnType<typeof Fastify>) {
  server.get('/v1/features', async () => ({ features: { teams: { enabled: true } }, capabilities: {} }));
  server.get('/v1/account/saved-secrets/resources/materials', async () => ({ resources: [] }));
}

// The genuine CLI host has already received the person's confirmation for this exact save.
const accountDirectUserContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
  presentUserConfirmation: { actionId: 'connectedServices.accounts.credentials.save' } } satisfies ActionExecutorContext;

describe('native connected-service Action adapter', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetActiveAccountSettingsSnapshotForTests(); });

  it('preserves the Home authorization refusal for a Connected Account credential promotion', async () => {
    const { token, credentials, operationContext } = directKeyAccount('direct-key-promotion-refused');
    const server = Fastify();
    serveEmptySavedSecretCatalog(server);
    server.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    }));
    let promotionResponses = 0;
    server.post(promotePath, async (request, reply) => {
      expect(SharedSavedSecretPromoteInputV1Schema.parse(request.body).connectedAccountCredentialMutation).toBeDefined();
      promotionResponses += 1;
      return reply.code(403).send({ error: 'present_user_required' });
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const action = createCliConnectedServiceAction({ serverId: 'home', credentials, operationContext: operationContext(home),
        resolveHeaders: () => ({ Authorization: `Bearer ${token}` }),
        callMachineAction: async () => { throw new Error('Account save has no Machine'); } });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action });
      const result = await executor.execute('connectedServices.accounts.credentials.save', {
        account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'refused-save' },
        modeId: 'api-key', fields: { token: 'sk-ant-direct-key' },
      }, accountDirectUserContext);
      expect(promotionResponses).toBe(1);
      expect(result).toMatchObject({ ok: false, errorCode: 'present_user_required',
        failureCause: { errorCode: 'present_user_required', httpStatus: 403 } });
    } finally { await server.close(); }
  });

  it.each([
    {
      status: 403,
      body: { error: 'credential_scope_denied', failureCause: {
        phase: 'execution_authorization', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
      } },
      failure: { errorCode: 'credential_scope_denied', effectAttempted: false, failureCause: {
        phase: 'execution_authorization', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
      } },
    },
    {
      status: 503,
      body: { error: 'unavailable' },
      failure: { errorCode: 'action_failed', failureCause: {
        errorCode: 'account_encryption_currentness_unavailable', httpStatus: 503,
      } },
    },
  ])('keeps the signed currentness HTTP $status result without writing credentials', async ({ status, body, failure }) => {
    const { credentials, operationContext } = directKeyAccount('currentness-refusal-requester');
    const actionId = 'connectedServices.configuration.replace';
    const service = { pluginId: 'acme.configurable-account', localId: 'work' };
    const modeId = 'manual';
    const input = { service, modeId, expectedRevision: null,
      values: {}, secretValues: { clientSecret: 'fixture-secret' } };
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, coldStart: true, plugins: [{
      manifest: createPluginManifestV2Fixture({ id: service.pluginId, contributes: { connectedAccountDescriptors: [{
        id: service.localId, title: 'Configurable Account',
        authentication: { defaultModeId: modeId, modes: [{
          id: modeId, kind: 'manual', outcomeReconciliation: 'none',
          fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
          configuration: { scope: 'service', changeBehavior: 'refresh', fields: [
            { id: 'clientSecret', title: 'Client secret', schema: { type: 'string' }, secret: true },
          ] },
        }] },
      }] } }),
      includeAvailability: true,
      files: { './daemon.mjs': `export function activate() {
        throw new Error('Currentness refusal uses the descriptor without running the provider');
      }` },
    }] });
    onTestFinished(() => runtime.dispose());
    const descriptor = [...runtime.registry.contributes.connectedAccountDescriptorsById.values()].find(candidate =>
      candidate.pluginId === service.pluginId && candidate.definition.id === service.localId);
    expect(descriptor?.definition.authentication.defaultModeId,
      runtime.registry.pluginDiagnosticsByPluginId[service.pluginId]?.map(diagnostic => diagnostic.message).join('\n')).toBe(modeId);
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(19));
    const target = { kind: 'machine' as const, machineId: 'executor-machine' };
    const installationId = 'executor-installation';
    const serverIdentityId = 'srv_currentness_home';
    const envelope = { v: 1 as const, requestId: 'currentness-refusal-save', target, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'currentness-fixture-proof', binding: {
      accountId: 'currentness-refusal-requester', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId,
      machineId: target.machineId, custodianAccountId: 'executor-owner', installationId, actionId,
      requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      accountEncryptionMode: 'plain',
    } });
    const server = Fastify();
    registerActionHttpBodyBoundary(server);
    const writes: string[] = [];
    server.addHook('onRequest', async request => {
      const framedRead = request.method === 'POST'
        && request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1;
      if (!framedRead && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) writes.push(request.url);
    });
    let signedCurrentnessReads = 0;
    const path = '/v1/account/encryption/currentness';
    server.get(path, async (request, reply) => {
      expect(request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1]).toBe(EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1);
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId, target,
        installationId, requestId: envelope.requestId, method: 'GET', path, publicKey: keys.publicKey,
        signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
      signedCurrentnessReads += 1;
      return reply.code(status).send(body);
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const connectedServiceAction = createCliConnectedServiceAction({ serverId: 'home', credentials,
        operationContext: operationContext(home),
        resolveHeaders(context, effectActionId, request) {
          const resolved = resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request,
            daemonToken: credentials.token, serverIdentityId, installationId, privateKey: keys.secretKey });
          return resolved.ok ? resolved.headers : null;
        },
        callMachineAction: async () => { throw new Error('Service configuration has no Machine'); } });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction,
        actionAutomations: createEmptyActionAutomationPort(authorization.binding.accountId) });
      const result = await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, actionRequestId: envelope.requestId,
        runtimeAccountId: authorization.binding.accountId, serverId: 'home', serverIdentityId,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target });
      expect(signedCurrentnessReads, result.ok ? 'currentness bypassed' : result.errorCode).toBe(1);
      expect(writes).toEqual([]);
      expect(result).toMatchObject({ ok: false, ...failure });
    } finally { await server.close(); }
  });

  it('reads only the selected pool on its captured Home and refuses a retired Account without contacting a Machine', async () => {
    const { token, credentials } = directKeyAccount('selected-pool-requester');
    const ref = { service: { pluginId: 'example.accounts', localId: 'work' }, groupId: 'selected' };
    const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref, incarnation: 'selected-pool', displayName: null,
      policy: { strategy: 'manual' }, activeConnectedAccountId: 'second', generation: 4, runtimeStateRevision: 1,
      state: {}, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, connectedAccountId: 'second', priority: 100, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] });
    const requests: string[] = [];
    let current = true;
    let retireDuringRequest = false;
    const server = Fastify();
    server.get('/v4/connect/qualified/group', async request => {
      requests.push(request.url);
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema,
        new URL(request.url, 'https://home.test').searchParams.get('group'))).toEqual(ref);
      if (retireDuringRequest) current = false;
      return { group };
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials,
      serverHttpBaseUrl: home, isCredentialCurrent: () => current,
      resolveHeaders: () => ({ Authorization: `Bearer ${token}` }),
      callMachineAction: async () => { throw new Error('Account pool read must not contact a Machine'); } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action });
    try {
      expect(await executor.execute('connectedServices.pools.get', { group: ref }, { surface: 'cli', authority: 'present_user' }))
        .toEqual({ ok: true, result: { group } });
      expect(requests).toHaveLength(1);
      current = false;
      expect(await executor.execute('connectedServices.pools.get', { group: ref }, { surface: 'cli', authority: 'present_user' }))
        .toMatchObject({ ok: false, errorCode: 'scope-retired' });
      expect(requests).toHaveLength(1);
      current = true;
      retireDuringRequest = true;
      expect(await executor.execute('connectedServices.pools.get', { group: ref }, { surface: 'cli', authority: 'present_user' }))
        .toMatchObject({ ok: false, errorCode: 'scope-retired' });
      expect(requests).toHaveLength(2);
    } finally { await server.close(); }
  });

  it.each([
    { mode: 'plain', provider: 'anthropic' }, { mode: 'e2ee', provider: 'anthropic' }, { mode: 'locked', provider: 'anthropic' },
    { mode: 'plain', provider: 'openai' }, { mode: 'plain', provider: 'gemini' }, { mode: 'e2ee', provider: 'gemini' },
    { mode: 'plain', provider: 'cursor' }, { mode: 'e2ee', provider: 'cursor' },
  ] as const)('saves an Account-direct $provider key as one Saved Secret record using the $mode Account authority without machine routing', async ({ mode, provider }) => {
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(19) };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'direct-key-requester' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'e2ee' ? material : null };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
    const server = Fastify();
    server.get('/v1/account/encryption/currentness', async () => ({ mode: mode === 'plain' ? 'plain' : 'e2ee', version: 1,
      signingKeyFingerprint: mode === 'plain' ? null : 'signing',
      contentKeyFingerprint: mode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
      updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } }));
    const rawWrites: unknown[] = [];
    server.post('/v4/connect/qualified/credential', async request => {
      rawWrites.push(request.body);
      return { success: true, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null };
    });
    server.get('/v1/features', async () => ({ features: { teams: { enabled: true } }, capabilities: {} }));
    server.get('/v1/account/saved-secrets/resources/materials', async () => ({ resources: [] }));
    const promotions: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>[] = [];
    server.post(homeDomainActionTransportV1('secrets.shared.promote').path, async request => {
      const promotion = SharedSavedSecretPromoteInputV1Schema.parse(request.body);
      promotions.push(promotion);
      return { resourceId: promotion.resourceId, settingsVersion: 1 };
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    let machineCalls = 0;
    // The invocation's captured Account, as the real Action host binds it.
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home, isCurrent: async () => true,
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: home, operationContext,
      resolveHeaders: () => ({ Authorization: `Bearer ${token}` }),
      callMachineAction: async () => { machineCalls += 1; throw new Error('Account save has no Machine'); } });
    try {
      const service = {
        anthropic: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
        openai: { pluginId: 'happier.voice.openai', localId: 'openai' },
        gemini: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
        cursor: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
      }[provider];
      const result = await createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action }).execute('connectedServices.accounts.credentials.save',
        { account: { service, accountId: 'direct-key-account' }, modeId: 'api-key', fields: { token: 'sk-ant-direct-key' } },
        accountDirectUserContext);
      // The released raw-credential write is never used for a declared secret key.
      expect(rawWrites).toEqual([]);
      if (mode === 'locked') {
        expect(result).toMatchObject({ ok: false });
        expect(promotions).toEqual([]);
      } else {
        expect(result).toMatchObject({ ok: true, result: { applied: true, account: { service, accountId: 'direct-key-account' } } });
        expect(promotions).toHaveLength(1);
        const promotion = promotions[0]!;
        const write = promotion.connectedAccountCredentialMutation!;
        expect(promotion).toMatchObject({ kind: 'apiKey', encryptionMode: mode, referenceCensus: { scope: 'catalogs', accountMode: mode, catalogs: {} } });
        expect(write).toMatchObject({ ref: { service }, authenticationModeId: 'api-key', expectedCredentialRevision: null, metadata: { scopes: [] },
          savedSecretResourceIds: [promotion.resourceId] });
        expect(write.metadata).not.toHaveProperty('authenticationProvenance');
        // One record: the key bytes live in the resource, never in the credential.
        expect(JSON.stringify(write)).not.toContain('sk-ant-direct-key');
        if (mode === 'plain') expect(promotion.storedContent).toMatchObject({ t: 'plain', v: { value: 'sk-ant-direct-key', kind: 'apiKey' } });
        else expect(promotion.storedContent.t).toBe('encrypted');
        const plaintext = openQualifiedConnectedAccountContentEnvelope(mode === 'plain'
          ? { kind: 'credential', accountMode: 'plain', envelope: write.content }
          : { kind: 'credential', accountMode: 'e2ee', material, envelope: write.content });
        const stored = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: write.ref, authenticationModeId: write.authenticationModeId, plaintext });
        const key = provider === 'gemini' || provider === 'cursor' ? 'apiKey' : 'token';
        expect(stored).toEqual({ v: 1, values: {}, secretRefs: { [key]: formatSharedSavedSecretRefV1(promotion.resourceId) } });
        const payload = await resolveQualifiedConnectedAccountCredentialValuesV1(stored,
          async ref => ref === formatSharedSavedSecretRefV1(promotion.resourceId) ? 'sk-ant-direct-key' : null);
        expect(payload).toEqual({ v: 1, values: { [key]: 'sk-ant-direct-key' } });
        if (provider === 'gemini') {
          const kit = await createPluginTestkit({ manifest: geminiManifest, module: { activate: activateGemini } });
          try {
            const runtime = kit.registration('connectedAccountDescriptors', 'gemini-account');
            if (!runtime) throw new Error('Gemini runtime unavailable');
            // Host-service fixture boundary: this real materializer reads only the retained credential store/configuration.
            const context = { plugin: { id: geminiManifest.id, version: geminiManifest.version },
              contribution: { id: 'gemini-account', qualifiedId: buildQualifiedPluginContributionKey({ pluginId: geminiManifest.id, localId: 'gemini-account' }) },
              surface: 'cli', invokedAtMs: 0,
              account: write.ref, configuration: { target: { kind: 'account', account: write.ref, modeId: write.authenticationModeId },
              revision: 'configuration-1', values: {}, getSecret: async () => null }, signal: new AbortController().signal, services: createUnavailablePluginServices(),
              credentials: { get: async (key: string) => payload.values[key] ?? null } } satisfies Parameters<typeof runtime.materialize>[1];
            expect(await runtime.materialize({ kind: 'environment', keys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] }, context))
              .toEqual({ kind: 'environment', env: { GEMINI_API_KEY: 'sk-ant-direct-key', GOOGLE_API_KEY: 'sk-ant-direct-key' } });
          } finally { await kit.dispose(); }
        }
      }
      expect(machineCalls).toBe(0);
    } finally { await server.close(); }
  });

  it.each(['invalid-fields', 'undeclared-mode'] as const)('rejects an Account-direct %s before credential persistence', async failure => {
    const server = Fastify();
    let requests = 0;
    server.addHook('onRequest', async () => { requests += 1; });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials: { token: 'direct-key-requester', encryption: null }, serverHttpBaseUrl: home,
      resolveHeaders: () => ({ Authorization: 'Bearer direct-key-requester' }),
      callMachineAction: async () => { throw new Error('Invalid direct save must not contact a Machine'); } });
    try {
      const result = await createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action }).execute('connectedServices.accounts.credentials.save', {
        account: { service: { pluginId: 'happier.agent.claude', localId: failure === 'undeclared-mode' ? 'claude-subscription' : 'anthropic' }, accountId: 'invalid-key' },
        modeId: failure === 'undeclared-mode' ? 'setup-token' : 'api-key', fields: { token: 'not-an-anthropic-key' },
      }, accountDirectUserContext);
      expect(result).toMatchObject({ ok: false, errorCode: failure === 'invalid-fields'
        ? 'connected_account_manual_fields_invalid' : 'connected_account_direct_save_unsupported' });
      expect(requests).toBe(0);
    } finally { await server.close(); }
  });

  it.each(['acknowledged-then-cancelled', 'acknowledged-then-retired', 'invalid-acknowledgement', 'lost-acknowledgement'] as const)(
    'preserves an Account-direct credential write disposition after %s', async disposition => {
      const server = Fastify();
      server.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }));
      let persisted = false;
      serveEmptySavedSecretCatalog(server);
      server.post(promotePath, async (request, reply) => {
        const promotion = SharedSavedSecretPromoteInputV1Schema.parse(request.body);
        QualifiedConnectedAccountCredentialMutationV4Schema.parse(promotion.connectedAccountCredentialMutation);
        persisted = true;
        if (disposition === 'lost-acknowledgement') { reply.raw.destroy(); return reply; }
        return disposition === 'invalid-acknowledgement' ? { applied: true }
          : { resourceId: promotion.resourceId, settingsVersion: 1 };
      });
      const home = await server.listen({ host: '127.0.0.1', port: 0 });
      const requester = directKeyAccount('stable-direct-key-requester');
      const controller = new AbortController();
      let current = true;
      const request = axios.request;
      // The HTTP carrier delivers a valid ACK, then the calling intent ends before its consumer resumes.
      vi.spyOn(axios, 'request').mockImplementation(async <T = unknown, R = AxiosResponse<T>, D = unknown>(config: AxiosRequestConfig<D>): Promise<R> => {
        const response = await request<T, R, D>(config);
        if (disposition === 'acknowledged-then-cancelled' && String(config.url).endsWith(promotePath)) controller.abort();
        if (disposition === 'acknowledged-then-retired' && String(config.url).endsWith(promotePath)) current = false;
        return response;
      });
      const account = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'stable-direct-key' };
      const action = createCliConnectedServiceAction({ serverId: 'home', credentials: requester.credentials, serverHttpBaseUrl: home,
        operationContext: requester.operationContext(home), isCredentialCurrent: () => current,
        resolveHeaders: () => ({ Authorization: `Bearer ${requester.token}` }),
        callMachineAction: async () => { throw new Error('Account save has no Machine'); } });
      try {
        const result = await createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action }).execute('connectedServices.accounts.credentials.save',
          { account, modeId: 'api-key', fields: { token: 'sk-ant-direct-key' } },
          { ...accountDirectUserContext, signal: controller.signal });
        expect(persisted).toBe(true);
        expect(result).toEqual(disposition.startsWith('acknowledged-then-') ? { ok: true, result: { applied: true, account } }
          : { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
      } finally { await server.close(); }
    },
  );

  it('refuses Account-direct credential issuance when captured authority retires after sealing', async () => {
    const server = Fastify();
    server.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }));
    let writes = 0;
    server.post('/v4/connect/qualified/credential', async () => { writes += 1; return {}; });
    serveEmptySavedSecretCatalog(server);
    server.post(promotePath, async () => { writes += 1; return {}; });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    let current = true;
    const requester = directKeyAccount('retiring-direct-key-requester');
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials: requester.credentials, serverHttpBaseUrl: home,
      operationContext: requester.operationContext(home), isCredentialCurrent: () => current,
      resolveHeaders: (_context, _actionId, request) => {
        if (request.method === 'POST' && request.path === promotePath) current = false;
        return { Authorization: `Bearer ${requester.token}` };
      }, callMachineAction: async () => { throw new Error('Account save has no Machine'); } });
    try {
      expect(await createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action }).execute('connectedServices.accounts.credentials.save', {
        account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'retired-before-save' },
        modeId: 'api-key', fields: { token: 'sk-ant-direct-key' },
      }, accountDirectUserContext)).toMatchObject({ ok: false, errorCode: 'scope-retired' });
      expect(writes).toBe(0);
    } finally { await server.close(); }
  });

  it('preserves Account credential removal review over HTTP without contacting a Machine', async () => {
    const account = { service: { pluginId: 'example.accounts', localId: 'work' }, accountId: 'stored-account' };
    const server = Fastify();
    server.delete('/v4/connect/qualified/credential', async (_request, reply) =>
      reply.code(409).send({ error: 'managed_resources_review_required', resources: [] }));
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials: { token: 'bodyless-requester', encryption: null },
      serverHttpBaseUrl: home, resolveHeaders: () => ({ Authorization: 'Bearer bodyless-requester' }),
      callMachineAction: async () => { throw new Error('Account removal must not contact a Machine'); } });
    try {
      expect(await action({ actionId: 'connectedServices.accounts.revoke',
        input: { account, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv', cleanupGroupReferences: false },
        context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } }))
        .toEqual({ status: 'removalReviewRequired', account, resources: [] });
    } finally { await server.close(); }
  });

  it.each(['member', 'pool'] as const)('sends a bodyless %s DELETE through the real JSON HTTP parser', async kind => {
    const group = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'bodyless-pool' };
    const row = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: group, incarnation: 'bodyless-row',
      displayName: null, policy: {}, activeConnectedAccountId: null, generation: 4, runtimeStateRevision: 1,
      state: {}, createdAt: 1, updatedAt: 1, members: [] });
    const server = Fastify();
    server.delete('/v4/connect/qualified/group/member', async () => ({ group: row }));
    server.delete('/v4/connect/qualified/group', async () => ({ success: true }));
    server.get('/v4/connect/qualified/group', async () => ({ group: row }));
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials: { token: 'bodyless-requester', encryption: null },
      serverHttpBaseUrl: home, resolveHeaders: () => ({ Authorization: 'Bearer bodyless-requester' }),
      callMachineAction: async () => { throw new Error('Pool mutations use HTTP'); } });
    try {
      const result = await action({ actionId: kind === 'member' ? 'connectedServices.pools.members.remove' : 'connectedServices.pools.delete',
        input: { group, expectedIncarnation: row.incarnation, expectedGeneration: row.generation,
          ...(kind === 'member' ? { connectedAccountId: 'member' } : {}) },
        context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } });
      expect(result).toMatchObject(kind === 'member' ? { group: row } : { applied: true });
    } finally { await server.close(); }
  });

  it('resolves the native continuation on its captured Home and refuses retired credentials before RPC', async () => {
    const home = 'https://home-work.test';
    const fixture = await createPortableConnectedAccountAuthenticationHttpFixture(home, { includeBundledPluginIds: ['happier.agent.codex'] });
    let current = true;
    let issued: unknown = null;
    try {
      await runWithServerHttpBaseUrl(home, () => createConnectedAccountAttemptTransactionApi({ token: fixture.credentials.token }).create({
        attemptId: 'attempt-work', kind: 'device', content: { t: 'plain', v: {} },
        scope: { machineId: 'controller', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          modeId: 'native-import', intent: 'connect', phase: 'awaitingDeviceAuthorization', createdAtMs: Date.now() },
      }));
      const action = createCliConnectedServiceAction({ credentials: fixture.credentials, serverId: 'home-work', serverHttpBaseUrl: home,
        isCredentialCurrent: () => current, resolveHeaders: () => ({ Authorization: `Bearer ${fixture.credentials.token}` }),
        // Machine RPC and Home HTTP/database are the substituted system boundaries.
        async callMachineAction(request) {
          expect(request.method).toBe(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD);
          expect(request.serverId).toBe('home-work');
          expect(request).toMatchObject({ authority: 'present_user', effectActionId: 'connectedServices.authentication.resumeDevice', exactMachine: true });
          expect(ConnectedAccountAuthenticationCommandRequestSchema.parse(request.request)).toEqual({ v: 1, machineId: 'controller',
            command: { operation: 'resumeDevice', attemptId: 'attempt-work' } });
          issued = request;
          return { status: 'pending', attemptId: 'attempt-work', retryAfterMs: 500 };
        },
      });
      const execute = () => runWithServerHttpBaseUrl('https://outer-home.test', () => action({
        actionId: 'connectedServices.authentication.resumeDevice', input: { attemptId: 'attempt-work' },
        context: { surface: 'cli', authority: 'present_user' },
      }));
      expect(await execute()).toEqual({ status: 'pending', attemptId: 'attempt-work', retryAfterMs: 500 });
      expect(issued).not.toBeNull();
      issued = null; current = false;
      await expect(execute()).rejects.toMatchObject({ code: 'scope-retired' });
      expect(issued).toBeNull();
    } finally { await fixture.close(); }
  });

  it('reads an existing native authentication attempt under the original Session proof', async () => {
    const home = 'https://session-authentication.test';
    const fixture = await createPortableConnectedAccountAuthenticationHttpFixture(home, { includeBundledPluginIds: ['happier.agent.codex'] });
    const attemptId = 'owned-pending-attempt';
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const actionId = CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.read;
    const envelope = { v: 1 as const, requestId: 'session-authentication-read', target, input: { attemptId } };
    const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: envelope.requestId,
      caller: { kind: 'session', sessionId: 'session-1', starterDepth: 1, turnDepth: 2 }, sourceTurnId: 'turn-1',
      callerPermissionMode: 'default', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-session-proof', binding: {
      accountId: 'account-1', principalId: 'account-1', credentialId: 'session-credential', grant: API_TOKEN_FULL_GRANT_V1,
      serverIdentityId: 'srv_session_home', machineId: target.machineId, custodianAccountId: 'account-1', installationId: 'controller-installation',
      actionId, requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      accountEncryptionMode: 'plain', sessionActionOrigin,
      sessionActionSource: { machineId: target.machineId, installationId: 'controller-installation' },
    } });
    try {
      await runWithServerHttpBaseUrl(home, () => createConnectedAccountAttemptTransactionApi({ token: fixture.credentials.token }).create({
        attemptId, kind: 'manual', content: { t: 'plain', v: {} },
        scope: { machineId: target.machineId, service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          modeId: 'native-import', intent: 'connect', phase: 'awaitingManual', createdAtMs: Date.now() },
      }));
      const action = createCliConnectedServiceAction({ credentials: fixture.credentials, serverId: 'session-home', serverHttpBaseUrl: home,
        isCredentialCurrent: () => true, resolveHeaders: () => ({ Authorization: `Bearer ${fixture.credentials.token}` }),
        async callMachineAction(request) {
          expect(request).toMatchObject({ machineId: target.machineId, method: CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
            effectActionId: actionId, authority: 'account_automation', context: { externalActionExecutionAuthorization: authorization } });
          expect(ConnectedAccountAuthenticationReadRequestV1Schema.parse(request.request)).toEqual({ v: 1, machineId: target.machineId,
            command: { operation: 'read', attemptId } });
          return { status: 'awaitingManual', attemptId };
        },
      });
      expect(await action({ actionId, input: envelope.input, context: { surface: 'mcp', authority: 'account_automation',
        actionCaller: sessionActionOrigin.caller, externalActionExecutionAuthorization: authorization, externalActionTarget: target } }))
        .toEqual({ status: 'awaitingManual', attemptId });
    } finally { await fixture.close(); }
  });

  it.each(['signed', 'refused'] as const)('uses genuine requester signing for metadata and fails closed when real authority is %s', async admission => {
    // Reuse the real authority fixture shape and signing vector from
    // api/externalActionExecutionAuthorization.requesterHttp.test.ts.
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(18));
    const actionId = 'connectedServices.accounts.rename' as const;
    const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
    const input = { account, label: 'Signed Work' };
    const target = { kind: 'machine' as const, machineId: 'alice-machine' };
    const envelope = { v: 1 as const, requestId: 'bob-metadata', target, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'bob-home-proof', binding: {
      accountId: 'bob', principalId: 'bob', credentialId: 'bob-service', grant: API_TOKEN_FULL_GRANT_V1,
      serverIdentityId: 'srv_bob_home', machineId: target.machineId, custodianAccountId: 'alice', installationId: 'alice-installation',
      actionId, requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      accountEncryptionMode: 'plain',
    } });
    const tokenPart = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const credentials: StoredCredentials = { token: `${tokenPart({ alg: 'none' })}.${tokenPart({
      sub: 'bob', tokenEpoch: 7, provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })}.signature`, encryption: null };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://bob-signed-metadata.test',
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => true });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target };
    const assertRequesterHeaders = (url: unknown, headers: Readonly<Record<string, unknown>> | undefined, method: 'GET' | 'POST', body?: unknown) => {
      const parsed = new URL(String(url));
      expect(parsed.origin).toBe('https://bob-signed-metadata.test');
      expect(headers).not.toHaveProperty('Authorization');
      expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId, target,
        installationId: 'alice-installation', requestId: envelope.requestId, method, path: parsed.pathname,
        ...(body === undefined ? {} : { body }), publicKey: keys.publicKey,
        signature: String(headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
    };
    const network = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      assertRequesterHeaders(url, config?.headers, 'GET');
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob', connectedAccountsV4: [{ ref: account,
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        configurationReady: true, configurationRevision: null, scopes: [] }], connectedAccountGroupsV4: [] } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path.endsWith('/connected-metadata/presentation') || path.endsWith('/connected-metadata/acknowledgements')) return {
        status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } },
      };
      return { status: 404, data: { error: 'unsupported' } };
    });
    const writes: unknown[] = [];
    const mutations = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
      assertRequesterHeaders(url, config?.headers, 'POST', body);
      expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/connected-metadata/presentation');
      writes.push(body);
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, operationContext,
      resolveHeaders(caller, effectActionId, request) {
        const resolved = resolveExternalActionServerRequestHeaders({ context: caller, effectActionId, ...request,
          daemonToken: 'alice-daemon-must-not-fallback', serverIdentityId: 'srv_bob_home', installationId: 'alice-installation',
          ...(admission === 'signed' ? { privateKey: keys.secretKey } : {}) });
        return resolved.ok ? resolved.headers : null;
      }, callMachineAction: async () => { throw new Error('metadata_is_not_machine_rpc'); } });
    const pending = action({ actionId, input, context });
    if (admission === 'refused') {
      await expect(pending).rejects.toMatchObject({ code: 'unauthorized' });
      expect(network).not.toHaveBeenCalled();
      expect(mutations).not.toHaveBeenCalled();
    } else {
      expect(await pending).toEqual({ applied: true });
      expect(writes).toEqual([{ expectedRevision: 1, content: { t: 'plain', v: { v: 1,
        entries: [{ v: 1, subject: { kind: 'account', account }, label: 'Signed Work' }] } } }]);
    }
  });

  it('renames the exact connected account through its row without advancing Account preferences', async () => {
    const credentials: StoredCredentials = { token: 'metadata-action', encryption: null };
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'work-account' };
    const writes: { path: string; body: unknown }[] = [];
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    let presentation = { v: 1, entries: [] as unknown[] };
    let revision = 1;
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'metadata-account', connectedAccountsV4: [{ ref: account,
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        configurationReady: true, configurationRevision: null, scopes: [] }], connectedAccountGroupsV4: [] } };
      if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: presentation } } };
      if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } } };
      throw new Error(`Unexpected metadata GET: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
      const path = new URL(String(input)).pathname;
      writes.push({ path, body });
      if (path.endsWith('/connected-metadata/presentation')) {
        const mutation = body as { expectedRevision: number; content: { t: 'plain'; v: typeof presentation } };
        expect(mutation.expectedRevision).toBe(revision);
        presentation = mutation.content.v;
        revision += 1;
        return { status: 200, data: { status: 'updated', revision, cursor: revision } };
      }
      return { status: 200, data: { success: true, version: 8 } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: 'https://metadata-home.test',
      resolveHeaders: () => ({ Authorization: 'Bearer metadata-action' }),
      callMachineAction: async () => { throw new Error('metadata_is_account_owned'); } });
    expect(await action({ actionId: 'connectedServices.accounts.rename', input: { account, label: 'Work' },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } })).toEqual({ applied: true });
    expect(writes).toEqual([{ path: '/v1/account/entity-rows/connected-metadata/presentation', body: {
      expectedRevision: 1, content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject: { kind: 'account', account }, label: 'Work' }] } },
    } }]);
  });

  it('keeps an other-Home metadata Action in the real requester custody and refuses retired requests', async () => {
    const alice: StoredCredentials = { token: 'alice-metadata', encryption: null };
    const credentials: StoredCredentials = { token: 'bob-metadata', encryption: null };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 9, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(alice) });
    const incumbent = getActiveAccountSettingsSnapshot();
    let current = true;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://bob-metadata.test',
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
      isCurrent: async () => current });
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'bob' };
    const writes: string[] = [];
    let revision = 1;
    let record: unknown = { v: 1, entries: [] };
    vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://bob-metadata.test');
      expect(config?.headers?.Authorization).toBe('Bearer bob-metadata');
      const path = url.pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob', connectedAccountsV4: [{ ref: account,
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        configurationReady: true, configurationRevision: null, scopes: [] }], connectedAccountGroupsV4: [] } };
      if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: record } } };
      if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } } };
      throw new Error(`Unexpected requester metadata GET: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
      const path = new URL(String(input)).pathname;
      writes.push(path);
      if (path.endsWith('/connected-metadata/presentation')) {
        // HTTP request bodies are a genuine external boundary; the real store validates them.
        record = (body as { content: { v: unknown } }).content.v;
        revision += 1;
        return { status: 200, data: { status: 'updated', revision, cursor: revision } };
      }
      return { status: 200, data: { success: true, version: 8 } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: 'https://bob-metadata.test', ...{ operationContext },
      resolveHeaders: () => ({ Authorization: 'Bearer bob-metadata' }), callMachineAction: async () => { throw new Error('metadata_is_not_machine_rpc'); } });
    const args = { actionId: 'connectedServices.accounts.rename' as const, input: { account, label: 'Bob' },
      context: { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } } };
    expect(await action(args)).toEqual({ applied: true });
    expect(writes).toEqual(['/v1/account/entity-rows/connected-metadata/presentation']);
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
    current = false;
    await expect(action(args)).rejects.toMatchObject({ code: 'scope-retired' });
    expect(writes).toHaveLength(1);
  });

  it('issues the primary qualified group deletion and absence read on captured requester Home rather than ambient custodian Home', async () => {
    const credentials: StoredCredentials = { token: 'bob-primary-group', encryption: null };
    const group = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work-group' };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://bob-primary.test',
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => true });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://bob-primary.test');
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.pathname === '/v1/account/profile') return { status: 200, data: { id: 'bob', connectedAccountsV4: [], connectedAccountGroupsV4: [] } };
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (url.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (url.pathname.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      if (url.pathname.includes('/connected-metadata/')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, entries: [] } } } };
      const historyAuthority = unrelatedHistoryAuthorityResponse(url.pathname);
      if (historyAuthority) return historyAuthority;
      throw new Error(`Unexpected captured Home GET: ${url.pathname}`);
    });
    const effects: string[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      const url = new URL(String(config.url));
      expect(url.origin).toBe('https://bob-primary.test');
      expect(url.pathname).toBe('/v4/connect/qualified/group');
      expect(JSON.parse(url.searchParams.get('group')!)).toEqual(group);
      expect(config.headers?.Authorization).toBe('Bearer bob-primary-group');
      effects.push(String(config.method));
      if (config.method === 'DELETE') {
        expect(url.searchParams.get('expectedIncarnation')).toBe('group-1');
        expect(url.searchParams.get('expectedGeneration')).toBe('4');
        return { status: 200, data: { success: true } };
      }
      expect(config.method).toBe('GET');
      return { status: 404, data: { error: 'connect_group_not_found' } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, operationContext, serverHttpBaseUrl: 'https://alice-custodian.test',
      resolveHeaders: () => ({ Authorization: 'Bearer bob-primary-group' }),
      callMachineAction: async () => { throw new Error('group_mutation_is_http'); } });
    expect(await action({ actionId: 'connectedServices.pools.delete', input: { group, expectedIncarnation: 'group-1', expectedGeneration: 4 },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } })).toEqual({ applied: true, metadataCleanup: { status: 'complete' } });
    expect(effects).toEqual(['DELETE', 'GET']);
  });

  it.each(['ack-after-retirement', 'lost-ack'] as const)('keeps an exact machine warning false and preserves %s without replay', async outcome => {
    const credentials: StoredCredentials = { token: 'machine-warning', encryption: null };
    let current = true;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://machine-warning.test',
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => current });
    const accountWarning = { v: 1, subject: { kind: 'warning', warningId: '', scope: { kind: 'account' } }, acknowledged: true };
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'machine-warning', connectedAccountsV4: [], connectedAccountGroupsV4: [] } };
      if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, entries: [] } } } };
      if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 2,
        content: { t: 'plain', v: { v: 1, entries: [accountWarning] } } } };
      throw new Error(`Unexpected warning GET: ${path}`);
    });
    const writes: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
      expect(new URL(String(input)).pathname).toBe('/v1/account/entity-rows/connected-metadata/acknowledgements');
      writes.push(body);
      current = false;
      if (outcome === 'lost-ack') throw Object.assign(new Error('The accepted request lost its acknowledgement'), { code: 'ECONNRESET' });
      return { status: 200, data: { status: 'updated', revision: 3, cursor: 3 } };
    });
    const subject = { kind: 'warning' as const, warningId: '', scope: { kind: 'machine' as const, machineId: 'exact-machine' } };
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, ...{ operationContext },
      resolveHeaders: () => ({ Authorization: 'Bearer machine-warning' }), callMachineAction: async () => { throw new Error('ack_is_not_machine_rpc'); } });
    const pending = action({ actionId: 'connectedServices.acknowledgements.set', input: { subject, acknowledged: false },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } });
    if (outcome === 'lost-ack') await expect(pending).rejects.toMatchObject({ code: 'outcome_unknown' });
    else expect(await pending).toEqual({ applied: true });
    expect(writes).toEqual([{ expectedRevision: 2, content: { t: 'plain', v: { v: 1,
      entries: expect.arrayContaining([accountWarning, { v: 1, subject, acknowledged: false }]) } } }]);
  });

  it('cleans exact pre-delete historical keys after revocation without losing readable metadata or ambiguous neighbors', async () => {
    const credentials: StoredCredentials = { token: 'historical-delete', encryption: null };
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'default' };
    const peer = { service, accountId: 'other' };
    const ambiguousAccounts = [{ service, accountId: 'folder%2Faccount' }, { service, accountId: 'folder/account' }];
    const raw = { futurePreference: 'retained', dismissedCLIWarnings: { global: { unrelated: false }, perMachine: { machine: { unrelated: true } } },
      connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Delete legacy label',
        'openai-codex/folder%2Faccount': 'Ambiguous source label' },
      connectedServicesCollapsedItemKeysV1: { 'happier.agent.codex/openai-codex:account:default': true,
        'openai-codex:account:default': false, 'openai-codex:pool:work-team:default': true,
        'openai-codex:account:other': false, 'opaque-predecessor-key': true } };
    let source: Readonly<Record<string, unknown>> = raw;
    let sourceVersion = 7;
    let deleted = false;
    let presentation: ConnectedPresentationRecordV1 = { v: 1, entries: [
      { v: 1, subject: { kind: 'account', account }, label: 'Delete target' },
      { v: 1, subject: { kind: 'account', account: peer }, label: 'Keep peer' },
    ] };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://historical-delete.test',
      snapshot: { source: 'network', settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: sourceVersion,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => true });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: sourceVersion, content: { t: 'plain', v: source } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
      } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'historical-delete',
        connectedAccountsV4: [...(deleted ? [] : [account]), peer, ...ambiguousAccounts].map(ref => ({ ref,
          status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
          configurationReady: true, configurationRevision: null, scopes: [] })),
        connectedAccountGroupsV4: deleted ? [] : [{ v: 1, ref: { service, groupId: 'work-team' }, incarnation: 'group-1', displayName: 'Work team',
          policy: { autoSwitch: false }, activeConnectedAccountId: 'default', generation: 1, runtimeStateRevision: 0,
          state: {}, createdAt: 1, updatedAt: 1, members: [{ v: 1, connectedAccountId: 'default', priority: 0,
            enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] }],
      } };
      if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: presentation } } };
      if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 503, data: { error: 'unreachable' } };
      throw new Error(`Unexpected deletion GET: ${path}`);
    });
    const settingsWrites: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
      const path = new URL(String(input)).pathname;
      const availability = absentAccountPluginAvailabilityHttpResponse(String(input), body);
      if (availability) {
        expect(new URL(String(input)).origin).toBe('https://historical-delete.test');
        return availability;
      }
      expect(deleted).toBe(true);
      if (path.endsWith('/connected-metadata/presentation')) {
        const mutation = body as { expectedRevision: number; content: { t: 'plain'; v: ConnectedPresentationRecordV1 } };
        expect(mutation.expectedRevision).toBe(1);
        presentation = mutation.content.v;
        return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
      }
      expect(path).toBe('/v2/account/settings');
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(mutation.expectedVersion).toBe(7);
      expect(mutation.content?.t).toBe('plain');
      if (mutation.content?.t === 'plain') { source = mutation.content.v; settingsWrites.push(source); }
      sourceVersion += 1;
      return { status: 200, data: { success: true, version: sourceVersion } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, ...{ operationContext },
      resolveHeaders: () => ({ Authorization: 'Bearer historical-delete' }),
      async callMachineAction(request) {
        const command = ConnectedAccountControlCommandRequestSchema.parse(request.request).command;
        expect(command).toMatchObject({ operation: 'revokeAccount', account });
        deleted = true;
        return { status: 'revoked', account, remoteStatus: 'remoteRevoked' };
      } });
    const expectedSource = { ...raw, connectedServicesProfileLabelByKey: {
      // Remove the qualified legacy label; ambiguous labels and the retired
      // disclosure carrier remain opaque to the metadata owner (fe44eeea624).
      'openai-codex/folder%2Faccount': 'Ambiguous source label',
    } };
    const prepared = await createCliConnectedMetadataStore({ credentials, operationContext,
      authorizeRequest: () => ({ Authorization: 'Bearer historical-delete' }) }).prepareCleanup({ kind: 'account', account });
    expect(prepared).toMatchObject({ expectedVersion: 7, mode: 'plain', incomplete: true });
    expect(prepared.raw).toEqual(expectedSource);
    expect(await action({ actionId: 'connectedServices.accounts.revoke', input: { account, machineId: 'machine', cleanupGroupReferences: false },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } })).toMatchObject({
      status: 'revoked', account, metadataCleanup: { status: 'cleanup-pending' },
    });
    expect(presentation.entries).toEqual([{ v: 1, subject: { kind: 'account', account: peer }, label: 'Keep peer' }]);
    expect(settingsWrites).toEqual([expectedSource]);
  });

  it('settles a pool mutation with unknown outcome when the server never replies', async () => {
    vi.stubEnv('HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', '1000');
    let accepted = false;
    const server = createServer((request) => {
      request.resume();
      request.on('end', () => { accepted = true; });
      // The HTTP boundary accepts the mutation but deliberately withholds its acknowledgement.
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');
    const action = createCliConnectedServiceAction({ serverId: 'home',
      credentials: { token: 'boundary-token', encryption: null },
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
      resolveHeaders: () => ({ Authorization: 'Bearer boundary-token' }),
      callMachineAction: async () => { throw new Error('pool_creation_is_http'); },
    });
    const requestId = 'pool-create-missing-ack';
    const stage = 'connected_services.home_request';
    const diagnostics = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      const pending = action({ actionId: 'connectedServices.pools.create',
        input: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, group: { groupId: 'pool-boundary' } },
        context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: requestId },
      });
      await expect(pending).rejects.toMatchObject({ code: 'outcome_unknown' });
      expect(accepted).toBe(true);
      await expect(pending).rejects.toMatchObject({ requestId, failureCause: { phase: stage } });
      expect(diagnostics.mock.calls.filter(([label]) => label === '[ConnectedServices] Action refused')).toEqual([
        ['[ConnectedServices] Action refused', JSON.stringify({ requestId, code: 'outcome_unknown', stage })],
      ]);
    } finally {
      diagnostics.mockRestore();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 4000);

  it('admits a qualified quota refresh on the selected Home machine and preserves an HTTP refusal', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'work-account' };
    const machineRequests: unknown[] = [];
    const home = 'https://work.invalid';
    const fixture = await createPortableConnectedAccountAuthenticationHttpFixture(home, { includeBundledPluginIds: [service.pluginId] });
    const request = axios.request.bind(axios);
    let noUsageObserved = false;
    // Substitute Home HTTP and Machine RPC while retaining real host admission.
    const http = vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(config.url ?? '/', home).pathname !== '/v4/connect/qualified/quotas/refresh') return request(config);
      return noUsageObserved ? { status: 404, data: { error: 'no_usage_observed' } }
        : { status: 200, data: { success: true } };
    });
    try {
      const action = createCliConnectedServiceAction({ credentials: fixture.credentials,
        serverId: 'work-home', serverHttpBaseUrl: home,
        resolveHeaders() { return { Authorization: `Bearer ${fixture.credentials.token}` }; },
        async callMachineAction(request) {
          machineRequests.push(request);
          return { status: 'described', service,
            descriptor: { id: 'openai-codex', title: 'Codex', authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'https://provider.example/oauth/callback', pkce: 'required', outcomeReconciliation: 'none' }] } },
            occurrenceId: 'occurrence-1', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
            accounts: [], operationTransport: { kind: 'v4' },
          };
        },
      });
      const args = { actionId: 'connectedServices.quota.refresh' as const, input: { account, machineId: 'work-machine' }, context: { surface: 'cli' as const, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const } } };
      expect(await action(args)).toEqual({ applied: true });
      expect(machineRequests).toEqual([{ machineId: 'work-machine', serverId: 'work-home', method: 'daemon.connectedAccounts.control.command',
        request: { v: 1, machineId: 'work-machine', command: { operation: 'describeService', service, requiredOperation: 'quota_refresh' } },
        authority: 'account_automation', authorization: undefined,
        context: { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' } },
        effectActionId: 'connectedServices.quota.refresh', exactMachine: true }]);
      expect(http).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://work.invalid/v4/connect/qualified/quotas/refresh', method: 'POST', data: { ref: account } }));
      noUsageObserved = true;
      await expect(action(args)).rejects.toMatchObject({ code: 'no_usage_observed' });
    } finally { await fixture.close(); }
  });

  it('persists a default through the real purpose row and qualified Agent catalog without rewriting unrelated preferences', async () => {
    const credentials: StoredCredentials = { token: 'purpose-default', encryption: null };
    const raw = { futureSetting: { retained: true },
      connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { codex: { v: 1,
        bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'old-default' } } } } },
      connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} } };
    let source: Readonly<Record<string, unknown>> = raw;
    let sourceVersion = 1;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://work.invalid',
      snapshot: { source: 'network', settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => true });
    let written: unknown;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: sourceVersion, content: { t: 'plain', v: source } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      if (url.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      throw new Error(`Unexpected HTTP request: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      expect(url).toBe('https://work.invalid/v1/account/entity-rows/connected-accounts/purposes');
      const request = ConnectedAccountCatalogRowMutationV1Schema.parse(body);
      expect(request.expectedRevision).toBe(1);
      expect(request.settingsMutation).toMatchObject({ expectedSettingsVersion: 1, content: { t: 'plain', v: {
        futureSetting: { retained: true }, connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
        connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
      } } });
      if (request.settingsMutation?.content?.t === 'plain') source = request.settingsMutation.content.v;
      sourceVersion = 2;
      if (request.content?.t === 'plain') written = request.content.v;
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2, settingsVersion: sourceVersion } };
    });
    const action = createCliConnectedServiceAction({ serverId: 'home',
      credentials, operationContext,
      resolveHeaders: () => ({ Authorization: 'Bearer purpose-default' }),
      callMachineAction: async () => { throw new Error('configuration_is_not_machine_rpc'); },
    });
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    await expect(action({
      actionId: 'connectedServices.pools.default.set',
      input: { group: { service, groupId: 'work-group' }, agentId: 'codex', makeDefault: true },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } },
    })).resolves.toEqual({ applied: true });
    expect(written).toMatchObject({ key: 'purposes', value: {
      bindings: [{ purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
        target: { kind: 'group', service, groupId: 'work-group' } }],
    } });
    expect(operationContext.readSnapshot()?.rawSettings).toEqual(source);
    expect(source).toEqual({ futureSetting: { retained: true },
      connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
      connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} } });
  });

  it.each(['plain', 'e2ee'] as const)('persists an Account-origin resource default in a %s Account without a Machine and refuses foreign authority', async mode => {
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(29) };
    const credentials: StoredCredentials = { token: 'account-purpose-owner', encryption: mode === 'e2ee' ? material : null };
    const storage = { mode, material: mode === 'e2ee' ? material : null };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
    const service = { pluginId: 'com.acme.account-purpose', localId: 'cloud-account' };
    const externalService = { pluginId: 'com.acme.external-service', localId: service.localId };
    const purpose = { consumer: { pluginId: service.pluginId, localId: 'read-cloud' }, purpose: 'cloud-api' };
    const target = { kind: 'account' as const, account: { service, accountId: 'owner-profile' } };
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: service.pluginId, version: '1.0.0',
      displayName: 'Account purpose', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
      hostAccess: { required: [{ id: 'cloud-api', capability: 'connectedAccounts', reason: 'Read cloud data',
        scope: { serviceRefs: ['cloud-account', externalService], operations: ['use'] } }], optional: [] },
      contributes: { actions: [{ id: 'read-cloud', title: 'Read cloud', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
        hostAccess: ['cloud-api'], execution: { target: 'account', account: { artifactId: 'account-main', exportName: 'activate' } } }],
        connectedAccountDescriptors: [{ id: service.localId, title: 'Cloud account', authentication: {
          defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' } }] }],
        } }] } });
    const packageAssets = createPackageAssetArchiveV1({ manifest, files: [] });
    if (!packageAssets) throw new Error('Account purpose fixture must have a valid empty Package Asset archive');
    const release = normalizePluginReleaseFactsV1({ ref: { pluginId: manifest.id, version: manifest.version },
      archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
      packageAssetArchive: packageAssets.descriptor });
    const externalManifest = PluginPortableReleaseManifestV1Schema.parse({ ...manifest, id: externalService.pluginId,
      hostAccess: { required: [], optional: [] }, contributes: { connectedAccountDescriptors: manifest.contributes.connectedAccountDescriptors } });
    const externalRelease = normalizePluginReleaseFactsV1({ ...release, ref: { pluginId: externalManifest.id, version: externalManifest.version },
      normalizedManifest: externalManifest });
    let enabled = true;
    let externalEnabled = true;
    let current = true;
    let writes = 0;
    let machineCalls = 0;
    let declarationReads = 0;
    let stored: ConnectedPurposeCatalogV1 = { v: 1, bindings: [] };
    const readIntentResponse = (selected = release) => PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1, hostingCapability: { enabled: false },
      intent: { pluginId: selected.ref.pluginId, desiredVersion: selected.ref.version,
        enabled: selected === release ? enabled : externalEnabled, offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
      release: selected, uiArtifacts: [], packageAssets: [] });
    readIntentResponse();
    readIntentResponse(externalRelease);
    const requests: Array<{ path: string; status: number }> = [];
    const server = Fastify();
    server.addHook('onResponse', async (request, reply) => { requests.push({ path: request.url, status: reply.statusCode }); });
    server.addHook('onRequest', async request => { expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`); });
    server.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async request => {
      const { pluginId } = PluginAvailabilityIntentReadActionInputV1Schema.parse(request.body);
      expect([manifest.id, externalManifest.id]).toContain(pluginId);
      declarationReads += 1;
      return readIntentResponse(pluginId === manifest.id ? release : externalRelease);
    });
    server.get('/v1/account/profile', async () => AccountProfileSchema.parse({ id: 'owner', connectedAccountsV4: [service, externalService].map(service => ({
      ref: { ...target.account, service }, status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationReady: true, configurationRevision: null, scopes: [] })),
      connectedAccountGroupsV4: [service, externalService].map(service => QualifiedConnectedAccountGroupV4Schema.parse({ v: 1,
        ref: { service, groupId: 'owner-group' }, incarnation: 'group-lifetime', displayName: null, policy: {},
        activeConnectedAccountId: target.account.accountId, generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, connectedAccountId: target.account.accountId, enabled: true, priority: 1, state: {}, createdAt: 1, updatedAt: 1 }] })) }));
    server.get('/v1/account/encryption/currentness', async () => ({ mode, version: 1, signingKeyFingerprint: mode === 'plain' ? null : 'signing',
      contentKeyFingerprint: mode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint), updatedAt: 1 }));
    server.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
    server.get('/v2/account/settings', async () => ({ version: 1, content: mode === 'plain' ? { t: 'plain', v: {} }
      : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: {}, randomBytes: nacl.randomBytes }) } }));
    server.get('/v2/account/settings/history', async () => ({ snapshots: [] }));
    server.get(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async () => ({ status: 'present', revision: writes + 1,
      content: sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...storage, record: { key: 'purposes', value: stored } }) }));
    server.post(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async request => {
      const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(request.body);
      expect(mutation.expectedRevision).toBe(writes + 1);
      if (mutation.content === null) throw new Error('Purpose default mutation must retain its catalog row');
      expect(mutation.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
      const opened = openConnectedAccountCatalogContentV1({ ...storage, key: 'purposes', content: mutation.content });
      if (opened.status !== 'opened' || opened.record.key !== 'purposes') throw new Error('Purpose row must open for its owning Account');
      stored = opened.record.value;
      writes += 1;
      return { status: 'updated', revision: writes + 1, cursor: writes + 1 };
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home, isCurrent: async () => current,
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } });
    const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: home, operationContext,
      resolveHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
      callMachineAction: async request => { expect(request).toMatchObject({ machineId: 'unavailable-machine', exactMachine: true });
        machineCalls += 1; throw new Error('Named Machine is unavailable'); } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action });
    const execute = (input: unknown) => executor.execute('connectedServices.purposes.default.set', input,
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        presentUserConfirmation: { actionId: 'connectedServices.purposes.default.set' } });
    try {
      const admitted = await execute({ purpose, target });
      expect(admitted, JSON.stringify({ admitted, declarationReads, writes, machineCalls, requests })).toMatchObject({ ok: true, result: { applied: true } });
      expect(stored.bindings).toEqual([{ purpose, target }]);
      expect(writes).toBe(1);
      expect(machineCalls).toBe(0);
      expect(declarationReads).toBe(1);
      expect(await execute({ machineId: 'unavailable-machine', purpose, target }))
        .toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
      expect(machineCalls).toBe(1);
      expect(declarationReads).toBe(1);
      const localGroup = { kind: 'group' as const, service, groupId: 'owner-group' };
      expect(await execute({ purpose, target: localGroup })).toMatchObject({ ok: true, result: { applied: true } });
      expect(stored.bindings).toEqual([{ purpose, target: localGroup }]);
      // A local descriptor reuses the consumer's selection; a foreign service
      // acquires exactly its own Account declaration without a registry scan.
      expect(declarationReads).toBe(2);
      const externalGroup = { ...localGroup, service: externalService };
      expect(await execute({ purpose, target: externalGroup })).toMatchObject({ ok: true, result: { applied: true } });
      expect(stored.bindings).toEqual([{ purpose, target: externalGroup }]);
      expect(declarationReads).toBe(4);
      externalEnabled = false;
      expect(await execute({ purpose, target: externalGroup })).toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
      externalEnabled = true;
      enabled = false;
      expect(await execute({ purpose, target })).toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
      enabled = true;
      expect(await execute({ purpose: { ...purpose, purpose: 'undeclared' }, target }))
        .toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
      expect(await execute({ purpose, target: { kind: 'account', account: { ...target.account, accountId: 'other-person-profile' } } }))
        .toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
      current = false;
      expect(await execute({ purpose, target })).toMatchObject({ ok: false });
      expect(writes).toBe(3);
    } finally { await server.close(); }
  });

  it.each(['resource', 'action'] as const)('admits %s purpose preferences only from the exact target daemon and active captured Account profile', async consumerKind => {
    const credentials: StoredCredentials = { token: 'resource-purpose', encryption: null };
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const purpose = { consumer: { pluginId: 'example.resource', localId: 'models' }, purpose: 'model' };
    const target = { kind: 'account' as const, account: { service, accountId: 'work' } };
    let enabled = true;
    let current = true;
    let writes = 0;
    let revisionSemantics: 'revisioned' | 'legacy_unfenced' = 'revisioned';
    const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.parse('csr_abcdefghijklmnopqrstuv');
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://resource-home.test',
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => current });
    // Validate boundary fixtures before admission so malformed setup cannot be mistaken for owner refusal.
    const readProfile = () => AccountProfileSchema.parse({ id: 'account', connectedAccountsV4: [{ ref: target.account, status: 'connected',
      authenticationModeId: 'manual', revisionSemantics, credentialRevision: revisionSemantics === 'revisioned' ? credentialRevision : null,
      configurationReady: true, configurationRevision: null, scopes: [] }], connectedAccountGroupsV4: [] });
    const described = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
      projection: { v: 2, generation: 1, familiesById: {},
        installedPackagesById: { 'example.resource': { id: 'example.resource', displayName: 'Resource', enabled: true,
          source: { kind: 'builtin', locator: 'example.resource' } } },
        ...(consumerKind === 'resource' ? {
          resourcesById: { models: { id: 'models', pluginId: 'example.resource', resourceKind: 'config', path: 'models.json',
            connectedAccountPurposes: [{ purpose: 'model', serviceRefs: [service] }] } },
        } : { actionsById: { models: { id: 'models', pluginId: 'example.resource', occurrenceId: 'source-occurrence', title: 'Discover',
          scopes: ['global'], surfaces: ['ui', 'agent', 'cli', 'mcp'], execution: { target: 'daemon' }, dangerLevel: 'safe',
          connectedAccountPurposes: [{ purpose: 'model', serviceRefs: [service] }] } } }),
      } });
    // HTTP and machine RPC are the only substituted boundaries; declaration, profile and catalog admission are real.
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      expect(request.url).toBe('https://resource-home.test/v1/account/profile');
      expect(request.headers).toMatchObject({ Authorization: 'Bearer resource-purpose' });
      return { status: 200, data: readProfile() };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      throw new Error(`Unexpected Resource purpose HTTP: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(url).toBe('https://resource-home.test/v1/account/entity-rows/connected-accounts/purposes');
      const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(body);
      expect(mutation.content).toMatchObject({ t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{ purpose, target }] } } });
      writes += 1;
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
    });
    const readProjection = () => DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ ...described,
      projection: { ...described.projection, installedPackagesById: {
        'example.resource': { ...described.projection.installedPackagesById['example.resource']!, enabled },
      } },
    });
    readProjection();
    const action = createCliConnectedServiceAction({ credentials, operationContext, serverId: 'resource-home',
      resolveHeaders: () => ({ Authorization: 'Bearer resource-purpose' }),
      callMachineAction: async request => {
        expect(request).toMatchObject({ machineId: 'resource-machine', serverId: 'resource-home',
          method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
          authority: 'present_user', context: { surface: 'cli', authority: 'present_user' },
          effectActionId: 'connectedServices.purposes.default.set', exactMachine: true });
        expect(DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.request)).toEqual({
          machineId: 'resource-machine', selection: 'connectedAccountAdmission',
        });
        return readProjection();
      },
    });
    const execute = () => action({ actionId: 'connectedServices.purposes.default.set',
      input: { machineId: 'resource-machine', purpose, target }, context: { surface: 'cli', authority: 'present_user' } });
    expect(await execute()).toEqual({ applied: true });
    expect(writes).toBe(1);
    revisionSemantics = 'legacy_unfenced';
    expect(await execute()).toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
    expect(writes).toBe(1);
    revisionSemantics = 'revisioned';
    enabled = false;
    expect(await execute()).toMatchObject({ ok: false, errorCode: 'connected_account_purpose_unavailable' });
    expect(writes).toBe(1);
    current = false;
    await expect(execute()).rejects.toMatchObject({ code: 'scope-retired' });
    expect(writes).toBe(1);
  });

  it.each(['complete', 'history-forbidden'] as const)('clears requester purpose and label rows only after definite connected-account revocation and reports %s maintenance', async maintenance => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'work-account' };
    const credentials: StoredCredentials = { token: 'review-custody', encryption: null };
    const raw = { futureSetting: { retained: true },
      connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { codex: { v: 1,
        bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: account.accountId } } } } },
      connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} } };
    let source: Readonly<Record<string, unknown>> = raw;
    let sourceVersion = 1;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://work.invalid',
      snapshot: { source: 'network', settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) }, isCurrent: async () => true });
    let purposes: ConnectedPurposeCatalogV1 = { v: 1, bindings: [{ purpose: {
      consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' }, target: { kind: 'account', account } }] };
    let presentation: ConnectedPresentationRecordV1 = { v: 1, entries: [{ v: 1, subject: { kind: 'account', account }, label: 'Work' }] };
    const writes: string[] = [];
    let response: unknown = { status: 'removalReviewRequired', account, resources: [] };
    let historyRead = false;
    // HTTP/settings persistence and daemon RPC are boundaries. The canonical
    // Action adapter and Account mutation owner stay real.
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      expect(new URL(url).origin).toBe('https://work.invalid');
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: sourceVersion,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: sourceVersion, content: { t: 'plain', v: source } } };
      if (url.endsWith('/v2/account/settings/history')) {
        historyRead = true;
        return maintenance === 'history-forbidden'
          ? { status: 403, data: { error: 'forbidden' } } : { status: 200, data: { snapshots: [] } };
      }
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'review-custody', connectedAccountsV4: [{ ref: account,
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        configurationReady: true, configurationRevision: null, scopes: [] }], connectedAccountGroupsV4: [] } };
      if (url.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: purposes } } } };
      if (url.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: presentation } } };
      if (url.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, entries: [] } } } };
      const historyAuthority = unrelatedHistoryAuthorityResponse(new URL(url).pathname);
      if (historyAuthority) return historyAuthority;
      throw new Error(`Unexpected HTTP request: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).origin).toBe('https://work.invalid');
      const availability = absentAccountPluginAvailabilityHttpResponse(url, body);
      if (availability) return availability;
      expect(response).toMatchObject({ status: 'revoked' });
      writes.push(new URL(url).pathname);
      if (url.endsWith('/connected-accounts/purposes')) {
        const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(body);
        expect(mutation.settingsMutation).toMatchObject({ expectedSettingsVersion: 1, content: { t: 'plain', v: {
          futureSetting: { retained: true }, connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
          connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
        } } });
        if (mutation.settingsMutation?.content?.t === 'plain') source = mutation.settingsMutation.content.v;
        sourceVersion = 2;
        if (mutation.content?.t === 'plain' && mutation.content.v.key === 'purposes') purposes = mutation.content.v.value;
      } else if (url.endsWith('/connected-metadata/presentation')) {
        presentation = (body as { content: { v: ConnectedPresentationRecordV1 } }).content.v;
      } else throw new Error(`Unexpected HTTP mutation: ${url}`);
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2,
        ...(url.endsWith('/connected-accounts/purposes') ? { settingsVersion: sourceVersion } : {}) } };
    });
    const action = createCliConnectedServiceAction({
      credentials, operationContext, serverId: 'work-home', serverHttpBaseUrl: 'https://work.invalid',
      resolveHeaders: () => ({ Authorization: 'Bearer review-custody' }),
      async callMachineAction(request) {
        expect(request).toMatchObject({ serverId: 'work-home', machineId: 'work-machine',
          method: 'daemon.connectedAccounts.control.command', request: { v: 1, machineId: 'work-machine',
            command: { operation: 'revokeAccount', account, cleanupGroupReferences: false } } });
        return response;
      },
    });
    const args = { actionId: 'connectedServices.accounts.revoke' as const,
      input: { account, machineId: 'work-machine', cleanupGroupReferences: false },
      context: { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } } };
    expect(await action(args)).toEqual(response);
    expect(historyRead).toBe(true);
    expect(writes).toEqual([]);
    expect(purposes.bindings).toHaveLength(1);
    expect(presentation.entries).toHaveLength(1);
    response = { status: 'revoked', account, remoteStatus: 'remoteRevoked' };
    expect(await action(args)).toMatchObject({ ...response as object,
      metadataCleanup: { status: maintenance === 'complete' ? 'complete' : 'cleanup-pending' } });
    expect(purposes.bindings).toEqual([]);
    expect(presentation.entries).toEqual([]);
    expect(writes).toEqual(['/v1/account/entity-rows/connected-accounts/purposes', '/v1/account/entity-rows/connected-metadata/presentation']);
    expect(operationContext.readSnapshot()?.rawSettings).toEqual(source);
    expect(source).toEqual({ futureSetting: { retained: true },
      connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
      connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} } });
  });

  it('captures the published credential revision before the shared revoke Ask without issuing a revoke', async () => {
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).origin).toBe('https://work.invalid');
      const availability = absentAccountPluginAvailabilityHttpResponse(url, body);
      if (availability) return availability;
      throw new Error(`Unexpected revision preparation POST: ${url}`);
    });
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'work-account' };
    const presentedRevision = 'csr_abcdefghijklmnopqrstuv';
    let currentRevision = presentedRevision;
    let nativeEffectIssued = false;
    const requests: unknown[] = [];
    const connectedServiceAction = createCliConnectedServiceAction({
      credentials: { token: 'boundary-token', encryption: null }, serverId: 'work-home', serverHttpBaseUrl: 'https://work.invalid',
      resolveHeaders() { throw new Error('revision_preparation_uses_daemon_profile_owner'); },
      async callMachineAction(request) {
        requests.push(request);
        const command = ConnectedAccountControlCommandRequestSchema.parse(request.request).command;
        if (command.operation === 'revokeAccount') {
          if (command.expectedCredentialRevision !== currentRevision) return { status: 'conflict', code: 'connect_credential_mutation_superseded' };
          nativeEffectIssued = true;
          return { status: 'revoked', account, remoteStatus: 'remoteUnsupported' };
        }
        return { status: 'described', service,
          descriptor: { id: 'openai-codex', title: 'Codex', authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'https://provider.example/oauth/callback', pkce: 'required', outcomeReconciliation: 'none' }] } },
          occurrenceId: 'occurrence-1', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
          accounts: [{ ref: account, status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
            configurationRevision: null, scopes: [], revisionSemantics: 'revisioned', credentialRevision: currentRevision }],
          operationTransport: { kind: 'v4' },
        };
      },
    });
    // The transport is substituted; the mounted CLI adapter and canonical
    // Action admission/approval preparation remain real.
    let reviewedInput: unknown;
    const createdApprovals: ApprovalRequest[] = [];
    let storedApproval: ApprovalRequest | null = null;
    const deps: Pick<ActionExecutorDeps, 'connectedServiceAction' | 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate' | 'isApprovalExecutionOriginCurrent'> = {
      connectedServiceAction,
      async approvalsCreate({ request }) { createdApprovals.push(request); storedApproval = request; reviewedInput = request.actionArgs; return { artifactId: 'credential-revoke-review' }; },
      async approvalsGet() { return storedApproval; },
      async approvalsUpdate({ request }) { storedApproval = request; return { ok: true }; },
      async isApprovalExecutionOriginCurrent() { return true; },
    };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    const input = { account, machineId: 'work-machine', cleanupGroupReferences: false };
    const context = { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
      serverId: 'work-home', actionRequestId: 'credential-review:1' };
    expect(await executor.execute('connectedServices.accounts.revoke', input, context)).toEqual({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'credential-revoke-review', actionId: 'connectedServices.accounts.revoke',
    } });
    expect(reviewedInput).toEqual({ ...input, expectedCredentialRevision: presentedRevision });
    expect(requests).toEqual([{ machineId: 'work-machine', serverId: 'work-home', method: 'daemon.connectedAccounts.control.command',
      request: { v: 1, machineId: 'work-machine', command: { operation: 'describeService', service, requiredOperation: 'credential_delete' } },
      authority: 'present_user', authorization: undefined,
      context: expect.objectContaining(context),
      effectActionId: 'connectedServices.accounts.revoke', exactMachine: true }]);
    expect(nativeEffectIssued).toBe(false);
    currentRevision = 'csr_zyxwvutsrqponmlkjihgfe';
    expect(await executor.execute('approval.request.decide', { artifactId: 'credential-revoke-review', decision: 'approve' }, {
      ...context, surface: 'ui', actionRequestId: 'credential-review:decision',
    })).toMatchObject({ ok: true, result: { status: 'failed', execution: {
      ok: false, errorCode: 'connect_credential_mutation_superseded',
    } } });
    expect(reviewedInput).toEqual({ ...input, expectedCredentialRevision: presentedRevision });
    expect(nativeEffectIssued).toBe(false);
    expect(requests.at(-1)).toMatchObject({ request: { command: { operation: 'revokeAccount', expectedCredentialRevision: presentedRevision } } });
    // One admission describe and one admitted revoke; replay must not re-prepare.
    expect(requests).toHaveLength(2);
    const initialApproval = createdApprovals[0];
    if (!initialApproval) throw new Error('Missing initial approval Artifact');
    storedApproval = { ...initialApproval, actionArgs: input };
    const beforeMissingRevisionReplay = requests.length;
    expect(await executor.execute('approval.request.decide', { artifactId: 'credential-revoke-review', decision: 'approve' }, {
      ...context, surface: 'ui', actionRequestId: 'credential-review:missing-revision',
    })).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale' } } });
    expect(requests).toHaveLength(beforeMissingRevisionReplay);
  });

  it.each([
    ['openai-codex', 'happier.agent.codex/openai-codex', 'openai-codex'],
    ['happier.agent.codex/openai-codex', 'happier.agent.codex/openai-codex', 'openai-codex'],
    ['acme.quota/openai-codex', 'acme.quota/openai-codex', 'acme.quota/openai-codex'],
  ])('preserves the %s service alias and existing debit key at the provider effect', async (serviceId, qualifiedServiceId, debitServiceId) => {
    const credentials = { token: 'boundary-test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } } satisfies StoredCredentials;
    const observed: unknown[] = [];
    const action = createCliConnectedServiceAction({ credentials, serverId: 'home-work', serverHttpBaseUrl: 'https://work.invalid',
      resolveHeaders() { throw new Error('quota_reset_is_not_http'); },
      async callMachineAction() { throw new Error('quota_reset_requires_original_action'); },
      async consumeRecoveryCredit({ request, sessionId }) {
        observed.push({ request, sessionId });
        return { ok: false, errorCode: 'reset_unavailable', error: 'reset_unavailable' };
      },
    });
    const input = { machineId: 'machine-work', sessionId: 'session-work', serviceId, profileId: 'account-work', providerCreditId: 'credit-1', sourceSnapshotFetchedAtMs: 10 };
    expect(await action({ actionId: 'connectedServices.quota.reset', input, context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } }))
      .toEqual({ ok: false, errorCode: 'reset_unavailable', error: 'reset_unavailable' });
    expect(observed).toEqual([{ sessionId: 'session-work', request: {
      serviceId: qualifiedServiceId, profileId: input.profileId, providerCreditId: input.providerCreditId,
      idempotencyKey: buildRecoveryCreditConsumeIdempotencyKey({ ...input, serviceId: debitServiceId }),
    } }]);
  });
});
