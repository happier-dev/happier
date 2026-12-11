import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { auth } from '@/app/auth/auth';
import { Context } from '@/context';
import { db } from '@/storage/db';
import { RelationshipStatus } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerAccountActivityBadgeSnapshotRoute } from '@/app/api/routes/account/registerAccountActivityBadgeSnapshotRoute';
import { registerSessionDataKeyEnvelopeRoutes } from '@/app/api/routes/session/registerSessionDataKeyEnvelopeRoutes';
import { friendRemove } from '@/app/social/friendRemove';
import { createPrismaAccountPetLibraryPersistence } from '@/app/pets/accountPetLibraryPersistence';
import { writeArtifactPublicShare } from '@/app/share/storedContentPublicShare';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';

function matchTableSelect(sqls: readonly string[], table: string): string[] {
    const re = new RegExp(`[\\\`"]${table}[\\\`"]`, 'i');
    return sqls.filter((sql) => /\bSELECT\b/i.test(sql) && re.test(sql));
}

function colPattern(col: string): RegExp {
    return new RegExp(`[\\\`"]${col}[\\\`"]`);
}

describe('W88 Pass 6 Server ETag/304 & Narrow DB Projection Cost Contracts', () => {
    let harness: LightSqliteHarness;
    let observedSql: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w88-storage-wire-db-p6-',
            initAuth: true,
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
    }, 120_000);

    afterEach(async () => {
        observedSql = [];
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.dataView.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accountPetAsset.deleteMany(),
            () => db.accountPetPackage.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.accountSessionFollow.deleteMany(),
            () => db.accountSessionReadState.deleteMany(),
            () => db.session.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it('W88-WIRE-04A: GET /v1/account/activity/badge-snapshot emits strong ETag and short-circuits unchanged conditional GET with 304 (0 body bytes)', async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        enableAuthentication(typed);
        registerAccountActivityBadgeSnapshotRoute(typed);

        try {
            const account = await db.account.create({ data: { publicKey: `pk_badge_${randomUUID()}` } });
            const token = await auth.createToken(account.id, undefined, {
                signIn: { none: 'readiness' },
                kind: 'account',
                authority: 'present_user',
            });

            const first = await app.inject({
                method: 'GET',
                url: '/v1/account/activity/badge-snapshot',
                headers: { authorization: `Bearer ${token}` },
            });
            expect(first.statusCode).toBe(200);
            const etag = first.headers.etag;
            expect(typeof etag).toBe('string');
            expect(first.headers['cache-control']).toBe('private, no-cache');

            const second = await app.inject({
                method: 'GET',
                url: '/v1/account/activity/badge-snapshot',
                headers: { authorization: `Bearer ${token}`, 'if-none-match': String(etag) },
            });
            expect(second.statusCode).toBe(304);
            expect(second.rawPayload.length).toBe(0);
        } finally {
            await app.close();
        }
    });

    it('W88-WIRE-04B: GET /v2/sessions/:sessionId/data-key/envelopes emits strong ETag and returns 304 (0 body bytes) when unchanged', async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        enableAuthentication(typed);
        registerSessionDataKeyEnvelopeRoutes(typed);

        try {
            const account = await db.account.create({
                data: {
                    publicKey: `pk_env_${randomUUID()}`,
                    encryptionMode: 'e2ee',
                },
            });
            const token = await auth.createToken(account.id, undefined, {
                signIn: { none: 'readiness' },
                kind: 'account',
                authority: 'present_user',
            });
            const session = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `tag-${randomUUID()}`,
                    encryptionMode: 'e2ee',
                    metadata: JSON.stringify({ t: 'encrypted', c: '' }),
                    metadataVersion: 1,
                    seq: 1,
                },
                select: { id: true },
            });

            const first = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${session.id}/data-key/envelopes`,
                headers: { authorization: `Bearer ${token}` },
            });
            expect(first.statusCode).toBe(200);
            const etag = first.headers.etag;
            expect(typeof etag).toBe('string');
            expect(first.headers['cache-control']).toBe('private, no-cache');

            const second = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${session.id}/data-key/envelopes`,
                headers: { authorization: `Bearer ${token}`, 'if-none-match': String(etag) },
            });
            expect(second.statusCode).toBe(304);
            expect(second.rawPayload.length).toBe(0);
        } finally {
            await app.close();
        }
    });

    it('W88-DB-01: friendRemove projects narrow Account profile columns without reading Account.settings or PQ capsules', async () => {
        const a = await db.account.create({
            data: { publicKey: `pk_a_${randomUUID()}`, username: `usera_${randomUUID().slice(0, 8)}` },
        });
        const b = await db.account.create({
            data: {
                publicKey: `pk_b_${randomUUID()}`,
                username: `userb_${randomUUID().slice(0, 8)}`,
                name: 'Target User',
                settings: JSON.stringify({ hugeBlob: 'S'.repeat(65_536) }),
                pqRecoveryHistoryCapsule: new Uint8Array(8_192).fill(9),
            },
        });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: a.id, toUserId: b.id, status: RelationshipStatus.friend },
                { fromUserId: b.id, toUserId: a.id, status: RelationshipStatus.friend },
            ],
        });

        observedSql = [];
        const removed = await friendRemove(Context.create(a.id), b.id);
        expect(removed?.id).toBe(b.id);
        expect(removed?.status).toBe('none');

        const accountSelects = matchTableSelect(observedSql, 'Account');
        expect(accountSelects.length).toBeGreaterThan(0);
        for (const sql of accountSelects) {
            expect(sql).not.toMatch(colPattern('settings'));
            expect(sql).not.toMatch(colPattern('pqRecoveryHistoryCapsule'));
            expect(sql).not.toMatch(colPattern('remoteAlertPolicy'));
            expect(sql).not.toMatch(colPattern('deliveryMutes'));
        }
    });

    it('W88-DB-02A: accountPetLibraryPersistence narrows deleteAccountPet existence read (no manifest/origin) and listAccountPets columns', async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: 'plain' },
        });
        const persistence = createPrismaAccountPetLibraryPersistence();
        const entry: AccountPetLibraryEntryV1 = {
            accountPetId: `pet-${randomUUID().slice(0, 8)}`,
            packageFormat: 'codex-compatible-atlas-v1',
            manifest: {
                id: 'blink',
                displayName: 'Blink',
                description: 'D'.repeat(16_384),
                spritesheetPath: 'spritesheet.webp',
            },
            spritesheetAssetRef: {
                assetId: `asset-${randomUUID().slice(0, 8)}`,
                mediaType: 'image/webp',
                digest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
                sizeBytes: 4096,
            },
            digest: 'sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
            sizeBytes: 4096,
            origin: { kind: 'manualImport' },
            createdAt: 1000,
            updatedAt: 2000,
        };
        const persisted = await persistence.persistAccountPet({
            accountId: account.id,
            entry,
            objectKey: 'pets/object-1',
            quotaLimits: { maxImportedPetsPerAccount: 10, maxImportedPetBytesPerAccount: 10_000_000 },
        });
        expect(persisted).toEqual({ ok: true });

        const listed = await persistence.listAccountPets(account.id);
        expect(listed).toHaveLength(1);
        expect(listed[0]?.accountPetId).toBe(entry.accountPetId);

        observedSql = [];
        const deleted = await persistence.deleteAccountPet(account.id, entry.accountPetId);
        expect(deleted.ok).toBe(true);
        const deleteSelects = matchTableSelect(observedSql, 'AccountPetPackage');
        expect(deleteSelects.length).toBeGreaterThan(0);
        for (const sql of deleteSelects) {
            expect(sql).not.toMatch(colPattern('manifest'));
            expect(sql).not.toMatch(colPattern('origin'));
        }
    });

    it('W88-DB-02B: writeArtifactPublicShare narrows Artifact read without selecting provenance or transcriptVisualPublication', async () => {
        const account = await db.account.create({
            data: { publicKey: `pk_art_${randomUUID()}`, encryptionMode: 'plain' },
        });
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                kind: 'document',
                header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Doc', kind: 'document' })),
                body: Buffer.from(encodePlainArtifactStoredContent({ body: 'hello' })),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                provenance: new Uint8Array(32_768).fill(7),
                provenanceDataEncryptionKey: new Uint8Array(64).fill(5),
            },
        });

        observedSql = [];
        await writeArtifactPublicShare({
            userId: account.id,
            artifactId: artifact.id,
            lookupId: `lookup-${randomUUID()}`,
            isConsentRequired: false,
            networkOff: false,
            authentication: { authority: 'present_user', tokenKind: 'account', accountId: account.id } as any,
        } as any);

        const artifactSelects = matchTableSelect(observedSql, 'Artifact');
        expect(artifactSelects.length).toBeGreaterThan(0);
        for (const sql of artifactSelects) {
            expect(sql).not.toMatch(colPattern('provenance'));
            expect(sql).not.toMatch(colPattern('provenanceDataEncryptionKey'));
            expect(sql).not.toMatch(colPattern('transcriptVisualPublication'));
        }
    });
});
