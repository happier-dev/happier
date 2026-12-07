import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatSharedSavedSecretRefV1, sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1,
    verifyAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { hashPasswordMaterial } from '@/app/auth/password/passwordMaterialVerifier';
import { createSavedSecretResourceInTx, listSavedSecretResourcePageForAccountInTx } from './savedSecretResourceService';

const emailPassword = { kind: 'home_method' as const, methodId: 'email_password' };
const authentication = { authenticationAuthority: 'present_user' as const, authenticationEvidence: [emailPassword] };

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Saved Secret page admission cost', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) throw new Error('Disposable PostgreSQL required');
        Object.assign(process.env, {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: 'none',
        });
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it('preserves paged encrypted material status and corrupt-row isolation without disclosing material', async () => {
        const keys = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keys.publicKey);
        const verified = verifyAccountContentKeyBindingV1({ accountSigningPublicKey: Buffer.from(binding.publicKey, 'hex'),
            contentPublicKey: binding.contentPublicKey, signature: binding.contentPublicKeySig });
        if (!verified) throw new Error('Fixture binding must verify');
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...binding } });
        const resourceId = randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId, displayName: 'Encrypted', kind: 'token', encryptionMode: 'e2ee',
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: dataKey,
                content: { v: 1, name: 'Encrypted', kind: 'token', value: 'synthetic-secret' }, randomBytes: tweetnacl.randomBytes }),
            keyEnvelopes: [{ recipientAccountId: owner.id, recipientContentPublicKeyFingerprint: verified.contentPublicKeyFingerprint,
                encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey, recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }) }],
        }))).toMatchObject({ ok: true });
        const check = async (materialStatus: string) => {
            const result = await inTx(tx => listSavedSecretResourcePageForAccountInTx(tx, { actorAccountId: owner.id, limit: 1 }));
            expect(result).toMatchObject({ ok: true, value: { resources: [{ materialStatus }], nextCursor: null } });
            expect(JSON.stringify(result)).not.toContain('storedContent');
            expect(JSON.stringify(result)).not.toContain('encryptedDataKey');
        };
        await check('ready');
        // Malformed persisted envelopes are deliberate trust-boundary corruption controls.
        await db.savedSecretResourceKeyEnvelope.updateMany({ where: { resourceId }, data: { encryptedDataKey: new Uint8Array([1]) } });
        await check('update_required');
        await db.savedSecretResourceKeyEnvelope.deleteMany({ where: { resourceId } });
        await check('preparing_encrypted_access');
        await db.savedSecretResource.update({ where: { id: resourceId }, data: { storedContent: '{}' } });
        await check('resource_corrupt');
    });

    it.each(['direct-only', 'Team-qualified', 'Team-refused', 'filtered-page'] as const)(
        'projects %s metadata without re-reading or re-qualifying admitted rows', async scenario => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: viewer.id, status: 'friend' } });
            const hash = await hashPasswordMaterial(new TextEncoder().encode('synthetic-password'));
            for (const accountId of [owner.id, viewer.id]) {
                await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: `${accountId}@example.test`, profile: {} } });
                await db.accountPasswordCredential.create({ data: { accountId, credential: { v: 1, kind: 'plain_password_hash', hash } } });
            }
            const team = await db.team.create({ data: { name: 'Restricted',
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [emailPassword] } } });
            await db.teamMembership.createMany({ data: [
                { accountId: owner.id, teamId: team.id, role: 'owner' },
                { accountId: viewer.id, teamId: team.id, role: 'member' },
            ] });
            const prefix = randomUUID();
            const ids = (scenario === 'Team-refused' ? [0, 1] : [0, 1, 2]).map(index => `${prefix}-${index}`);
            for (const [index, resourceId] of ids.entries()) {
                const teamGrant = scenario !== 'direct-only' && (scenario !== 'filtered-page' || index === 0);
                expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
                    accountId: owner.id, resourceId, displayName: resourceId, kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: resourceId, kind: 'token', value: 'synthetic-secret' } },
                    authentication: { ...authentication, env: process.env },
                    ...(teamGrant ? { teamGrants: [team.id] } : { accountGrants: [viewer.id] }),
                }))).toMatchObject({ ok: true });
            }
            const read = async (qualified: boolean, cursor?: string) => {
                const counts: Record<string, number> = {};
                // Observe genuine Prisma boundary reads; every operation still reaches PostgreSQL.
                const page = await inTx(tx => listSavedSecretResourcePageForAccountInTx(new Proxy(tx, {
                    get(target, property, receiver) {
                        const delegate = Reflect.get(target, property, receiver);
                        if (!['savedSecretResource', 'team', 'teamMembership', 'account'].includes(String(property))) return delegate;
                        return new Proxy(delegate, { get(inner, method, innerReceiver) {
                            const operation = Reflect.get(inner, method, innerReceiver);
                            if (typeof operation !== 'function') return operation;
                            return (...args: unknown[]) => {
                                const key = `${String(property)}.${String(method)}`;
                                counts[key] = (counts[key] ?? 0) + 1;
                                if (property === 'account' && method === 'findMany'
                                    && JSON.stringify(args[0]).includes('AccountPasswordCredential')) {
                                    counts.authenticationFacts = (counts.authenticationFacts ?? 0) + 1;
                                }
                                return Reflect.apply(operation, inner, args);
                            };
                        } });
                    },
                }), { actorAccountId: viewer.id, limit: 1, ...(cursor ? { cursor } : {}),
                    authentication: { ...authentication, env: process.env, authenticationEvidence: qualified ? [emailPassword] : [] } }));
                if (!page.ok) throw new Error('Expected catalog page');
                expect(JSON.stringify(page.value)).not.toContain('synthetic-secret');
                return { value: page.value, counts };
            };
            // Same fixture's positive admission control precedes the weaker-credential request.
            if (scenario === 'Team-refused' || scenario === 'filtered-page') {
                expect((await read(true)).value.resources).toMatchObject([{ ref: formatSharedSavedSecretRefV1(ids[0]) }]);
            }
            const qualified = scenario === 'Team-qualified';
            const { value, counts } = await read(qualified);
            const refused = scenario === 'Team-refused';
            const filtered = scenario === 'filtered-page';
            expect(value.resources).toMatchObject(refused ? [] : [{ ref: formatSharedSavedSecretRefV1(ids[filtered ? 1 : 0]), materialStatus: 'ready' }]);
            expect(value.resources).toHaveLength(refused ? 0 : 1);
            expect(value.nextCursor).toBe(refused ? null : ids[filtered ? 1 : 0]);
            expect(counts['savedSecretResource.findMany']).toBe(filtered || refused ? 2 : 1);
            expect(counts['team.findMany'] ?? 0).toBe(scenario === 'direct-only' ? 0 : 1);
            expect(counts['teamMembership.findMany'] ?? 0).toBe(scenario === 'direct-only' ? 0 : 2);
            expect(counts.authenticationFacts ?? 0).toBe(qualified ? 1 : 0);
            if (filtered) {
                const next = await read(false, value.nextCursor!);
                expect(next.value.resources).toMatchObject([{ ref: formatSharedSavedSecretRefV1(ids[2]) }]);
                expect(next.value.nextCursor).toBeNull();
                expect(next.counts['savedSecretResource.findMany']).toBe(1);
                expect(next.counts['team.findMany'] ?? 0).toBe(0);
            }
            // A new request must qualify again, never reuse a process-wide result.
            if (qualified) expect((await read(false)).value.resources).toEqual([]);
        });
});
