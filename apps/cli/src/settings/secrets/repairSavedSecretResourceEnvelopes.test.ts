import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { buildItemSharesKvKeyV1, createItemShareStoreV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createAccountKvHttpFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountKvHttpFixture';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliAccountKvJsonTransport } from '@/api/client/accountKvJsonTransport';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { updateOwnedSavedSecretResourceForOperation } from './personalSavedSecretActionHost';
import { repairSavedSecretResourceEnvelopesForOperation } from './repairSavedSecretResourceEnvelopes';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';

const homeId = 'srv_owner_home';
const resourceId = 'secret-a';
const secret = new Uint8Array(32).fill(7);
const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
const credentials: StoredCredentials = { token, encryption: { type: 'legacy', secret } };
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** A Home that names one waiting person for the owner's secret and serves the given content beside its key. */
async function openHome(options: Readonly<{ contentOf: string; recorded: boolean }>) {
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
  const kv = createAccountKvHttpFixture();
  const dataKey = new Uint8Array(32).fill(9);
  const ownPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
  const waiting = tweetnacl.box.keyPair().publicKey;
  const recipient = async (accountId: string, publicKey: Uint8Array, accountSecret: Uint8Array) => ({
    account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
    readiness: { status: 'available', contentPublicKey: base64(publicKey), contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
    envelopeStatus: 'missing', ...await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret }) });
  const answers: Record<string, unknown> = {
    [PRIVATE_LABEL_RECIPIENT_CENSUS_PATH]: { contentEncryptionMode: 'e2ee', recipients: [await recipient('owner', ownPublicKey, secret)] },
    '/v1/account/encryption/currentness': { mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) },
    '/v1/features/authenticated': { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } },
    '/v1/account/saved-secrets/resources/materials': { resources: [{ resourceId, encryptionMode: 'e2ee',
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: options.contentOf, mode: 'e2ee', resourceDataKey: dataKey,
        content: { v: 1, name: 'Key', kind: 'token', value: 'private-value' }, randomBytes: tweetnacl.randomBytes }),
      recipientEnvelope: { recipientContentPublicKeyFingerprint: material.contentPublicKeyFingerprint,
        encryptedDataKey: base64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey,
          recipientPublicKey: ownPublicKey, randomBytes: tweetnacl.randomBytes })) },
      entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'owner',
        name: 'Key', kind: 'token', revision: 4, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] },
    '/v1/account/saved-secrets/resources/envelope-census': { resourceId, revision: 4, nextCursor: null, recipients: [await recipient('ada', waiting, new Uint8Array(32).fill(17))] },
    '/v1/account/saved-secrets/resources/envelopes/repair': { resourceId, revision: 4 },
  };
  let repairs = 0;
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://home.test');
    if (pathname.endsWith('/envelopes/repair')) repairs++;
    if (await kv.handle(request, response)) return;
    response.setHeader('Content-Type', 'application/json');
    response.statusCode = answers[pathname] ? 200 : 404;
    response.end(JSON.stringify(answers[pathname] ?? {}));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const serverHttpBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (options.recorded) await createItemShareStoreV1('saved_secret', createCliAccountKvJsonTransport({ credentials,
    key: buildItemSharesKvKeyV1('saved_secret'), serverBaseUrl: serverHttpBaseUrl,
    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) }))
    .set([{ id: resourceId, audience: { accountIds: ['ada'], teamIds: [], groupIds: [] } }]);
  const expectedScopeKey = resolveAccountSettingsScopeKeyForToken(token);
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
      scopeKey: expectedScopeKey, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready', savedSecretResources: [] } });
  return { expectedScopeKey, operationContext, serverHttpBaseUrl, repairs: () => repairs,
    /** The stored secret, as the Home answers it. */
    store(row: Readonly<Record<string, unknown>>, revision: number) {
      const { resources: [current] } = answers['/v1/account/saved-secrets/resources/materials'] as { resources: [{ entry: object }] };
      answers['/v1/account/saved-secrets/resources/materials'] = { resources: [{ ...current, ...row, entry: { ...current.entry, revision } }] };
    } };
}

async function deliver(options: Parameters<typeof openHome>[0]) {
  const { repairs, expectedScopeKey, operationContext } = await openHome(options);
  const outcome = await repairSavedSecretResourceEnvelopesForOperation({ credentials, expectedScopeKey, resourceId, expectedRevision: 4,
    assertCurrent: async () => {}, operationContext }).then(() => 'settled', (error: { reason?: string }) => error.reason);
  return { outcome, repairs: repairs() };
}

it.each([
  { contentOf: resourceId, recorded: true, expected: { outcome: 'settled', repairs: 1 } },
  { contentOf: resourceId, recorded: false, expected: { outcome: 'settled', repairs: 0 } },
  { contentOf: 'secret-b', recorded: true, expected: { outcome: 'reference_corrupt', repairs: 0 } },
])('sends a key only to a recorded person and only when it opens that secret itself ($contentOf, recorded: $recorded)', async ({ expected, ...home }) => {
  expect(await deliver(home)).toEqual(expected);
});

it.each([true, false])('says who still waits when an edit encrypts a secret that was shared before (recorded: %s)', async recorded => {
  const home = await openHome({ contentOf: resourceId, recorded });
  home.store({ encryptionMode: 'plain', recipientEnvelope: null, storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
    content: { v: 1, name: 'Key', kind: 'token', value: 'private-value' } }) }, 3);
  await expect(runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => updateOwnedSavedSecretResourceForOperation({ credentials, resourceId, expectedRevision: 3, nextValue: 'rotated-value',
    operationContext: home.operationContext, executeMutation: async ({ storedContent, keyEnvelopes }) => {
      const { encryptedDataKey, recipientContentPublicKeyFingerprint } = keyEnvelopes![0]!;
      home.store({ encryptionMode: 'e2ee', storedContent, recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint } }, 4);
      return { resourceId, revision: 4 };
    } }))).resolves.toEqual({ resourceId, revision: 4, ...(recorded ? {} : { preparation: { status: 'pending' } }) });
  expect(home.repairs()).toBe(recorded ? 1 : 0);
});
