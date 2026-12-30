import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
  QualifiedConnectedAccountProfileV4Schema,
  QualifiedConnectedAccountConfigurationSnapshotV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { getProviderAccountUsageRefreshErrorAt } from '@happier-dev/protocol/connect/account-usage-primitives';
import { openSealedProviderAccountUsageSnapshot, sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { QualifiedProviderAccountUsageWriteV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createConnectedAccountHostRuntimeInvoker } from '@/plugins/runtime/connectedAccounts/runtimeInvoker';
import { createGlobalFetchRuntime } from '@/plugins/runtime/fetch/globalFetchRuntime';
import { createPluginHttpService } from '@/plugins/runtime/fetch/service';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { activate, manifest } from '../../../../../../packages/plugin-sdk/examples/http-quota-source/index';
import {
  CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountControlCommandRequestSchema,
} from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { QualifiedConnectedAccountConfigurationPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { executeConnectedServiceConfigurationActionV1 } from '@happier-dev/protocol/connect/executeConfigurationActionV1';
import { registerMachineConnectedAccountRpcHandlers } from '@/api/machine/rpcHandlers.connectedAccounts';
import { createConnectedAccountDaemonRuntime } from '../ConnectedAccountDaemonRuntime';
import { createQualifiedConnectedAccountDaemonPersistence } from '../qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota, ConnectedServiceQuotasCoordinator } from './ConnectedServiceQuotasCoordinator';
import { invokeQuota } from './invokeQuota';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

const account = { service: { pluginId: manifest.id, localId: 'http-quota' }, accountId: 'exact-account' };
const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
const configurationRevision = 'configuration-1';
const observedAtMs = 1_767_225_600_000;
const endpointPath = '/quota?key=private-query';
const token = 'private-bearer';
const sample = { v: 1, observedAtMs, windows: [{
  id: 'five-hour', label: 'Five hours', used: 40, limit: 100, remaining: 60, unit: 'requests',
  resetsAtMs: observedAtMs + 3_600_000, windowDurationMs: 18_000_000,
}] };

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listening address');
  return `http://127.0.0.1:${address.port}`;
}

async function fixture(endpoint: string, { storageMode = 'e2ee', bearerToken = token, useSavedSecret = false, requiredBearerToken = false }: {
  storageMode?: 'plain' | 'e2ee'; bearerToken?: string | null; useSavedSecret?: boolean; requiredBearerToken?: boolean;
} = {}) {
  const plugin = await createPluginTestkit({ manifest, module: { activate } });
  onTestFinished(() => plugin.dispose());
  const runtime = plugin.registration('connectedAccountDescriptors', account.service.localId);
  if (!runtime) throw new Error('Expected a registered Connected Account runtime');
  const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(manifest.contributes.connectedAccountDescriptors?.[0]);
  if (requiredBearerToken) {
    const field = descriptor.authentication.modes[0]?.configuration?.fields.find(field => field.id === 'bearerToken');
    if (!field) throw new Error('Expected the declared Bearer token');
    Object.assign(field, { required: true });
  }
  const lease = {
    ref: account.service, descriptor, runtime, isCurrent: () => true,
    occurrenceId: createPluginRuntimeOccurrenceId(manifest.id),
    sourceCustody: { kind: 'development' as const, registeredRootId: 'http-quota-test' },
  };
  const http = createPluginHttpService({ adapter: createGlobalFetchRuntime() });
  const invoker = createConnectedAccountHostRuntimeInvoker({
    resolveRuntime: async () => lease,
    resolvePlugin: () => ({ version: manifest.version, hostAccessRequests: [] }),
    resolveHostPolicy: () => ({ hostAccess: [], serviceBinding: createPluginInvocationServiceBinding(lease.occurrenceId, 'quota-test') }),
    // The test uses the real HTTP service and transport. Other platform services are unused.
    createServices: () => ({ http }) as PluginInvocationContext['services'],
    registerRawForRedaction() {},
  });
  const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(17) };
  const registry = {
    resolveConnectedAccountRuntime: async () => lease, connectedAccountRuntimeInvoker: invoker,
    connectedAccountContributions: { describe: () => lease, list: () => [lease] },
  };
  const registryLease = () => ({ registry, source: 'active' as const, release: async () => {} });
  const reloadController = { acquireRuntimeRegistry: async () => registryLease(), tryAcquireRuntimeRegistry: registryLease, isRuntimeRegistryCurrent: () => true };
  const credentials = { token: 'home-bearer', encryption: storageMode === 'e2ee' ? encryption : null };
  const getAccountEncryptionMode = async () => storageMode;
  const seal = (kind: 'credential' | 'configuration', payload: unknown) =>
    sealQualifiedConnectedAccountContentEnvelope({
      kind, payload, randomBytes: (length) => new Uint8Array(length).fill(42),
      ...(storageMode === 'e2ee' ? { accountMode: 'e2ee' as const, material: encryption,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) } : { accountMode: 'plain' as const }),
    });
  const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref: account, authenticationModeId: 'endpoint', revisionSemantics: 'revisioned', credentialRevision, configurationRevision,
    metadata: { scopes: [], kind: 'token' }, content: seal('credential', { v: 1, values: { configured: 'true' } }),
  });
  const savedSecretRef = formatSharedSavedSecretRefV1('quota-account-secret');
  const configurationContent = seal('configuration', {
    values: { endpoint }, secretRefs: useSavedSecret ? { bearerToken: savedSecretRef } : {},
    ...(bearerToken === null || useSavedSecret ? {} : { secretValues: { bearerToken } }),
  });
  let configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
    target: { kind: 'account', ref: account }, authenticationModeId: 'endpoint',
    revisionSemantics: 'revisioned', credentialRevision, configurationRevision, configurationContent,
  });
  let configurationMalformed = false;
  const malformedConfigurationRevision = 'configuration-malformed';
  const malformedConfigurationContent = seal('configuration', { values: { endpoint }, secretValues: { bearerToken } });
  const readCredential: NonNullable<Parameters<typeof createQualifiedConnectedAccountDaemonPersistence>[0]['readCredential']> =
    async ({ ref }) => ref.accountId !== account.accountId ? null
      : { ...credential, configurationRevision: configurationMalformed ? malformedConfigurationRevision : configuration.configurationRevision };
  const readConfiguration: NonNullable<Parameters<typeof createQualifiedConnectedAccountDaemonPersistence>[0]['readConfiguration']> =
    async ({ target }) => target.ref.accountId !== account.accountId ? null : configurationMalformed
      ? { ...configuration, configurationRevision: malformedConfigurationRevision, configurationContent: malformedConfigurationContent }
      : configuration;
  const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController, credentials, getAccountEncryptionMode, readCredential, readConfiguration,
    configuration: { read: async () => null, secrets: {
      admit: async references => {
        if (!useSavedSecret || !references.includes(savedSecretRef)) return;
        return { read: async reference => reference === savedSecretRef ? bearerToken : null };
      },
      has: async reference => useSavedSecret && reference === savedSecretRef,
      read: async () => null,
    } },
  });
  const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, authenticationModeId: 'endpoint',
    revisionSemantics: 'revisioned', credentialRevision, configurationReady: true, configurationRevision, scopes: [], status: 'connected', kind: 'token' });
  const recover = vi.fn(async () => false);
  return {
    openControl: () => {
      let revision = 1;
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials, getAccountEncryptionMode, readCredential, readConfiguration,
        secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
        mutateConfiguration: async ({ patch: input }) => {
          const patch = QualifiedConnectedAccountConfigurationPatchV4Schema.parse(input);
          expect(patch.expectedConfigurationRevision).toBe(configuration.configurationRevision);
          expect(patch.expectedCredentialRevision).toBe(credentialRevision);
          configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
            ...configuration,
            configurationRevision: `configuration-${++revision}`,
            configurationContent: patch.replacementContentEnvelope,
          });
          return { success: true, credentialRevision, configurationRevision: configuration.configurationRevision };
        },
      });
      const daemon = createConnectedAccountDaemonRuntime({
        reloadController: reloadController as unknown as Parameters<typeof createConnectedAccountDaemonRuntime>[0]['reloadController'],
        persistence, configurationConsequences: { assertAvailable: async () => {}, apply: async () => {} },
        revocation: {
          token: credentials.token, establishedRuntimeOwner: owner,
          deleteCredential: vi.fn(), resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'absent',
          cleanupAccountHomes: vi.fn(),
        },
      });
      onTestFinished(() => daemon.dispose());
      const rpcHandlers = new Map<string, (request: unknown) => unknown>();
      const machineId = 'quota-machine';
      registerMachineConnectedAccountRpcHandlers({
        rpcHandlerManager: { registerHandler: (method, handler) => {
          rpcHandlers.set(method, request => handler(request as never));
        } },
        machineId, getRuntime: () => daemon,
      });
      const controlCommand = rpcHandlers.get(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD);
      if (!controlCommand) throw new Error('Expected the computer RPC handler');
      const target = { kind: 'account', account } as const;
      const call = (action: 'connectedServices.configuration.get' | 'connectedServices.configuration.replace', operands = {}) =>
        executeConnectedServiceConfigurationActionV1({
          assertCurrent() {}, request: vi.fn(), mutatePurposeBindings: vi.fn(), resolveAgent: vi.fn(), resetQuota: vi.fn(),
          controlCommand: async (targetMachineId, command) => controlCommand(
            ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: targetMachineId, command }),
          ),
        }, action, { machineId, target, ...operands });
      return {
        replace: (expectedRevision: string | null, endpoint: string, secretValues: Record<string, string | null>) =>
          call('connectedServices.configuration.replace', { expectedRevision, values: { endpoint }, secretValues }),
        read: () => call('connectedServices.configuration.get'),
      };
    },
    profile, recover, configurationContent, owner, encryption,
    setConfigurationMalformed: (malformed: boolean) => {
      configurationMalformed = malformed;
      return malformed ? { ...profile, configurationRevision: malformedConfigurationRevision } : profile;
    },
    invoke: (requested: typeof profile = { ...profile, configurationRevision: configuration.configurationRevision }) => invokeQuota({ runtime: owner, profile: requested, fetchTimeoutMs: null,
      now: () => observedAtMs, beforeInvoke: () => 'basis-unchanged', assertProviderCallAllowed() {},
      recoverUnauthorized: recover, onTimeout() {},
    }),
  };
}

describe('configured HTTP quota through the qualified operation', () => {
  it.each(['plain', 'e2ee'] as const)('uses the exact qualified source and publishes normalized windows (%s)', async mode => {
    const calls: unknown[] = [];
    const origin = await listen((request, response) => {
      calls.push({ method: request.method, path: request.url, authorization: request.headers.authorization });
      response.end(JSON.stringify(sample));
    });
    const { profile, invoke, configurationContent } = await fixture(`${origin}${endpointPath}`, { storageMode: mode });
    if (mode === 'e2ee') {
      expect(configurationContent.t).toBe('encrypted');
      expect(JSON.stringify(configurationContent)).not.toContain(token);
    }
    await expect(invoke({ ...profile, ref: { ...profile.ref, accountId: 'different-account' } })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    const { result } = await invoke();
    expect(calls).toEqual([{ method: 'GET', path: endpointPath, authorization: `Bearer ${token}` }]);
    expect(result).not.toBeNull();
    const snapshot = buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota({ profile, quota: result!, staleAfterMs: 60_000 });
    expect(snapshot).toMatchObject({ observedAtMs, source: 'providerHttp', state: 'loaded_data', meters: [{
      meterId: 'five-hour', label: 'Five hours', unit: 'requests', used: 40, limit: 100,
      remaining: 60, utilizationPct: 40, resetAtMs: sample.windows[0]!.resetsAtMs, windowDurationMs: 18_000_000,
    }] });
  });

  it.each(['plain', 'e2ee'] as const)('removes a saved optional Bearer token through the computer and reopened configuration (%s)', async storageMode => {
    const requests: { path: string | undefined; authorization: string | undefined }[] = [];
    const origin = await listen((request, response) => {
      requests.push({ path: request.url, authorization: request.headers.authorization });
      response.end(JSON.stringify(sample));
    });
    const first = `${origin}/quota`;
    const second = `${origin}/quota-edited`;
    const source = await fixture(first, { storageMode, bearerToken: null });
    if (storageMode === 'e2ee') {
      const accountCurrentness = createAccountEncryptionCurrentnessRequestFixture({ token: 'home-bearer', encryption: source.encryption });
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') return accountCurrentness();
        throw new Error('Unexpected Home request');
      });
      onTestFinished(() => { get.mockRestore(); });
    }
    const control = await runWithServerHttpBaseUrl(origin, async () => source.openControl());
    const read = async () => {
      const result = await control.read();
      expect(result).toHaveProperty('configuration');
      return (result as { configuration: { revision: string; configuredSecretFieldIds: string[] } }).configuration;
    };

    await expect(control.replace(configurationRevision, first, { bearerToken: token })).resolves.toMatchObject({ applied: true });
    const saved = await read();
    expect(saved.configuredSecretFieldIds).toEqual(['bearerToken']);
    await expect(source.invoke()).resolves.toMatchObject({ result: { observedAtMs } });

    await expect(control.replace(saved.revision, second, {})).resolves.toMatchObject({ applied: true });
    const edited = await read();
    expect(edited.configuredSecretFieldIds).toEqual(['bearerToken']);
    await expect(source.invoke()).resolves.toMatchObject({ result: { observedAtMs } });

    await expect(control.replace(edited.revision, second, { bearerToken: null })).resolves.toMatchObject({ applied: true });
    expect((await read()).configuredSecretFieldIds).toEqual([]);
    await expect(control.replace(edited.revision, second, { bearerToken: token })).resolves.toMatchObject({
      ok: false, errorCode: 'connected_account_configuration_changed',
    });
    await expect(source.invoke()).resolves.toMatchObject({ result: { observedAtMs } });
    expect(requests).toEqual([
      { path: '/quota', authorization: `Bearer ${token}` },
      { path: '/quota-edited', authorization: `Bearer ${token}` },
      { path: '/quota-edited', authorization: undefined },
    ]);
  });

  it('refuses to remove an inline secret required by the descriptor', async () => {
    const origin = await listen((_request, response) => response.end(JSON.stringify(sample)));
    const endpoint = `${origin}/quota`;
    const source = await fixture(endpoint, { storageMode: 'plain', requiredBearerToken: true });
    const control = await runWithServerHttpBaseUrl(origin, async () => source.openControl());

    await expect(control.replace(configurationRevision, endpoint, { bearerToken: null })).resolves.toMatchObject({
      ok: false, errorCode: 'connected_account_configuration_invalid',
    });
    await expect(control.read()).resolves.toMatchObject({
      configuration: { revision: configurationRevision, configuredSecretFieldIds: ['bearerToken'] },
    });
  });

  it('can read a source that does not require credentials', async () => {
    const requestAuthorization = vi.fn();
    const origin = await listen((request, response) => {
      requestAuthorization(request.headers.authorization);
      response.end(JSON.stringify({ ...sample, windows: [] }));
    });
    const { invoke } = await fixture(`${origin}${endpointPath}`, { bearerToken: null });
    await expect(invoke()).resolves.toMatchObject({ result: { observedAtMs, limits: [] } });
    expect(requestAuthorization).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('refuses a Saved Secret reference in an account configuration before reading the endpoint', async () => {
    const requestAuthorization = vi.fn();
    const origin = await listen((request, response) => {
      requestAuthorization(request.headers.authorization);
      response.end(JSON.stringify(sample));
    });
    // Account configuration keeps its secrets inline; only service configuration can reference a Saved Secret.
    const { invoke } = await fixture(`${origin}${endpointPath}`, { useSavedSecret: true });
    await expect(invoke()).rejects.toMatchObject({ code: 'connected_account_configuration_invalid' });
    expect(requestAuthorization).not.toHaveBeenCalled();
  });

  it.each([
    ['withdrawn consent', 'quota_refresh_consent_required'],
    ['OAuth reconnection required', 'quota_refresh_reconnect_required'],
    ['OAuth reconnection required after a failed outcome write', 'quota_refresh_reconnect_required'],
    ['configuration without secretRefs', 'connected_account_configuration_invalid'],
  ] as const)('settles an addressed E2EE refresh with %s and recovers on the next request', async (refusal, code) => {
    let now = observedAtMs;
    let consented = true;
    const failsFirstWrite = refusal === 'OAuth reconnection required after a failed outcome write';
    let rejectedWrite = false;
    const calls: (string | undefined)[] = [];
    const origin = await listen((request, response) => {
      calls.push(request.headers.authorization);
      response.end(JSON.stringify({ ...sample, observedAtMs: now }));
    });
    const { profile, invoke, owner, encryption, setConfigurationMalformed } = await fixture(`${origin}${endpointPath}`);
    const { result } = await invoke();
    if (!result) throw new Error('Expected retained provider usage');
    const initial = buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota({ profile, quota: result, staleAfterMs: 120_000 });
    let snapshot = initial;
    let listedProfile = profile;
    let status: 'ok' | 'unavailable' | 'estimated' | 'error' = 'ok';
    let refreshRequestedAt: number | undefined;
    const writes: unknown[] = [];
    const storedRecord = () => ({
      content: { t: 'encrypted' as const, c: sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, material: encryption, snapshot,
        randomBytes: length => new Uint8Array(length).fill(42) }).ciphertext },
      metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status,
        ...(refreshRequestedAt === undefined ? {} : { refreshRequestedAt }) },
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async requestUrl => {
      const url = new URL(String(requestUrl));
      if (url.pathname === '/v1/account/encryption/currentness') {
        return createAccountEncryptionCurrentnessRequestFixture({ token: 'home-bearer', encryption })();
      }
      if (url.pathname === '/v4/connect/qualified/provider-account-usage/day-summaries') {
        return { status: 200, data: { summaries: [], missingDays: [] } };
      }
      if (url.pathname === '/v4/connect/qualified/provider-account-usage/record'
        && url.searchParams.get('recordId') === initial.recordId) {
        return { status: 200, data: { ...storedRecord(), sources: [{ bindingKind: 'account', ref: account }] } };
      }
      throw new Error('Unexpected Usage Home route');
    });
    onTestFinished(() => get.mockRestore());
    const coordinator = new ConnectedServiceQuotasCoordinator({
      credentials: { token: 'home-bearer', encryption },
      now: () => now, randomBytes: length => new Uint8Array(length).fill(42),
      readAccountSettings: () => ({ connectedServicesAccountUsageReadsByServiceIdV1: {
        [buildQualifiedConnectedAccountLocalSubjectId(account)]: consented,
      } }),
      api: {
        getConnectedServiceQuotaSnapshotSealed: async () => null, getConnectedServiceCredentialSealed: async () => null },
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner: owner,
        listScheduledAccounts: async () => [listedProfile],
        resolveAccountStatusConsent: async () => ({ service: account.service, accountScoped: true, agents: [],
          consent: { notice: 'Reads usage from the configured endpoint.', learnMoreUrl: 'https://quota.example/usage' } }),
        readQuota: async ({ ref }) => ({
          ref,
          sourceResolution: { source: { ref, bindingKind: 'account' }, recordId: snapshot.recordId,
            providerAccountId: snapshot.recordKey.accountSubjectId, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs },
          ...storedRecord(),
        }),
        writeProviderAccountUsage: async ({ write }) => {
          const parsed = QualifiedProviderAccountUsageWriteV4Schema.parse(write);
          if (failsFirstWrite && !rejectedWrite && parsed.status === 'error') {
            rejectedWrite = true;
            throw new axios.AxiosError('Transient test transport failure', 'ERR_NETWORK');
          }
          const next = parsed.sealedPayload && openSealedProviderAccountUsageSnapshot({ material: encryption, sealed: parsed.sealedPayload });
          if (parsed.status === 'refresh_requested' || !next) throw new Error('Expected an encrypted usage publication');
          snapshot = next;
          status = parsed.status;
          writes.push(parsed);
          if (refreshRequestedAt !== undefined
            && Math.max(next.fetchedAtMs, getProviderAccountUsageRefreshErrorAt(next) ?? 0) >= refreshRequestedAt) refreshRequestedAt = undefined;
          return { success: true, source: { status: 'linked' } };
        },
      },
    });
    onTestFinished(() => coordinator.disposeInBandQuotaPersistence());
    const tick = () => runWithServerHttpBaseUrl('https://quota-home.example', () => coordinator.tickOnce());
    const requestRefresh = () => {
      refreshRequestedAt = ++now;
      coordinator.invalidateInventory({ quotaRefreshRecordIds: [initial.recordId] });
    };
    await tick();
    if (refusal === 'withdrawn consent') consented = false;
    if (code === 'quota_refresh_reconnect_required') listedProfile = { ...profile, status: 'needs_reauth' };
    if (refusal === 'configuration without secretRefs') listedProfile = setConfigurationMalformed(true);
    requestRefresh();
    const requestedAt = now;
    const schedule = await tick();
    if (failsFirstWrite) {
      expect(rejectedWrite).toBe(true);
      expect(writes).toHaveLength(0);
      expect(refreshRequestedAt).toBe(requestedAt);
      expect(schedule.nextAutomaticRunAfterMs).toBeGreaterThan(0);
      now += schedule.nextAutomaticRunAfterMs!;
      await tick();
    }

    expect(calls).toEqual([`Bearer ${token}`]);
    expect(refreshRequestedAt).toBeUndefined();
    expect(writes).toMatchObject([{ recordId: initial.recordId, expectedCredentialRevision: credentialRevision,
      expectedConfigurationRevision: listedProfile.configurationRevision, status: 'error' }]);
    expect(snapshot).toMatchObject({ state: 'error_last_known_good', meters: initial.meters,
      fetchedAtMs: initial.fetchedAtMs, observedAtMs: initial.observedAtMs,
      diagnostics: [{ kind: 'provider_http', code, observedAtMs: requestedAt }] });
    expect(JSON.stringify(snapshot.diagnostics)).not.toMatch(/quota-account-secret|private-(query|bearer)/);
    await tick();
    expect(writes).toHaveLength(1);

    consented = true;
    listedProfile = setConfigurationMalformed(false);
    requestRefresh();
    await tick();
    expect(calls).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
    expect(refreshRequestedAt).toBeUndefined();
    expect(snapshot).toMatchObject({ state: 'loaded_data', fetchedAtMs: now });
    expect(snapshot.diagnostics).toBeUndefined();
  });

  it.each([
    { status: 401, code: 'http_quota_unauthorized', category: 'auth_failure', recoveries: 1 },
    { status: 403, code: 'http_quota_http_failure', category: 'network', recoveries: 0 },
    { status: 429, code: 'http_quota_temporarily_unavailable', category: 'provider_backoff', recoveries: 0, retryAfterMs: 30_000 },
    { status: 503, code: 'http_quota_temporarily_unavailable', category: 'provider_backoff', recoveries: 0, retryAfterMs: 30_000 },
  ])('classifies HTTP $status without disclosing URL or body', async ({ status, code, category, recoveries, retryAfterMs }) => {
    const origin = await listen((_request, response) => {
      response.writeHead(status, { 'Retry-After': '30' }).end('private-response');
    });
    const { invoke, recover } = await fixture(`${origin}${endpointPath}`);
    const failure = await invoke().catch(error => error);
    expect(failure).toMatchObject({ status, providerCode: code, quotaFetchErrorCode: category, retryAfterMs: retryAfterMs ?? null });
    expect(JSON.stringify(failure) + String(failure)).not.toMatch(/private-(query|bearer|response)/);
    expect(recover).toHaveBeenCalledTimes(recoveries);
  });

  it.each(['invalid JSON', 'unknown field', 'duplicate window'] as const)('rejects %s without retaining response content', async problem => {
    const origin = await listen((_request, response) => {
      const body = problem === 'invalid JSON' ? 'private-response'
        : JSON.stringify(problem === 'unknown field' ? { ...sample, privateField: 'private-response' }
          : { ...sample, windows: [...sample.windows, ...sample.windows] });
      response.end(body);
    });
    const { invoke, recover } = await fixture(`${origin}${endpointPath}`);
    const failure = await invoke().catch(error => error);
    expect(failure).toMatchObject({ providerCode: 'http_quota_invalid_response', quotaFetchErrorCode: 'malformed' });
    expect(JSON.stringify(failure) + String(failure)).not.toMatch(/private-(query|bearer|response)/);
    expect(recover).not.toHaveBeenCalled();
  });

  it('refuses redirects and URL userinfo before forwarding any request', async () => {
    const received = vi.fn();
    const redirected = await listen((request, response) => { received(request.url); response.end(); });
    const original = vi.fn();
    const origin = await listen((request, response) => {
      original(request.url);
      response.writeHead(307, { location: `${redirected}/other?key=private-location` }).end('private-response');
    });
    const redirect = await fixture(`${origin}${endpointPath}`);
    const failure = await redirect.invoke().catch(error => error);
    expect(failure).toMatchObject({ providerCode: 'http_quota_redirect_refused' });
    expect(JSON.stringify(failure) + String(failure)).not.toMatch(/private-(query|bearer|response|location)/);
    const invalid = await fixture(origin.replace('://', '://user:private-userinfo@') + endpointPath);
    const invalidFailure = await invalid.invoke().catch(error => error);
    expect(invalidFailure).toMatchObject({ providerCode: 'http_quota_endpoint_invalid' });
    expect(JSON.stringify(invalidFailure) + String(invalidFailure)).not.toContain('private-userinfo');
    expect(original).toHaveBeenCalledExactlyOnceWith(endpointPath);
    expect(received).not.toHaveBeenCalled();
  });
});
