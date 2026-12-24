import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { ensureHandyMasterSecret } from '@/flavors/light/env';
import { initEncrypt } from '@/modules/encrypt';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import {
    encodeSessionMessageContentForStorage,
    toPrismaSessionMessageStoredContent,
} from '@/storage/sessionMessageContent';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { createDiscussion, postDiscussionMessage } from './mutations';
import {
    admitDiscussionQuoteSourcesInTx,
    discussionQuoteSourceKey,
    resolveDiscussionQuoteSourcesInTx,
    type DiscussionQuoteSource,
} from './quoteReadAdmission';
import type { DiscussionResult } from './serviceTypes';

const authentication = createPresentUserSessionAccessAuthentication();
const EVIDENCE = { kind: 'plainDigest', digest: 'A'.repeat(43) };

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

function isTopLevelTableSelect(sql: string, tableName: string): boolean {
    const pattern = new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:["\`]?(?:main|public)["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`,
        'i',
    );
    return pattern.test(sql);
}

function hasMultiBranchOrWhere(sql: string): boolean {
    const whereIdx = sql.search(/\bWHERE\b/i);
    if (whereIdx < 0) return false;
    return /\bOR\b/i.test(sql.slice(whereIdx));
}

describe('Discussion quote admission batching PostgreSQL EXPLAIN & parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    async function capture<T>(fn: () => Promise<T>): Promise<Readonly<{ result: T; statements: readonly DriverStatement[] }>> {
        captured.length = 0;
        captureActive = true;
        try {
            const result = await fn();
            return { result, statements: [...captured] };
        } finally {
            captureActive = false;
        }
    }

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-quote-admission-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'quote-read-admission-sql-cost' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
        });
        await ensureHandyMasterSecret(process.env);
        await initEncrypt();
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses zero Seq Scan on SessionMessage/DiscussionMessage, eliminates multi-branch OR and redundant Discussion reads, batches disclosure, and enforces fail-closed parity on PostgreSQL', async () => {
        const owner = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' },
        });
        const otherOwner = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' },
        });
        const collaborator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const plainOwner = await db.account.create({
            data: { encryptionMode: 'plain', settings: JSON.stringify({ t: 'plain', v: {} }) },
        });

        const plainSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const e2eeSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}' },
        });
        const otherOwnedPlainSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const deniedForeignSession = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });

        const bigCipher = encodeBase64(new Uint8Array(24_576).fill(0xab));
        const encodedByteE2ee = encodeSessionMessageContentForStorage({ t: 'encrypted', c: bigCipher });
        const encodedShellE2ee = encodeSessionMessageContentForStorage({
            t: 'encrypted',
            c: `happier:workflow:v1:${bigCipher}`,
        });

        const plainMsg = await db.sessionMessage.create({
            data: { sessionId: plainSession.id, seq: 1, content: { t: 'plain', v: { text: 'p'.repeat(24_576) } } },
        });
        const byteE2eeMsg = await db.sessionMessage.create({
            data: {
                sessionId: e2eeSession.id,
                seq: 1,
                content: toPrismaSessionMessageStoredContent(encodedByteE2ee.content),
                contentBytes: encodedByteE2ee.contentBytes,
            },
        });
        const shellE2eeMsg = await db.sessionMessage.create({
            data: {
                sessionId: e2eeSession.id,
                seq: 2,
                content: toPrismaSessionMessageStoredContent(encodedShellE2ee.content),
                contentBytes: encodedShellE2ee.contentBytes,
            },
        });
        const legacyBareStringMsg = await db.sessionMessage.create({
            data: {
                sessionId: e2eeSession.id,
                seq: 3,
                content: 'pg-legacy-bare-cipher' as unknown as PrismaJson.SessionMessageStoredContent,
            },
        });
        const otherOwnedPlainMsg = await db.sessionMessage.create({
            data: { sessionId: otherOwnedPlainSession.id, seq: 1, content: { t: 'plain', v: { text: 'other' } } },
        });
        const deniedForeignMsg = await db.sessionMessage.create({
            data: { sessionId: deniedForeignSession.id, seq: 1, content: { t: 'plain', v: { text: 'secret' } } },
        });

        // Seed 1,000 noise SessionMessage rows and 200 noise Discussion/DiscussionMessage rows so PG planner uses indexes.
        const noiseSessionMessages: Prisma.SessionMessageCreateManyInput[] = Array.from({ length: 1_000 }, (_, i) => ({
            id: randomUUID(),
            sessionId: plainSession.id,
            seq: 100 + i,
            content: { t: 'plain', v: { text: `pg-noise-${i}` } },
        }));
        await db.sessionMessage.createMany({ data: noiseSessionMessages });

        const anchorV1 = { kind: 'session' as const, sessionId: plainSession.id, messageId: plainMsg.id };
        const discussionId = randomUUID();
        const rootMsgId = randomUUID();
        const replyMsgId = randomUUID();
        const noiseDiscussions: Prisma.DiscussionCreateManyInput[] = [
            {
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                creationLocalId: discussionId,
                creationEqualityEvidenceV1: EVIDENCE,
                titleContent: { t: 'plain', v: { v: 1, title: 'PG Anchored' } },
                anchorV1,
                anchorSessionId: plainSession.id,
                messageSeq: 2,
                lastMessageAt: new Date(1_000),
            },
            ...Array.from({ length: 200 }, (_, i): Prisma.DiscussionCreateManyInput => {
                const id = randomUUID();
                return {
                    id,
                    ownerAccountId: owner.id,
                    createdByAccountId: owner.id,
                    encryptionMode: 'plain',
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    creationLocalId: id,
                    creationEqualityEvidenceV1: EVIDENCE,
                    titleContent: { t: 'plain', v: { v: 1, title: `PG Noise ${i}` } },
                    messageSeq: 1,
                    lastMessageAt: new Date(500 + i),
                };
            }),
        ];
        await db.discussion.createMany({ data: noiseDiscussions });
        const noiseDiscussionMessages: Prisma.DiscussionMessageCreateManyInput[] = [
            {
                id: rootMsgId,
                discussionId,
                localId: rootMsgId,
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 1,
                authorAccountId: owner.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'root' }] } },
            },
            {
                id: replyMsgId,
                discussionId,
                localId: replyMsgId,
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 2,
                authorAccountId: owner.id,
                replyTargetV1: { kind: 'message', messageId: rootMsgId },
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'reply' }] } },
            },
            ...noiseDiscussions.slice(1).map((d): Prisma.DiscussionMessageCreateManyInput => ({
                id: randomUUID(),
                discussionId: d.id!,
                localId: d.id!,
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 1,
                authorAccountId: owner.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'noise' }] } },
            })),
        ];
        await db.discussionMessage.createMany({ data: noiseDiscussionMessages });

        await db.$executeRawUnsafe('ANALYZE');

        // 1. resolveDiscussionQuoteSourcesInTx with group.discussion: 0 Discussion SELECTs + zero Seq Scan on DiscussionMessage.
        const resolveRun = await capture(() => db.$transaction(tx => resolveDiscussionQuoteSourcesInTx(tx, [{
            discussionId,
            discussion: { anchorV1 },
            rows: [{ id: replyMsgId, replyTargetV1: { kind: 'message', messageId: rootMsgId } }],
        }])));
        expect(resolveRun.result.ok).toBe(true);
        if (resolveRun.result.ok) {
            expect(resolveRun.result.value.get(discussionId)?.get(replyMsgId)).toEqual({
                kind: 'session',
                sessionId: plainSession.id,
                messageId: plainMsg.id,
            });
        }
        expect(resolveRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Discussion'))).toEqual([]);
        const discMsgSelects = resolveRun.statements.filter(s => isTopLevelTableSelect(s.query, 'DiscussionMessage'));
        expect(discMsgSelects.length).toBeGreaterThan(0);
        for (const stmt of discMsgSelects) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const seqScans = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan)
                .filter(n => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'DiscussionMessage');
            expect(seqScans).toEqual([]);
        }

        // 2. admitDiscussionQuoteSourcesInTx: PK Index Scan, zero multi-branch OR, cross-session & cross-Account parity.
        const tamperedSource: DiscussionQuoteSource = {
            kind: 'session',
            sessionId: plainSession.id,
            messageId: otherOwnedPlainMsg.id,
        };
        const deniedSource: DiscussionQuoteSource = {
            kind: 'session',
            sessionId: deniedForeignSession.id,
            messageId: deniedForeignMsg.id,
        };
        const admitRun = await capture(() => db.$transaction(async tx => {
            const admissions = new Map<string, DiscussionResult<void>>();
            await admitDiscussionQuoteSourcesInTx(tx, {
                actorAccountId: owner.id,
                authentication,
                sources: [
                    { kind: 'session', sessionId: plainSession.id, messageId: plainMsg.id },
                    { kind: 'session', sessionId: e2eeSession.id, messageId: byteE2eeMsg.id },
                    { kind: 'session', sessionId: e2eeSession.id, messageId: shellE2eeMsg.id },
                    { kind: 'session', sessionId: e2eeSession.id, messageId: legacyBareStringMsg.id },
                    tamperedSource,
                    deniedSource,
                ],
                admissions,
            });
            return admissions;
        }));
        expect(admitRun.result.get(`session:${plainSession.id}:${plainMsg.id}`)).toEqual({ ok: true, value: undefined });
        expect(admitRun.result.get(`session:${e2eeSession.id}:${byteE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
        expect(admitRun.result.get(`session:${e2eeSession.id}:${shellE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
        expect(admitRun.result.get(`session:${e2eeSession.id}:${legacyBareStringMsg.id}`)).toEqual({ ok: true, value: undefined });
        expect(admitRun.result.get(discussionQuoteSourceKey(tamperedSource))).toEqual({
            ok: false,
            error: 'discussion_content_unavailable',
        });
        expect(admitRun.result.get(discussionQuoteSourceKey(deniedSource))).toEqual({
            ok: false,
            error: 'discussion_content_unavailable',
        });

        const msgSelects = admitRun.statements.filter(s => isTopLevelTableSelect(s.query, 'SessionMessage'));
        expect(msgSelects.length).toBe(1);
        expect(msgSelects.filter(s => hasMultiBranchOrWhere(s.query))).toEqual([]);
        for (const stmt of msgSelects) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const seqScans = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan)
                .filter(n => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'SessionMessage');
            expect(seqScans).toEqual([]);
        }

        // 3. Batched contentDisclosureSessionId over 6 distinct Sessions + 4 same-session quotes + 1 broader-audience refusal.
        const destinationSession = await db.session.create({
            data: { accountId: plainOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: destinationSession.id,
                principalKind: 'account',
                accountId: collaborator.id,
                createdByAccountId: plainOwner.id,
                accessLevel: 'view',
            },
        });
        const disclosureSources: DiscussionQuoteSource[] = [];
        for (let i = 0; i < 6; i += 1) {
            const src = await db.session.create({
                data: { accountId: plainOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
            });
            await db.sessionGrant.create({
                data: {
                    sessionId: src.id,
                    principalKind: 'account',
                    accountId: collaborator.id,
                    createdByAccountId: plainOwner.id,
                    accessLevel: 'view',
                },
            });
            const count = i === 0 ? 4 : 1;
            for (let seq = 1; seq <= count; seq += 1) {
                const msg = await db.sessionMessage.create({
                    data: { sessionId: src.id, seq, content: { t: 'plain', v: { text: `d-${i}-${seq}` } } },
                });
                disclosureSources.push({ kind: 'session', sessionId: src.id, messageId: msg.id });
            }
        }
        const privateSrc = await db.session.create({
            data: { accountId: plainOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const privateMsg = await db.sessionMessage.create({
            data: { sessionId: privateSrc.id, seq: 1, content: { t: 'plain', v: { text: 'narrow' } } },
        });
        const narrowQuote: DiscussionQuoteSource = { kind: 'session', sessionId: privateSrc.id, messageId: privateMsg.id };

        const disclosureRun = await capture(() => db.$transaction(async tx => {
            const admissions = new Map<string, DiscussionResult<void>>();
            await admitDiscussionQuoteSourcesInTx(tx, {
                actorAccountId: plainOwner.id,
                authentication: { ...authentication, contentDisclosureSessionId: destinationSession.id },
                sources: [...disclosureSources, narrowQuote],
                admissions,
            });
            return admissions;
        }));
        for (const src of disclosureSources) {
            expect(disclosureRun.result.get(discussionQuoteSourceKey(src))).toEqual({ ok: true, value: undefined });
        }
        expect(disclosureRun.result.get(discussionQuoteSourceKey(narrowQuote))).toEqual({
            ok: false,
            error: 'discussion_access_forbidden',
        });
        expect(disclosureRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Session')).length).toBeLessThanOrEqual(8);
    });

    it('lets the readers of a Doc keep writing while somebody comments on it', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const doc = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Commented text' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!doc.ok) throw new Error(doc.error);
        const source = { ref: { kind: 'doc' as const, artifactId: doc.artifact.id, serverId: 'test-home' },
            revision: { headerVersion: doc.artifact.headerVersion, bodyVersion: doc.artifact.bodyVersion } };
        const comment = () => ({ localId: randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'doc_passage' as const, doc: source },
            content: { t: 'plain' as const, v: { kind: 'doc_passage_comment', content: { v: 1, parts: [{ t: 'text', text: 'Why?' }] },
                passage: { ...source, range: { start: 0, end: 9 }, quote: 'Commented', prefix: '', suffix: ' text' } } } });
        const created = await capture(() => createDiscussion({ authentication, actorAccountId: owner.id,
            request: DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(), anchor: { kind: 'doc', doc: source },
                titleContent: { t: 'plain', v: { v: 1, title: 'Document comments' } }, firstMessage: comment() }) }));
        if (!created.result.ok) throw new Error(created.result.error);
        const discussionId = created.result.value.discussion.id;
        const posted = await capture(() => postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId,
            request: DiscussionPostRequestV1Schema.parse(comment()) }));
        expect(posted.result).toMatchObject({ ok: true });

        // An exclusive Account lock also stops every write that only refers to the Account.
        for (const { statements } of [created, posted]) {
            const accountLocks = statements.map(statement => statement.query)
                .filter(query => /FROM "Account"/.test(query) && /FOR (?:NO KEY UPDATE|KEY SHARE|UPDATE)/.test(query));
            expect(accountLocks).not.toEqual([]);
            expect(accountLocks.filter(query => /FOR UPDATE/.test(query))).toEqual([]);
        }
    });
});
