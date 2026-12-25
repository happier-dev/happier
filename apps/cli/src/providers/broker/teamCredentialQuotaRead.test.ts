import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveBoxPublicKeyFromEd25519PublicKey, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import type { SignedProviderBrokerQuotaRouteGrantV4 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createTeamCredentialQuotaContributionReader } from './teamCredentialQuotaRead';
import { recordedShareAdmission, shareEntry } from './teamCredentialShareAdmission.testkit';

it.each([{ shared: true }, { shared: false }])('reads the usage of an account only when its owner shared it ($shared)', async ({ shared }) => {
  const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account', credentialIncarnation: 'sign-in',
    target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'owner-account' } } });
  const installation = nacl.sign.keyPair();
  const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(6) };
  const credentials = { token: 'sharer', encryption };
  const currentness = createAccountEncryptionCurrentnessRequestFixture({ token: credentials.token, encryption });
  let usageReads = 0;
  const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') return await currentness();
    usageReads++;
    return { status: 404, data: {} };
  });
  onTestFinished(() => http.mockRestore());
  const read = createTeamCredentialQuotaContributionReader({ credentials, now: () => 1,
    readInstallationPrivateKey: () => installation.secretKey,
    shareAdmission: recordedShareAdmission(shared ? [shareEntry({ teamId: 'team', resourceId: 'share', source })] : []),
    admit: async () => ({ ok: true, sealedSources: Buffer.from(sealBoxBundle({
      plaintext: Buffer.from(JSON.stringify([{ teamId: 'team', resourceId: 'share', source }])),
      recipientPublicKey: deriveBoxPublicKeyFromEd25519PublicKey(installation.publicKey), randomBytes: nacl.randomBytes })).toString('base64') }) });
  await expect(read({ authority: { payload: {} } as SignedProviderBrokerQuotaRouteGrantV4, signal: new AbortController().signal }))
    .resolves.toEqual({ ok: false, reasonCode: 'quota_unavailable' });
  expect(usageReads > 0).toBe(shared);
});

it('reads a shared pool from the usage its accounts publish, with the accounts a vendor refused as used up', async () => {
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool', poolIncarnation: 'pool-row',
    target: { kind: 'group', service, groupId: 'work' } });
  const installation = nacl.sign.keyPair();
  const secret = new Uint8Array(32).fill(6);
  const credentials = { token: 'sharer', encryption: { type: 'legacy' as const, secret } };
  const currentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  const readAtMs = 1_000_000;
  // Both readings are older than the refusals: the vendor is not asked again before the reset.
  const accounts = ['first', 'second'].map((accountId, index) => {
    const recordKey = { providerId: 'test', accountSubjectId: `subject-${accountId}`, subjectKind: 'account' as const, quotaScope: 'account' as const };
    return { accountId, recordId: buildProviderAccountUsageRecordId(recordKey), exhaustedUntilMs: readAtMs + (index === 0 ? 9_000 : 7_000),
      snapshot: ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
        accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId }, observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000,
        source: 'providerHttp', confidence: 'confirmed', meters: [{ meterId: 'session', label: 'Session', used: null, limit: null, unit: 'unknown',
          usedPct: 10, utilizationPct: 10, remainingPct: 90, resetsAt: readAtMs + 8_000, status: 'ok', details: {} },
        { meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown',
          usedPct: 40, utilizationPct: 40, remainingPct: 60, resetsAt: readAtMs + 600_000, status: 'ok', details: {} }] }) };
  });
  const http = vi.spyOn(axios, 'get').mockImplementation(async raw => {
    const url = new URL(String(raw));
    if (url.pathname === '/v1/account/encryption/currentness') return await currentness();
    if (url.pathname.endsWith('/group')) return { status: 200, data: { group: { v: 1, ref: { service, groupId: 'work' }, incarnation: 'pool-row',
      displayName: null, policy: { v: 2, strategy: 'priority', autoSwitch: true }, activeConnectedAccountId: 'second', generation: 2, runtimeStateRevision: 2,
      state: {}, createdAt: 1, updatedAt: 1, members: accounts.map(({ accountId, exhaustedUntilMs }) => ({ v: 1, connectedAccountId: accountId, priority: 1,
        enabled: true, state: { quotaExhaustedUntilMs: exhaustedUntilMs, lastFailureKind: 'usage_limit' }, createdAt: 1, updatedAt: 1 })) } } };
    if (url.pathname.endsWith('/sources/resolve')) {
      const asked = JSON.parse(url.searchParams.get('source')!) as { bindingKind: string; ref: { accountId: string } };
      const account = accounts.find(({ accountId }) => accountId === asked.ref.accountId)!;
      // The owner's daemon publishes an account's usage for the account itself, not for each pool it is in.
      return asked.bindingKind === 'account' ? { status: 200, data: { source: asked, recordId: account.recordId,
        providerAccountId: account.snapshot.recordKey.accountSubjectId, fetchedAt: 100, staleAfterMs: 1000 } } : { status: 404, data: {} };
    }
    if (url.pathname.endsWith('/record')) {
      const { snapshot } = accounts.find(({ recordId }) => recordId === url.searchParams.get('recordId'))!;
      const sealed = sealProviderAccountUsageSnapshot({ material: { type: 'legacy', secret },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), snapshot, randomBytes: nacl.randomBytes });
      return { status: 200, data: { content: { t: 'encrypted', c: sealed.ciphertext, subscription: sealed.subscription,
        recoveryCreditDetails: sealed.recoveryCreditDetails }, sources: [],
        metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' } } };
    }
    throw new Error(`Unexpected read ${url.pathname}`);
  });
  onTestFinished(() => http.mockRestore());
  const read = createTeamCredentialQuotaContributionReader({ credentials, now: () => readAtMs,
    readInstallationPrivateKey: () => installation.secretKey,
    shareAdmission: recordedShareAdmission([shareEntry({ teamId: 'team', resourceId: 'share', source, poolAccountIds: ['first', 'second'] })]),
    admit: async () => ({ ok: true, sealedSources: Buffer.from(sealBoxBundle({
      plaintext: Buffer.from(JSON.stringify([{ teamId: 'team', resourceId: 'share', source }])),
      recipientPublicKey: deriveBoxPublicKeyFromEd25519PublicKey(installation.publicKey), randomBytes: nacl.randomBytes })).toString('base64') }) });
  await expect(read({ authority: { payload: {} } as SignedProviderBrokerQuotaRouteGrantV4, signal: new AbortController().signal }))
    .resolves.toMatchObject({ ok: true, windows: [
      { meterId: 'session', remainingPct: 0, resetsAt: readAtMs + 7_000, observations: 2 },
      { meterId: 'weekly', remainingPct: 60, resetsAt: readAtMs + 600_000, observations: 2 },
    ] });
});
