import { randomUUID } from 'node:crypto';
import {
    sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { removeSessionCloudCopyInTx } from '@/app/session/delete/removeSessionCloudCopyInTx';
import { deleteSessionPublicShare } from '@/app/share/storedContentPublicShare';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount, sealSessionGrantEnvelopeFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { writeSessionDataKeyEnvelopePageInTx } from './sessionDataKeyEnvelopePersistence';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function sealLegacy(recipientPublicKey: Uint8Array, dataKey: Uint8Array): Uint8Array<ArrayBuffer> {
    const sealed = sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey,
        recipientPublicKey,
        randomBytes: (length) => tweetnacl.randomBytes(length),
    });
    const copy = new Uint8Array(sealed.length);
    copy.set(sealed);
    return copy;
}

describe('Session data-key envelope batch write, cloud-copy removal & public-share delete SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-envelope-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.publicSessionShare.deleteMany();
        await db.sessionDataKeyEnvelope.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.userKVStore.deleteMany();
        await db.accountChange.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function sealFor(recipientAccountId: string, dataKey: Uint8Array) {
        const sealed = await sealSessionGrantEnvelopeFixture(recipientAccountId, dataKey);
        if (!('recipientContentPublicKeyFingerprint' in sealed)) throw new Error('Expected a signed Session recipient');
        return {
            encryptedDataKey: new Uint8Array(Buffer.from(sealed.encryptedDataKey, 'base64')),
            recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
        };
    }

    it.each(['insert', 'replacement'])('repairs one recipient envelope by %s with no existence read', async (operation) => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = await createEnrolledE2eeFixtureAccount();
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `env-single-${randomUUID()}`,
                encryptionMode: 'e2ee',
                metadata: JSON.stringify({}),
                currentStorageState: 'hosted',
            },
            select: { id: true },
        });
        if (operation === 'replacement') {
            await db.sessionDataKeyEnvelope.create({
                data: {
                    sessionId: session.id,
                    recipientAccountId: recipient.id,
                    ...await sealFor(recipient.id, new Uint8Array(32).fill(1)),
                },
            });
        }
        const envelope = await sealFor(recipient.id, new Uint8Array(32).fill(2));

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => writeSessionDataKeyEnvelopePageInTx(tx, {
                sessionId: session.id,
                ownerAccountId: owner.id,
                entries: [{ recipientAccountId: recipient.id, ...envelope }],
            })),
        );
        expect(result).toEqual({ ok: true, appliedCount: 1 });
        const reads = countTableVerb(summary!, 'SELECT', 'SessionDataKeyEnvelope');
        const writes = countTableVerb(summary!, 'INSERT', 'SessionDataKeyEnvelope')
            + countTableVerb(summary!, 'UPDATE', 'SessionDataKeyEnvelope');
        const diag = `operation=${operation} envelopeReads=${reads} envelopeWrites=${writes}`;
        expect(reads, diag).toBe(0);
        expect(writes, diag).toBe(1);

        const stored = await db.sessionDataKeyEnvelope.findUniqueOrThrow({
            where: { sessionId_recipientAccountId: { sessionId: session.id, recipientAccountId: recipient.id } },
        });
        expect(stored.encryptedDataKey).toEqual(envelope.encryptedDataKey);
        expect(stored.recipientContentPublicKeyFingerprint).toBe(envelope.recipientContentPublicKeyFingerprint);
    });

    it('batches 16 recipient envelopes (mixed new + overwrite) in O(1) SQL instead of 4N upserts & per-row changes', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipients = await Promise.all(Array.from({ length: 16 }, () => createEnrolledE2eeFixtureAccount()));
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `env-batch-${randomUUID()}`,
                encryptionMode: 'e2ee',
                metadata: JSON.stringify({}),
                currentStorageState: 'hosted',
            },
            select: { id: true },
        });
        const oldDataKey = tweetnacl.randomBytes(32);
        const newDataKey = tweetnacl.randomBytes(32);
        // Seed owner envelope + 4 pre-existing recipient envelopes to exercise mixed overwrite + create
        await db.sessionDataKeyEnvelope.createMany({
            data: [
                {
                    sessionId: session.id,
                    recipientAccountId: owner.id,
                    encryptedDataKey: Buffer.from(sealLegacy(owner.content.publicKey, newDataKey)),
                },
                ...recipients.slice(0, 4).map((r) => ({
                    sessionId: session.id,
                    recipientAccountId: r.id,
                    encryptedDataKey: Buffer.from(sealLegacy(r.content.publicKey, oldDataKey)),
                })),
            ],
        });

        const entries = await Promise.all(recipients.map(async (r) => ({
            recipientAccountId: r.id,
            ...await sealFor(r.id, newDataKey),
        })));

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => writeSessionDataKeyEnvelopePageInTx(tx, {
                sessionId: session.id,
                ownerAccountId: owner.id,
                entries,
            })),
        );
        expect(result).toEqual({ ok: true, appliedCount: 16 });

        const envSelects = countTableVerb(summary!, 'SELECT', 'SessionDataKeyEnvelope');
        const envInserts = countTableVerb(summary!, 'INSERT', 'SessionDataKeyEnvelope');
        const envUpdates = countTableVerb(summary!, 'UPDATE', 'SessionDataKeyEnvelope');
        const acctUpdates = countTableVerb(summary!, 'UPDATE', 'Account');
        const changeInserts = countTableVerb(summary!, 'INSERT', 'AccountChange');
        const diag = `envelopes=16 envSel=${envSelects} envIns=${envInserts} envUpd=${envUpdates} acctUpd=${acctUpdates} chgIns=${changeInserts} totalSql=${summary!.sqlCount}`;
        expect(envSelects, diag).toBeLessThanOrEqual(2);
        expect(envInserts + envUpdates, diag).toBeLessThanOrEqual(2);
        expect(acctUpdates, diag).toBeLessThanOrEqual(2);
        expect(changeInserts, diag).toBeLessThanOrEqual(2);

        // Verify every recipient opens the exact new dataKey and received a recipient-private session change
        const stored = await db.sessionDataKeyEnvelope.findMany({
            where: { sessionId: session.id, recipientAccountId: { in: recipients.map((r) => r.id) } },
        });
        expect(stored).toHaveLength(16);
        for (const r of recipients) {
            const row = stored.find((s) => s.recipientAccountId === r.id)!;
            const opened = await r.openDataKey(new Uint8Array(row.encryptedDataKey), 'session');
            expect(opened).toEqual(newDataKey);
        }
        const changes = await db.accountChange.findMany({
            where: { accountId: { in: recipients.map((r) => r.id) }, kind: 'session', entityId: session.id },
        });
        expect(changes).toHaveLength(16);
    });

    it('batches 16 sessions for one recipient in O(1) SQL via writeSessionDataKeyEnvelopePageInTx', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = await createEnrolledE2eeFixtureAccount();
        const dataKey = tweetnacl.randomBytes(32);
        const sessions = await Promise.all(Array.from({ length: 16 }, () =>
            db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `env-hist-${randomUUID()}`,
                    encryptionMode: 'e2ee',
                    metadata: JSON.stringify({}),
                    currentStorageState: 'hosted',
                },
                select: { id: true, accountId: true },
            }),
        ));
        await db.sessionDataKeyEnvelope.createMany({
            data: sessions.map((s) => ({
                sessionId: s.id,
                recipientAccountId: owner.id,
                encryptedDataKey: Buffer.from(sealLegacy(owner.content.publicKey, dataKey)),
            })),
        });

        const entries = await Promise.all(sessions.map(async (s) => ({ sessionId: s.id, ...await sealFor(recipient.id, dataKey) })));

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => writeSessionDataKeyEnvelopePageInTx(tx, {
                recipientAccountId: recipient.id,
                sessions,
                entries,
            })),
        );
        expect(result).toEqual({ ok: true, appliedCount: 16 });

        const envInserts = countTableVerb(summary!, 'INSERT', 'SessionDataKeyEnvelope');
        const acctUpdates = countTableVerb(summary!, 'UPDATE', 'Account');
        const changeInserts = countTableVerb(summary!, 'INSERT', 'AccountChange');
        const diag = `histSessions=16 envIns=${envInserts} acctUpd=${acctUpdates} chgIns=${changeInserts} totalSql=${summary!.sqlCount}`;
        expect(envInserts, diag).toBeLessThanOrEqual(2);
        expect(acctUpdates, diag).toBeLessThanOrEqual(2);
        expect(changeInserts, diag).toBeLessThanOrEqual(2);

        const changes = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: 'session', entityId: { in: sessions.map((s) => s.id) } },
        });
        expect(changes).toHaveLength(16);
    });

    it('does not scan sharee drafts when removing the cloud copy across 12 sharees', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const sharees = await Promise.all(Array.from({ length: 12 }, () =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' }, select: { id: true } }),
        ));
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `cloud-copy-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: JSON.stringify({}),
                currentStorageState: 'hosted',
            },
            select: { id: true },
        });
        await db.sessionGrant.createMany({
            data: sharees.map((s) => ({
                sessionId: session.id,
                principalKind: 'account',
                accountId: s.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            })),
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => removeSessionCloudCopyInTx(tx, {
                sessionId: session.id,
                eligible: { currentStorageState: 'hosted' },
                now: new Date(),
            })),
        );
        expect(result).toBe(true);

        const kvSelects = countTableVerb(summary!, 'SELECT', 'UserKVStore');
        const diag = `cloudCopy sharees=12 kvSel=${kvSelects} totalSql=${summary!.sqlCount}`;
        expect(kvSelects, diag).toBe(0);
    });

    it('deletes a public session share without a pre-read SELECT of tokenHash/encryptedDataKey blobs', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `pub-share-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: JSON.stringify({}),
                currentStorageState: 'hosted',
            },
            select: { id: true },
        });
        await db.publicSessionShare.create({
            data: {
                sessionId: session.id,
                createdByUserId: owner.id,
                tokenHash: Buffer.from(tweetnacl.randomBytes(32)),
                keyDerivation: 'fragment_v1',
            },
        });
        const authentication = createPresentUserSessionAccessAuthentication();

        const delTelemetry = await captureSqlTelemetry(() =>
            deleteSessionPublicShare({ userId: owner.id, sessionId: session.id, authentication }),
        );
        expect(delTelemetry.result).toEqual({ type: 'ok' });
        const shareSelects = countTableVerb(delTelemetry.summary!, 'SELECT', 'PublicSessionShare');
        const shareDeletes = countTableVerb(delTelemetry.summary!, 'DELETE', 'PublicSessionShare');
        const diag = `deletePublicShare shareSel=${shareSelects} shareDel=${shareDeletes}`;
        expect(shareSelects, diag).toBe(0);
        expect(shareDeletes, diag).toBe(1);

        // Second delete cleanly returns not-found with 0 SELECTs
        const notFoundTelemetry = await captureSqlTelemetry(() =>
            deleteSessionPublicShare({ userId: owner.id, sessionId: session.id, authentication }),
        );
        expect(notFoundTelemetry.result).toEqual({ type: 'not-found' });
        expect(countTableVerb(notFoundTelemetry.summary!, 'SELECT', 'PublicSessionShare')).toBe(0);
    });
});
