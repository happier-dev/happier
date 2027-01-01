import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import * as installationStore from '@/daemon/identity/store';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import type { SignedProviderBrokerQuotaRouteGrantV4 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createTeamCredentialQuotaContributionReader } from './teamCredentialQuotaRead';
import { recordedShareAdmission, shareEntry } from './teamCredentialShareAdmission.testkit';

it.each([{ shared: true }, { shared: false }])('reads the usage of an account only when its owner shared it ($shared)', async ({ shared }) => {
  const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account', credentialIncarnation: 'sign-in',
    target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'owner-account' } } });
  const keys = await machineSecretGrantTestKeys();
  const installation = { installationId: 'quota-fixture', publicKey: Buffer.from(nacl.sign.keyPair.fromSeed(keys.seed).publicKey).toString('base64url') };
  const kem = await loadXWingDraft11();
  const grantId = 'quota-grant';
  const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  onTestFinished(() => storedSeed.mockRestore());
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
    readInstallation: () => installation,
    shareAdmission: recordedShareAdmission(shared ? [shareEntry({ teamId: 'team', resourceId: 'share', source })] : []),
    admit: async () => ({ ok: true, sealedSources: Buffer.from(sealXWingBoxV1({
      plaintext: Buffer.from(JSON.stringify([{ teamId: 'team', resourceId: 'share', source }])),
      recipientPublicKey: keys.xWingPublicKey, kem, randomBytes: nacl.randomBytes,
      purpose: 'team-credential', context: new TextEncoder().encode(grantId) })).toString('base64') }) });
  await expect(read({ authority: { payload: { grantId } } as SignedProviderBrokerQuotaRouteGrantV4, signal: new AbortController().signal }))
    .resolves.toEqual({ ok: false, reasonCode: 'quota_unavailable' });
  expect(usageReads > 0).toBe(shared);
});

it.each([false, true])('counts each shared account once with vendor refusal hints enabled: %s', async exhausted => {
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool', poolIncarnation: 'pool-row',
    target: { kind: 'group', service, groupId: 'work' } });
  const keys = await machineSecretGrantTestKeys();
  const installation = { installationId: 'quota-fixture', publicKey: Buffer.from(nacl.sign.keyPair.fromSeed(keys.seed).publicKey).toString('base64url') };
  const kem = await loadXWingDraft11();
  const grantId = 'quota-grant';
  const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  onTestFinished(() => storedSeed.mockRestore());
  const secret = new Uint8Array(32).fill(6);
  const credentials = { token: 'sharer', encryption: { type: 'legacy' as const, secret } };
  const currentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  const backupSource = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool', poolIncarnation: 'backup-row',
    target: { kind: 'group', service, groupId: 'backup' } });
  const shares = [{ teamId: 'team', resourceId: 'share', source }, { teamId: 'team', resourceId: 'backup-share', source: backupSource }];
  const readAtMs = 1_000_000;
  // Both readings are older than the refusals: the vendor is not asked again before the reset.
  const accounts = ['first', 'second'].map((accountId, index) => {
    const recordKey = { providerId: 'test', accountSubjectId: `subject-${accountId}`, subjectKind: 'account' as const, quotaScope: 'account' as const };
    const remainingPct = index === 0 ? 10 : 70;
    return { accountId, recordId: buildProviderAccountUsageRecordId(recordKey), exhaustedUntilMs: readAtMs + (index === 0 ? 9_000 : 7_000),
      snapshot: ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
        accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId }, observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000,
        source: 'providerHttp', confidence: 'confirmed', meters: [{ meterId: 'session', label: 'Session', used: null, limit: null, unit: 'unknown',
          usedPct: 10, utilizationPct: 10, remainingPct: 90, resetsAt: readAtMs + 8_000, status: 'ok', details: {} },
        { meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown',
          usedPct: 100 - remainingPct, utilizationPct: 100 - remainingPct, remainingPct, resetsAt: readAtMs + 600_000, status: 'ok', details: {} }] }) };
  });
  const http = vi.spyOn(axios, 'get').mockImplementation(async raw => {
    const url = new URL(String(raw));
    if (url.pathname === '/v1/account/encryption/currentness') return await currentness();
    if (url.pathname.endsWith('/group')) {
      const { groupId } = JSON.parse(url.searchParams.get('group')!) as { groupId: string };
      const backup = groupId === 'backup';
      return { status: 200, data: { group: { v: 1, ref: { service, groupId }, incarnation: backup ? 'backup-row' : 'pool-row',
        displayName: null, policy: { v: 2, strategy: 'priority', autoSwitch: true }, activeConnectedAccountId: backup ? 'first' : 'second',
        generation: 2, runtimeStateRevision: 2, state: {}, createdAt: 1, updatedAt: 1,
        members: (backup ? accounts.slice(0, 1) : accounts).map(({ accountId, exhaustedUntilMs }) => ({
          v: 1, connectedAccountId: accountId, priority: 1, enabled: true, createdAt: 1, updatedAt: 1,
          state: exhausted && (backup || accountId === 'second') ? {
            quotaExhaustedUntilMs: exhaustedUntilMs, lastFailureKind: 'usage_limit',
          } : {},
        })) } } };
    }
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
    readInstallation: () => installation,
    shareAdmission: recordedShareAdmission(shares.map((share, index) => shareEntry({
      ...share, poolAccountIds: index === 0 ? ['first', 'second'] : ['first'],
    }))),
    admit: async () => ({ ok: true, sealedSources: Buffer.from(sealXWingBoxV1({
      plaintext: Buffer.from(JSON.stringify(shares)),
      recipientPublicKey: keys.xWingPublicKey, kem, randomBytes: nacl.randomBytes,
      purpose: 'team-credential', context: new TextEncoder().encode(grantId) })).toString('base64') }) });
  await expect(read({ authority: { payload: { grantId } } as SignedProviderBrokerQuotaRouteGrantV4, signal: new AbortController().signal }))
    .resolves.toMatchObject({ ok: true, windows: [
      { meterId: 'session', remainingPct: exhausted ? 0 : 90, resetsAt: readAtMs + (exhausted ? 7_000 : 8_000), observations: 2 },
      { meterId: 'weekly', remainingPct: 40, resetsAt: readAtMs + 600_000, observations: 2 },
    ] });
  // A recipient whose pool uses only the week is not told that it is used up because the session is.
  await expect(read({ authority: { payload: { grantId, quotaLimitSelection: { mode: 'selected', providerLimitIds: ['weekly'] } } } as
    SignedProviderBrokerQuotaRouteGrantV4, signal: new AbortController().signal }))
    .resolves.toMatchObject({ ok: true, windows: [{ meterId: 'weekly', remainingPct: 40, resetsAt: readAtMs + 600_000 }] });
});
