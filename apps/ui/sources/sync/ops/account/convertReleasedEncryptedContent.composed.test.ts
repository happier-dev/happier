// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, jsonResponse, restoreTestAccount } from '../../accountChangeCatchUpTestFixture';
import { expect, it } from 'vitest';
import { AccountReleasedContentConversionRequestV1Schema, type AccountReleasedContentConversionRequestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

it('stores released encrypted content in the Plain form when the App opens the Account with its kept key', async () => {
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
    const secret = new Uint8Array(32).fill(41);
    const encryption = await Encryption.create(secret);
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    const content = new ArtifactEncryption(dataKey);
    const row = { id: '00000000-0000-4000-8000-000000000041', ownership: { kind: 'ordinary' }, publicAudience: 'none', dataKeyPurpose: 'artifact',
        header: await content.encryptHeader({ v: 1, kind: 'prompt_doc.v2', title: 'Released prompt' }), headerVersion: 1,
        body: await content.encryptBody({ body: 'Released body' }), bodyVersion: 1,
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        revisions: [], provenance: null, provenanceDataEncryptionKey: null };
    const stored: AccountReleasedContentConversionRequestV1[] = [];
    await restoreTestAccount({
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url'), custody: 'historical' },
        accountMode: 'plain',
        physicalRequest: (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === '/v1/account/profile') return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false, releasedContent: true } }));
            if (pathname === '/v1/account/encryption/artifacts') return Promise.resolve(jsonResponse({
                ownerAccountId: ACCOUNT_ID, encryptionMode: 'e2ee', items: [row], nextCursor: null }));
            if (pathname === '/v1/account/encryption/migrate/todos/inventory') return Promise.resolve(jsonResponse({ items: [] }));
            if (pathname !== '/v1/account/encryption/released-content') return undefined;
            stored.push(AccountReleasedContentConversionRequestV1Schema.parse(JSON.parse(String(init?.body))));
            return Promise.resolve(jsonResponse({ success: true }));
        },
    });
    await waitForHomeGovernance(() => expect(stored).toHaveLength(1));
    const [item] = stored[0]!.artifacts;
    expect(item).toMatchObject({ artifactId: row.id, expectedHeaderVersion: 1, expectedBodyVersion: 1, expectedDataEncryptionKey: row.dataEncryptionKey });
    expect(decodePlainArtifactStoredContent(item!.header)).toMatchObject({ title: 'Released prompt', kind: 'prompt_doc.v2' });
    expect(decodePlainArtifactStoredContent(item!.body)).toEqual({ body: 'Released body' });
});
