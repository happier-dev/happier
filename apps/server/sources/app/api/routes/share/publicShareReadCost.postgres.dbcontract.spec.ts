import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodeBase64 } from 'privacy-kit';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { observePostgresSessionRows } from "@/app/api/routes/session/sessionDetailSql.postgres.testkit";
import { registerPublicShareReadRoutes } from "./registerPublicShareReadRoutes";
import { publicShareRoutes } from './publicShareRoutes';
import { createArtifact } from '@/app/artifacts/artifactWriteService';

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Public share Account read cost", () => {
    let wire: Awaited<ReturnType<typeof observePostgresSessionRows>>;

    beforeAll(async () => {
        const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || url !== process.env.DATABASE_URL) throw new Error("Run with the disposable PostgreSQL DB-contract harness");
        wire = await observePostgresSessionRows(url);
        vi.stubEnv("DATABASE_URL", wire.databaseUrl);
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', 'https://home.example.test');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN', 'preview.example.org');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
        await wire?.close();
        vi.unstubAllEnvs();
    });

    it("reads owner currentness with the metadata profile and fetches the message-page profile only for consent", async () => {
        const owner = await db.account.create({ data: { name: "Synthetic Owner", encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain",
            metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
        const token = randomUUID();
        await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id,
            tokenHash: createHash("sha256").update(token).digest(), isConsentRequired: true } });
        const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const url = `/v1/public-share/${token}`;
        await withAuthenticatedTestApp(registerPublicShareReadRoutes, async app => {
            const read = async (target: string) => {
                const start = wire.statements.length;
                const response = await app.inject({ method: "GET", url: target, headers });
                const accountReads = wire.statements.slice(start).filter(({ query }) =>
                    /\bFROM\s+(?:"public"\.)?"Account"/.test(query)).length;
                return { response, accountReads };
            };
            const metadata = await read(`${url}?consent=true`);
            expect(metadata.response.statusCode, metadata.response.body).toBe(200);
            // A visitor sees the owner's name, never the Account.
            expect(metadata.response.json()).toMatchObject({ owner: { firstName: "Synthetic Owner" }, session: { id: session.id } });
            expect(metadata.response.body).not.toContain(owner.id);
            const refused = await read(`${url}/messages`);
            expect(refused.response.statusCode).toBe(403);
            expect(refused.response.json()).toMatchObject({ requiresConsent: true, owner: { firstName: "Synthetic Owner" } });
            const page = await read(`${url}/messages?consent=true`);
            expect(page.response.statusCode, page.response.body).toBe(200);
            expect(page.response.json()).toMatchObject({ messages: [], hasMore: false });
            expect([metadata.accountReads, refused.accountReads, page.accountReads]).toEqual([1, 1, 0]);
        });
    });

    it('admits one exact Design guest independently of unrelated Artifact and link inventory', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const lookupId = randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Guest cost contract' };
        const material = {
            kind: deriveArtifactStoredKindV1(header),
            header: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent(header))),
            body: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({ body: 'Selected Design' }))),
            dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
        };
        expect(await createArtifact({ artifactId, actorUserId: owner.id, ...material })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const start = wire.statements.length;
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares',
                headers: { 'x-test-user-id': owner.id }, payload: {
                    subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1',
                    commentMode: 'open', commentVisibility: 'everyone',
                } });
            expect(created.statusCode, created.body).toBe(200);
            const publishStatements = wire.statements.length - start;
            const host = new URL(created.json().viewerOrigin).host;
            const read = async (secret: string) => {
                const offset = wire.statements.length;
                const response = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                    headers: { host, 'x-public-share-guest-secret': secret.repeat(43) } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ subject: { kind: 'artifact', id: artifactId },
                    encryptionMode: 'plain', content: { kind: 'artifact' } });
                const observed = wire.statements.slice(offset);
                const sql = observed.map(row => row.query).filter(query => !/^(BEGIN|COMMIT|ROLLBACK|SET|SHOW)\b/i.test(query.trimStart()));
                return { totalStatements: observed.length, statements: sql.length,
                    artifactReads: sql.filter(query => /\bFROM\s+(?:"public"\.)?"Artifact"(?:\s|$)/.test(query)).length,
                    writes: sql.filter(query => /^(INSERT|UPDATE|DELETE)\b/i.test(query.trimStart())).length,
                    maxBindParameters: Math.max(0, ...sql.flatMap(query => [...query.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))) };
            };
            const one = await read('G');
            const inventory = Array.from({ length: 1000 }, () => randomUUID());
            await db.artifact.createMany({ data: inventory.map(id => ({ id, accountId: owner.id, ...material })) });
            await db.publicSessionShare.createMany({ data: inventory.map(id => ({ artifactId: id, createdByUserId: owner.id,
                tokenHash: createHash('sha256').update(id).digest(), keyDerivation: 'fragment_v1' })) });
            const many = await read('H');
            const continuation = await read('H');
            console.info('DESIGN_GUEST_POSTGRES_SQL', JSON.stringify({ inventory: 1001, publishStatements, one, many, continuation }));
            expect(many).toEqual(one);
            // The link brings the Artifact's header with it; the content is the one other read.
            expect(one.artifactReads).toBe(2);
            expect(continuation.artifactReads).toBe(2);
            // A returning guest uses up nothing; the owner's visit log gets one entry.
            expect(continuation.writes).toBe(1);
            expect(continuation.statements).toBeLessThan(one.statements);
            const refused = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                headers: { host, authorization: 'Bearer application-credential' } });
            expect(refused.statusCode).toBe(403);
        });
    });
});
