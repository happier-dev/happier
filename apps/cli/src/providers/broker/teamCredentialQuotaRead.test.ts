import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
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
