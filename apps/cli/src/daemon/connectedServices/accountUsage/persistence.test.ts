import { settleLazyImports } from '@/testkit/async/settleLazyImports';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { normalizeAcquiredProviderAccountUsageSnapshot } from '@/daemon/connectedServices/accountUsage/acquiredSnapshot';
import {
    buildProviderAccountUsageRecordId,
    openProviderAccountUsageSnapshotCiphertext,
    openSealedProviderAccountUsageSnapshot,
    SealedProviderAccountUsageSnapshotV1Schema,
    type ProviderAccountUsageRecordKeyV1,
    type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';

import type { StoredCredentials } from '@/persistence';
import { classifyDaemonServerWorkError } from '@/daemon/serverWork/classifyDaemonServerWorkError';
import { QualifiedConnectedServiceUsageSourceV4Schema, QualifiedProviderAccountUsageWriteV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import {
    createProviderAccountUsageDaySummaryAdmission,
    createProviderAccountUsagePersistenceScheduler,
    persistProviderAccountUsageWithDaySummaries,
    type QualifiedProviderAccountUsagePersistenceTarget,
} from './persistence';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

type WriteQualifiedProviderAccountUsage = NonNullable<
    Parameters<typeof createProviderAccountUsagePersistenceScheduler>[0]['writeQualifiedProviderAccountUsage']
>;

function createSnapshot(
    overrides: Partial<ProviderAccountUsageSnapshotV1> = {},
): ProviderAccountUsageSnapshotV1 {
    const recordKey: ProviderAccountUsageRecordKeyV1 = {
        providerId: 'codex',
        accountSubjectId: 'acct_123',
        subjectKind: 'account',
        quotaScope: 'account',
    };
    return {
        v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey),
        recordKey,
        providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: 'acct_123' },
        observedAtMs: 1_000,
        fetchedAtMs: 1_000,
        staleAfterMs: 300_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        meters: [],
        ...overrides,
    };
}

function createTarget(
    overrides: Partial<QualifiedProviderAccountUsagePersistenceTarget> = {},
): QualifiedProviderAccountUsagePersistenceTarget {
    return {
        source: {
            ref: {
                service: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                },
                accountId: 'work',
            },
            bindingKind: 'account',
        },
        expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        expectedConfigurationRevision: 'cfg-current',
        ...overrides,
    };
}

const plainCredentials = {
    token: 'token',
    encryption: null,
} satisfies StoredCredentials;

// These incumbent writer fixtures model a server without the additive summary
// operation. Tests exercising that operation install its response explicitly.
beforeEach(() => { vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} }); });
afterEach(() => { vi.restoreAllMocks(); });

describe('provider account usage persistence scheduler', () => {
    it('publishes in-band quota history with only the admitted rotated Account content root', async () => {
        const contentRoot = new Uint8Array(32).fill(89);
        const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        secretKey.fill(0);
        const credentials: StoredCredentials = { token: 'token', encryption: {
            type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32).fill(7),
        } };
        const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(publicKey);
        vi.spyOn(axios, 'get').mockImplementation(async url => String(url).endsWith('/v1/account/encryption/currentness')
            ? { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 940, signingKeyFingerprint: null, settingsVersion: 1,
                contentKeyFingerprint: fingerprint, rotatedContentKeyFingerprint: fingerprint, accountScopedWriteV2At: 940 } }
            : { status: 404, data: {} });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true } });
        const scheduler = createProviderAccountUsagePersistenceScheduler({ credentials,
            now: () => 1_500, randomBytes: length => new Uint8Array(length).fill(6),
            fingerprintKey: new Uint8Array(32).fill(3),
        });
        try {
            const snapshot = createSnapshot();
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot,
                { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [createTarget()] });
            await scheduler.flush(1_000);

            expect(post).toHaveBeenCalledOnce();
            const sealed = SealedProviderAccountUsageSnapshotV1Schema.parse((post.mock.calls[0]?.[1] as Readonly<{ sealedPayload?: unknown }>).sealedPayload);
            expect(openSealedProviderAccountUsageSnapshot({ material: { type: 'contentRoot', contentRoot }, sealed })).toEqual(snapshot);
        } finally { scheduler.dispose(); }
    });

    it('parses each quota source once when it enters the persistence scheduler', async () => {
        const target = createTarget();
        QualifiedConnectedServiceUsageSourceV4Schema.parse(target.source);
        const parse = vi.spyOn(QualifiedConnectedServiceUsageSourceV4Schema, 'parse');
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true } });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials), credentials: plainCredentials,
            now: () => 1_500, fingerprintKey: new Uint8Array(32).fill(3),
        });
        try {
            const snapshot = normalizeAcquiredProviderAccountUsageSnapshot(createSnapshot(),
                { kind: 'acquired', acquiredAtMs: 1_000 });
            const outcome = await scheduler.recordInBandSnapshot(snapshot, { targets: [target] });
            await scheduler.flush(5_000);
            expect(outcome).toMatchObject({ status: 'enqueued' });
            expect(post).toHaveBeenCalledOnce();
            expect(parse).toHaveBeenCalledOnce();
        } finally {
            scheduler.dispose();
        }
    });

    it.each(['ownership_unproven', 'binding_unavailable'] as const)('preserves the typed %s source refusal without reading summaries', async (reason) => {
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {
            success: true, source: { status: 'skipped', reason },
        } });
        const snapshot = createSnapshot();
        const target = createTarget();
        const write = {
            source: target.source,
            expectedCredentialRevision: target.expectedCredentialRevision,
            expectedConfigurationRevision: target.expectedConfigurationRevision,
            recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: 'plain_json_v1' as const, status: 'ok' as const, snapshot,
            fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
        };
        let sourceFailure: unknown;
        try {
            await persistProviderAccountUsageWithDaySummaries({ token: 'token', nowMs: 1_500, write,
                daySummaryMaintenance: createProviderAccountUsageDaySummaryAdmission().maintain });
        } catch (error) {
            sourceFailure = error;
        }
        expect(sourceFailure).toMatchObject({ code: reason });
        expect(classifyDaemonServerWorkError(sourceFailure)).toMatchObject({ errorCode: reason, retryable: false });
        expect(axios.get).not.toHaveBeenCalled();
    });

    it.each(['ownership_unproven', 'binding_unavailable'] as const)('admits the same observation after %s without automatic retry and suppresses it only after valid recovery', async (reason) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_500);
        const post = vi.spyOn(axios, 'post')
            .mockResolvedValueOnce({ status: 200, data: { success: true, source: { status: 'linked' } } })
            .mockResolvedValueOnce({ status: 200, data: { success: true, source: { status: 'skipped', reason } } })
            .mockResolvedValue({ status: 200, data: { success: true, source: { status: 'linked' } } });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials), credentials: plainCredentials,
            now: () => Date.now(), fingerprintKey: new Uint8Array(32).fill(3), minFreshnessMs: 60_000,
        });
        const previous = createSnapshot({ meters: [{ meterId: 'weekly', label: 'Weekly', used: 20, limit: 100, unit: 'requests', utilizationPct: 20, resetsAt: null, status: 'ok', details: {} }] });
        const refreshed = createSnapshot({ meters: [{ ...previous.meters[0]!, used: 45, utilizationPct: 45 }] });
        const targets = [createTarget()];
        const confirmRefused = vi.fn();
        const confirmRecovered = vi.fn();
        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(previous, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets });
            await settleLazyImports();
            await vi.runAllTimersAsync();
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(refreshed, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets, confirmation: { sessionId: 'refused', onPersisted: confirmRefused },
            });
            await settleLazyImports();
            await vi.runAllTimersAsync();
            expect(post).toHaveBeenCalledTimes(2);
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(refreshed, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets, confirmation: { sessionId: 'recovered', onPersisted: confirmRecovered },
            })).toMatchObject({ status: 'enqueued' });
            await settleLazyImports();
            await vi.runAllTimersAsync();
            expect(post).toHaveBeenCalledTimes(3);
            expect(confirmRefused).not.toHaveBeenCalled();
            expect(confirmRecovered).toHaveBeenCalledTimes(1);
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(refreshed, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets })).toEqual({ status: 'already_persisted', reason: 'unchanged_fresh' });
        } finally { scheduler.dispose(); vi.useRealTimers(); }
    });

    it('persists every valid queued source beyond 500 records and ten minutes of delayed Home writes', async () => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const post = vi.spyOn(axios, 'post').mockImplementation(async () => {
            await held;
            return { status: 200, data: { success: true, source: { status: 'linked' } } };
        });
        let now = 1_500;
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials), credentials: plainCredentials,
            now: () => now, fingerprintKey: new Uint8Array(32).fill(3),
        });
        const snapshot = createSnapshot({ staleAfterMs: 24 * 60 * 60_000 });
        try {
            for (let index = 0; index < 505; index += 1) {
                const original = createTarget();
                await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [createTarget({ source: {
                    ...original.source, ref: { ...original.source.ref, accountId: `account-${index}` },
                } })] });
            }
            now += 11 * 60_000;
            release();
            await scheduler.flush(5_000);
            expect(post).toHaveBeenCalledTimes(505);
            const accounts = new Set(post.mock.calls.map((call) => QualifiedProviderAccountUsageWriteV4Schema.parse(call[1]).source.ref.accountId));
            expect(accounts.size).toBe(505);
        } finally { release(); scheduler.dispose(); post.mockRestore(); }
    });

    it.each(['plain', 'e2ee'] as const)('rereads %s current content after conflict exhaustion instead of blindly rewriting it', async mode => {
        const snapshot = createSnapshot();
        const target = createTarget();
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
        const sealed = sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot, material, randomBytes: length => new Uint8Array(length).fill(9) });
        const post = vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 503, data: { error: 'database_transaction_conflict_exhausted' } } });
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: String(url).includes('/day-summaries') ? 404 : 200, data: {
            content: mode === 'plain' ? { t: 'plain', v: snapshot } : { t: 'encrypted', c: sealed.ciphertext },
            metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' }, sources: [target.source],
        } }));
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(mode === 'plain' ? plainCredentials : { token: 'token', encryption: material }),
            credentials: mode === 'plain' ? plainCredentials : { token: 'token', encryption: material },
            now: () => 1_500, randomBytes: length => new Uint8Array(length).fill(9),
        });
        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [target] });
            await scheduler.flush(1_000);
            expect(get.mock.calls.filter(call => String(call[0]).includes('/provider-account-usage/record?'))).toHaveLength(1);
            expect(get.mock.calls[0]?.[0]).toContain('/provider-account-usage/record?');
            expect(post).toHaveBeenCalledTimes(1);
            expect(post.mock.calls[0]?.[1]).not.toHaveProperty('material');
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [target] })).toMatchObject({ status: 'already_persisted' });
        } finally { scheduler.dispose(); post.mockRestore(); get.mockRestore(); }
    });

    it('coalesces unchanged observations arriving during a write and still publishes changed material', async () => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const post = vi.spyOn(axios, 'post').mockImplementation(async () => {
            await held;
            return { status: 200, data: { success: true, source: { status: 'linked' } } };
        });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials), credentials: plainCredentials,
            now: () => 1_500, fingerprintKey: new Uint8Array(32).fill(3),
        });
        const snapshot = createSnapshot();
        const targets = [createTarget()];
        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets });
            await expect.poll(() => post.mock.calls.length).toBe(1);
            for (let index = 0; index < 10; index++) await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets });
            release();
            await scheduler.flush(1_000);
            expect(post).toHaveBeenCalledTimes(1);
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot({ ...snapshot, planLabel: 'changed' }, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets });
            await scheduler.flush(1_000);
            expect(post).toHaveBeenCalledTimes(2);
            expect(post.mock.calls[1]?.[1]).toMatchObject({ snapshot: { planLabel: 'changed' } });
        } finally { release(); scheduler.dispose(); post.mockRestore(); }
    });

    it('does not reuse committed suppression from superseded source revisions', async () => {
        let currentRevision = 'cfg-0';
        const writes: string[] = [];
        const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            const revision = QualifiedProviderAccountUsageWriteV4Schema.parse(body).expectedConfigurationRevision!;
            writes.push(revision);
            if (revision !== currentRevision) throw { response: { status: 409 } };
            return { status: 200, data: { success: true, source: { status: 'linked' } } };
        });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials),
            credentials: plainCredentials,
            now: () => 1_500, fingerprintKey: new Uint8Array(32).fill(3),
        });
        const snapshot = normalizeAcquiredProviderAccountUsageSnapshot(createSnapshot(), { kind: 'acquired', acquiredAtMs: 1_000 });
        const observe = async (revision: string) => {
            const result = await scheduler.recordInBandSnapshot(snapshot, { targets: [createTarget({ expectedConfigurationRevision: revision })] });
            await scheduler.flush(1_000);
            return result;
        };
        try {
            const revisions = Array.from({ length: 10 }, (_, index) => `cfg-${index}`);
            for (const revision of revisions) {
                currentRevision = revision;
                await expect(observe(revision)).resolves.toMatchObject({ status: 'enqueued' });
            }
            await expect(observe(revisions[0]!)).resolves.toMatchObject({ status: 'enqueued' });
            await expect(observe(currentRevision)).resolves.toMatchObject({ status: 'already_persisted' });
            expect(writes).toEqual([...revisions, revisions[0]]);
        } finally { scheduler.dispose(); post.mockRestore(); }
    });

    it.each(['plain', 'e2ee'] as const)('publishes recovery-detail updates through the real V4 writer for %s accounts', async (mode) => {
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, source: { status: 'linked' } } });
        const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(mode === 'plain' ? plainCredentials : { token: 'token', encryption }),
            credentials: mode === 'plain' ? plainCredentials : { token: 'token', encryption },
            now: () => 1_500, fingerprintKey: new Uint8Array(32).fill(3),
            randomBytes: (length) => new Uint8Array(length).fill(6), minFreshnessMs: 60_000,
        });
        const initial = createSnapshot({ recoveryCreditDetails: { grant: { remainingCount: 2, appliesToProviderLimitIds: ['weekly'] } } });
        const changed = createSnapshot({ recoveryCreditDetails: { grant: { remainingCount: 1, appliesToProviderLimitIds: ['weekly'], unavailableReason: 'cooldown' } } });
        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(initial, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [createTarget()] });
            await scheduler.flush(1_000);
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(changed, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [createTarget()] })).toMatchObject({ status: 'enqueued' });
            await scheduler.flush(1_000);
            const write = post.mock.calls.at(-1)?.[1];
            expect(post.mock.calls.at(-1)?.[0]).toContain('/v4/connect/qualified/provider-account-usage');
            if (mode === 'plain') {
                expect(write).toMatchObject({ snapshot: { recoveryCreditDetails: changed.recoveryCreditDetails } });
            } else {
                const sealed = SealedProviderAccountUsageSnapshotV1Schema.parse(QualifiedProviderAccountUsageWriteV4Schema.parse(write).sealedPayload);
                expect(openSealedProviderAccountUsageSnapshot({ material: encryption, sealed })?.recoveryCreditDetails).toEqual(changed.recoveryCreditDetails);
                expect(write).not.toHaveProperty('snapshot');
            }
        } finally {
            scheduler.dispose();
            post.mockRestore();
        }
    });

    it('publishes subscription freshness separately from unchanged quota history material', async () => {
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({ success: true as const, source: { status: 'linked' as const } }));
        const scheduler = createProviderAccountUsagePersistenceScheduler({ currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials), credentials: plainCredentials, writeQualifiedProviderAccountUsage, now: () => 1_500, fingerprintKey: new Uint8Array(32).fill(3), minFreshnessMs: 60_000 });
        const previous = createSnapshot({ subscription: { status: 'subscribed', renewal: 'on', observedAtMs: 900, staleAfterMs: 60_000 } });
        const refreshed = createSnapshot({ subscription: { ...previous.subscription!, observedAtMs: 950 } });
        const targets = [createTarget()];
        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(previous, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets });
            await scheduler.flush(1_000);
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(refreshed, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets })).toMatchObject({ status: 'enqueued' });
            await scheduler.flush(1_000);
            const first = QualifiedProviderAccountUsageWriteV4Schema.parse(writeQualifiedProviderAccountUsage.mock.calls[0]![0].write);
            const latest = writeQualifiedProviderAccountUsage.mock.calls[1]![0].write;
            expect(latest).toMatchObject({ fetchedAt: 1_000, snapshot: { subscription: { observedAtMs: 950 } }, metadata: { materialFingerprint: first.metadata?.materialFingerprint } });
            expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(previous, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets })).toMatchObject({ status: 'already_persisted', reason: 'unchanged_fresh' });
        } finally { scheduler.dispose(); }
    });

    it('writes a caller-proven qualified source and basis through the V4 PAU owner', async () => {
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({
            success: true as const,
            source: { status: 'linked' as const },
        }));
        const snapshot = createSnapshot();
        const target = createTarget();
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials),
            credentials: plainCredentials,
            writeQualifiedProviderAccountUsage,
            now: () => 1_500,
            fingerprintKey: new Uint8Array(32).fill(3),
            minFreshnessMs: 60_000,
        });

        try {
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [target],
            })).resolves.toEqual({
                status: 'enqueued',
                enqueue: 'accepted',
            });
            await scheduler.flush(1_000);
            expect(writeQualifiedProviderAccountUsage).toHaveBeenCalledWith(expect.objectContaining({
                token: 'token',
                write: expect.objectContaining({
                    source: target.source,
                    expectedCredentialRevision: target.expectedCredentialRevision,
                    expectedConfigurationRevision: target.expectedConfigurationRevision,
                    recordId: snapshot.recordId,
                    recordKey: snapshot.recordKey,
                    payloadMode: 'plain_json_v1',
                    snapshot,
                    fetchedAt: snapshot.fetchedAtMs,
                    staleAfterMs: snapshot.staleAfterMs,
                    metadata: {
                        materialFingerprint: expect.any(String),
                    },
                }),
            }));
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [target],
            })).resolves.toEqual({
                status: 'already_persisted',
                reason: 'unchanged_fresh',
            });
        } finally {
            scheduler.dispose();
        }
    });

    it('treats a changed qualified currentness basis as a new durable relation', async () => {
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({
            success: true as const,
            source: { status: 'linked' as const },
        }));
        const snapshot = createSnapshot();
        const first = createTarget();
        const second = createTarget({
            expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRT',
            expectedConfigurationRevision: 'cfg-next',
        });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials),
            credentials: plainCredentials,
            writeQualifiedProviderAccountUsage,
            now: () => 1_500,
            fingerprintKey: new Uint8Array(32).fill(3),
            minFreshnessMs: 60_000,
        });

        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), { targets: [first] });
            await scheduler.flush(1_000);
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [second],
            })).resolves.toEqual({
                status: 'enqueued',
                enqueue: 'accepted',
            });
            await scheduler.flush(1_000);
            expect(writeQualifiedProviderAccountUsage).toHaveBeenCalledTimes(2);
            expect(writeQualifiedProviderAccountUsage).toHaveBeenLastCalledWith(expect.objectContaining({
                token: 'token',
                write: expect.objectContaining({
                    expectedCredentialRevision: second.expectedCredentialRevision,
                    expectedConfigurationRevision: second.expectedConfigurationRevision,
                }),
            }));
        } finally {
            scheduler.dispose();
        }
    });

    it('uses the qualified V4 sealed envelope without a legacy quota shadow write', async () => {
        const machineKey = new Uint8Array(32).fill(5);
        const encryption = {
            type: 'dataKey' as const,
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
            machineKey,
        };
        const credentials = {
            token: 'token',
            encryption,
        } satisfies StoredCredentials;
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({
            success: true as const,
            source: { status: 'linked' as const },
        }));
        const snapshot = createSnapshot({
            subscription: {
                status: 'subscribed', renewal: 'off', observedAtMs: 900,
                staleAfterMs: 60_000, currentPeriodEndAtMs: 1_800_000_000_000,
            },
            recoveryCredits: {
                availableCount: 1,
                credits: [{
                    id: 'credit-1',
                    kind: 'rate_limit_reset',
                    status: 'available',
                }],
            },
        });
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(credentials),
            credentials,
            writeQualifiedProviderAccountUsage,
            randomBytes: (length) => new Uint8Array(length).fill(6),
            now: () => 1_500,
            fingerprintKey: new Uint8Array(32).fill(4),
            minFreshnessMs: 60_000,
        });

        try {
            await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [createTarget({
                    source: {
                        ref: {
                            service: {
                                pluginId: 'happier.agent.codex',
                                localId: 'openai-codex',
                            },
                            accountId: 'work',
                        },
                        bindingKind: 'group_member',
                        groupId: 'team',
                        groupGeneration: 4,
                    },
                })],
            });
            await scheduler.flush(1_000);

            expect(writeQualifiedProviderAccountUsage).toHaveBeenCalledWith(expect.objectContaining({
                token: 'token',
                // Only the custody projection's open material reaches the writer, never the stored public key.
                material: { type: 'dataKey', machineKey: encryption.machineKey },
                write: expect.objectContaining({
                    payloadMode: 'sealed_account_scoped_v1',
                    sealedPayload: {
                        format: 'account_scoped_v1',
                        ciphertext: expect.any(String),
                        subscription: {
                            observedAtMs: 900,
                            ciphertext: expect.any(String),
                        },
                    },
                }),
            }));
            const call = writeQualifiedProviderAccountUsage.mock.calls[0]?.[0];
            const write = call && typeof call === 'object' && 'write' in call
                ? call.write
                : null;
            const sealedPayload = write
                && typeof write === 'object'
                && 'sealedPayload' in write
                && write.sealedPayload
                && typeof write.sealedPayload === 'object'
                && 'ciphertext' in write.sealedPayload
                ? write.sealedPayload
                : null;
            expect(sealedPayload).not.toBeNull();
            if (!sealedPayload || typeof sealedPayload.ciphertext !== 'string') {
                throw new Error('Expected the V4 PAU write to carry sealed ciphertext');
            }
            expect(openProviderAccountUsageSnapshotCiphertext({
                material: encryption,
                ciphertext: sealedPayload.ciphertext,
            })?.value).toMatchObject({
                recoveryCredits: { availableCount: 1 },
            });
            expect(openSealedProviderAccountUsageSnapshot({
                material: encryption,
                sealed: SealedProviderAccountUsageSnapshotV1Schema.parse(sealedPayload),
            })?.subscription).toEqual(snapshot.subscription);
        } finally {
            scheduler.dispose();
        }
    });

    it('does not emit an unqualified provider-account usage record', async () => {
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({
            success: true as const,
        }));
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials),
            credentials: plainCredentials,
            writeQualifiedProviderAccountUsage,
            now: () => 1_500,
            fingerprintKey: new Uint8Array(32).fill(3),
        });

        try {
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(createSnapshot(), { kind: 'acquired', acquiredAtMs: 1_000 }))).resolves.toEqual({
                status: 'not_persisted',
                reason: 'no_current_qualified_source',
            });
            expect(writeQualifiedProviderAccountUsage).not.toHaveBeenCalled();
        } finally {
            scheduler.dispose();
        }
    });

    it('does not let a future-dated observation suppress a later current persistence write', async () => {
        const writeQualifiedProviderAccountUsage = vi.fn<WriteQualifiedProviderAccountUsage>(async () => ({
            success: true as const,
            source: { status: 'linked' as const },
        }));
        const scheduler = createProviderAccountUsagePersistenceScheduler({
            currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(plainCredentials),
            credentials: plainCredentials,
            writeQualifiedProviderAccountUsage,
            now: () => 10_000,
            fingerprintKey: new Uint8Array(32).fill(9),
            minFreshnessMs: 60_000,
        });
        const future = createSnapshot({ fetchedAtMs: 100_000, observedAtMs: 100_000 });
        const current = createSnapshot({ fetchedAtMs: 10_000, observedAtMs: 10_000 });
        try {
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(future, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [createTarget()],
            })).resolves.toEqual({
                status: 'not_persisted',
                reason: 'future_snapshot',
            });
            await expect(scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(current, { kind: 'acquired', acquiredAtMs: 1_000 }), {
                targets: [createTarget()],
            })).resolves.toEqual({
                status: 'enqueued',
                enqueue: 'accepted',
            });
            await scheduler.flush(1_000);
            expect(writeQualifiedProviderAccountUsage).toHaveBeenCalledTimes(1);
            expect(writeQualifiedProviderAccountUsage).toHaveBeenCalledWith(expect.objectContaining({
                write: expect.objectContaining({ fetchedAt: 10_000 }),
            }));
        } finally {
            scheduler.dispose();
        }
    });
});
