import { readActiveMachineId, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { matchesApprovalRequestInput } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createApprovalRequestArtifact } from '@happier-dev/protocol/approvals/creation';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { ActionDefinitionV1, ApprovalRequest } from '@happier-dev/protocol';
import { createCliApprovalsArtifactStore } from './artifactStore';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSavedSecretCatalogFingerprintV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountSettingsSchema, FeaturesResponseSchema, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { createCliActionExecutorFromCredentials } from '../createCliActionExecutorFromCredentials';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { createConfidentialActionInputsExecutor, createConfidentialSecretFillExecutor } from '@/daemon/surfaces/confidentialSecretFill';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { configuration, reloadConfiguration } from '@/configuration';
import { removeStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { join } from 'node:path';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }));
// Only authenticated HTTP/storage is substituted: codecs, approval transitions and Artifact CAS remain real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, http) };
});
// The listener is an OS boundary; daemon startup and its executor composition remain real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));

const request = { serverId: 'home', sessionId: 'session', machineId: 'machine', purpose: 'Sign in',
  browserSessionId: 'session', viewId: 'view', tabId: 'tab', frameId: 'frame',
  documentId: 'document', navigationGeneration: 1, origin: 'https://example.test',
  field: { fieldId: '41', focusId: '41', locator: '#password' } } as const;

afterEach(resetActiveAccountSettingsSnapshotForTests);

describe('confidential continuation Artifact custody', () => {
  it.each([
    { registrationKind: 'credential fallback', settlement: { status: 'filled', code: 'filled' } },
    { registrationKind: 'installed Machine owner', settlement: { status: 'filled', code: 'filled' } },
    { registrationKind: 'daemon startup owner', settlement: { status: 'filled', code: 'filled' } },
    { registrationKind: 'daemon startup owner', settlement: { status: 'refused', code: 'target_changed' } },
  ] satisfies readonly { registrationKind: string; settlement: SecretFillSettlementV1 }[])(
    'retains $settlement.code through Action → Ask → $registrationKind continuation → Artifact read', async ({ registrationKind, settlement: targetSettlement }) => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN',
      'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'HAPPIER_ACCOUNT_SETTINGS_MODE', 'HAPPIER_ACTIONS_SETTINGS_V1']);
    try {
      await withTempDir('happier-private-approval-production-', async homeDir => {
        const endpoint = 'https://private-approval-home.example.test';
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint,
          HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
          HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto', HAPPIER_ACTIONS_SETTINGS_V1: undefined });
        reloadConfiguration();
        const serverId = configuration.activeServerId;
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'alice',
          provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
        await writeStoredCredentialsForServerId(serverId, credentials);
        await updateMachineRegistration(() => ({ machineId: 'machine' }), serverId);
        expect(await readActiveMachineId()).toBe('machine');
        const scopeKey = resolveAccountSettingsScopeKeyForToken(token)!;
        const settings = AccountSettingsSchema.parse({});
        setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, loadedAtMs: 1,
          settingsVersion: 1, settingsSecretsReadKeys: [], settings });
        const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_private_approval' } } });
        const sessionId = 'c123456789012345678901234';
        const session = { ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain',
          metadata: JSON.stringify({ machineId: 'machine' }) };
        const reviewedRequest = { serverId, sessionId, machineId: 'machine', purpose: 'Sign in',
          browserSessionId: sessionId, viewId: 'view', tabId: 'tab', frameId: 'frame',
          documentId: 'document', navigationGeneration: 1, origin: 'https://example.test',
          field: { fieldId: '41', focusId: '41', locator: '#password' } };
        const rows = new Map<string, { header: Record<string, unknown>; body: string; access: string }>();
        const ask = await createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), approvalsCreate: async ({ request }) => {
          return createApprovalRequestArtifact({ request, accountId: 'alice',
            newId: () => 'unused', read: async id => rows.get(id) ?? null,
            create: async (id, header, body) => { rows.set(id, { header, body, access: 'owner' }); },
          });
        } }).execute('browser.automation.secret.fill', reviewedRequest, {
          surface: registrationKind === 'daemon startup owner' ? 'ui' : 'agent',
          authority: registrationKind === 'daemon startup owner' ? 'present_user' : 'account_automation', serverId, serverIdentityId: 'srv_private_approval',
          defaultSessionId: sessionId, defaultSessionMachineId: 'machine', runtimeAccountId: 'alice',
          ...(registrationKind === 'daemon startup owner'
            ? { externalActionTarget: { kind: 'machine' as const, machineId: 'machine' } } : {}),
          actionRequestId: 'request', actionCaller: { kind: 'host' },
        });
        expect(rows.size).toBe(1);
        const [artifactId, row] = [...rows.entries()][0]!;
        expect(ask).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(row.body));
        let record = { id: artifactId, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          header: encodePlainArtifactStoredContent(row.header),
          body: encodePlainArtifactStoredContent({ body: row.body }),
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
        vi.stubGlobal('fetch', async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/v1/features') || url.endsWith('/v1/features/authenticated')) return new Response(JSON.stringify(features), { status: 200 });
          if (url.endsWith('/v1/account/encryption/currentness')) return new Response(JSON.stringify(currentness), { status: 200 });
          throw new Error('Unexpected Home fetch boundary');
        });
        http.get.mockImplementation(async (url: string) => {
          if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'alice' } };
          if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
          if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
          if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
          if (url.endsWith('/v1/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: settings } } };
          if (url.includes(`/v1/artifacts/${artifactId}`)) return { status: 200, data: { ...record } };
          throw new Error('Unexpected Home HTTP boundary');
        });
        http.request.mockImplementation(async ({ url, method }: { url: string; method: string }) => {
          if (method === 'POST' && url.endsWith(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)) return { status: 200, data: { tokens: [] } };
          throw new Error('Unexpected Home HTTP request boundary');
        });
        http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
          if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) return { status: 409, data: { success: false, error: 'version-mismatch' } };
          record = { ...record, header: input.header, body: input.body, headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
          return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
        });
        const isOriginCurrent = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials,
          machineId: 'machine', serverId, serverApiUrl: endpoint,
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) });
        expect(await isOriginCurrent?.({ origin: approval.executionOriginV1, request: approval }),
          JSON.stringify(approval.executionOriginV1)).toBe(true);
        let effects = 0;
        const value = 'PRIVATE-DEFAULT-REGISTRATION-D26';
        const api = createConnectedServiceCredentialApi(credentials);
        const trustedProducer = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'alice', serverId, machineId: 'machine',
          readHostIdentity: createCurrentMachineExecutionOriginContextResolver({ serverUrl: endpoint, resolveCurrentMachineId: () => 'machine' }),
          readAccountMode: async signal => {
            const mode = await api.getAccountEncryptionMode({ refresh: true, signal });
            if (mode === 'unknown') throw new Error('Account mode unavailable');
            return mode;
          },
          // Only the actual native OS preparation/delivery boundary is substituted.
          prepareTarget: async () => targetSettlement.status === 'refused' ? targetSettlement : ({ nativeObservation: 'not_observable',
            fill: async (bytes) => {
              expect(Buffer.from(bytes).toString()).toBe(value); effects += 1;
              return targetSettlement;
            }, finish: async () => {} }),
        });
        const startup = registrationKind === 'daemon startup owner'
          ? await createRequesterSessionControlRuntimeFixture({ happyHomeDir: homeDir,
            activeServerDir: configuration.activeServerDir, serverId, serverHttpBaseUrl: endpoint,
            machineId: 'machine', custodianAccountId: 'alice', credentials,
            connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
            registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: new Map(), getRequester: () => null,
            resolveQualifiedConnectedAccountV4Support: () => 'advertised',
            startup: { resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_private_approval' }) } })
          : undefined;
        const uninstall = installDaemonMachineAdmissionTransport({ serverId,
          transport: async () => { throw new Error('Session input is not part of confidential delivery'); }, confidentialSecretFill: trustedProducer });
        let machineRegistration: ReturnType<typeof registerMachineRpcHandlers> | undefined;
        try {
          const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
            authorizeRequest: input => authorizeMachineRpcRequest(input, { machineId: 'machine', resolveCustodianAccountId: async () => 'alice',
              resolveInstallationId: () => 'installation', verifyMachineAdmission: async () => true }) });
          if (startup && !startup.runtime.externalActionIngressOwner) throw new Error('Daemon startup did not produce its real Action ingress');
          if (registrationKind !== 'credential fallback') {
            const executor = startup?.runtime.externalActionIngressOwner?.executor ?? createCliActionExecutorFromCredentials({ credentials, serverId,
              serverIdentityId: 'srv_private_approval', serverApiUrl: endpoint, machineId: 'machine',
              pluginActionExecutionOwner: 'current_process',
              actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}), getAccountSettings: () => settings },
              isApprovalExecutionOriginCurrent: isOriginCurrent });
            machineRegistration = registerMachineRpcHandlers({ rpcHandlerManager: rpc,
              handlers: { spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
                stopSession: async () => true, requestShutdown: () => {} },
              deps: { currentMachineId: 'machine', externalAction: {
                receivingCustody: testAccountActionCustody,
                machineId: 'machine', currentServerId: serverId, executor,
                resolveAccountId: async () => 'alice', resolveInstallationId: () => 'installation',
                // Home authorization is the network boundary; the installed Action/approval path is real.
                verifyExecutionAuthorization: async () => true, resolveTarget: async ({ target }) => target ?? null,
              } } });
          } else registerApprovalRpcHandlers({ rpcHandlerManager: rpc });
          const beforeForeign = { ...record };
          http.get.mockClear();
          http.post.mockClear();
          const foreign = await rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`,
            callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice',
              machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
            params: { v: 1, artifactId, requestId: 'request', actionId: 'browser.automation.secret.fill', request: reviewedRequest,
              choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false } });
          expect(foreign).toEqual({ status: 'refused', code: 'target_unavailable' });
          expect(http.get.mock.calls.filter(([url]) => String(url).includes('/v1/artifacts/'))).toEqual([]);
          expect(http.post.mock.calls.filter(([url]) => String(url).includes('/v1/artifacts/'))).toEqual([]);
          expect(record).toEqual(beforeForeign);
          expect(effects).toBe(0);
          const settlement = await rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`,
            callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'alice', custodianAccountId: 'alice',
              machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
            params: { v: 1, artifactId, requestId: 'request', actionId: 'browser.automation.secret.fill', request: reviewedRequest,
              choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false } });
          expect(settlement).toEqual(targetSettlement);
          expect(effects).toBe(targetSettlement.status === 'refused' ? 0 : 1);
          const stored = await createCliApprovalsArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' })
            .approvalsGet({ artifactId, serverId });
          expect(stored, 'The private executor must retain its typed receipt instead of approval_not_found').not.toBeNull();
          expect(stored?.execution).toMatchObject(targetSettlement.status === 'filled'
            ? { ok: true, result: targetSettlement } : { ok: false, errorCode: targetSettlement.code, error: targetSettlement.code });
          expect(JSON.stringify(stored)).not.toContain(value);
          expect(ApprovalRequestV2Schema.parse(stored).actionArgs).toEqual(reviewedRequest);
          expect(ApprovalRequestV2Schema.parse(stored).executionOriginV1).toEqual(approval.executionOriginV1);
        } finally { await machineRegistration?.dispose(); uninstall(); await startup?.dispose(); }
      });
    } finally { vi.unstubAllGlobals(); env.restore(); reloadConfiguration(); }
  });
  it.each([
    { name: 'same Home', localHome: 'home', hostIdentity: 'srv_verified_home', identitySource: 'bound', mode: 'plain', code: 'filled' },
    { name: 'unstamped Home origin', localHome: 'home', hostIdentity: 'srv_verified_home', identitySource: 'bound', mode: 'plain', code: 'filled', unstampedOrigin: true },
    { name: 'portable Home alias', localHome: 'local-home', hostIdentity: 'srv_verified_home', identitySource: 'bound', mode: 'plain', code: 'filled' },
    { name: 'different Home despite caller identity', localHome: 'local-home', hostIdentity: 'srv_different_home', identitySource: 'bound', mode: 'plain', code: 'approval_changed' },
    { name: 'authenticated Home identity', localHome: 'local-home', hostIdentity: 'srv_verified_home', identitySource: 'features', mode: 'plain', code: 'filled' },
    { name: 'authenticated different Home despite caller identity', localHome: 'local-home', hostIdentity: 'srv_different_home', identitySource: 'features', mode: 'plain', code: 'approval_changed' },
    { name: 'changed Account mode', localHome: 'home', hostIdentity: 'srv_verified_home', identitySource: 'bound', mode: 'e2ee', code: 'saved_secret_mode_incompatible' },
    { name: 'uncertain issued delivery is not retried', localHome: 'home', hostIdentity: 'srv_verified_home', identitySource: 'bound', mode: 'plain', code: 'delivery_unknown' },
  ] as const)('consumes the credential-backed private RPC through the installed trusted producer: $name', async scenario => {
    const { localHome, hostIdentity, identitySource, mode, code } = scenario;
    let created: ApprovalRequest | null = null;
    await createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), approvalsCreate: async ({ request }) => {
      created = request; return { artifactId: 'approval' };
    } }).execute('browser.automation.secret.fill', request, {
      surface: 'agent', authority: 'account_automation', serverId: 'home',
      ...('unstampedOrigin' in scenario ? {} : { serverIdentityId: 'srv_verified_home' }),
      defaultSessionId: 'session', defaultSessionMachineId: 'machine', actionRequestId: 'request', actionCaller: { kind: 'host' },
    });
    const approval = ApprovalRequestV2Schema.parse(created);
    let record = { id: 'approval', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: url.endsWith('/encryption') ? { mode: 'plain', updatedAt: 1 } : { ...record } }));
    http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
      if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) {
        return { status: 409, data: { success: false, error: 'version-mismatch' } };
      }
      record = { ...record, header: input.header, body: input.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'alice',
      fixture: `${localHome}-${mode}-${hostIdentity}`,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null,
      credentialProvenance: 'stored_session' as const };
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token)!;
    const settings = AccountSettingsSchema.parse({});
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, loadedAtMs: 1,
      settingsVersion: 1, settingsSecretsReadKeys: [], settings });
    const value = 'PRIVATE-REAL-WRAPPER-D26';
    const physicalBytes: Uint8Array[] = [];
    let effects = 0;
    const trustedProducer = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'alice',
      serverId: localHome, machineId: 'machine', readHostIdentity: async () => ({ machineId: 'machine', serverIdentityId: hostIdentity }),
      readAccountMode: async () => mode,
      // Native preparation and delivery are the OS boundary; the trusted executor and materializer remain real.
      prepareTarget: async ({ request: reviewed }) => {
        expect(reviewed).toEqual(request);
        return { nativeObservation: 'not_observable',
          fill: async (bytes) => {
            expect(Buffer.from(bytes).toString()).toBe(value);
            physicalBytes.push(bytes); effects += 1;
            if (code === 'delivery_unknown') throw new Error(value);
            return { status: 'filled', code: 'filled' };
          }, finish: async () => {} };
      },
    });
    const uninstall = installDaemonMachineAdmissionTransport({ serverId: localHome,
      transport: async () => { throw new Error('Session input is not part of confidential delivery'); }, confidentialSecretFill: trustedProducer });
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId: localHome, serverApiUrl: 'https://verified-home.example.test',
        ...(identitySource === 'bound' ? { serverIdentityId: hostIdentity } : {}),
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
          features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: hostIdentity } } }) }),
        machineId: 'machine', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}), getAccountSettings: () => settings },
        // The stored origin's authorization is a genuine Home boundary, not an internal constructor.
        isApprovalExecutionOriginCurrent: async () => true });
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
        authorizeRequest: input => authorizeMachineRpcRequest(input, { machineId: 'machine',
          resolveCustodianAccountId: async () => 'alice', resolveInstallationId: () => 'installation', verifyMachineAdmission: async () => true }) });
      registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor.bindInvocation(new AbortController().signal) });
      const result = await rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`,
        callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'alice', custodianAccountId: 'alice',
          machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
        params: { v: 1, artifactId: 'approval', requestId: 'request', actionId: 'browser.automation.secret.fill', request,
          choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false } });
      expect(result).toEqual({ status: code === 'filled' ? 'filled' : code === 'delivery_unknown' ? 'unknown' : 'refused', code });
      expect(effects).toBe(code === 'filled' || code === 'delivery_unknown' ? 1 : 0);
      if (code === 'approval_changed') {
        expect(await executor.continueConfidentialApprovalRequest({ v: 1, artifactId: 'approval', requestId: 'request',
          actionId: 'browser.automation.secret.fill', request, choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false },
        { authority: 'present_user', surface: 'rpc', serverIdentityId: 'srv_verified_home',
          runtimeAccountId: 'alice', verifyMachineAdmissionCurrent: async () => true }))
          .toEqual({ ok: false, errorCode: 'approval_stale', error: 'approval_stale' });
        expect(effects).toBe(0);
      }
      expect(physicalBytes.every(bytes => bytes.every(byte => byte === 0))).toBe(true);
      expect(JSON.stringify(record)).not.toContain(value);
      const stored = await createCliApprovalsArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' })
        .approvalsGet({ artifactId: 'approval', serverId: 'home' });
      expect(ApprovalRequestV2Schema.parse(stored).actionArgs).toEqual(request);
      expect(JSON.stringify(stored)).not.toContain(value);
      expect(ApprovalRequestV2Schema.parse(stored).executionOriginV1).toEqual(approval.executionOriginV1);
    } finally { uninstall(); }
  });
  it.each([
    { name: 'global canonical Home', localHome: 'srv_verified_home', sessionId: undefined },
    { name: 'unstamped Home origin', localHome: 'srv_verified_home', sessionId: undefined, unstampedOrigin: true },
    { name: 'global portable Home alias', localHome: 'local-home', sessionId: undefined },
    { name: 'global browser and daemon Home aliases differ', localHome: 'daemon-home', answerHome: 'browser-home', sessionId: undefined },
    { name: 'Session portable Home alias', localHome: 'local-home', sessionId: 'c123456789012345678901234' },
  ])('approves private declared Action inputs without changing the reviewed binding: $name', async ({ localHome, answerHome, sessionId, unstampedOrigin }) => {
    const definition: ActionDefinitionV1 = {
      kindVersion: 1, id: 'com.acme.credentials/actions/connect', title: 'Connect', description: 'Connect service',
      safety: 'safe', placements: [], slash: null, bindings: null, examples: null,
      surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true, api: false, plugin: true },
      inputHints: { fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }] },
      inputSchema: { type: 'object' },
    };
    const reviewed = { action: { pluginId: 'com.acme.credentials', localId: 'connect' }, input: {} };
    let created: ApprovalRequest | null = null;
    expect(await createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: () => [definition],
      approvalsCreate: async ({ request }) => { created = request; return { artifactId: 'approval' }; },

    }).execute('action.invoke', reviewed, { surface: 'ui', authority: 'present_user',
      serverId: 'srv_verified_home', ...(unstampedOrigin ? {} : { serverIdentityId: 'srv_verified_home' }), defaultSessionId: sessionId,
      defaultSessionMachineId: 'machine', actionRequestId: 'request', actionCaller: { kind: 'host' },
      externalActionTarget: sessionId ? { kind: 'session', sessionId } : { kind: 'machine', machineId: 'machine' },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const approval = ApprovalRequestV2Schema.parse(created);
    expect(approval.executionOriginV1.target).toEqual(sessionId ? { kind: 'session', sessionId } : { kind: 'machine', machineId: 'machine' });
    let record = { id: 'approval', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
      if (sessionId && url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: {
        ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine' }) } } };
      return { status: 200, data: url.endsWith('/encryption') ? { mode: 'plain', updatedAt: 1 } : { ...record } };
    });
    http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
      if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) {
        return { status: 409, data: { success: false, error: 'version-mismatch' } };
      }
      record = { ...record, header: input.header, body: input.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'alice',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token)!;
    const settings = AccountSettingsSchema.parse({});
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, loadedAtMs: 1,
      settingsVersion: 1, settingsSecretsReadKeys: [], settings });
    const value = 'PRIVATE-DECLARED-ACTION-ONCE-1103';
    let effects = 0;
    const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
      serverId: localHome, serverIdentityId: 'srv_verified_home', serverApiUrl: 'https://verified-home.example.test',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_verified_home' } } }) }),
      machineId: 'machine', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}), getAccountSettings: () => settings },
      listContributedActionDefinitions: () => [definition],
      confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'alice',
        serverId: localHome, machineId: 'machine', readAccountMode: async () => 'plain',
        readHostIdentity: async () => ({ machineId: 'machine', serverIdentityId: 'srv_verified_home' }) }),
      // Home authorization and the contributed effect are external boundaries; admission, materialization and storage stay real.
      isApprovalExecutionOriginCurrent: async () => true,
      invokeContributedAction: async ({ input }) => {
        expect(input).toEqual({ token: value });
        effects++;
        return { ok: true, result: { connected: true } };
      },
    });
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, { machineId: 'machine',
        resolveCustodianAccountId: async () => 'alice', resolveInstallationId: () => 'installation', verifyMachineAdmission: async () => true }) });
    registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor.bindInvocation(new AbortController().signal) });
    const answer = (request: typeof reviewed) => rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`,
      callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'alice', custodianAccountId: 'alice',
        machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      params: { v: 1, kind: 'action_inputs', artifactId: 'approval', requestId: 'request', actionId: 'action.invoke', request,
        serverId: answerHome ?? localHome, machineId: 'machine', accountEncryptionMode: 'plain',
        choices: [{ path: 'input.token', choice: { kind: 'once', value } }] } });
    const store = createCliApprovalsArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    expect(await answer({ ...reviewed, input: { destination: 'changed' } })).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId: 'approval', serverId: localHome })).status).toBe('open');
    expect(effects).toBe(0);
    expect(await answer(reviewed)).toEqual({ ok: true, result: { connected: true } });
    expect(await answer(reviewed)).toEqual({ ok: true, result: { connected: true } });
    expect(effects).toBe(1);
    const stored = ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId: 'approval', serverId: localHome }));
    expect(stored.status).toBe('executed');
    // A finished request keeps the digest of what was reviewed, not the operands.
    expect(stored.actionArgs).toBeNull();
    expect(matchesApprovalRequestInput(stored, reviewed)).toBe(true);
    expect(matchesApprovalRequestInput(stored, { ...reviewed, input: { destination: 'changed' } })).toBe(false);
    expect(stored.executionOriginV1).toEqual(approval.executionOriginV1);
    expect(JSON.stringify(stored)).not.toContain(value);
    expect(JSON.stringify(record)).not.toContain(value);
  });
  it('finishes the admitted private fill when the deciding human grant changes during preparation', async () => {
    let created: ApprovalRequest | null = null;
    const creator = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), approvalsCreate: async ({ request }) => {
      created = request; return { artifactId: 'approval' };
    } });
    await creator.execute('browser.automation.secret.fill', request, { surface: 'agent', authority: 'account_automation',
      serverId: 'home', defaultSessionId: 'session', defaultSessionMachineId: 'machine', actionRequestId: 'request',
      actionCaller: { kind: 'host' } });
    const approval = ApprovalRequestV2Schema.parse(created);
    let record = { id: 'approval', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    http.get.mockImplementation(async () => ({ status: 200, data: { ...record } }));
    http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
      if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) {
        return { status: 409, data: { success: false, error: 'version-mismatch' } };
      }
      record = { ...record, header: input.header, body: input.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    let decidingHumanCurrent = true;
    let effects = 0;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...store, isApprovalExecutionOriginCurrent: async () => true,
      // This port is the physical OS delivery boundary. Its awaited preparation
      // retires the deciding human's Home grant; the stored origin remains current.
      confidentialSecretFill: async ({ isCurrent }) => {
        await Promise.resolve();
        decidingHumanCurrent = false;
        if (!await isCurrent()) return { status: 'refused', code: 'approval_changed' };
        effects += 1;
        return { status: 'filled', code: 'filled' };
      } });
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, {
        machineId: 'machine', resolveCustodianAccountId: async () => 'alice', resolveInstallationId: () => 'installation',
        // Current Home admission is the external authorization boundary.
        verifyMachineAdmission: async () => decidingHumanCurrent,
      }) });
    registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor });
    const value = 'REVOKED-HUMAN-PRIVATE-D26';
    const result = await rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`,
      callerAuthority: 'present_user', machineAdmission,
      params: { v: 1, artifactId: 'approval', requestId: 'request', actionId: 'browser.automation.secret.fill', request,
        choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false } });
    expect(result).toEqual({ status: 'filled', code: 'filled' });
    expect(effects).toBe(1);
    expect(JSON.stringify(record)).not.toContain(value);
  });
  it('uses the real approval transition and HTTP revision CAS to issue only one concurrent effect', async () => {
    let created: ApprovalRequest | null = null;
    const creator = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), approvalsCreate: async ({ request }) => {
      created = request; return { artifactId: 'approval' };
    } });
    await creator.execute('browser.automation.secret.fill', request, { surface: 'agent', authority: 'account_automation',
      serverId: 'home', defaultSessionId: 'session', defaultSessionMachineId: 'machine', actionRequestId: 'request',
      actionCaller: { kind: 'host' } });
    const approval = ApprovalRequestV2Schema.parse(created);
    let record = { id: 'approval', ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    http.get.mockImplementation(async () => ({ status: 200, data: { ...record } }));
    http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
      if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) {
        return { status: 409, data: { success: false, error: 'version-mismatch' } };
      }
      record = { ...record, header: input.header, body: input.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    let effects = 0;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...store, isApprovalExecutionOriginCurrent: async () => true,
      confidentialSecretFill: async ({ isCurrent }) => {
        expect(await isCurrent()).toBe(true);
        effects += 1;
        return { status: 'filled', code: 'filled' };
      } });
    const value = 'CONCURRENT-PRIVATE-D26';
    const continuation = { v: 1, artifactId: 'approval', requestId: 'request', actionId: 'browser.automation.secret.fill', request,
      choice: { kind: 'once', value }, accountEncryptionMode: 'plain', submit: false } as const;
    const results = await Promise.all([0, 1].map(() => executor.continueConfidentialApprovalRequest(continuation,
      { serverId: 'home', authority: 'present_user' })));
    expect(results.some(result => result.ok)).toBe(true);
    expect(effects).toBe(1);
    expect(JSON.stringify(record)).not.toContain(value);
    expect(await executor.continueConfidentialApprovalRequest(continuation, { serverId: 'home', authority: 'present_user' }))
      .toEqual({ ok: true, result: { status: 'filled', code: 'filled' } });
    expect(effects).toBe(1);
  });
  it.each(['alice', undefined])('keeps the deciding actor independent of the stored requester for saved material: %s', async runtimeAccountId => {
    let created: ApprovalRequest | null = null;
    await createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), approvalsCreate: async ({ request }) => {
      created = request; return { artifactId: 'approval' };
    } }).execute('browser.automation.secret.fill', request, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'alice',
      defaultSessionId: 'session', defaultSessionMachineId: 'machine', actionRequestId: 'request', actionCaller: { kind: 'host' },
    });
    const approval = ApprovalRequestV2Schema.parse(created);
    expect(approval.executionOriginV1.accountId).toBe('alice');
    let record = { id: 'approval', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const value = 'PRIVATE-SAVED-DECIDING-ACTOR-D26';
    const ref = formatSharedSavedSecretRefV1('personal');
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname === SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1
      ? { resources: [{ resourceId: 'personal', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'personal', mode: 'plain',
          content: { v: 1, name: 'Password', kind: 'password', value } }),
        entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Password', kind: 'password', ownerAccountId: 'alice',
          revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] }
      : { ...record } }));
    http.post.mockImplementation(async (_url: string, input: { header: string; body: string; expectedHeaderVersion: number; expectedBodyVersion: number }) => {
      if (input.expectedHeaderVersion !== record.headerVersion || input.expectedBodyVersion !== record.bodyVersion) {
        return { status: 409, data: { success: false, error: 'version-mismatch' } };
      }
      record = { ...record, header: input.header, body: input.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'alice',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
    onTestFinished(() => removeStoredCredentialsForServerId(configuration.activeServerId));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({
      features: { sharing: { enabled: true, savedSecrets: { enabled: true } } } })));
    onTestFinished(() => { vi.mocked(globalThis.fetch).mockRestore(); });
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token)!;
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, loadedAtMs: 1,
      settingsVersion: 1, settingsSecretsReadKeys: [], settings: AccountSettingsSchema.parse({}) });
    let effects = 0;
    const consumer = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'alice',
      serverId: 'home', machineId: 'machine', readAccountMode: async () => 'plain',
      prepareTarget: async () => ({ nativeObservation: 'not_observable',
        fill: async (bytes) => {
          expect(Buffer.from(bytes).toString()).toBe(value); effects += 1;
          return { status: 'filled', code: 'filled' };
        }, finish: async () => {} }),
    });
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...store, isApprovalExecutionOriginCurrent: async () => true,
      confidentialSecretFill: consumer });
    expect(await executor.continueConfidentialApprovalRequest({ v: 1, artifactId: 'approval', requestId: 'request',
      actionId: 'browser.automation.secret.fill', request, choice: { kind: 'saved', ref, revision: 1,
        fingerprint: formatSavedSecretCatalogFingerprintV1({ ref, source: 'shared_resource', revision: 1 }) },
      accountEncryptionMode: 'plain', submit: false }, { authority: 'present_user', surface: 'rpc', serverId: 'home',
      runtimeAccountId, verifyMachineAdmissionCurrent: async () => true }))
      .toEqual(runtimeAccountId ? { ok: true, result: { status: 'filled', code: 'filled' } }
        : { ok: false, errorCode: 'saved_secret_forbidden', error: 'saved_secret_forbidden' });
    expect(effects).toBe(runtimeAccountId ? 1 : 0);
    expect(JSON.stringify(record)).not.toContain(value);
    const stored = await store.approvalsGet({ artifactId: 'approval', serverId: 'home' });
    expect(ApprovalRequestV2Schema.parse(stored).executionOriginV1).toEqual(approval.executionOriginV1);
  });
});
