import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios, { AxiosError, CanceledError } from 'axios';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionSchemaV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { LookupAddress, LookupAllOptions } from 'node:dns';
import * as dnsPromises from 'node:dns/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema,
  ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createCliProviderConnectionsStore, createCliProviderConnectionsStoreForOperation } from './catalogStore';
import { refreshActiveProviderConnectionsCatalog, refreshDemandedActiveProviderConnectionsCatalog } from './hydrate';
import { createCliProviderActionExecuteV1, prepareCliProviderActionInput } from '@/session/actions/cliActionDeps/createCliProviderActionDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { CustomProviderTemplateV1Schema } from '@happier-dev/protocol/providers/connections/customTemplateV1';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions/v1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { createCliAccountProviderActionExecuteV1 } from '@/providers/connections/accountActions';
import * as persistence from '@/persistence';
import { prepareProviderConnectionsCatalogForCli, refreshProviderConnectionsCatalogForCli } from './hydrate';
import { logger } from '@/ui/logger';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';

import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { DEEPSEEK_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/deepseek/src/provider/contribution';
import { OPENROUTER_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/openrouter/src/provider/contribution';
import { PLUGIN_MANIFEST as VERCEL_GATEWAY_MANIFEST } from '../../../../../packages/plugins/vercel-ai-gateway/src/manifest';
import { VERCEL_GATEWAY_ACCOUNT_PURPOSE, VERCEL_GATEWAY_PROVIDER_IDENTITY } from '../../../../../packages/plugins/vercel-ai-gateway/src/provider/contribution';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';

vi.mock('node:dns/promises', async importOriginal => {
  const real = await importOriginal<typeof dnsPromises>();
  return { ...real, lookup: vi.fn(real.lookup) };
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([{}, { connectionId: 'pc_saved' }])('keeps the Home sign-in refusal on Account Provider Describe (%j)', async input => {
  const credentials = { token: 'expired-provider-fixture', encryption: null };
  const serverHttpBaseUrl = 'https://provider-home.invalid';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl,
    isCurrent: async () => true });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(url).toBe(`${serverHttpBaseUrl}/v1/account/entity-rows/provider-connections`);
    return { status: 401, data: { error: 'invalid_token' } };
  });
  const providerActionExecute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute });

  await expect(executor.execute('providers.connections.describe', input, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
  })).resolves.toMatchObject({ ok: false, errorCode: 'not_authenticated',
    failureCause: { errorCode: 'not_authenticated', httpStatus: 401 } });
});

it.each(['available', 'census-unavailable'] as const)('authors a bundled Provider with the signed requester census: %s', async availability => {
  const credentials = { token: 'provider-requester', encryption: null };
  const base = 'https://provider-requester-home.invalid';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
    serverHttpBaseUrl: base, isCurrent: async () => true });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: 'other-home-custodian', encryption: null });
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    expect(config?.headers?.Authorization).toBe('Bearer provider-requester');
    if (url === `${base}/v1/account/encryption/currentness`) return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    expect(url).toBe(`${base}/v1/account/entity-rows/provider-connections`);
    return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
  });
  const posted = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    if (url === `${base}${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`) {
      if (config?.headers?.Authorization !== 'Bearer provider-requester') {
        throw Object.assign(new Error('Wrong Home credentials'), { response: { status: 401, data: { errorCode: 'unauthorized' } } });
      }
      if (availability === 'census-unavailable') {
        throw Object.assign(new Error('Private upstream detail'), { response: { status: 503,
          data: { errorCode: 'database_connection_unavailable', requestId: 'provider-census-503' } } });
      }
      const reply = absentAccountPluginAvailabilityHttpResponse(url, body);
      if (!reply) throw new Error('Missing fixture census response');
      return reply;
    }
    expect(url).toBe(`${base}/v1/account/entity-rows/provider-connections`);
    const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
    expect(mutation.content).toMatchObject({ t: 'plain', v: { connections: [{ id: 'pc_requester_plugin_census' }] } });
    return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
  });
  const providerActionExecute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: base });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute });
  const actionId = 'providers.connections.create_contribution';
  const result = await executor.execute(actionId, { action: 'createContribution', connectionId: 'pc_requester_plugin_census',
    contributionKey: 'happier.provider.openai/openai', displayName: null, savedSecretId: null, enable: false,
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId } });
  if (availability === 'available') {
    expect(result).toMatchObject({ ok: true, result: { status: 'success', created: true } });
  } else {
    expect(result).toMatchObject({ ok: false, errorCode: 'plugin_account_census_failed', requestId: 'provider-census-503',
      failureCause: { phase: 'plugins.account_census', errorCode: 'database_connection_unavailable', httpStatus: 503 } });
    expect(JSON.stringify(result)).not.toContain('Private upstream detail');
    expect(posted.mock.calls.some(([url]) => url.endsWith('/entity-rows/provider-connections'))).toBe(false);
  }
});

it.each(['owner', 'other-account', 'signed owner', 'signed owner Automatic', 'signed owner YOLO',
  'signed guest turn', 'signed paired guest turn', 'signed other Account', 'signed paired other Account'] as const)(
  'settles approved Provider authoring with a Saved Secret resource ID from %s', async account => {
  const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  const base = 'https://requester-home.invalid';
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
    serverHttpBaseUrl: base, isCurrent: async () => true });
  setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: 'machine-custodian' });
  const id = 'saved-secret-from-list';
  const ref = formatSharedSavedSecretRefV1(id);
  let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  let revision = 7;
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const endpoint = new URL(String(url));
    expect(endpoint.origin).toBe(base);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (endpoint.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (endpoint.pathname === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision, content: { t: 'plain', v: catalog } } };
    if (endpoint.pathname === '/v1/account/saved-secrets/resources') return { status: 200, data: {
      resources: account !== 'other-account' ? [{ ref, source: 'shared_resource', relationship: 'owner', name: 'API key fixture',
        kind: 'apiKey', ownerAccountId: 'requester', revision: 3, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] : [],
    } };
    throw new Error(`Unexpected Home read: ${endpoint.pathname}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(String(url)).toBe(`${base}/v1/account/entity-rows/provider-connections`);
    const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
    if (mutation.referencedSavedSecretIds.length) {
      expect(mutation.referencedSavedSecretIds).toEqual([ref]);
      expect(mutation.savedSecretRevisions).toEqual([{ resourceId: id, expectedRevision: 3 }]);
    }
    if (mutation.content?.t !== 'plain') throw new Error('Expected Plain Provider catalog');
    catalog = mutation.content.v;
    revision++;
    return { status: 200, data: { status: 'updated', revision, cursor: revision } };
  });
  const providerActionExecute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: base,
    readDefinitions: async () => [{ contributionKey: 'happier.provider.deepseek/deepseek',
      definition: DEEPSEEK_PROVIDER_CONTRIBUTION, provenance: 'first_party' }] });
  // The shipped CLI qualifies a resource ID here, before approval and before the writer.
  const prepareProviderActionInput = prepareCliProviderActionInput({ credentials, serverId: 'home', serverHttpBaseUrl: base, operationContext });
  let stored: ApprovalRequestV2 | null = null;
  const key = installationKeyPairFixture(new Uint8Array(32).fill(9));
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), prepareProviderActionInput, providerActionExecute,
    actionAutomations: createActionAutomationPortV1({ accountId: 'requester', seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
    approvalsCreate: async ({ request }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'provider-approval' };
    },
    approvalsGet: async () => structuredClone(stored),
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!stored) throw new Error('Missing approval');
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
      if (!transition.ok) return transition;
      stored = next;
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async ({ origin, request }) => Boolean(origin.target && verifyExternalActionApprovalInputV1({
      authorizationToken: origin.externalActionExecutionAuthorization?.token ?? '', publicKey: key.publicKey,
      signature: origin.externalActionInputSignature ?? '', actionId: request.actionId, target: origin.target, input: request.actionArgs,
    })),
  });
  const execute = (actionId: Parameters<typeof executor.execute>[0], input: unknown) => executor.execute(actionId, input, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId },
  });
  const signed = account.startsWith('signed');
  const created = await execute('providers.connections.create_contribution', {
    action: 'createContribution', connectionId: 'pc_secret', contributionKey: 'happier.provider.deepseek/deepseek',
    displayName: null, savedSecretId: signed ? null : id, enable: false,
  });
  if (account === 'other-account') {
    expect(created).toMatchObject({ ok: false, errorCode: 'provider_secret_unavailable',
      details: { savedSecretReason: 'reference_unavailable' } });
    expect(catalog.connections).toEqual([]);
    return;
  }
  expect(created).toMatchObject({ ok: true, result: { status: 'success', created: true } });
  const binding = (id: string) => catalog.secretBindingsByConnectionId[ProviderConnectionIdSchema.parse(id)]?.account;
  if (signed) {
    const actionId = 'providers.connections.secrets.bind';
    const requestId = 'bind-provider-key';
    const sessionId = 'c000000000000000000000032';
    const actionCaller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const guest = account === 'signed guest turn' || account === 'signed paired guest turn';
    const paired = account === 'signed paired guest turn' || account === 'signed paired other Account';
    const foreign = account === 'signed other Account' || account === 'signed paired other Account';
    const automatic = account === 'signed owner Automatic';
    const yolo = account === 'signed owner YOLO';
    const attribution = guest ? ActionRequestAttributionV1Schema.parse({
      requestRef: 'guest-message', requester: { serverId: 'home', accountId: 'guest' },
      persona: { serverId: 'home', sessionId }, origin: null }) : undefined;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'bind-provider-proof', binding: {
      actionId, accountId: foreign ? 'other' : 'requester', custodianAccountId: 'requester',
      authentication: { kind: paired ? 'terminal' : 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'home', requestId, requestEnvelopeDigest: 'a'.repeat(43), machineId: target.machineId,
      installationId: 'installation', target, sessionActionSource: { machineId: target.machineId, installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller: actionCaller, requestId, sourceTurnId: 'turn', callerPermissionMode: null,
        ...(attribution ? { actionRequestAttributionV1: attribution } : {}) },
    } });
    const ownerContext = { runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'home' };
    const pending = await executor.execute(actionId, {
      action: 'bindSecret', connectionId: 'pc_secret', credentialSlotId: 'apiKey', savedSecretId: id, scope: 'account',
    }, { ...ownerContext, surface: 'agent', authority: 'account_automation', actionCaller, actionRequestId: requestId,
      defaultSessionId: sessionId, defaultSessionMachineId: target.machineId, callerPermissionMode: null,
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
      ...(attribution ? { actionRequestAttributionV1: attribution } : {}),
      ...(yolo ? { bypassApprovals: true } : {}),
      ...(guest || automatic ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {},
        approvalWaivedSurfaces: { [actionId]: ['agent'] } }) } : {}),
      externalActionTarget: target, externalActionExecutionAuthorization: authorization,
      signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
        actionId, input, target, authorizationToken: authorization.token, privateKey: key.secretKey,
      }),
    });
    if (automatic || yolo) {
      expect(pending).toMatchObject({ ok: true, result: { status: 'success' } });
      expect(binding('pc_secret')).toEqual({ apiKey: ref });
      expect(stored).toBeNull();
      return;
    }
    expect(binding('pc_secret')?.apiKey).toBeUndefined();
    if (foreign) {
      expect(pending).toMatchObject({ ok: false, errorCode: 'client_required' });
      expect(stored).toBeNull();
      return;
    }
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(stored).toMatchObject({ executionOriginV1: { accountId: 'requester' } });
    expect(stored).not.toHaveProperty('requesterConfirmation');
    if (guest) expect(stored).toMatchObject({ deciderRequirement: 'person' });
    const guestDecision = await executor.execute('approval.request.decide', { artifactId: 'provider-approval', decision: 'approve' },
      { ...ownerContext, runtimeAccountId: 'guest', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(guestDecision).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(stored).toMatchObject({ status: 'open' });
    expect(binding('pc_secret')?.apiKey).toBeUndefined();
    const decision = await executor.execute('approval.request.decide', { artifactId: 'provider-approval', decision: 'approve' },
      { ...ownerContext, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(binding('pc_secret')).toEqual({ apiKey: ref });
    return;
  }
  expect(binding('pc_secret')).toEqual({ apiKey: ref });
  const template = CustomProviderTemplateV1Schema.parse({
    v: 1, name: 'Custom API', credential: { kind: 'apiKey', required: true,
      transports: [{ id: 'bearer', protocols: ['openai-chat'], uses: ['runtime'],
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
    endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://custom.invalid/v1',
      capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
    catalog: { source: 'manual', manualModelPolicy: 'allowed' },
  });
  expect(await execute('providers.connections.create_custom', {
    action: 'createCustom', connectionId: 'pc_custom_secret', template, savedSecretId: id, enable: false,
  })).toMatchObject({ ok: true, result: { status: 'success', created: true } });
  expect(binding('pc_custom_secret')).toEqual({ apiKey: ref });
  expect(await execute('providers.connections.secrets.bind', {
    action: 'bindSecret', connectionId: 'pc_secret', credentialSlotId: 'apiKey', savedSecretId: id, scope: 'account',
  })).toMatchObject({ ok: true });
  expect(binding('pc_secret')).toEqual({ apiKey: ref });
  const connection = catalog.connections.find(row => row.id === 'pc_secret');
  if (!connection) throw new Error('Expected the committed Provider');
  expect(await execute('providers.connections.update', {
    action: 'update', connectionId: connection.id, expectedRevision: connection.revision,
    displayName: 'Renamed DeepSeek', displayNameMode: 'custom',
  })).toMatchObject({ ok: true, result: { status: 'success', connection: { displayName: 'Renamed DeepSeek' } } });
  expect(binding('pc_secret')).toEqual({ apiKey: ref });
});

it.each([
  { status: 401, body: { error: 'invalid_token' }, errorCode: 'not_authenticated' },
  { status: 403, body: { error: 'credential_scope_denied' }, errorCode: 'credential_scope_denied' },
  { status: 431, body: null, errorCode: 'request_headers_too_large' },
  { status: 500, body: { error: 'internal' }, errorCode: 'internal' },
  { status: 200, body: { resources: 'malformed' }, errorCode: 'home_invalid' },
  { status: null, body: null, errorCode: 'home_unreachable' },
])('settles an approval under the Home cause when the Saved Secret read ends with $status', async ({ status, body, errorCode }) => {
  const credentials = { token: 'provider-requester', encryption: null };
  const base = 'https://provider-requester-home.invalid';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: base,
    isCurrent: async () => true });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 4,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    // Axios rejects a non-2xx answer unless the caller opts out.
    if (path === '/v1/account/saved-secrets/resources' && status === 200) return { status, data: body };
    if (path === '/v1/account/saved-secrets/resources') throw Object.assign(new AxiosError('Request failed'), status === null ? {} : { response: { status, data: body } });
    throw new Error(`Unexpected Home read: ${path}`);
  });
  const writes = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Provider write'));
  const providerActionExecute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: base,
    readDefinitions: async () => [{ contributionKey: 'happier.provider.deepseek/deepseek',
      definition: DEEPSEEK_PROVIDER_CONTRIBUTION, provenance: 'first_party' }] });
  let stored: ApprovalRequestV2 | undefined;
  // Artifact persistence is the boundary; the capture, Provider Action and settlement are real.
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute,
    isApprovalExecutionOriginCurrent: async () => true,
    approvalsCreate: async ({ request }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'provider-approval' };
    },
    approvalsGet: async () => stored ? structuredClone(stored) : null,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!stored) throw new Error('Missing approval');
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
      if (!transition.ok) return transition;
      stored = structuredClone(next);
      return { ok: true };
    },
  });
  const actionId = 'providers.connections.create_contribution';
  const requester = { runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'home', actionCaller: { kind: 'host' } } as const;
  expect(await executor.execute(actionId, { action: 'createContribution', connectionId: 'pc_secret',
    contributionKey: 'happier.provider.deepseek/deepseek', displayName: null, savedSecretId: 'happier:shared-secret:v1:key', enable: false,
  }, { ...requester, surface: 'cli', authority: 'account_automation', actionRequestId: 'provider-request',
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }) }))
    .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const result = await executor.execute('approval.request.decide', { artifactId: 'provider-approval', decision: 'approve' },
    { ...requester, surface: 'ui', authority: 'present_user' });
  expect(result).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode } } });
  expect(stored).toMatchObject({ status: 'failed' });
  expect(writes).not.toHaveBeenCalled();
});

it.each([
  { status: 401, errorCode: 'not_authenticated' },
  { status: null, errorCode: 'home_unreachable' },
])('keeps the Home cause when qualifying a Saved Secret resource ID ends with $status', async ({ status, errorCode }) => {
  const credentials = { token: 'provider-requester', encryption: null };
  const base = 'https://provider-requester-home.invalid';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: base,
    isCurrent: async () => true });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(new URL(String(url)).pathname).toBe('/v1/account/saved-secrets/resources');
    throw Object.assign(new AxiosError('Request failed'), status === null ? {} : { response: { status, data: { error: 'invalid_token' } } });
  });
  const actionId = 'providers.connections.create_contribution';
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    prepareProviderActionInput: prepareCliProviderActionInput({ credentials, serverId: 'home', serverHttpBaseUrl: base, operationContext }),
    providerActionExecute: async () => { throw new Error('An unqualified request cannot reach the Provider writer'); } });
  expect(await executor.execute(actionId, { action: 'createContribution', connectionId: 'pc_secret',
    contributionKey: 'happier.provider.deepseek/deepseek', displayName: null, savedSecretId: 'saved-secret-from-list', enable: false,
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId } }))
    .toMatchObject({ ok: false, errorCode, effectAttempted: false });
});

it('keeps a cancelled Saved Secret read a cancellation', async () => {
  const credentials = { token: 'provider-requester', encryption: null };
  const base = 'https://provider-requester-home.invalid';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: base,
    isCurrent: async () => true });
  const controller = new AbortController();
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 4,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    if (path !== '/v1/account/saved-secrets/resources') throw new Error(`Unexpected Home read: ${path}`);
    controller.abort();
    throw new CanceledError();
  });
  const writes = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Provider write'));
  const execute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: base,
    readDefinitions: async () => [{ contributionKey: 'happier.provider.deepseek/deepseek',
      definition: DEEPSEEK_PROVIDER_CONTRIBUTION, provenance: 'first_party' }] });
  const actionId = 'providers.connections.create_contribution';
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute: execute });
  expect(await executor.execute(actionId, { action: 'createContribution', connectionId: 'pc_secret',
    contributionKey: 'happier.provider.deepseek/deepseek', displayName: null, savedSecretId: 'happier:shared-secret:v1:key', enable: false },
  { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId }, signal: controller.signal }))
    .toMatchObject({ ok: false, errorCode: 'cancelled' });
  expect(writes).not.toHaveBeenCalled();
});

it('refuses a concurrent Account create without replay, then admits an explicit fresh create without losing the winner', async () => {
  const credentials = { token: 'fix-c288-two-writer-fixture', encryption: null };
  let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  let revision = 7;
  let writes = 0;
  let releaseWrites = () => {};
  const writersReady = new Promise<void>(resolve => { releaseWrites = resolve; });
  let boundaryError: unknown;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    try {
      if (request.url === '/v1/account/encryption/currentness') {
        response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 4,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'GET') {
        response.end(JSON.stringify({ status: 'present', revision, content: { t: 'plain', v: catalog } }));
      } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'POST') {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(body));
        writes++;
        // Hold the actual commit boundary until both independent writers have
        // captured the same revision; reads used for admission are not this race.
        if (writes === 2) releaseWrites();
        if (writes <= 2) await writersReady;
        if (mutation.expectedRevision !== revision) {
          response.end(JSON.stringify({ status: 'conflict', revision }));
        } else {
          if (mutation.content?.t !== 'plain') throw new Error('Expected Plain catalog fixture');
          catalog = mutation.content.v;
          revision++;
          response.end(JSON.stringify({ status: 'updated', revision, cursor: revision }));
        }
      } else throw new Error(`Unexpected two-writer boundary: ${request.method} ${request.url}`);
    } catch (error) {
      boundaryError = error;
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const create = (suffix: string) => runWithServerHttpBaseUrl(base, async () => {
      const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
        serverHttpBaseUrl: base, isCurrent: async () => true });
      const execute = createCliAccountProviderActionExecuteV1({ credentials, operationContext, serverHttpBaseUrl: base,
        readDefinitions: async () => [{ contributionKey: 'happier.provider.deepseek/deepseek',
          definition: DEEPSEEK_PROVIDER_CONTRIBUTION, provenance: 'first_party' }] });
      return execute(parseProviderActionRequestV1('providers.connections.create_contribution', {
        action: 'createContribution', connectionId: `pc_fix_c288_${suffix}`,
        contributionKey: 'happier.provider.deepseek/deepseek', displayName: suffix, savedSecretId: null, enable: false,
      }), { surface: 'cli' });
    });
    const results = await Promise.all(['first', 'second'].map(create));
    expect(boundaryError).toBeUndefined();
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ ok: false, errorCode: 'provider_connection_changed',
      details: { retryable: true, action: 'review_connection' } });
    expect(catalog.connections).toHaveLength(1);
    expect(revision).toBe(8);
    expect(writes).toBe(2);
    // The person can submit again after reviewing current state; the failed
    // invocation itself never dispatches a second catalog mutation.
    expect(await create(results[0]?.ok ? 'second' : 'first')).toMatchObject({ ok: true });
    expect(catalog.connections.map(row => row.id).sort()).toEqual(['pc_fix_c288_first', 'pc_fix_c288_second']);
    expect(revision).toBe(9);
    expect(writes).toBe(3);
  } finally {
    releaseWrites();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it.each(['unchanged', 'catalog-edited-before-approval', 'connection-edited', 'catalog-raced'] as const)(
  'approves a Gateway hub update through the real Account executor and HTTP catalog store: %s', async scenario => {
    const credentials = { token: 'gateway-approval-http-fixture', encryption: null };
    let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    let revision = 7;
    let raceNextWrite = false;
    let commitCompetingEdit: (() => Promise<void>) | undefined;
    let writes = 0;
    let boundaryError: unknown;
    const server = createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      try {
        if (request.url === '/v1/account/encryption/currentness') {
          response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 4,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        } else if (request.url === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
          expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
          let body = '';
          for await (const chunk of request) body += String(chunk);
          const reply = absentAccountPluginAvailabilityHttpResponse(`http://fixture.invalid${request.url}`, JSON.parse(body));
          if (!reply) throw new Error('Missing Gateway fixture census response');
          response.end(JSON.stringify(reply.data));
        } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'GET') {
          response.end(JSON.stringify({ status: 'present', revision, content: { t: 'plain', v: catalog } }));
        } else if (request.url === '/v1/account/entity-rows/provider-connections' && request.method === 'POST') {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(body));
          writes++;
          if (raceNextWrite) {
            raceNextWrite = false;
            if (!commitCompetingEdit) throw new Error('Missing competing catalog Action');
            await commitCompetingEdit();
          }
          if (mutation.expectedRevision !== revision) {
            response.end(JSON.stringify({ status: 'conflict', revision }));
          } else {
            if (mutation.content?.t !== 'plain') throw new Error('Expected Plain catalog fixture');
            catalog = mutation.content.v;
            revision++;
            response.end(JSON.stringify({ status: 'updated', revision, cursor: revision }));
          }
        } else {
          throw new Error(`Unexpected Gateway approval HTTP request: ${request.method} ${request.url}`);
        }
      } catch (error) {
        boundaryError = error;
        response.statusCode = 500;
        response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await runWithServerHttpBaseUrl(base, async () => {
        const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
          settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
          serverHttpBaseUrl: base, isCurrent: async () => true });
        let approval: ApprovalRequestV2 | null = null;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          isApprovalExecutionOriginCurrent: async () => true,
          approvalsCreate: async ({ request }) => {
            approval = ApprovalRequestV2Schema.parse(request);
            return { artifactId: 'gateway-hub-approval' };
          },
          approvalsGet: async () => approval && structuredClone(approval),
          approvalsUpdate: async ({ request, expectedStatus }) => {
            if (!approval) throw new Error('Missing Gateway approval');
            const next = ApprovalRequestV2Schema.parse(request);
            const transition = decideApprovalRequestTransition(approval, next, { expectedStatus });
            if (!transition.ok) return transition;
            approval = structuredClone(next);
            return { ok: true };
          },
          providerActionExecute: createCliProviderActionExecuteV1({ credentials, operationContext,
            serverId: 'gateway-home', serverHttpBaseUrl: base,
            callMachineAction: async () => { throw new Error('Account hub update must not invoke Machine RPC'); } }),
        });
        const invocation = { surface: 'cli' as const, serverId: 'gateway-home', authority: 'present_user' as const,
          actionCaller: { kind: 'host' as const }, actionRequestId: 'gateway-hub-request',
          // A typed command is the person's yes; this person saved "Ask first" for the update.
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'providers.connections.update': { approvalRequiredSurfaces: ['cli'] } } }) };
        commitCompetingEdit = async () => {
          expect(await executor.execute('providers.models.source_visibility.set', {
            action: 'setConnectionVisibility', connectionId: 'pc_hub_approval', shown: false,
          }, { ...invocation, presentUserConfirmation: { actionId: 'providers.models.source_visibility.set' } }))
            .toMatchObject({ ok: true });
        };
        const creation = await executor.execute('providers.connections.create_contribution', {
          action: 'createContribution', connectionId: 'pc_hub_approval',
          contributionKey: 'happier.provider.cliproxyapi/cliproxyapi', displayName: 'Approval Gateway',
          savedSecretId: null, enable: false, deployment: { kind: 'managedLocal', purposeBindingDefaults: {} },
        }, { ...invocation, presentUserConfirmation: { actionId: 'providers.connections.create_contribution' } });
        expect(creation, JSON.stringify(creation)).toMatchObject({ ok: true });
        const created = catalog.connections[0]!;
        expect(created).toMatchObject({ revision: 1, deployment: { kind: 'managedLocal' } });
        expect(await executor.execute('providers.connections.update', {
          action: 'update', connectionId: created.id, expectedRevision: created.revision,
          gatewayPlacement: { kind: 'machine', machineId: 'hub-machine' },
        }, invocation)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(writes).toBe(1);
        if (scenario === 'connection-edited') {
          expect(await executor.execute('providers.connections.update', {
            action: 'update', connectionId: created.id, expectedRevision: created.revision, displayName: 'Concurrent name',
          }, { ...invocation, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) })).toMatchObject({ ok: true, result: { status: 'success' } });
        }
        if (scenario === 'catalog-edited-before-approval') await commitCompetingEdit();
        raceNextWrite = scenario === 'catalog-raced';
        const decided = await executor.execute('approval.request.decide', {
          artifactId: 'gateway-hub-approval', decision: 'approve',
        }, invocation);
        expect(boundaryError).toBeUndefined();
        const applied = scenario === 'unchanged' || scenario === 'catalog-edited-before-approval';
        expect(decided).toMatchObject({ ok: true, result: { execution: applied ? { ok: true }
          : { ok: false, errorCode: 'provider_connection_changed', details: { action: 'review_connection' } } } });
        const observed = await executor.execute('providers.connections.describe', { connectionId: created.id }, invocation);
        expect(observed).toMatchObject({ ok: true, result: { connections: [applied
          ? { connectionId: created.id, revision: 2, gatewayPlacement: { kind: 'machine', machineId: 'hub-machine' } }
          : { connectionId: created.id, revision: scenario === 'connection-edited' ? 2 : 1 }] } });
        expect(catalog.connections[0]?.gatewayPlacement).toEqual(applied ? { kind: 'machine', machineId: 'hub-machine' } : undefined);
        if (scenario === 'catalog-raced' || scenario === 'catalog-edited-before-approval') {
          expect(catalog.modelPickerVisibilityByConnectionId?.[created.id]).toBe(false);
        }
        // One admitted effect; a refused CAS must settle without retrying the mutation.
        expect(writes).toBe(scenario === 'catalog-raced' || scenario === 'catalog-edited-before-approval' ? 3 : 2);
      });
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  },
);

it('does no source or history GETs for repeated post-cutover catalog reads', async () => {
  const credentials = { token: 'provider-cutover-cost', encryption: null };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    reads.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    return emptyAccountSettingsHistoryCaptureResponse(path) ?? { status: 404, data: {} };
  });
  const store = createCliProviderConnectionsStore({ credentials });
  for (let index = 0; index < 25; index++) expect(await store.readCatalog()).toMatchObject({ status: 'ready' });
  expect(reads.filter(path => path.startsWith('/v2/account/settings'))).toEqual([]);
  expect(reads.filter(path => path === '/v1/account/entity-rows/provider-connections')).toHaveLength(25);
});

it.each([
  { revision: 4, custody: 'daemon' }, { revision: 'absent', custody: 'daemon' },
  { revision: 4, custody: 'requester' }, { revision: 'absent', custody: 'requester' },
] as const)('reobserves only current Provider authority and preserves activation ($revision, $custody)', async ({ revision, custody }) => {
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: `provider-current-${revision}-${custody}` })).toString('base64url')}.signature`, encryption: null };
  const requests: string[] = [];
  const mutations: ReturnType<typeof ProviderConnectionsRowMutationV1Schema.parse>[] = [];
  let activated = revision !== 'absent';
  let revokeAfterRow = false;
  let revoked = false;
  let boundaryError: unknown;
  const server = createServer(async (request, response) => {
    const path = request.url;
    requests.push(`${request.method} ${path}`);
    response.setHeader('Content-Type', 'application/json');
    try {
      if (path === '/v1/account/encryption/currentness') {
        response.statusCode = revoked ? 401 : 200;
        response.end(JSON.stringify(revoked ? { error: 'unauthorized' } : { mode: 'plain', version: 1,
          settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      } else if (path === '/v1/account/entity-rows/provider-connections' && request.method === 'GET') {
        if (revokeAfterRow) revoked = true;
        response.end(JSON.stringify(activated ? { status: 'present', revision: 5,
          content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } : { status: 'absent' }));
      } else if (path === '/v1/account/entity-rows/provider-connections' && request.method === 'POST') {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        mutations.push(ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(body)));
        activated = true;
        response.end(JSON.stringify({ status: 'updated', revision: 5, cursor: 1 }));
      } else if (path === '/v2/account/settings' && request.method === 'GET') {
        response.end(JSON.stringify({ version: 7, content: { t: 'plain', v: {} } }));
      } else if (path === '/v2/account/settings/history') {
        response.end(JSON.stringify({ snapshots: [] }));
      } else {
        const capture = emptyAccountSettingsHistoryCaptureResponse(path ?? '');
        response.statusCode = capture?.status ?? 404;
        response.end(JSON.stringify(capture?.data ?? { error: 'unsupported' }));
      }
    } catch (error) {
      boundaryError = error;
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await runWithServerHttpBaseUrl(base, async () => {
      const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        providerConnectionsCatalog: { status: 'ready' as const, revision, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } };
      // Custody admission is the requester boundary; Account-mode/currentness
      // before disclosure still goes through real HTTP after the row response.
      const operationContext = custody === 'requester' ? createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl: base, isCurrent: async () => true,
      }) : undefined;
      setActiveAccountSettingsSnapshot(operationContext ? { ...snapshot, scopeKey: 'foreign-daemon',
        providerConnectionsCatalog: { ...snapshot.providerConnectionsCatalog, revision: revision === 'absent' ? 4 : 'absent' } } : snapshot);
      const daemonSnapshot = getActiveAccountSettingsSnapshot();
      const input = { expectedScopeKey: snapshot.scopeKey, credentials, operationContext };
      expect(await refreshProviderConnectionsCatalogForCli(input)).toMatchObject({ status: 'ready', revision: 5 });
      expect(boundaryError).toBeUndefined();
      if (revision === 'absent') {
        expect(mutations).toMatchObject([{ expectedRevision: 'absent', sourceSettingsVersion: 7 }]);
      } else {
        expect(mutations).toEqual([]);
        expect(requests.filter(path => path !== 'GET /v1/account/entity-rows/provider-connections'
          && path !== 'GET /v1/account/encryption/currentness')).toEqual([]);
        revokeAfterRow = true;
        expect(await refreshProviderConnectionsCatalogForCli(input)).not.toMatchObject({ status: 'ready' });
        expect(revoked).toBe(true);
        expect((operationContext ? operationContext.readSnapshot() : getActiveAccountSettingsSnapshot())?.providerConnectionsCatalog)
          .not.toMatchObject({ status: 'ready' });
      }
      if (operationContext) expect(getActiveAccountSettingsSnapshot()).toBe(daemonSnapshot);
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it.each([4, 'absent'] as const)('refreshes demanded Provider authority while preserving absent-destination activation (revision=%s)', async revision => {
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: `provider-demand-${revision}` })).toString('base64url')}.signature`, encryption: null };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
    providerConnectionsCatalog: { status: 'ready', revision, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  let activated = revision !== 'absent';
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    reads.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: activated
      ? { status: 'present', revision: 2, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } }
      : { status: 'absent' } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    return emptyAccountSettingsHistoryCaptureResponse(path) ?? { status: 404, data: {} };
  });
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    expect(new URL(String(input)).pathname).toBe('/v1/account/entity-rows/provider-connections');
    expect(ProviderConnectionsRowMutationV1Schema.parse(body)).toMatchObject({ expectedRevision: 'absent', sourceSettingsVersion: 7 });
    activated = true;
    return { status: 200, data: { status: 'updated', revision: 2, cursor: 1 } };
  });
  await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
  expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({ status: 'ready', revision: 2 });
  if (revision === 'absent') expect(writes).toHaveBeenCalledTimes(1);
  else {
    expect(writes).not.toHaveBeenCalled();
    expect(reads.filter(path => path !== '/v1/account/entity-rows/provider-connections'
      && path !== '/v1/account/encryption/currentness')).toEqual([]);
  }
});

it.each(['readCatalogForMutation', 'readCatalog', 'prepare', 'refresh'] as const)('uses local requester authority for %s and refuses the next read after retirement', async method => {
  const f = await createProjectSessionRuntimeFixture();
  await f.bootstrap.ensureAccountSettingsCurrent();
  const get = vi.mocked(axios.get).getMockImplementation()!;
  let profileReads = 0;
  let rowReads = 0;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') profileReads++;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 0,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      rowReads++;
      return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    }
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    return get(url, options);
  });
  const store = createCliProviderConnectionsStoreForOperation({ operationContext: f.bootstrap.savedSecretOperationContext });
  const expectedScopeKey = f.bootstrap.savedSecretOperationContext.readSnapshot()!.scopeKey!;
  const read = () => method === 'prepare' || method === 'refresh'
    ? (method === 'prepare' ? prepareProviderConnectionsCatalogForCli : refreshProviderConnectionsCatalogForCli)({
      expectedScopeKey,
      operationContext: f.bootstrap.savedSecretOperationContext,
    })
    : method === 'readCatalogForMutation' ? store.readCatalogForMutation()
      : store.readCatalog();
  expect(await read()).toMatchObject({ status: 'ready' });
  // The captured requester owns its local lifetime; no remote Profile read
  // reauthorizes the same admitted operation.
  expect(profileReads).toBe(0);
  const admittedRowReads = rowReads;
  expect(admittedRowReads).toBeGreaterThan(0);
  await f.bootstrap.dispose();
  if (method === 'prepare' || method === 'refresh') {
    await expect(read()).resolves.toMatchObject({ status: 'unavailable', reason: 'scope-retired' });
  } else {
    await expect(read()).rejects.toMatchObject({ code: 'scope-retired' });
  }
  expect(rowReads).toBe(admittedRowReads);
  expect(profileReads).toBe(0);
});

async function createRequesterWithRetainedProviderSource() {
  let raw: Readonly<Record<string, unknown>> = {
    providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, defaultsByAgentTargetKey: {} },
  };
  let version = 7;
  const currentness = () => ({
    mode: 'plain', version: 1, settingsVersion: version,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
  });
  const readSettings = (path: string) => {
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness() };
    if (path === '/v2/account/settings') return { status: 200, data: { version, content: { t: 'plain', v: raw } } };
    return undefined;
  };
  const fixture = await createProjectSessionRuntimeFixture({
    readAdditionalHttpResponse: async url => readSettings(new URL(url).pathname),
  });
  return {
    fixture,
    read(path: string) {
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
      } };
      return readSettings(path);
    },
    async replace(body: unknown) {
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(mutation.expectedVersion).toBe(version);
      if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain settings update');
      raw = mutation.content.v;
      version++;
      await fixture.channel.push('requester', currentness());
      return { status: 200, data: { success: true, version } };
    },
  };
}

it.each([false, true])('requires a live requester before history cleanup within a catalog read (revoked=%s)', async revoked => {
  const retained = await createRequesterWithRetainedProviderSource();
  const { bootstrap } = retained.fixture;
  const get = vi.mocked(axios.get).getMockImplementation()!;
  let writes = 0;
  let settingsReadsAfterWrite = 0;
  let committedSettings = false;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/account/settings' && committedSettings) settingsReadsAfterWrite++;
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [{
      version: 6, contentKind: 'plain', byteLength: 100, createdAt: '2026-01-01T00:00:00.000Z' }] } };
    if (path === '/v2/account/settings/history/6') {
      if (revoked) await bootstrap.dispose();
      return { status: 200, data: { version: 6, content: { t: 'plain', v: {
        providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, defaultsByAgentTargetKey: {} },
      } }, createdAt: '2026-01-01T00:00:00.000Z' } };
    }
    return retained.read(path) ?? emptyAccountSettingsHistoryCaptureResponse(path) ?? get(url, options);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/account/settings') {
      const response = await retained.replace(body);
      committedSettings = true;
      return response;
    }
    expect(path).toBe('/v2/account/settings/history/6/mutate');
    writes++;
    return { status: 200, data: { status: 'applied' } };
  });
  const store = createCliProviderConnectionsStoreForOperation({ operationContext: bootstrap.savedSecretOperationContext });
  if (revoked) await expect(store.readCatalog()).rejects.toMatchObject({ code: 'scope-retired' });
  else {
    expect(await store.readCatalog()).toMatchObject({ status: 'ready', cleanup: { status: 'complete' } });
    expect(bootstrap.savedSecretOperationContext.readSnapshot()).toMatchObject({ settingsVersion: 8 });
    expect(bootstrap.savedSecretOperationContext.readSnapshot()?.rawSettings).not.toHaveProperty('providerSettingsV1');
  }
  expect(committedSettings).toBe(true);
  expect(settingsReadsAfterWrite).toBe(0);
  expect(writes).toBe(revoked ? 0 : 1);
});

it('keeps one history read checkpoint after public catalog readiness has returned', async () => {
  const retained = await createRequesterWithRetainedProviderSource();
  const { savedSecretOperationContext: operationContext } = retained.fixture.bootstrap;
  const get = vi.mocked(axios.get).getMockImplementation()!;
  let profileReads = 0;
  let historyReads = 0;
  let releaseHistory!: () => void;
  const heldHistory = new Promise<void>(resolve => { releaseHistory = resolve; });
  let finishHistory!: () => void;
  const historyFinished = new Promise<void>(resolve => { finishHistory = resolve; });
  vi.spyOn(logger, 'infoFile').mockImplementation((message, facts) => {
    if (message === '[PROVIDER] Catalog phase' && facts !== null && typeof facts === 'object'
      && 'phase' in facts && facts.phase === 'history' && 'status' in facts && facts.status === 'completed') finishHistory();
  });
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') profileReads++;
    if (path === '/v2/account/settings/history') {
      historyReads++;
      if (historyReads === 1) await heldHistory;
      return { status: 200, data: { snapshots: [] } };
    }
    return retained.read(path) ?? emptyAccountSettingsHistoryCaptureResponse(path) ?? get(url, options);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe('/v2/account/settings');
    return retained.replace(body);
  });
  try {
    expect(await refreshProviderConnectionsCatalogForCli({
      expectedScopeKey: operationContext.readSnapshot()!.scopeKey!,
      operationContext,
    })).toMatchObject({ status: 'ready' });
    const beforeRemainingHistory = profileReads;
    releaseHistory();
    await historyFinished;
    expect(historyReads).toBe(1);
    expect(profileReads).toBe(beforeRemainingHistory);
  } finally { releaseHistory(); }
});

it.each([false, true])('refuses Provider source activation after requester disposal inside a read checkpoint (revoked=%s)', async revoked => {
  const raw = { providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, defaultsByAgentTargetKey: {} } };
  const f = await createProjectSessionRuntimeFixture({ accountSettings: raw });
  const get = vi.mocked(axios.get).getMockImplementation()!;
  let row: unknown = { status: 'absent' };
  let rowRead = false;
  let writes = 0;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/entity-rows/provider-connections') { rowRead = true; return { status: 200, data: row }; }
    if (path === '/v2/account/settings' && rowRead && revoked) await f.bootstrap.dispose();
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    return get(url, options);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (new URL(String(url)).pathname === '/v1/account/entity-rows/provider-connections') {
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
      writes++;
      row = { status: 'present', revision: 1, content: mutation.content };
      return { status: 200, data: { status: 'updated', revision: 1, cursor: 1 } };
    }
    // Leave optional source cleanup pending after the admitted activation.
    return { status: 409, data: { success: false, error: 'version-mismatch', currentVersion: 0,
      currentContent: { t: 'plain', v: raw } } };
  });
  const result = await (async () => {
    expect(await f.bootstrap.isCurrent()).toBe(true);
    try { return await createCliProviderConnectionsStoreForOperation({ operationContext: f.bootstrap.savedSecretOperationContext }).readCatalog(); }
    catch (error) { if (!revoked) throw error; return null; }
  })();
  expect(rowRead).toBe(true);
  if (revoked) {
    expect(writes).toBe(0);
    expect(result).not.toMatchObject({ status: 'ready' });
  } else {
    expect(writes).toBe(1);
    expect(result).toMatchObject({ status: 'ready', catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 });
  }
});

it.each([['cold', false], ['cold', true], ['reobserve', false], ['joined-equal', false], ['joined-reobserve', false], ['repeated-reobserve', false], ['late-reobserve', false]] as const)('admits a newly observed daemon catalog before history cleanup (mode=%s, cancel=%s)', async (mode, cancelCleanup) => {
  const controller = new AbortController();
  const revision = mode === 'joined-equal' ? 6 : 7;
  let observedRevision = revision;
  const credentials = { token: 'provider-cold-demand', encryption: null };
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  let raw: Readonly<Record<string, unknown>> = { providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, defaultsByAgentTargetKey: {} } };
  let settingsVersion = 4;
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(raw), rawSettings: raw,
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey,
    ...(mode !== 'cold' ? { providerConnectionsCatalog: { status: 'ready' as const, revision: 6, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } : {}),
  });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  let releaseRow = () => {};
  let enterRow = () => {};
  let releaseHistory = () => {};
  let enterHistory = () => {};
  const rowReleased = new Promise<void>(resolve => { releaseRow = resolve; });
  const rowEntered = new Promise<void>(resolve => { enterRow = resolve; });
  const historyReleased = new Promise<void>(resolve => { releaseHistory = resolve; });
  const historyEntered = new Promise<void>(resolve => { enterHistory = resolve; });
  let rowReads = 0;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      rowReads++;
      enterRow(); await rowReleased;
      return { status: 200, data: { status: 'present', revision: observedRevision,
        content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: raw } } };
    if (path === '/v2/account/settings/history') {
      enterHistory(); await historyReleased;
      return { status: 200, data: { snapshots: [] } };
    }
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected cold Provider HTTP boundary: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe('/v2/account/settings');
    const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
    if (!mutation.content || mutation.content.t !== 'plain') throw new Error('Plain fixture requires Plain settings');
    raw = mutation.content.v;
    settingsVersion++;
    return { status: 200, data: { success: true, version: settingsVersion } };
  });
  let admitted: Awaited<ReturnType<typeof prepareProviderConnectionsCatalogForCli>> | undefined;
  // Existing active current readers no longer own optional maintenance. Start
  // that explicit work separately to retain its first-ready/joining contract.
  const firstRefresh = mode !== 'cold'
    ? refreshActiveProviderConnectionsCatalog({ credentials }) : undefined;
  if (firstRefresh) await rowEntered;
  const read = mode === 'reobserve' || mode === 'joined-reobserve' || mode === 'repeated-reobserve' || mode === 'late-reobserve'
    ? refreshProviderConnectionsCatalogForCli : prepareProviderConnectionsCatalogForCli;
  const demand = read({ expectedScopeKey: scopeKey, signal: controller.signal })
    .then(catalog => { admitted = catalog; return catalog; });
  await rowEntered;
  const publications: (number | 'absent')[] = [];
  const unsubscribe = subscribeActiveAccountSettingsSnapshot((previous, next) => {
    // Source contraction also publishes a genuine preference change. Count
    // newly admitted row revisions, not all Account publications carrying it.
    if (next?.providerConnectionsCatalog?.status === 'ready'
      && (previous?.providerConnectionsCatalog?.status !== 'ready'
        || previous.providerConnectionsCatalog.revision !== next.providerConnectionsCatalog.revision)) {
      publications.push(next.providerConnectionsCatalog.revision);
    }
  });
  const readers = mode === 'repeated-reobserve' ? Array.from({ length: 12 }, () =>
    refreshProviderConnectionsCatalogForCli({ expectedScopeKey: scopeKey })) : [];
  let completed = false;
  const maintenance = (firstRefresh ?? refreshActiveProviderConnectionsCatalog({ credentials })).then(() => { completed = true; });
  try {
    releaseRow();
    await historyEntered;
    await vi.waitFor(() => expect(admitted).toMatchObject({ status: 'ready', revision }));
    expect(completed).toBe(false);
    if (mode === 'late-reobserve') {
      observedRevision = 8;
      readers.push(...Array.from({ length: 12 }, () => refreshProviderConnectionsCatalogForCli({ expectedScopeKey: scopeKey })));
    }
    if (mode === 'repeated-reobserve' || mode === 'late-reobserve') {
      let settled = false;
      const resolved = Promise.all(readers).then(catalogs => { settled = true; return catalogs; });
      await vi.waitFor(() => expect(settled).toBe(true));
      for (const catalog of await resolved) expect(catalog).toMatchObject({ status: 'ready', revision: observedRevision });
      expect(publications.filter(value => value === revision)).toEqual([revision]);
    }
    if (cancelCleanup) controller.abort();
  } finally { releaseRow(); releaseHistory(); await demand; await maintenance; await Promise.all(readers); unsubscribe(); }
  expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({ status: 'ready', revision: observedRevision });
  if (mode === 'joined-equal') {
    expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({ cleanup: { status: 'complete' } });
  }
  // History cleanup consumes the admitted catalog without re-reading its authority.
  // A later current-only read adds one row read, not another history census.
  expect(rowReads).toBe(mode === 'late-reobserve' ? 2 : 1);
});

it('refuses a custom model list from a credential retired after catalog admission without reading declarations or refreshing projections', async () => {
  const credentials = { token: 'provider-retiring-reader', encryption: null };
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 4,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  let current = true;
  let retireAfterAdmission = false;
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
    serverHttpBaseUrl: 'https://retiring-provider-home.invalid', isCurrent: async () => {
      const admitted = current;
      if (retireAfterAdmission) queueMicrotask(() => { current = false; });
      return admitted;
    } });
  const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [{ v: 1, id: 'pc_reader', source: { kind: 'custom', template: { v: 1, name: 'Reader',
      endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://reader.invalid/v1', capabilities: {
        streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' } } }, role: 'named', displayName: 'Reader',
      displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1 }] });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      retireAfterAdmission = true;
      return { status: 200, data: { status: 'present', revision: 7, content: { t: 'plain', v: catalog } } };
    }
    throw new Error(`Pure model read must not refresh Account projections: ${path}`);
  });
  const execute = createCliAccountProviderActionExecuteV1({ credentials, operationContext,
    serverHttpBaseUrl: 'https://retiring-provider-home.invalid', readDefinitions: async () => {
      throw new Error('Custom source must not load plugin declarations');
    } });
  await expect(execute(parseProviderActionRequestV1('providers.models.list', { connectionId: 'pc_reader' }),
    { surface: 'cli' })).rejects.toMatchObject({ code: 'scope-retired' });
});

it.each(['updated', 'uninitialized', 'conflict', 'rollback', 'outcome_unknown'] as const)('authors a Provider through its captured Account without a machine: %s', async outcome => {
  const credentials = { token: 'provider-account-authoring', encryption: null };
  const retained = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [{ v: 1, id: 'pc_retained', source: { kind: 'contribution', contributionKey: 'legacy.provider/source' },
      role: 'named', displayName: 'Retained', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1 }] });
  let settingsRaw: Record<string, unknown> = outcome === 'uninitialized' ? { unrelatedPreference: 'keep',
    providerSettingsV1: { ...retained, defaultsByAgentTargetKey: {} } } : {};
  let settingsVersion = 4;
  const snapshot = { source: 'network' as const, settings: accountSettingsParse(settingsRaw), rawSettings: settingsRaw,
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
    serverHttpBaseUrl: 'https://provider-authoring-home.invalid', isCurrent: async () => true });
  setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: 'unrelated-ambient-account' });
  let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  let present = outcome !== 'uninitialized';
  let revision = 7;
  const submitted: unknown[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const endpoint = new URL(String(url));
    expect(endpoint.origin).toBe('https://provider-authoring-home.invalid');
    if (endpoint.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (endpoint.pathname === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      ...(present ? { status: 'present', revision, content: { t: 'plain', v: catalog } } : { status: 'absent' }) } };
    if (endpoint.pathname === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: settingsRaw } } };
    if (endpoint.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(endpoint.pathname);
    if (history) return history;
    throw new Error(`Unexpected Account Provider read: ${endpoint.pathname}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (new URL(String(url)).pathname === '/v2/account/settings') {
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(mutation.expectedVersion).toBe(settingsVersion);
      if (mutation.content?.t !== 'plain') throw new Error('Plain fixture must keep Plain preferences');
      settingsRaw = mutation.content.v;
      settingsVersion++;
      return { status: 200, data: { success: true, version: settingsVersion } };
    }
    expect(String(url)).toBe('https://provider-authoring-home.invalid/v1/account/entity-rows/provider-connections');
    const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
    submitted.push(mutation);
    expect(mutation.expectedRevision).toBe(present ? revision : 'absent');
    if (outcome === 'conflict') return { status: 409, data: { status: 'conflict', revision: revision + 1 } };
    if (outcome === 'rollback') return { status: 503, data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } };
    if (mutation.content?.t !== 'plain') throw new Error('Plain Account must keep a Plain catalog');
    catalog = mutation.content.v;
    present = true;
    revision += 1;
    if (outcome === 'outcome_unknown') throw new Error('Lost acknowledgement after durable commit');
    return { status: 200, data: { status: 'updated', revision, cursor: revision } };
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute: createCliProviderActionExecuteV1({ credentials,
    operationContext, serverId: 'provider-home', serverHttpBaseUrl: 'https://provider-authoring-home.invalid',
    callMachineAction: async () => { throw new Error('Account Provider authoring must not call a machine'); } }) });
  const context = { surface: 'cli' as const, serverId: 'provider-home', authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
  const execute = (actionId: Parameters<typeof executor.execute>[0], input: unknown) => executor.execute(actionId, input,
    { ...context, presentUserConfirmation: { actionId } });
  const template = CustomProviderTemplateV1Schema.parse({ v: 1, name: 'Account Provider',
    endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://provider.invalid/v1',
      capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
    catalog: { source: 'manual', manualModelPolicy: 'allowed' } });
  const result = await execute('providers.connections.create_custom', { action: 'createCustom',
    connectionId: 'pc_account', template, savedSecretId: null, enable: false });
  expect(submitted, JSON.stringify(result)).toHaveLength(outcome === 'uninitialized' ? 2 : 1);
  expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe('unrelated-ambient-account');
  if (outcome === 'rollback') {
    expect(result).toMatchObject({ ok: false, errorCode: 'provider_catalog_unavailable',
      details: { code: 'provider_catalog_unavailable', retryable: true, action: 'retry' } });
    expect(catalog.connections).toEqual([]);
    return;
  }
  if (outcome !== 'updated' && outcome !== 'uninitialized') {
    expect(result).toMatchObject({ ok: false, errorCode: outcome === 'conflict' ? 'provider_connection_changed' : `provider_catalog_${outcome}`,
      ...(outcome === 'conflict' ? { details: { retryable: true, action: 'review_connection' } } : {}) });
    expect(catalog.connections).toHaveLength(outcome === 'conflict' ? 0 : 1);
    return;
  }
  expect(result).toMatchObject({ ok: true, result: { status: 'success', action: 'createCustom', connection: { connectionId: 'pc_account' } } });
  expect(await execute('providers.connections.update', { action: 'update', connectionId: 'pc_account',
    expectedRevision: 0, displayName: 'Renamed Account Provider', displayNameMode: 'custom' })).toMatchObject({ ok: true });
  expect(await execute('providers.models.manual.add', { action: 'manualAdd', connectionId: 'pc_account',
    expectedConnectionRevision: 1, models: [{ id: 'manual-model' }] })).toMatchObject({ ok: true });
  expect(catalog.manualModelsByConnectionId[ProviderConnectionIdSchema.parse('pc_account')]).toMatchObject([{ id: 'manual-model' }]);
  expect(await execute('providers.connections.describe', { connectionId: 'pc_account' })).toMatchObject({
    ok: true, result: { status: 'success', connections: [{ connectionId: 'pc_account', displayName: 'Renamed Account Provider' }] } });
  expect(await execute('providers.connections.delete', { action: 'delete', connectionId: 'pc_account' })).toMatchObject({ ok: true });
  expect(catalog.connections).toEqual(outcome === 'uninitialized' ? retained.connections : []);
  if (outcome === 'uninitialized') expect(settingsRaw).toEqual({ unrelatedPreference: 'keep', providerDefaultModelSelectionsByAgentTargetKeyV1: {} });
  expect(catalog.manualModelsByConnectionId).toEqual({});
});

it('retains the admitted write rule on an encrypted Provider source snapshot', async () => {
  const credentials: persistence.Credentials = { token: 'provider-source-policy', encryption: { type: 'legacy', secret: Buffer.alloc(32, 7) } };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
  const content = sealAccountSettingsV2RawContent({ credentials, raw: {}, envelopeKind: 'encrypted', writePolicy,
    randomBytes: n => Buffer.alloc(n, 9) });
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/account/encryption/currentness') return readCurrentness();
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content } };
    return emptyAccountSettingsHistoryCaptureResponse(path) ?? { status: 404, data: {} };
  });
  await expect(createCliProviderConnectionsStore({ credentials }).readSourceSnapshot())
    .resolves.toMatchObject({ mode: 'e2ee', writePolicy });
});

it.each(['acknowledged', 'committed-without-response', 'still-absent'] as const)('settles first Provider catalog setup from Home authority: %s', async outcome => {
  const accountId = 'provider-migration-source';
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
  const reads: string[] = [];
  let committed: { revision: number; content: ReturnType<typeof ProviderConnectionsRowMutationV1Schema.parse>['content'] } | undefined;
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    reads.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return {
      status: 200, data: committed ? { status: 'present', ...committed } : { status: 'absent' },
    };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    return emptyAccountSettingsHistoryCaptureResponse(path) ?? { status: 404, data: {} };
  });
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    expect(new URL(String(input)).pathname).toBe('/v1/account/entity-rows/provider-connections');
    const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
    expect(mutation).toMatchObject({ expectedRevision: 'absent', sourceSettingsVersion: 7 });
    if (outcome !== 'still-absent') committed = { revision: 1, content: mutation.content };
    if (outcome !== 'acknowledged') throw new AxiosError('Catalog write response lost', 'ECONNRESET');
    return { status: 200, data: { status: 'updated', revision: 1, cursor: 1 } };
  });

  const result = await createCliProviderConnectionsStore({ credentials }).readCatalog();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(reads.filter(path => path === '/v1/account/entity-rows/provider-connections'))
    .toHaveLength(outcome === 'acknowledged' ? 1 : 2);
  expect(result).toMatchObject(outcome === 'still-absent'
    ? { status: 'unavailable', reason: 'authority-not-confirmed' }
    : { status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 });
  if (outcome === 'acknowledged') {
    expect(reads.filter(path => path === '/v1/account/encryption/currentness')).toHaveLength(4);
  }
});

it.each(['caller-cancelled', 'scope-retired'] as const)('settles a shared Provider read on %s', async (outcome) => {
  const credentials = { token: 'provider-shared-read-owner', encryption: null };
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
  setActiveAccountSettingsSnapshot(snapshot);
  let releaseRow!: () => void;
  const rowHeld = new Promise<void>(resolve => { releaseRow = resolve; });
  let enteredRow!: () => void;
  const rowStarted = new Promise<void>(resolve => { enteredRow = resolve; });
  let rowReads = 0;
  let rowSignal: AbortSignal | undefined;
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      rowReads++;
      if (config?.signal instanceof AbortSignal) rowSignal = config.signal;
      enteredRow();
      const signal = rowSignal;
      let cancel!: () => void;
      const aborted = new Promise<never>((_, reject) => { cancel = () => reject(new CanceledError()); });
      signal?.addEventListener('abort', cancel, { once: true });
      try { await Promise.race([rowHeld, aborted]); }
      finally { signal?.removeEventListener('abort', cancel); }
      return { status: 200, data: { status: 'present', revision: 7,
        content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
    const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
    if (historyResponse) return historyResponse;
    throw new Error(`Unexpected Provider HTTP boundary: ${path}`);
  });
  const caller = new AbortController();
  const initiator = refreshProviderConnectionsCatalogForCli({ expectedScopeKey: scopeKey, credentials, signal: caller.signal });
  await rowStarted;
  const survivor = refreshProviderConnectionsCatalogForCli({ expectedScopeKey: scopeKey, credentials });
  let settled: Awaited<typeof initiator> | undefined;
  void initiator.then(result => { settled = result; });
  try {
    if (outcome === 'caller-cancelled') {
      caller.abort();
      await vi.waitFor(() => expect(settled).toEqual({ status: 'unavailable', reason: 'cancelled' }));
      expect(rowSignal?.aborted).toBe(false);
      releaseRow();
      await expect(survivor).resolves.toMatchObject({ status: 'ready', revision: 7 });
      expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({ status: 'ready', revision: 7 });
    } else {
      setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: 'replacement', settingsVersion: 1 });
      expect(rowSignal?.aborted).toBe(true);
      await expect(survivor).resolves.toEqual({ status: 'unavailable', reason: 'scope-retired' });
      await expect(initiator).resolves.toEqual({ status: 'unavailable', reason: 'scope-retired' });
      expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toBeUndefined();
    }
    expect(rowReads).toBe(1);
  } finally {
    releaseRow();
    await Promise.allSettled([initiator, survivor]);
  }
});

it('opens keyless Plain Provider rows and refuses a late row from a retired Account lifetime', async () => {
  const credentials = { token: 'provider-catalog-owner', encryption: null };
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
  setActiveAccountSettingsSnapshot(snapshot);
  let release: (() => void) | undefined;
  const rowWait = new Promise<void>(resolve => { release = resolve; });
  let rowEntered: (() => void) | undefined;
  const rowStarted = new Promise<void>(resolve => { rowEntered = resolve; });
  let block = false;
  vi.spyOn(axios, 'get').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      if (block) { rowEntered?.(); await rowWait; }
      return { status: 200, data: { status: 'present', revision: 7, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
    if (historyResponse) return historyResponse;
    throw new Error(`Unexpected Provider HTTP boundary: ${path}`);
  });
  const store = createCliProviderConnectionsStore({ credentials });
  expect(await store.readCatalog()).toMatchObject({ status: 'ready', revision: 7, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 });
  block = true;
  const pending = store.readCatalog();
  await rowStarted;
  setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: 'replacement', settingsVersion: 1 });
  release?.();
  await expect(pending).rejects.toMatchObject({ code: 'scope-retired' });
  expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe('replacement');
});

it('reads retained row authority in its issued invocation Home without activating an absent catalog', async () => {
  const phases = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  const credentials = { token: 'provider-invocation-owner', encryption: null };
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  let current = true;
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
    serverHttpBaseUrl: 'https://captured-provider-home.invalid', isCurrent: async () => current });
  setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: 'unrelated-daemon-account' });
  let row: { status: 'absent' } | { status: 'deleted'; revision: number } = { status: 'absent' };
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    expect(String(url)).toBe('https://captured-provider-home.invalid/v1/account/entity-rows/provider-connections');
    return { status: 200, data: row };
  });
  const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Provider mutation'));
  const store = createCliProviderConnectionsStoreForOperation({ operationContext });
  expect(await store.readRow()).toEqual({ status: 'absent' });
  row = { status: 'deleted', revision: 11 };
  expect(await store.readRow()).toEqual(row);
  const records = phases.mock.calls.filter(([message]) => message === '[PROVIDER] Catalog phase');
  expect(records).toContainEqual(['[PROVIDER] Catalog phase', expect.objectContaining({ phase: 'row', status: 'completed' })]);
  expect(records).toContainEqual(['[PROVIDER] Catalog phase', expect.objectContaining({ phase: 'account_currentness', status: 'completed' })]);
  expect(JSON.stringify(records)).not.toContain(credentials.token);
  expect(JSON.stringify(records)).not.toContain(operationContext.serverHttpBaseUrl);
  expect(post).not.toHaveBeenCalled();
  expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toBeUndefined();
  current = false;
  await expect(store.readRow()).rejects.toMatchObject({ code: 'scope-retired' });
});

it('reopens an in-flight catalog read after a source visibility mutation before publishing its winner', async () => {
  const credentials = { token: 'provider-pending-read-owner', encryption: null };
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey });
  const initial = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [{ v: 1, id: 'pc_a', source: { kind: 'contribution', contributionKey: 'plugin/p' },
      role: 'default', displayName: 'A', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1 }] });
  let catalog = initial;
  let rowReads = 0;
  let release: (() => void) | undefined;
  const oldRowWait = new Promise<void>(resolve => { release = resolve; });
  let entered: (() => void) | undefined;
  const oldRowStarted = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      const captured = catalog;
      if (++rowReads === 1) { entered?.(); await oldRowWait; }
      return { status: 200, data: { status: 'present', revision: captured === initial ? 7 : 8, content: { t: 'plain', v: captured } } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected Provider pending-read HTTP boundary: ${path}`);
  });
  let committed: (() => void) | undefined;
  const mutationCommitted = new Promise<void>(resolve => { committed = resolve; });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/provider-connections');
    const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
    if (mutation.content?.t !== 'plain') throw new Error('Plain fixture must write Plain catalog');
    catalog = mutation.content.v;
    committed?.();
    return { status: 200, data: { status: 'updated', revision: 8, cursor: 8 } };
  });
  const pendingRead = refreshActiveProviderConnectionsCatalog({ credentials });
  await oldRowStarted;
  const execute = createCliProviderActionExecuteV1({ credentials, serverId: 'provider-home',
    serverHttpBaseUrl: 'https://pending-provider-home.invalid',
    callMachineAction: async () => { throw new Error('Visibility must not consult a daemon'); } });
  const action = execute({ actionId: 'providers.models.source_visibility.set', input: {
    action: 'setConnectionVisibility', connectionId: ProviderConnectionIdSchema.parse('pc_a'), shown: false,
  } }, { surface: 'cli', serverId: 'provider-home' });
  await mutationCommitted;
  release?.();
  expect(await action).toEqual({ ok: true, result: { status: 'updated' } });
  await pendingRead;
  expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({
    status: 'ready', revision: 8, catalog: { modelPickerVisibilityByConnectionId: { pc_a: false } },
  });
});

it.each(['cli', 'mcp', 'missing-grant', 'own-machine', 'guest-saved-key', 'guest-connected-account', 'openrouter', 'openrouter-management-key'] as const)(
  'adheres to Account Provider usage custody (%s)', async scenario => {
  const { createAccountProviderActionExecuteV1 } = await import('@happier-dev/protocol/providers/connections/accountProviderActionV1');
  const { homeSavedSecretFixture } = await import('@/settings/secrets/savedSecretCatalog.testkit');
  const pinnedHttp = await import('@/network/pinnedHttp');
  const withManagementKey = scenario === 'openrouter-management-key';
  const openRouter = scenario === 'openrouter' || withManagementKey;
  const key = 'fixture-provider-key-unshared';
  const secret = homeSavedSecretFixture({ resourceId: 'balance-key', value: key, ownerAccountId: 'requester' });
  const managementKey = 'fixture-provider-management-key-unshared';
  const managementSecret = homeSavedSecretFixture({ resourceId: 'management-key', value: managementKey, ownerAccountId: 'requester' });
  const serverId = 'balance-home';
  const serverHttpBaseUrl = 'https://balance-home.invalid';
  const sessionId = 'balance-session';
  const guest = scenario === 'guest-saved-key' || scenario === 'guest-connected-account';
  const onMachine = guest || scenario === 'own-machine';
  const credentials: persistence.StoredCredentials = {
    token: `fixture.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`,
    encryption: null,
    ...(onMachine ? { requesterSessionCredentialScope: { serverId, serverHttpBaseUrl, requesterSession: {
      sessionId, attribution: { accountId: 'requester', serverId, machineId: 'balance-machine', installationId: 'balance-installation' },
      machineAdmission: { custodianAccountId: guest ? 'other-person' : 'requester', role: 'use' },
    } } } : {}),
  };
  const account = { service: VERCEL_GATEWAY_ACCOUNT_PURPOSE.service, accountId: 'vercel-balance' };
  const connectedAccountSource = {
    account, purpose: { consumer: VERCEL_GATEWAY_PROVIDER_IDENTITY, purpose: VERCEL_GATEWAY_ACCOUNT_PURPOSE.purpose },
    endpointTemplateId: 'vercel-chat', usageSourceId: 'credits',
  };
  const connected = scenario === 'guest-connected-account';
  const connectedKey = 'fixture-vercel-guest-key';
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl, isCurrent: async () => true });
  const contributionKey = openRouter ? 'happier.provider.openrouter/openrouter' : 'happier.provider.deepseek/deepseek';
  const readDefinitions = async () => [
    { contributionKey, definition: openRouter ? OPENROUTER_PROVIDER_CONTRIBUTION : DEEPSEEK_PROVIDER_CONTRIBUTION, provenance: 'first_party' as const },
    { contributionKey: buildQualifiedPluginContributionKey(VERCEL_GATEWAY_PROVIDER_IDENTITY),
      definition: ProviderContributionV1Schema.parse(VERCEL_GATEWAY_MANIFEST.contributes.providers?.[0]), provenance: 'first_party' as const },
  ];
  let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  const seed = createAccountProviderActionExecuteV1({
    readDefinitions, assertCurrent() {}, readAgentProviderRequirements: async () => null, readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
    writeCatalog: async value => { catalog = value.catalog; return { status: 'updated' }; }, now: Date.now,
  });
  await expect(seed(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution',
    connectionId: 'pc_balance', contributionKey, displayName: null, savedSecretId: secret.ref, enable: true,
  }), { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } })).resolves.toMatchObject({ ok: true });
  if (scenario === 'missing-grant') catalog = { ...catalog, accountGrants: [] };
  if (withManagementKey) {
    await expect(seed(parseProviderActionRequestV1('providers.connections.secrets.bind', {
      scope: 'account', action: 'bindSecret', connectionId: 'pc_balance', credentialSlotId: 'managementKey', savedSecretId: managementSecret.ref,
    }), { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } })).resolves.toMatchObject({ ok: true });
  }

  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: 'unrelated-custodian', encryption: null });
  const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
  const configurationRevision = 'cscr_balance_team';
  const version = { revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision, authenticationModeId: 'oauth' };
  const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const endpoint = new URL(String(url));
    expect(endpoint.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (endpoint.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (endpoint.pathname === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
    if (endpoint.pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: withManagementKey
      ? { resources: [...secret.materials.resources, ...managementSecret.materials.resources] } : secret.materials };
    if (endpoint.pathname === '/v4/connect/qualified/credential') return { status: 200, data: {
      ...version, ref: account,
      content: { t: 'plain', v: { v: 1, values: { token: connectedKey } } },
      metadata: { kind: 'oauth', scopes: [] },
    } };
    if (endpoint.pathname === '/v4/connect/qualified/configuration') return { status: 200, data: {
      ...version, target: { kind: 'account', ref: account },
      configurationContent: { t: 'plain', v: { values: { teamId: 'team_balance' }, secretRefs: {} } },
    } };
    throw new Error(`Unexpected Home read: ${endpoint.pathname}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const reply = absentAccountPluginAvailabilityHttpResponse(String(url), body);
    if (!reply) throw new Error('Unexpected Home write');
    return reply;
  });
  const lookupAll: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> = dnsPromises.lookup;
  const address = [{ address: '93.184.216.34', family: 4 }];
  vi.mocked(lookupAll).mockResolvedValueOnce(address);
  if (withManagementKey) vi.mocked(lookupAll).mockResolvedValueOnce(address);
  const vendor = vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockImplementation(async request => {
    const readsCredits = withManagementKey && request.url === 'https://openrouter.ai/api/v1/credits';
    const response = readsCredits
      ? { url: 'https://openrouter.ai/api/v1/credits', body: { data: { total_credits: 10, total_usage: 12 } } }
      : openRouter
      ? { url: 'https://openrouter.ai/api/v1/key', body: { data: { usage_daily: 1, usage_weekly: 2, usage_monthly: 3, usage: 4, limit: null, limit_remaining: null } } }
      : connected
        ? { url: 'https://ai-gateway.vercel.sh/v1/credits?teamId=team_balance', body: { balance: '42.50', total_used: '1.75' } }
        : { url: 'https://api.deepseek.com/user/balance', body: { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '42.50' }] } };
    expect(request.url).toBe(response.url);
    expect(request.method).toBe('GET');
    expect(request.headers).toMatchObject({ authorization: `Bearer ${readsCredits ? managementKey : connected ? connectedKey : key}` });
    let body: Buffer | null = Buffer.from(JSON.stringify(response.body));
    return { status: 200, headers: { 'content-type': 'application/json' },
      async read() { const current = body; body = null; return current; }, contentLength: null, cancel() {} };
  });
  const logs = [vi.spyOn(logger, 'debug'), vi.spyOn(logger, 'debugLargeJson')];
  const providerActionExecute = createCliAccountProviderActionExecuteV1({ credentials, serverHttpBaseUrl, operationContext,
    ...(openRouter ? {} : { readDefinitions }) });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), providerActionExecute });
  const result = await executor.execute('providers.usage.refresh',
    connected ? { scope: 'account', connectedAccountSource } : { scope: 'account', connectionId: 'pc_balance' },
    onMachine ? { surface: 'agent', authority: 'account_automation', actionRequestId: 'balance-request',
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }
      : { surface: scenario === 'mcp' ? 'mcp' : 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
  if (guest) {
    expect.soft(result).toMatchObject({ ok: true, result: { status: 'success', sources: [
      { sourceId: connected ? 'credits' : 'balance', status: 'error', error: { code: 'provider_not_enabled_on_machine' } },
    ] } });
    const keyReads = home.mock.calls.filter(([url]) => [
      '/v1/account/saved-secrets/resources/materials', '/v4/connect/qualified/credential',
    ].includes(new URL(String(url)).pathname));
    expect.soft(keyReads.length, 'Home key reads').toBe(0);
    expect.soft(vendor.mock.calls.length, 'vendor reads').toBe(0);
  } else if (scenario === 'missing-grant') {
    expect(result).toMatchObject({ ok: false, errorCode: 'provider_connection_disabled' });
    expect(vendor).not.toHaveBeenCalled();
    expect(home.mock.calls.some(([url]) => String(url).includes('/resources/materials'))).toBe(false);
  } else if (openRouter) {
    expect(result).toMatchObject({ ok: true, result: { status: 'success', sources: [
      { sourceId: 'key-usage', status: 'ok', snapshot: { meters: expect.arrayContaining([
        expect.objectContaining({ meterId: 'key-spend-lifetime', used: 4 }),
        expect.objectContaining({ meterId: 'key-allowance', remaining: null }),
      ]) } },
      withManagementKey
        ? { sourceId: 'account-credits', status: 'ok', snapshot: { meters: [{ meterId: 'account-credits', remaining: -2 }] } }
        : { sourceId: 'account-credits', status: 'not_configured' },
    ] } });
    expect(vendor).toHaveBeenCalledTimes(withManagementKey ? 2 : 1);
  } else {
    expect(result).toMatchObject({ ok: true, result: { status: 'success', sources: [
      { sourceId: 'balance', status: 'ok', snapshot: { meters: [{ meterId: 'balance-USD', remaining: 42.5 }] } },
    ] } });
    expect(vendor).toHaveBeenCalledTimes(1);
  }
  const publicOutput = JSON.stringify([result, logs.flatMap(log => log.mock.calls)]);
  expect(publicOutput).not.toContain(key);
  expect(publicOutput).not.toContain(connectedKey);
  expect(publicOutput).not.toContain(managementKey);
});

it.each([
  { pluginId: 'happier.provider.deepseek', localId: 'deepseek', format: 'deepseek-balance' },
  { pluginId: 'happier.provider.ollama', localId: 'ollama-cloud', format: 'ollama-cloud-balance' },
  { pluginId: 'happier.provider.zai', localId: 'zai', format: 'zai-coding-plan-quota' },
  { pluginId: 'happier.provider.openrouter', localId: 'openrouter', format: 'openrouter-key-usage' },
])('acquires the bundled Account usage parser for $localId', async ({ pluginId, localId, format }) => {
  const { resolveAccountExecutionRuntime } = await import('@/plugins/runtime/accountExecutionRuntime');
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const response = absentAccountPluginAvailabilityHttpResponse(String(url), body);
    if (!response) throw new Error('Unexpected Home write');
    return response;
  });
  const { registry } = await resolveAccountExecutionRuntime({
    pluginIds: [pluginId],
    accountExecution: {
      credentials: { token: 'fixture.parser-account.signature', encryption: null },
      serverId: 'parser-home',
      serverUrl: 'https://parser-home.invalid',
      isCurrent: () => true,
      isCredentialCurrent: async () => true,
    },
  });
  try {
    const parsers = await registry.acquireProviderUsageParsers?.({ pluginId, localId });
    expect(parsers?.parsersByFormat[format], JSON.stringify(registry.pluginDiagnosticsByPluginId[pluginId])).toBeTypeOf('function');
  } finally {
    await registry.dispose();
  }
});
