import {
    buildProviderAccountUsageRecordId,
    type ProviderAccountUsageRecordKeyV1,
    type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';
import type { StoredCredentials } from '@/persistence';

type FingerprintModule = Readonly<{
    deriveProviderAccountUsageFingerprintKey(input: Readonly<{
        credentials: StoredCredentials;
        serverScope: string;
        accountScope: string;
    }>): Uint8Array;
    computeProviderAccountUsageSnapshotFingerprint(
        snapshot: ProviderAccountUsageSnapshotV1,
        key: Uint8Array,
    ): string;
}>;

async function loadFingerprintModule(): Promise<FingerprintModule | null> {
    return await import('./fingerprint').catch(() => null) as FingerprintModule | null;
}

const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'codex',
    accountSubjectId: 'acct_123',
    subjectKind: 'account',
    quotaScope: 'account',
};

function createSnapshot(overrides: Partial<ProviderAccountUsageSnapshotV1> = {}): ProviderAccountUsageSnapshotV1 {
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
        planLabel: 'Pro',
        accountLabel: 'acct label',
        meters: [{
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            remainingPct: 42,
            unit: 'requests',
            utilizationPct: null,
            resetsAt: 9_000,
            status: 'ok',
            resetAtMs: 9_000,
            details: {},
        }],
        diagnostics: [{ kind: 'runtime_signal', code: 'loaded', message: 'Loaded at runtime' }],
        ...overrides,
    };
}

describe('provider account usage material fingerprint', () => {
    it('ignores per-request HTTP clocks and headers without hiding refresh failures', async () => {
        const module = await loadFingerprintModule();
        const key = new Uint8Array(32).fill(7);
        const reading = (at: number) => createSnapshot({ observedAtMs: at, fetchedAtMs: at,
            diagnostics: [{ kind: 'provider_http', status: 200, observedAtMs: at,
                headers: { 'x-request-id': `request-${at}`, date: String(at) } }] });
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(reading(2000), key))
            .toBe(module!.computeProviderAccountUsageSnapshotFingerprint(reading(3000), key));
    });
    it('keeps timestamp-only reset phases while coalescing observations within a phase', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const key = new Uint8Array(32).fill(7);
        const at = (observedAtMs: number) => createSnapshot({ observedAtMs, fetchedAtMs: observedAtMs,
            meters: createSnapshot().meters.map(meter => ({ ...meter, windowDurationMs: 8000 })) });
        const fingerprint = (observedAtMs: number) => module!.computeProviderAccountUsageSnapshotFingerprint(at(observedAtMs), key);
        expect(fingerprint(2000)).toBe(fingerprint(8000));
        expect(fingerprint(1000)).not.toBe(fingerprint(2000));
        expect(fingerprint(8000)).not.toBe(fingerprint(9000));
        expect(fingerprint(9000)).not.toBe(fingerprint(10000));
    });
    it('detects recovery-credit count and reason changes independently of action state', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const key = new Uint8Array(32).fill(7);
        const first = createSnapshot({ recoveryCreditDetails: { grant: { remainingCount: 2, appliesToProviderLimitIds: ['weekly'] } } });
        for (const grant of [
            { remainingCount: 1, appliesToProviderLimitIds: ['weekly'] },
            { remainingCount: 2, appliesToProviderLimitIds: ['weekly'], unavailableReason: 'cooldown' as const },
        ]) {
            expect(module!.computeProviderAccountUsageSnapshotFingerprint({ ...first, recoveryCreditDetails: { grant } }, key)).not.toBe(
                module!.computeProviderAccountUsageSnapshotFingerprint(first, key),
            );
        }
    });

    it('coalesces subscription observation-only refreshes but retains paid/list fact changes', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const key = new Uint8Array(32).fill(7);
        const first = createSnapshot({ subscription: { status: 'subscribed', renewal: 'on', observedAtMs: 1000, staleAfterMs: 5000 } });
        const refreshed = createSnapshot({ subscription: { ...first.subscription!, observedAtMs: 2000 } });
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).toBe(module!.computeProviderAccountUsageSnapshotFingerprint(refreshed, key));
        refreshed.subscription!.monetaryFacts = [{ kind: 'paid', amount: 16, currency: 'USD', period: { startAtMs: 0, endAtMs: 3000 }, source: { kind: 'provider', id: 'receipt', version: '1' }, effectiveAtMs: 0, asOfMs: 2000 }];
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).not.toBe(module!.computeProviderAccountUsageSnapshotFingerprint(refreshed, key));
    });
    it('detects changes to a published quota refresh failure while keeping last-known meters', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const key = new Uint8Array(32).fill(7);
        const first = createSnapshot({ state: 'error_last_known_good',
            diagnostics: [{ kind: 'provider_http', code: 'provider_backoff', status: 429 }] });
        const changed = createSnapshot({ state: 'error_last_known_good',
            diagnostics: [{ kind: 'provider_http', code: 'auth_failure', status: 401 }] });
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).not.toBe(
            module!.computeProviderAccountUsageSnapshotFingerprint(changed, key),
        );
    });
    it('ignores refresh timestamps and diagnostics while detecting material meter changes', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const key = new Uint8Array(32).fill(7);
        const first = createSnapshot();
        const sameMaterial = createSnapshot({
            observedAtMs: 2_000,
            fetchedAtMs: 2_000,
            diagnostics: [{ kind: 'runtime_signal', code: 'refreshed', message: 'Refreshed later' }],
        });
        const changedMeter = createSnapshot({
            meters: [{
                meterId: 'weekly',
                label: 'Weekly',
                used: null,
                limit: null,
                remainingPct: 7,
                unit: 'requests',
                utilizationPct: null,
                resetsAt: 9_000,
                status: 'ok',
                resetAtMs: 9_000,
                details: {},
            }],
        });
        const refreshedSubscription = createSnapshot({
            subscription: {
                status: 'subscribed', renewal: 'off', observedAtMs: 2_000,
                staleAfterMs: 60_000, currentPeriodEndAtMs: 1_800_000_000_000,
            },
        });

        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).toBe(
            module!.computeProviderAccountUsageSnapshotFingerprint(sameMaterial, key),
        );
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).not.toBe(
            module!.computeProviderAccountUsageSnapshotFingerprint(changedMeter, key),
        );
        expect(module!.computeProviderAccountUsageSnapshotFingerprint(first, key)).not.toBe(
            module!.computeProviderAccountUsageSnapshotFingerprint(refreshedSubscription, key),
        );
    });

    it('derives stable plaintext dedupe fingerprints without using the bearer token', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const firstKey = module!.deriveProviderAccountUsageFingerprintKey({
            credentials: { token: 'first-token', encryption: null },
            serverScope: 'server-a',
            accountScope: 'account-a',
        });
        const rotatedKey = module!.deriveProviderAccountUsageFingerprintKey({
            credentials: { token: 'rotated-token', encryption: null },
            serverScope: 'server-a',
            accountScope: 'account-a',
        });

        expect(
            module!.computeProviderAccountUsageSnapshotFingerprint(
                createSnapshot(),
                rotatedKey,
            ),
        ).toBe(
            module!.computeProviderAccountUsageSnapshotFingerprint(
                createSnapshot(),
                firstKey,
            ),
        );
    });

    it('keys rotated content custody by its current content root', async () => {
        const module = await loadFingerprintModule();
        expect(module).not.toBeNull();
        const fingerprintFor = (root: number) => module!.computeProviderAccountUsageSnapshotFingerprint(createSnapshot(),
            module!.deriveProviderAccountUsageFingerprintKey({
                credentials: { token: 'token', encryption: { type: 'rotatedContent',
                    contentRoot: new Uint8Array(32).fill(root), recoveryLocator: new Uint8Array(32).fill(9) } },
                serverScope: 'server-a', accountScope: 'account-a',
            }));

        expect(fingerprintFor(1)).toBe(fingerprintFor(1));
        expect(fingerprintFor(1)).not.toBe(fingerprintFor(2));
    });
});
