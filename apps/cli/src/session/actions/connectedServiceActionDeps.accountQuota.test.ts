import { resolve } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import * as undici from 'undici';
import { expect, it, vi } from 'vitest';

import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { PLUGIN_MANIFEST as codexManifest } from '@happier-dev/plugins-codex/manifest';
import { PLUGIN_MANIFEST as devinManifest } from '@happier-dev/plugins-devin/manifest';
import { CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedProviderAccountUsageWriteV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createPortableConnectedAccountAuthenticationHttpFixture } from '@/testkit/connectedAccountAuthentication';
import * as accountExecutionRuntime from '@/plugins/runtime/accountExecutionRuntime';
import { logger } from '@/ui/logger';
import { createCliConnectedServiceAction } from './connectedServiceActionDeps';

vi.mock('undici', async importOriginal => {
  const undici = await importOriginal<typeof import('undici')>();
  return { ...undici, fetch: vi.fn(undici.fetch) };
});

const usagePath = '/v4/connect/qualified/provider-account-usage';
const providerCredential = 'synthetic-provider-credential';
const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
const keys = nacl.box.keyPair();
const encryption = { type: 'dataKey' as const, machineKey: keys.secretKey, publicKey: keys.publicKey,
  contentRoot: deriveAccountContentRootV2(keys.secretKey) };
const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

it.each([
  { surface: 'cli', mode: 'plain', consent: 'on', want: 'applied' },
  { surface: 'cli', mode: 'e2ee', consent: 'on', want: 'applied' },
  { surface: 'mcp', mode: 'plain', consent: 'on', want: 'applied' },
  { surface: 'mcp', mode: 'e2ee', consent: 'on', want: 'applied' },
  { surface: 'cli', mode: 'plain', consent: 'off', want: 'quota_fetch_disabled' },
  { surface: 'mcp', mode: 'e2ee', consent: 'absent', want: 'quota_fetch_disabled' },
  { surface: 'cli', mode: 'plain', consent: 'on', want: 'unsupported_action' },
  { surface: 'cli', mode: 'plain', consent: 'off', want: 'quota_fetch_disabled', service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE },
] as const)('refreshes computer-free quota on $surface for a $mode Account with consent $consent ($want) $service', async scenario => {
  const { surface, mode, consent, want } = scenario;
  const service = 'service' in scenario ? scenario.service : undefined;
  const codex = service !== undefined;
  const manifest = codex ? codexManifest : devinManifest;
  const account = { service: service ?? { pluginId: devinManifest.id, localId: 'devin-account' }, accountId: 'work' };
  const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins', codex ? 'codex' : 'devin');
  const source = { ref: account, bindingKind: 'account' as const };
  const home = 'https://account-quota.test';
  const fixture = await createPortableConnectedAccountAuthenticationHttpFixture(home, {
    accountId: `quota-${account.service.localId}-${surface}-${mode}-${want}-${consent}`,
    encryptionMode: mode,
    additional: [{ manifest, projectRoot, artifactId: 'connected-account-authentication',
      entryPath: resolve(projectRoot, 'src/connectedAccounts/account.ts'), activateExport: 'activate', manifestExport: null }],
  });
  const credentials = { ...fixture.credentials, encryption: mode === 'e2ee' ? encryption : null };
  const currentness = await createAccountSealCurrentnessFixture(credentials, fixture.serverId);
  const fetchHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
    const url = new URL(String(resource));
    if (url.origin === home && url.pathname.startsWith('/v1/features')) return Response.json(fixture.features);
    throw new Error(`Unexpected Home fetch: ${url.pathname}`);
  });
  const expectedHeader = `admitted-${surface}`;
  const writes: ReturnType<typeof QualifiedProviderAccountUsageWriteV4Schema.parse>[] = [];
  const admittedWrites: unknown[] = [];
  const rawSettings = consent === 'absent' ? {} : {
    [CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY]: { [buildQualifiedPluginContributionKey(account.service)]: consent === 'on' },
  };
  const credentialPayload = { v: 1, values: { credentialMode: 'session', sessionToken: providerCredential } };
  const baseAdapter = axios.getAdapter(axios.defaults.adapter);
  axios.defaults.adapter = async config => {
    const path = new URL(axios.getUri(config)).pathname;
    const respond = (data: unknown) => ({ status: 200, statusText: 'OK', data, headers: {}, config });
    if (path === '/v1/account/encryption') return respond({ mode, updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return respond(currentness);
    if (path === '/v2/account/settings') return respond({ version: 1, content: mode === 'plain' ? { t: 'plain', v: rawSettings }
      : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', material: encryption, writePolicy,
        payload: rawSettings, randomBytes: nacl.randomBytes }) } });
    if (path === '/v4/connect/qualified/groups') return respond({ groups: [] });
    if (path === '/v4/connect/qualified/credential') return respond({ ref: account, authenticationModeId: 'browser-session',
      revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null,
      content: sealQualifiedConnectedAccountContentEnvelope(mode === 'plain'
        ? { kind: 'credential', accountMode: 'plain', payload: credentialPayload, randomBytes: nacl.randomBytes }
        : { kind: 'credential', accountMode: 'e2ee', material: encryption, writePolicy, payload: credentialPayload, randomBytes: nacl.randomBytes }),
      metadata: {} });
    if (path === usagePath) {
      expect(config.method).toBe('post');
      expect(config.headers.get('X-Action-Requester')).toBe(expectedHeader);
      writes.push(QualifiedProviderAccountUsageWriteV4Schema.parse(JSON.parse(config.data)));
      return respond({ success: true });
    }
    const write = writes.at(-1);
    if (write && path === `${usagePath}/sources/resolve`) return respond({ source, recordId: write.recordId,
      providerAccountId: write.recordKey.accountSubjectId, fetchedAt: write.fetchedAt, staleAfterMs: write.staleAfterMs });
    if (write && path === `${usagePath}/record`) return respond({ content: write.payloadMode === 'plain_json_v1'
      ? { t: 'plain', v: write.snapshot } : { t: 'encrypted', c: write.sealedPayload?.ciphertext },
      metadata: { fetchedAt: write.fetchedAt, staleAfterMs: write.staleAfterMs, status: 'ok' }, sources: [source] });
    return baseAdapter(config);
  };
  const provider = vi.mocked(undici.fetch).mockImplementation(async (url, options) => {
    expect(new URL(String(url)).pathname).toBe('/exa.seat_management_pb.SeatManagementService/GetUserStatus');
    const body = options?.body instanceof Uint8Array ? new TextDecoder().decode(options.body) : options?.body;
    expect(body).toContain(providerCredential);
    return undici.Response.json({ userStatus: { userId: 'observed-user', planStatus: { dailyQuotaRemainingPercent: 70 } } });
  });
  const context = { surface, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const } };
  const machine = vi.fn(async () => { throw new Error('Account quota has no Machine'); });
  const action = createCliConnectedServiceAction({ credentials, serverId: fixture.serverId, serverHttpBaseUrl: home,
    isCredentialCurrent: () => true, callMachineAction: machine,
    resolveHeaders(caller, actionId, request) {
      expect(caller).toBe(context);
      if (request.path === usagePath) {
        expect(actionId).toBe('connectedServices.quota.refresh');
        admittedWrites.push(request.body);
      }
      return { Authorization: `Bearer ${credentials.token}`, 'X-Action-Requester': expectedHeader };
    } });
  const dispose = vi.fn(async () => { throw new Error('test registry disposal failed'); });
  const injectDisposalFailure = surface === 'cli' && mode === 'plain' && want !== 'unsupported_action';
  const realResolveRuntime = accountExecutionRuntime.resolveAccountExecutionRuntime;
  const resolveRuntime = injectDisposalFailure ? vi.spyOn(accountExecutionRuntime, 'resolveAccountExecutionRuntime')
    .mockImplementation(async input => {
      const runtime = await realResolveRuntime(input);
      const realDispose = runtime.registry.dispose.bind(runtime.registry);
      vi.spyOn(runtime.registry, 'dispose').mockImplementation(async options => {
        await realDispose(options);
        await dispose();
      });
      return runtime;
    }) : undefined;
  const warn = vi.spyOn(logger, 'warnLocalFile');
  try {
    if (mode === 'e2ee') await fixture.publishArtifacts(credentials);
    const ref = want === 'unsupported_action' ? { ...account, service: fixture.service } : account;
    const result = await action({ actionId: 'connectedServices.quota.refresh', input: { account: ref, scope: 'account' }, context });
    if (want === 'applied') {
      expect(result).toEqual({ applied: true });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(writes).toEqual([expect.objectContaining({ source, expectedCredentialRevision: credentialRevision,
        expectedConfigurationRevision: null, payloadMode: mode === 'plain' ? 'plain_json_v1' : 'sealed_account_scoped_v1' })]);
      expect(admittedWrites).toEqual(writes);
      expect(JSON.stringify(writes)).not.toContain(providerCredential);
      const quota = await action({ actionId: 'connectedServices.quota.get', input: { source }, context, readPendingResetStarts: false });
      expect(quota).toMatchObject({ current: { meters: [expect.objectContaining({ meterId: 'daily', remainingPct: 70, usedPct: 30 })] } });
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: want });
      expect(provider).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(admittedWrites).toEqual([]);
    }
    if (injectDisposalFailure) {
      expect(dispose).toHaveBeenCalledOnce();
      expect(warn.mock.calls.some(([message]) => /dispos/i.test(message))).toBe(true);
    }
    expect(fixture.machineRequests).toBe(0);
    expect(machine).not.toHaveBeenCalled();
  } finally {
    resolveRuntime?.mockRestore();
    warn.mockRestore();
    provider.mockReset();
    fetchHome.mockRestore();
    await fixture.close();
  }
});
