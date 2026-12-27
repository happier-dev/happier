import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SessionOrganizationContentEnvelope } from '@happier-dev/protocol/sessions/organization/content';

import { serializeSessionOrganizationDisplayEnvelope } from '@/app/session/organization/contentEnvelope';
import { migrateSessionOrganizationAccountEncryptionInTx } from '@/app/session/organization/sessionOrganizationAccountEncryptionMigration';
import {
    createTeamInvitationForActorInTx,
    listTeamInvitationsForActorInTx,
    reissueTeamInvitationForActorInTx,
    revokeTeamInvitationForActorInTx,
} from '@/app/teams/invitations/invitationService';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { backfillSessionTurnTranscriptAnchorProjectionPage } from './sessionTurnTranscriptAnchorProjectionBackfill';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('SessionTurn backfill, SessionOrganization migration & TeamInvitation projection SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-turn-org-invite-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.sessionTurn.deleteMany();
        await db.sessionAppearance.deleteMany();
        await db.sessionOrganizationLabel.deleteMany();
        await db.sessionOrganizationTag.deleteMany();
        await db.sessionOrganizationFolder.deleteMany();
        await db.sessionOrganizationCheckpoint.deleteMany();
        await db.session.deleteMany();
        await db.teamInvitation.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.repeatKey.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches 16 historical v0 SessionTurn anchor projections into a single UPDATE while preserving CAS', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: `turn-backfill-${randomUUID()}`,
                accountId: account.id,
                metadata: JSON.stringify({ t: 'plain', v: {} }),
            },
            select: { id: true },
        });

        const turnIds: string[] = [];
        for (let i = 0; i < 16; i += 1) {
            const anchorsJson = i === 0
                ? null
                : i === 1
                    ? '{malformed-json'
                    : JSON.stringify({
                        startUserMessageSeq: i * 10 + 1,
                        userMessageSeqs: [i * 10 + 1],
                        startSeqInclusive: i * 10 + 1,
                        endSeqInclusive: i * 10 + 5,
                        finalAssistantMessageSeq: i * 10 + 5,
                    });
            const row = await db.sessionTurn.create({
                data: {
                    sessionId: session.id,
                    turnId: `turn-${String(i).padStart(2, '0')}`,
                    status: 'completed',
                    startedAt: BigInt(1000 + i),
                    updatedAt: BigInt(1000 + i),
                    transcriptAnchorsJson: anchorsJson,
                    transcriptAnchorProjectionVersion: 0,
                    transcriptAnchorMinSeq: null,
                    transcriptAnchorMaxSeq: null,
                },
                select: { id: true },
            });
            turnIds.push(row.id);
        }

        const measured = await captureSqlTelemetry(() =>
            inTx((tx) => backfillSessionTurnTranscriptAnchorProjectionPage({
                db: tx,
                sessionId: session.id,
                limit: 100,
            })),
        );

        expect(measured.result).toEqual({
            processed: 16,
            updated: 16,
            nextAfterId: null,
        });

        const persisted = await db.sessionTurn.findMany({
            where: { id: { in: turnIds } },
            orderBy: { turnId: 'asc' },
            select: {
                turnId: true,
                transcriptAnchorProjectionVersion: true,
                transcriptAnchorMinSeq: true,
                transcriptAnchorMaxSeq: true,
            },
        });
        expect(persisted).toHaveLength(16);
        expect(persisted[0]).toMatchObject({
            transcriptAnchorProjectionVersion: 1,
            transcriptAnchorMinSeq: null,
            transcriptAnchorMaxSeq: null,
        });
        expect(persisted[1]).toMatchObject({
            transcriptAnchorProjectionVersion: 1,
            transcriptAnchorMinSeq: null,
            transcriptAnchorMaxSeq: null,
        });
        for (let i = 2; i < 16; i += 1) {
            expect(persisted[i]).toMatchObject({
                transcriptAnchorProjectionVersion: 1,
                transcriptAnchorMinSeq: i * 10 + 1,
                transcriptAnchorMaxSeq: i * 10 + 5,
            });
        }

        const summary = measured.summary!;
        expect(countTableVerb(summary, 'UPDATE', 'SessionTurn')).toBeLessThanOrEqual(2);
    });

    it('batches SessionOrganization folder, tag, label, and sessionAppearance display updates in O(1) SQL', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        await db.sessionOrganizationCheckpoint.create({
            data: { accountId: account.id, version: 1 },
        });

        const countPerKind = 12;
        const fixedTime = new Date('2026-10-15T10:00:00.000Z');
        const folders: Array<{ folderId: string; expectedDisplay: SessionOrganizationContentEnvelope; display: SessionOrganizationContentEnvelope }> = [];
        const tags: Array<{ tagId: string; expectedDisplay: SessionOrganizationContentEnvelope; display: SessionOrganizationContentEnvelope }> = [];
        const labels: Array<{ labelKind: 'workspace'; scopeKey: string; expectedDisplay: SessionOrganizationContentEnvelope; display: SessionOrganizationContentEnvelope }> = [];
        const sessionAppearances: Array<{ sessionId: string; expectedDisplay: SessionOrganizationContentEnvelope; display: SessionOrganizationContentEnvelope }> = [];

        for (let i = 0; i < countPerKind; i += 1) {
            const plainEnv: SessionOrganizationContentEnvelope = { t: 'plain', v: { name: `item-${i}` } };
            const encEnv: SessionOrganizationContentEnvelope = { t: 'encrypted', c: Buffer.from(`cipher-${i}`).toString('base64') };
            const plainSerialized = serializeSessionOrganizationDisplayEnvelope(plainEnv)!;

            const folder = await db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: `folder-key-${i}`,
                    folderHash: `folder-hash-${i}`,
                    sortKey: `sort-${String(i).padStart(2, '0')}`,
                    displayDbValue: plainSerialized,
                    updatedAt: fixedTime,
                },
                select: { id: true },
            });
            folders.push({ folderId: folder.id, expectedDisplay: plainEnv, display: encEnv });

            const tag = await db.sessionOrganizationTag.create({
                data: {
                    accountId: account.id,
                    tagKey: `tag-key-${i}`,
                    tagHash: `tag-hash-${i}`,
                    sortKey: `sort-${String(i).padStart(2, '0')}`,
                    displayDbValue: plainSerialized,
                    updatedAt: fixedTime,
                },
                select: { id: true },
            });
            tags.push({ tagId: tag.id, expectedDisplay: plainEnv, display: encEnv });

            const scopeKey = `workspace-scope-${i}`;
            await db.sessionOrganizationLabel.create({
                data: {
                    accountId: account.id,
                    labelKind: 'workspace',
                    scopeKey,
                    scopeHash: `label-hash-${i}`,
                    displayDbValue: plainSerialized,
                    updatedAt: fixedTime,
                },
                select: { id: true },
            });
            labels.push({ labelKind: 'workspace', scopeKey, expectedDisplay: plainEnv, display: encEnv });

            const session = await db.session.create({
                data: {
                    tag: `org-appearance-${randomUUID()}`,
                    accountId: account.id,
                    metadata: JSON.stringify({ t: 'plain', v: {} }),
                },
                select: { id: true },
            });
            await db.sessionAppearance.create({
                data: {
                    accountId: account.id,
                    sessionId: session.id,
                    displayDbValue: plainSerialized,
                    updatedAt: fixedTime,
                },
                select: { id: true },
            });
            sessionAppearances.push({ sessionId: session.id, expectedDisplay: plainEnv, display: encEnv });
        }

        const measured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                migrateSessionOrganizationAccountEncryptionInTx({
                    tx,
                    accountId: account.id,
                    toMode: 'e2ee',
                    directive: {
                        action: 'migrate',
                        expectedVersion: 1,
                        folders,
                        tags,
                        labels,
                        sessionAppearances,
                    },
                }),
            ),
        );

        expect(measured.result).toEqual({ status: 'applied' });

        // Verify persisted display values and preserved updatedAt timestamps.
        const persistedFolders = await db.sessionOrganizationFolder.findMany({
            where: { accountId: account.id },
            select: { id: true, displayDbValue: true, updatedAt: true },
        });
        expect(persistedFolders).toHaveLength(countPerKind);
        for (const f of folders) {
            const row = persistedFolders.find((r) => r.id === f.folderId)!;
            expect(row.displayDbValue).toBe(serializeSessionOrganizationDisplayEnvelope(f.display));
            expect(row.updatedAt.getTime()).toBe(fixedTime.getTime());
        }
        const persistedAppearances = await db.sessionAppearance.findMany({
            where: { accountId: account.id },
            select: { sessionId: true, displayDbValue: true, updatedAt: true },
        });
        expect(persistedAppearances).toHaveLength(countPerKind);
        for (const a of sessionAppearances) {
            const row = persistedAppearances.find((r) => r.sessionId === a.sessionId)!;
            expect(row.displayDbValue).toBe(serializeSessionOrganizationDisplayEnvelope(a.display));
            expect(row.updatedAt.getTime()).toBe(fixedTime.getTime());
        }

        const summary = measured.summary!;
        expect(countTableVerb(summary, 'UPDATE', 'SessionOrganizationFolder')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'SessionOrganizationTag')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'SessionOrganizationLabel')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'SessionAppearance')).toBeLessThanOrEqual(2);
    });

    it('omits tokenHash bytes when listing, revoking, and reissuing team invitations', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: 'Acme Invitations' },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
        });

        const invitationIds: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const created = await inTx((tx) => createTeamInvitationForActorInTx(tx, {
                teamId: team.id,
                actorAccountId: owner.id,
                role: 'member',
                historyAccess: 'from_membership',
                recipientEmailNormalized: `invitee${i}@example.com`,
                emailDeliveryAvailable: true, linkDeliveryAvailable: true,
                requestKey: randomUUID(),
            }));
            expect(created.ok).toBe(true);
            if (created.ok) invitationIds.push(created.value.invitation.id);
        }

        const observedSelects: Array<Record<string, unknown> | undefined> = [];
        const wrapTx = (tx: Tx): Tx => {
            const origFindMany = tx.teamInvitation.findMany.bind(tx.teamInvitation);
            const origFindUnique = tx.teamInvitation.findUnique.bind(tx.teamInvitation);
            return new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === 'teamInvitation') {
                        return new Proxy(target.teamInvitation, {
                            get(modelTarget, modelProp, modelReceiver) {
                                if (modelProp === 'findMany') {
                                    return (args: Record<string, unknown>) => {
                                        observedSelects.push(args?.select as Record<string, unknown> | undefined);
                                        return origFindMany(args as never);
                                    };
                                }
                                if (modelProp === 'findUnique') {
                                    return (args: Record<string, unknown>) => {
                                        observedSelects.push(args?.select as Record<string, unknown> | undefined);
                                        return origFindUnique(args as never);
                                    };
                                }
                                return Reflect.get(modelTarget, modelProp, modelReceiver);
                            },
                        });
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
        };

        const listed = await inTx((tx) => listTeamInvitationsForActorInTx(wrapTx(tx), {
            teamId: team.id,
            actorAccountId: owner.id,
            cursor: null,
            limit: 20,
        }));
        expect(listed.ok).toBe(true);
        if (listed.ok) expect(listed.value.items).toHaveLength(4);

        const revoked = await inTx((tx) => revokeTeamInvitationForActorInTx(wrapTx(tx), {
            teamId: team.id,
            actorAccountId: owner.id,
            invitationId: invitationIds[0]!,
        }));
        expect(revoked.ok).toBe(true);
        if (revoked.ok) expect(revoked.value.state).toBe('revoked');

        const reissueKey = randomUUID();
        const reissued = await inTx((tx) => reissueTeamInvitationForActorInTx(wrapTx(tx), {
            teamId: team.id,
            actorAccountId: owner.id,
            invitationId: invitationIds[1]!,
            replacementRecipientEmailNormalized: null,
            requestKey: reissueKey,
            emailDeliveryAvailable: true, linkDeliveryAvailable: true,
        }));
        expect(reissued.ok).toBe(true);

        const replayed = await inTx((tx) => reissueTeamInvitationForActorInTx(wrapTx(tx), {
            teamId: team.id,
            actorAccountId: owner.id,
            invitationId: invitationIds[1]!,
            replacementRecipientEmailNormalized: null,
            requestKey: reissueKey,
            emailDeliveryAvailable: true, linkDeliveryAvailable: true,
        }));
        expect(replayed.ok).toBe(true);
        if (replayed.ok) expect(replayed.value.token).toBeNull();

        expect(observedSelects.length).toBeGreaterThanOrEqual(4);
        for (const select of observedSelects) {
            expect(select).toBeDefined();
            expect(select?.tokenHash).toBeUndefined();
        }
    });
});
