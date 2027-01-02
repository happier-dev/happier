import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1,
    openPublicShareDataKeyV1, openSessionDataKeyBundleV0, sealAccountRecipientDataKey,
    sealPublicShareDataKeyV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { createArtifactPublicLinkActionsV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { type ArtifactIdScopeV1 } from '@happier-dev/protocol/artifacts/idScope';
import { PublicPageBodyV1Schema } from '@happier-dev/protocol/artifacts/publicPageV1';
import { StoredContentPublicShareReadResponseV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerArtifactSignedInLinkRoutes } from '@/app/api/routes/share/registerArtifactSignedInLinkRoutes';
import { registerStoredContentPublicShareRoutes } from '@/app/api/routes/share/registerStoredContentPublicShareRoutes';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { writeArtifactPublicShare } from '@/app/share/storedContentPublicShare';
import { writeArtifactSignedInLink } from '@/app/share/artifactSignedInLink';

describe('Review authenticated audience boundary', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-review-links-', initEncrypt: true,
            env: { HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function artifact(mode: 'plain' | 'e2ee', kind: string) {
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey) : {}) } });
        const id = randomUUID(), key = tweetnacl.randomBytes(32);
        const seal = async (value: unknown) => mode === 'plain'
            ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(value)) : new Uint8Array(await sealSessionDataKeyBundleV0(value, key));
        await db.artifact.create({ data: { id, accountId: owner.id, kind: `v1:other:${kind}`,
            header: await seal({ kind, v: 1, reviewId: id, title: 'Private code review' }),
            body: await seal({ body: JSON.stringify({ v: 1, rounds: [] }) }),
            dataEncryptionKey: mode === 'plain' ? privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: key, recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        return { id, accountId: owner.id, encryptedDataKey: mode === 'e2ee'
            ? sealPublicShareDataKeyV1({ dataKey: key, secret: 'fragment-secret', randomBytes: tweetnacl.randomBytes }) : undefined };
    }

    it.each(['plain', 'e2ee'] as const)('refuses anonymous links for a %s Review without publishing a link', async mode => {
        const row = await artifact(mode, 'review.v1');
        expect(await writeArtifactPublicShare({ userId: row.accountId, artifactId: row.id, lookupId: randomUUID(),
            encryptedDataKey: row.encryptedDataKey, authentication: createPresentUserSessionAccessAuthentication() }))
            .toMatchObject({ type: 'error', error: 'artifact_kind_not_shareable' });
        expect(await db.publicSessionShare.count({ where: { artifactId: row.id } })).toBe(0);
    });
    it.each(['plain', 'e2ee'] as const)('refuses signed-in links for a %s Review without publishing a link', async mode => {
        const row = await artifact(mode, 'review.v1');
        expect(await writeArtifactSignedInLink({ actorAccountId: row.accountId, artifactId: row.id, lookupId: randomUUID(),
            encryptedDataKey: row.encryptedDataKey })).toMatchObject({ ok: false, error: 'artifact_kind_not_shareable' });
        expect(await db.artifactSignedInLink.count({ where: { artifactId: row.id } })).toBe(0);
    });

    it('shares an ordinary encrypted document as a frozen anonymous page and as the original signed-in document', async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 82 });
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]));
        const current = recipients.get(accountId);
        if (!current) throw new Error('Expected the owner recipient');
        const artifactId = randomUUID();
        const header = { kind: 'ordinary.v1', title: 'Release notes', mime: 'text/plain', privateLabel: 'Owner only' };
        const body = 'Ready to ship';
        const dataKeys = new Map<string, Uint8Array>();
        const write = async (input: { artifactId: string; header: Readonly<Record<string, unknown>>; body: string; idScope?: ArtifactIdScopeV1 }) => {
            const dataKey = tweetnacl.randomBytes(32);
            const envelope = await sealAccountRecipientDataKey({
                recipient: { kind: 'other', recipient: current.recipient }, purpose: 'artifact',
                dataKey, randomBytes: tweetnacl.randomBytes,
            });
            const written = await createArtifact({
                actorUserId: accountId, artifactId: input.artifactId, idScope: input.idScope,
                kind: deriveArtifactStoredKindV1(input.header),
                header: new Uint8Array(await sealSessionDataKeyBundleV0(input.header, dataKey)),
                body: new Uint8Array(await sealSessionDataKeyBundleV0({ body: input.body }, dataKey)),
                dataEncryptionKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
            });
            expect(written).toMatchObject({ ok: true });
            dataKeys.set(input.artifactId, dataKey);
        };
        await write({ artifactId, header, body });

        const authentication = createPresentUserSessionAccessAuthentication();
        expect(await writeArtifactPublicShare({ userId: accountId, artifactId, lookupId: randomUUID(), authentication }))
            .toEqual({ type: 'error', error: 'artifact_kind_not_shareable' });

        await withAuthenticatedTestApp(app => {
            registerStoredContentPublicShareRoutes(app);
            registerArtifactSignedInLinkRoutes(app);
        }, async app => {
            const issued: ArtifactPublicLinkIssuedV1[] = [];
            const linkAction = createArtifactPublicLinkActionsV1({
                randomBytes: tweetnacl.randomBytes,
                writePublicCopy: write,
                onPublicLinkIssued: link => { issued.push(link); },
                read: async id => {
                    const dataKey = dataKeys.get(id);
                    if (!dataKey) return null;
                    const row = await db.artifact.findUniqueOrThrow({ where: { id } });
                    const header = await openSessionDataKeyBundleV0(row.header, dataKey);
                    const body = await openSessionDataKeyBundleV0(row.body, dataKey);
                    if (header.status !== 'authenticated' || typeof header.value !== 'object' || header.value === null
                        || body.status !== 'authenticated' || typeof body.value !== 'object' || body.value === null
                        || !('body' in body.value) || typeof body.value.body !== 'string') {
                        throw new Error('Expected an encrypted document');
                    }
                    return { artifactId: row.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
                        dataKey, header: { ...header.value }, body: body.value.body,
                        revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
                },
                request: async ({ method, path, body }) => {
                    const response = await app.inject({ method, url: path,
                        headers: { 'x-test-user-id': accountId, 'content-type': 'application/json' },
                        payload: JSON.stringify(body) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
            });

            await linkAction({ actionId: 'artifact.public_link.create', input: { artifactId } });
            const anonymous = issued[0];
            if (!anonymous) throw new Error('Expected the anonymous link');
            const visited = await app.inject({ url: `/v1/public-shares/${anonymous.lookupId}/content`,
                headers: { host: new URL(anonymous.url).host } });
            expect(visited.statusCode, visited.body).toBe(200);
            const shared = StoredContentPublicShareReadResponseV1Schema.parse(visited.json());
            if (shared.subject.kind !== 'artifact' || shared.content.kind !== 'artifact' || !shared.encryptedDataKey) {
                throw new Error('Expected an encrypted public page');
            }
            const copyId = shared.subject.id;
            expect(copyId).not.toBe(artifactId);
            expect(await db.publicSessionShare.findUnique({ where: { artifactId: copyId }, select: { workflowSourceArtifactId: true } }))
                .toEqual({ workflowSourceArtifactId: artifactId });
            expect(JSON.stringify(shared)).not.toContain(body);
            expect(JSON.stringify(shared)).not.toContain('Owner only');
            const copyKey = openPublicShareDataKeyV1({ encryptedDataKey: shared.encryptedDataKey, secret: anonymous.secret });
            if (!copyKey) throw new Error('Expected the link to open the copy key');
            expect(Buffer.from(copyKey).equals(dataKeys.get(artifactId)!)).toBe(false);
            const opened = await openSessionDataKeyBundleV0(privacyKit.decodeBase64(shared.content.body), copyKey);
            if (opened.status !== 'authenticated' || typeof opened.value !== 'object' || opened.value === null
                || !('body' in opened.value) || typeof opened.value.body !== 'string') throw new Error('Expected a sealed public page');
            expect(PublicPageBodyV1Schema.parse(JSON.parse(opened.value.body))).toMatchObject({
                title: 'Release notes', of: 'other', sections: [{ kind: 'text', markdown: body }],
            });
            expect(opened.value.body).not.toContain('Owner only');

            await expect(linkAction({ actionId: 'artifact.public_link.create', input: { artifactId, audience: 'signed_in' } }))
                .resolves.toMatchObject({ publicShare: { audience: 'signed_in', subject: { kind: 'artifact', id: artifactId } } });
        });
    });
});
