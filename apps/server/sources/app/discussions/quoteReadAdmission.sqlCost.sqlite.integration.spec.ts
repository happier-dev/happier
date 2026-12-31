import { randomUUID } from 'node:crypto';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { readDiscussionStorageInventoryInTx } from '@/app/artifacts/discussionStorageInventory';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createDbMaintenanceClient, db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import {
    encodeSessionMessageContentForStorage,
    toPrismaSessionMessageStoredContent,
} from '@/storage/sessionMessageContent';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import {
    admitDiscussionQuoteSourcesInTx,
    discussionQuoteSourceKey,
    resolveDiscussionQuoteSourcesInTx,
    type DiscussionQuoteSource,
} from './quoteReadAdmission';
import type { DiscussionResult } from './serviceTypes';

const authentication = createPresentUserSessionAccessAuthentication();
const EVIDENCE = { kind: 'plainDigest', digest: 'A'.repeat(43) };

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

describe('Discussion quote admission and storage inventory batching SQL cost & parity (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-quote-admission-sqlcost-sqlite-',
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function withObservedSqliteClient<T>(
        run: (helpers: Readonly<{
            observed: Awaited<ReturnType<typeof createDbMaintenanceClient>>;
            capture: <R>(fn: () => Promise<R>) => Promise<Readonly<{ result: R; statements: readonly DriverStatement[] }>>;
        }>) => Promise<T>,
    ): Promise<T> {
        let activeCapture: DriverStatement[] | null = null;
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        const connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }) => {
                    activeCapture?.push({ query: q.sql, params: [...q.args] });
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });
        const observed = await createDbMaintenanceClient('sqlite');
        const capture = async <R>(fn: () => Promise<R>): Promise<Readonly<{ result: R; statements: readonly DriverStatement[] }>> => {
            const statements: DriverStatement[] = [];
            activeCapture = statements;
            try {
                const result = await fn();
                return { result, statements };
            } finally {
                activeCapture = null;
            }
        };
        try {
            return await run({ observed, capture });
        } finally {
            connectSpy.mockRestore();
            await observed.$disconnect();
        }
    }

    it('skips Discussion re-reads when group.discussion is provided and seeks DiscussionMessage by unique (discussionId, seq)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const quotedSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const quotedMsg = await db.sessionMessage.create({
            data: { sessionId: quotedSession.id, seq: 1, content: { t: 'plain', v: { text: 'anchor' } } },
        });

        const anchorV1 = { kind: 'session' as const, sessionId: quotedSession.id, messageId: quotedMsg.id };
        const groups: Array<{
            discussionId: string;
            discussion: { anchorV1: typeof anchorV1 };
            rows: Array<{ id: string; replyTargetV1: { kind: 'message'; messageId: string } }>;
        }> = [];
        const noiseDiscussionRows: Prisma.DiscussionCreateManyInput[] = [];
        const noiseMessageRows: Prisma.DiscussionMessageCreateManyInput[] = [];

        for (let i = 0; i < 10; i += 1) {
            const discussionId = randomUUID();
            const rootId = randomUUID();
            const replyId = randomUUID();
            noiseDiscussionRows.push({
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                creationLocalId: discussionId,
                creationEqualityEvidenceV1: EVIDENCE,
                titleContent: { t: 'plain', v: { v: 1, title: `Anchored ${i}` } },
                anchorV1,
                anchorSessionId: quotedSession.id,
                messageSeq: 2,
                lastMessageAt: new Date(1_000 + i),
            });
            noiseMessageRows.push(
                {
                    id: rootId,
                    discussionId,
                    localId: rootId,
                    requestEqualityEvidenceV1: EVIDENCE,
                    seq: 1,
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'root' }] } },
                },
                {
                    id: replyId,
                    discussionId,
                    localId: replyId,
                    requestEqualityEvidenceV1: EVIDENCE,
                    seq: 2,
                    authorAccountId: owner.id,
                    replyTargetV1: { kind: 'message', messageId: rootId },
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'reply' }] } },
                },
            );
            groups.push({
                discussionId,
                discussion: { anchorV1 },
                rows: [{ id: replyId, replyTargetV1: { kind: 'message', messageId: rootId } }],
            });
        }
        for (let i = 0; i < 120; i += 1) {
            const discussionId = randomUUID();
            const msgId = randomUUID();
            noiseDiscussionRows.push({
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                creationLocalId: discussionId,
                creationEqualityEvidenceV1: EVIDENCE,
                titleContent: { t: 'plain', v: { v: 1, title: `Noise ${i}` } },
                messageSeq: 1,
                lastMessageAt: new Date(500 + i),
            });
            noiseMessageRows.push({
                id: msgId,
                discussionId,
                localId: msgId,
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 1,
                authorAccountId: owner.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'noise' }] } },
            });
        }
        for (const chunk of portableQueryChunks({ values: noiseDiscussionRows, bindingsPerValue: 12 })) {
            await db.discussion.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: noiseMessageRows, bindingsPerValue: 9 })) {
            await db.discussionMessage.createMany({ data: [...chunk] });
        }

        await withObservedSqliteClient(async ({ observed, capture }) => {
            const verifyPhase = async (phase: string) => {
                const { result, statements } = await capture(() =>
                    observed.$transaction(tx => resolveDiscussionQuoteSourcesInTx(tx, groups)),
                );
                expect(result.ok, `${phase}: resolveDiscussionQuoteSourcesInTx ok`).toBe(true);
                if (!result.ok) throw new Error(result.error);
                for (const g of groups) {
                    const resolved = result.value.get(g.discussionId)?.get(g.rows[0]!.id);
                    expect(resolved).toEqual({ kind: 'session', sessionId: quotedSession.id, messageId: quotedMsg.id });
                }
                const discussionSelects = statements.filter(s => isTopLevelTableSelect(s.query, 'Discussion'));
                expect(discussionSelects, `${phase}: redundant Discussion SELECTs`).toEqual([]);

                const msgSelects = statements.filter(s => isTopLevelTableSelect(s.query, 'DiscussionMessage'));
                expect(msgSelects.length, `${phase}: expected DiscussionMessage root lookup`).toBeGreaterThan(0);
                for (const stmt of msgSelects) {
                    const planRows = await observed.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${stmt.query}`,
                        ...stmt.params,
                    );
                    const badScans = planRows
                        .map(r => r.detail)
                        .filter(d => /\bSCAN\s+(?:["`]?main["`]?\.)?["`]?DiscussionMessage["`]?(?=[\s,;.)]|$)/i.test(d));
                    expect(badScans, `${phase}: unexpected SCAN DiscussionMessage:\n${stmt.query}`).toEqual([]);
                }
            };

            await verifyPhase('before-analyze');
            await observed.$executeRawUnsafe('ANALYZE "DiscussionMessage"');
            await verifyPhase('after-analyze');

            // Omitting group.discussion retains exact resolution parity.
            const withoutDiscussion = await observed.$transaction(tx => resolveDiscussionQuoteSourcesInTx(
                tx,
                groups.slice(0, 2).map(g => ({ discussionId: g.discussionId, rows: g.rows })),
            ));
            expect(withoutDiscussion.ok).toBe(true);
            if (withoutDiscussion.ok) {
                for (const g of groups.slice(0, 2)) {
                    expect(withoutDiscussion.value.get(g.discussionId)?.get(g.rows[0]!.id)).toEqual({
                        kind: 'session',
                        sessionId: quotedSession.id,
                        messageId: quotedMsg.id,
                    });
                }
            }
        });
    });

    it('seeks SessionMessage by PK without multi-branch OR, skips denied and keyless sessions, and enforces cross-Account/Team/cross-session fail-closed parity', async () => {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({
            data: { ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: 'e2ee' },
        });
        const otherOwner = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' },
        });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: 'Quote Admission Parity Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: otherOwner.id, role: 'owner' },
                { teamId: team.id, accountId: owner.id, role: 'member' },
            ],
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
        const keylessSharedE2eeSession = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: keylessSharedE2eeSession.id,
                principalKind: 'account',
                accountId: owner.id,
                createdByAccountId: otherOwner.id,
                accessLevel: 'view',
            },
        });
        const teamSharedPlainSession = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: teamSharedPlainSession.id,
                principalKind: 'team',
                teamId: team.id,
                createdByAccountId: otherOwner.id,
                accessLevel: 'view',
                effectiveAt: new Date(),
            },
        });
        const keyedSharedE2eeSession = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: keyedSharedE2eeSession.id,
                principalKind: 'account',
                accountId: owner.id,
                createdByAccountId: otherOwner.id,
                accessLevel: 'view',
            },
        });
        await db.sessionDataKeyEnvelope.create({
            data: {
                sessionId: keyedSharedE2eeSession.id,
                recipientAccountId: owner.id,
                encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'session',
                    suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: ownerKeys.publicKey,
                    randomBytes: tweetnacl.randomBytes,
                })),
            },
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
        const mismatchedEncInPlainMsg = await db.sessionMessage.create({
            data: {
                sessionId: plainSession.id,
                seq: 2,
                content: toPrismaSessionMessageStoredContent(encodedByteE2ee.content),
                contentBytes: encodedByteE2ee.contentBytes,
            },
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
        const legacyJsonE2eeMsg = await db.sessionMessage.create({
            data: { sessionId: e2eeSession.id, seq: 3, content: { t: 'encrypted', c: 'legacy-inline-cipher' } },
        });
        const legacyBareStringE2eeMsg = await db.sessionMessage.create({
            data: {
                sessionId: e2eeSession.id,
                seq: 4,
                content: 'legacy-bare-string-cipher' as unknown as PrismaJson.SessionMessageStoredContent,
            },
        });
        const mismatchedPlainInE2eeMsg = await db.sessionMessage.create({
            data: { sessionId: e2eeSession.id, seq: 5, content: { t: 'plain', v: { text: 'wrong-mode' } } },
        });
        const otherOwnedPlainMsg = await db.sessionMessage.create({
            data: { sessionId: otherOwnedPlainSession.id, seq: 1, content: { t: 'plain', v: { text: 'other-session' } } },
        });
        const deniedForeignMsg = await db.sessionMessage.create({
            data: { sessionId: deniedForeignSession.id, seq: 1, content: { t: 'plain', v: { text: 'secret' } } },
        });
        const keylessMsg = await db.sessionMessage.create({
            data: {
                sessionId: keylessSharedE2eeSession.id,
                seq: 1,
                content: toPrismaSessionMessageStoredContent(encodedByteE2ee.content),
                contentBytes: encodedByteE2ee.contentBytes,
            },
        });
        const teamSharedMsg = await db.sessionMessage.create({
            data: { sessionId: teamSharedPlainSession.id, seq: 1, content: { t: 'plain', v: { text: 'team-shared' } } },
        });
        const keyedSharedE2eeMsg = await db.sessionMessage.create({
            data: {
                sessionId: keyedSharedE2eeSession.id,
                seq: 1,
                content: toPrismaSessionMessageStoredContent(encodedByteE2ee.content),
                contentBytes: encodedByteE2ee.contentBytes,
            },
        });

        const noiseMessages: Prisma.SessionMessageCreateManyInput[] = Array.from({ length: 300 }, (_, i) => ({
            id: randomUUID(),
            sessionId: plainSession.id,
            seq: 100 + i,
            content: { t: 'plain', v: { text: `noise-${i}` } },
        }));
        for (const chunk of portableQueryChunks({ values: noiseMessages, bindingsPerValue: 4 })) {
            await db.sessionMessage.createMany({ data: [...chunk] });
        }

        await withObservedSqliteClient(async ({ observed, capture }) => {
            // (a) Empty sources short-circuit: 0 SQL queries.
            const emptyRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, { actorAccountId: owner.id, authentication, sources: [], admissions });
                return admissions;
            }));
            expect(emptyRun.statements).toEqual([]);
            expect(emptyRun.result.size).toBe(0);

            // (b) Denied cross-Account & cross-Team sessions skip Session envelope and SessionMessage reads.
            const deniedForeignSource: DiscussionQuoteSource = {
                kind: 'session',
                sessionId: deniedForeignSession.id,
                messageId: deniedForeignMsg.id,
            };
            const deniedRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication,
                    sources: [deniedForeignSource],
                    admissions,
                });
                return admissions;
            }));
            expect(deniedRun.result.get(discussionQuoteSourceKey(deniedForeignSource))).toEqual({
                ok: false,
                error: 'discussion_content_unavailable',
            });
            expect(deniedRun.statements.filter(s => isTopLevelTableSelect(s.query, 'SessionMessage'))).toEqual([]);
            expect(deniedRun.statements.filter(s => isTopLevelTableSelect(s.query, 'SessionDataKeyEnvelope'))).toEqual([]);

            // Non-member outsider is strictly refused on Team-shared Session with 0 SessionMessage reads.
            const teamSharedSource: DiscussionQuoteSource = {
                kind: 'session',
                sessionId: teamSharedPlainSession.id,
                messageId: teamSharedMsg.id,
            };
            const outsiderRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: outsider.id,
                    authentication,
                    sources: [teamSharedSource],
                    admissions,
                });
                return admissions;
            }));
            expect(outsiderRun.result.get(discussionQuoteSourceKey(teamSharedSource))).toEqual({
                ok: false,
                error: 'discussion_content_unavailable',
            });
            expect(outsiderRun.statements.filter(s => isTopLevelTableSelect(s.query, 'SessionMessage'))).toEqual([]);

            // (c) Modern E2EE + shell E2EE + legacy JSON E2EE + legacy bare-string E2EE + Plain + tampered cross-session + mode mismatches + keyless E2EE.
            const tamperedCrossSessionSource: DiscussionQuoteSource = {
                kind: 'session',
                sessionId: plainSession.id,
                messageId: otherOwnedPlainMsg.id,
            };
            const mixedSources: readonly DiscussionQuoteSource[] = [
                { kind: 'session', sessionId: plainSession.id, messageId: plainMsg.id },
                { kind: 'session', sessionId: plainSession.id, messageId: mismatchedEncInPlainMsg.id },
                { kind: 'session', sessionId: e2eeSession.id, messageId: byteE2eeMsg.id },
                { kind: 'session', sessionId: e2eeSession.id, messageId: shellE2eeMsg.id },
                { kind: 'session', sessionId: e2eeSession.id, messageId: legacyJsonE2eeMsg.id },
                { kind: 'session', sessionId: e2eeSession.id, messageId: legacyBareStringE2eeMsg.id },
                { kind: 'session', sessionId: e2eeSession.id, messageId: mismatchedPlainInE2eeMsg.id },
                tamperedCrossSessionSource,
                deniedForeignSource,
                { kind: 'session', sessionId: keylessSharedE2eeSession.id, messageId: keylessMsg.id },
                teamSharedSource,
                { kind: 'session', sessionId: keyedSharedE2eeSession.id, messageId: keyedSharedE2eeMsg.id },
            ];

            const verifyBatchedPhase = async (phase: string) => {
                const { result, statements } = await capture(() => observed.$transaction(async tx => {
                    const admissions = new Map<string, DiscussionResult<void>>();
                    await admitDiscussionQuoteSourcesInTx(tx, {
                        actorAccountId: owner.id,
                        authentication,
                        sources: mixedSources,
                        admissions,
                    });
                    return admissions;
                }));
                expect(result.get(`session:${plainSession.id}:${plainMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${e2eeSession.id}:${byteE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${e2eeSession.id}:${shellE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${e2eeSession.id}:${legacyJsonE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${e2eeSession.id}:${legacyBareStringE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${teamSharedPlainSession.id}:${teamSharedMsg.id}`)).toEqual({ ok: true, value: undefined });
                expect(result.get(`session:${keyedSharedE2eeSession.id}:${keyedSharedE2eeMsg.id}`)).toEqual({ ok: true, value: undefined });

                expect(result.get(`session:${plainSession.id}:${mismatchedEncInPlainMsg.id}`)).toEqual({
                    ok: false, error: 'discussion_content_unavailable',
                });
                expect(result.get(`session:${e2eeSession.id}:${mismatchedPlainInE2eeMsg.id}`)).toEqual({
                    ok: false, error: 'discussion_content_unavailable',
                });
                expect(result.get(discussionQuoteSourceKey(tamperedCrossSessionSource))).toEqual({
                    ok: false, error: 'discussion_content_unavailable',
                });
                expect(result.get(discussionQuoteSourceKey(deniedForeignSource))).toEqual({
                    ok: false, error: 'discussion_content_unavailable',
                });
                expect(result.get(`session:${keylessSharedE2eeSession.id}:${keylessMsg.id}`)).toEqual({
                    ok: false, error: 'discussion_content_unavailable',
                });

                const msgSelects = statements.filter(s => isTopLevelTableSelect(s.query, 'SessionMessage'));
                expect(msgSelects.length, `${phase}: expected single batched SessionMessage PK read`).toBe(1);
                expect(msgSelects.filter(s => hasMultiBranchOrWhere(s.query)), `${phase}: multi-branch OR WHERE`).toEqual([]);

                for (const stmt of msgSelects) {
                    const planRows = await observed.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${stmt.query}`,
                        ...stmt.params,
                    );
                    const badScans = planRows
                        .map(r => r.detail)
                        .filter(d => /\bSCAN\s+(?:["`]?main["`]?\.)?["`]?SessionMessage["`]?(?=[\s,;.)]|$)/i.test(d));
                    expect(badScans, `${phase}: unexpected SCAN SessionMessage:\n${stmt.query}`).toEqual([]);
                }
            };

            await verifyBatchedPhase('before-analyze');
            await observed.$executeRawUnsafe('ANALYZE "SessionMessage"');
            await verifyBatchedPhase('after-analyze');
        });
    });

    it('batches Session contentDisclosureSessionId checks in O(1) and enforces discussion_access_forbidden on broader-audience & public destinations', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const collaborator = await db.account.create({ data: { encryptionMode: 'plain' } });

        const destinationSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: destinationSession.id,
                principalKind: 'account',
                accountId: collaborator.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
            },
        });
        const selfMsg = await db.sessionMessage.create({
            data: { sessionId: destinationSession.id, seq: 1, content: { t: 'plain', v: { text: 'self' } } },
        });

        const publicDestinationSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.publicSessionShare.create({
            data: {
                sessionId: publicDestinationSession.id,
                createdByUserId: owner.id,
                tokenHash: Buffer.from(tweetnacl.randomBytes(32)),
            },
        });

        const sources: DiscussionQuoteSource[] = [];
        for (let i = 0; i < 6; i += 1) {
            const srcSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
            });
            await db.sessionGrant.create({
                data: {
                    sessionId: srcSession.id,
                    principalKind: 'account',
                    accountId: collaborator.id,
                    createdByAccountId: owner.id,
                    accessLevel: 'view',
                },
            });
            const messageCount = i === 0 ? 4 : 1;
            for (let seq = 1; seq <= messageCount; seq += 1) {
                const msg = await db.sessionMessage.create({
                    data: { sessionId: srcSession.id, seq, content: { t: 'plain', v: { text: `src-${i}-${seq}` } } },
                });
                sources.push({ kind: 'session', sessionId: srcSession.id, messageId: msg.id });
            }
        }
        // Private source not shared with collaborator -> destination audience is broader -> forbidden.
        const narrowSourceSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const narrowSourceMsg = await db.sessionMessage.create({
            data: { sessionId: narrowSourceSession.id, seq: 1, content: { t: 'plain', v: { text: 'private' } } },
        });
        const narrowQuote: DiscussionQuoteSource = {
            kind: 'session',
            sessionId: narrowSourceSession.id,
            messageId: narrowSourceMsg.id,
        };
        const selfQuote: DiscussionQuoteSource = {
            kind: 'session',
            sessionId: destinationSession.id,
            messageId: selfMsg.id,
        };
        const allSources: readonly DiscussionQuoteSource[] = [...sources, selfQuote, narrowQuote];

        await withObservedSqliteClient(async ({ observed, capture }) => {
            const { result, statements } = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: destinationSession.id },
                    sources: allSources,
                    admissions,
                });
                return admissions;
            }));

            for (const src of sources) {
                expect(result.get(discussionQuoteSourceKey(src))).toEqual({ ok: true, value: undefined });
            }
            expect(result.get(discussionQuoteSourceKey(selfQuote))).toEqual({ ok: true, value: undefined });
            expect(result.get(discussionQuoteSourceKey(narrowQuote))).toEqual({
                ok: false,
                error: 'discussion_access_forbidden',
            });

            // Before batching, 11 quote sources executed 11 separate mayInjectResourceContextInTx chains (46 Session SELECTs).
            // With batching, Session SELECTs stay constant O(1) (= 10: 2 initial + 4 batched other-Session + 4 self-Session)
            // regardless of quote/Session fanout.
            const sessionSelects = statements.filter(s => isTopLevelTableSelect(s.query, 'Session'));
            expect(sessionSelects.length).toBeLessThanOrEqual(10);

            const smallRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: destinationSession.id },
                    sources: [sources[0]!, selfQuote, narrowQuote],
                    admissions,
                });
                return admissions;
            }));
            const smallSessionSelects = smallRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Session'));
            expect(sessionSelects.length).toBe(smallSessionSelects.length);

            // Public destination strictly fails closed with discussion_access_forbidden.
            const publicResult = await observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: publicDestinationSession.id },
                    sources: [sources[0]!],
                    admissions,
                });
                return admissions;
            });
            expect(publicResult.get(discussionQuoteSourceKey(sources[0]!))).toEqual({
                ok: false,
                error: 'discussion_access_forbidden',
            });
        });
    });

    it('reuses discussionRow and short-circuits empty attachment sets in readDiscussionStorageInventoryInTx while preserving cross-Account withholding', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const participant = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreignSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const foreignMsg = await db.sessionMessage.create({
            data: { sessionId: foreignSession.id, seq: 1, content: { t: 'plain', v: { text: 'owner-only' } } },
        });
        const anchorV1 = { kind: 'session' as const, sessionId: foreignSession.id, messageId: foreignMsg.id };
        const discussionId = randomUUID();
        const discussionRow = await db.discussion.create({
            data: {
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                creationLocalId: discussionId,
                creationEqualityEvidenceV1: EVIDENCE,
                titleContent: { t: 'plain', v: { v: 1, title: 'Inventory' } },
                anchorV1,
                anchorSessionId: foreignSession.id,
                messageSeq: 2,
                lastMessageAt: new Date(2_000),
            },
        });
        const rootMsg = await db.discussionMessage.create({
            data: {
                discussionId,
                localId: 'm1',
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 1,
                authorAccountId: owner.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'quoted' }] } },
            },
        });
        const freeMsg = await db.discussionMessage.create({
            data: {
                discussionId,
                localId: 'm2',
                requestEqualityEvidenceV1: EVIDENCE,
                seq: 2,
                authorAccountId: owner.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'unquoted' }] } },
            },
        });
        const withheldBlobId = randomUUID();
        const visibleBlobId = randomUUID();
        await db.discussionAttachment.createMany({
            data: [
                {
                    blobId: withheldBlobId,
                    messageId: rootMsg.id,
                    storageKey: `disc/${withheldBlobId}`,
                    encryptionMode: 'plain',
                    storedSizeBytes: BigInt(128),
                },
                {
                    blobId: visibleBlobId,
                    messageId: freeMsg.id,
                    storageKey: `disc/${visibleBlobId}`,
                    encryptionMode: 'plain',
                    storedSizeBytes: BigInt(256),
                },
            ],
        });

        await withObservedSqliteClient(async ({ observed, capture }) => {
            const { result, statements } = await capture(() => observed.$transaction(tx =>
                readDiscussionStorageInventoryInTx(tx, {
                    accountId: participant.id,
                    authentication,
                    discussion: {
                        discussionId,
                        ownerAccountId: owner.id,
                        storageMode: 'plain',
                        viewerAccountMode: 'plain',
                        access: { level: 'view', ownerAccountId: owner.id, encryptionMode: 'plain' },
                        keyReadiness: true,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        discussionRow,
                    },
                }, true),
            ));
            expect(result).not.toBeNull();
            if (result && 'page' in result) {
                expect(result.page?.items.map(item => item.id)).toEqual([visibleBlobId]);
            }
            // Passing discussionRow through readDiscussionStorageInventoryInTx avoids redundant Discussion table SELECTs.
            const discussionSelects = statements.filter(s => isTopLevelTableSelect(s.query, 'Discussion'));
            expect(discussionSelects).toEqual([]);
        });
    });

    it('batches quoted Document contentDisclosureSessionId checks in O(1) without duplicate Artifact reads and enforces discussion_access_forbidden on broader-audience & public destinations', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const collaborator = await db.account.create({ data: { encryptionMode: 'plain' } });

        const destinationSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: destinationSession.id,
                principalKind: 'account',
                accountId: collaborator.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
            },
        });

        const publicDestinationSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        await db.publicSessionShare.create({
            data: {
                sessionId: publicDestinationSession.id,
                createdByUserId: owner.id,
                tokenHash: Buffer.from(tweetnacl.randomBytes(32)),
            },
        });

        const createDoc = async (sharedWithCollaborator: boolean): Promise<DiscussionQuoteSource> => {
            const artifactId = randomUUID();
            await db.artifact.create({
                data: {
                    id: artifactId,
                    accountId: owner.id,
                    kind: 'markdown',
                    header: Buffer.from(decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: `Doc ${artifactId}` }))),
                    body: Buffer.from(decodeBase64(encodePlainArtifactStoredContent({ body: 'Quoted passage' }))),
                    dataEncryptionKey: Buffer.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                },
            });
            if (sharedWithCollaborator) {
                await db.artifactGrant.create({
                    data: {
                        artifactId,
                        principalKind: 'account',
                        accountId: collaborator.id,
                        createdByAccountId: owner.id,
                        accessLevel: 'view',
                    },
                });
            }
            return {
                kind: 'doc',
                doc: {
                    ref: { kind: 'doc', serverId: 'home', artifactId },
                    revision: { headerVersion: 0, bodyVersion: 0 },
                },
            };
        };

        const sharedDocs: DiscussionQuoteSource[] = [];
        for (let i = 0; i < 10; i += 1) {
            sharedDocs.push(await createDoc(true));
        }
        // Private doc not shared with collaborator -> destination audience is broader -> forbidden.
        const privateDoc = await createDoc(false);

        await withObservedSqliteClient(async ({ observed, capture }) => {
            const largeRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: destinationSession.id },
                    sources: [...sharedDocs, privateDoc],
                    admissions,
                });
                return admissions;
            }));

            for (const doc of sharedDocs) {
                expect(largeRun.result.get(discussionQuoteSourceKey(doc))).toEqual({ ok: true, value: undefined });
            }
            expect(largeRun.result.get(discussionQuoteSourceKey(privateDoc))).toEqual({
                ok: false,
                error: 'discussion_access_forbidden',
            });

            const smallRun = await capture(() => observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: destinationSession.id },
                    sources: [sharedDocs[0]!, privateDoc],
                    admissions,
                });
                return admissions;
            }));

            const largeSessionSelects = largeRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Session'));
            const smallSessionSelects = smallRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Session'));
            const largeArtifactSelects = largeRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Artifact'));
            const smallArtifactSelects = smallRun.statements.filter(s => isTopLevelTableSelect(s.query, 'Artifact'));

            // RED before batching: 11 distinct quoted Docs executed 11 separate mayInjectResourceContextInTx chains
            // (scaling Session SELECTs, Artifact SELECTs, and total SQL linearly with D).
            expect(largeRun.statements.length).toBe(smallRun.statements.length);
            expect(largeSessionSelects.length).toBe(smallSessionSelects.length);
            expect(largeArtifactSelects.length).toBe(smallArtifactSelects.length);
            expect(largeArtifactSelects.length).toBeLessThanOrEqual(3);

            // Public destination strictly fails closed with discussion_access_forbidden.
            const publicResult = await observed.$transaction(async tx => {
                const admissions = new Map<string, DiscussionResult<void>>();
                await admitDiscussionQuoteSourcesInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: { ...authentication, contentDisclosureSessionId: publicDestinationSession.id },
                    sources: [sharedDocs[0]!],
                    admissions,
                });
                return admissions;
            });
            expect(publicResult.get(discussionQuoteSourceKey(sharedDocs[0]!))).toEqual({
                ok: false,
                error: 'discussion_access_forbidden',
            });
        });
    });
});
