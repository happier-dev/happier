import { describe, expect, it, vi } from 'vitest';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { updateContainerAnswer } from '@happier-dev/protocol/updates';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, createAccountEncryptionCurrentnessObservation, projectAccountEncryptionIdentity } from './accountEncryptionCurrentnessObservation';

const plain = { mode: 'plain', version: 1, settingsVersion: 1, updatedAt: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null } satisfies AccountEncryptionCurrentnessResponse;
const encrypted = { ...plain, mode: 'e2ee', version: 2, updatedAt: 2,
    contentKeyFingerprint: 'content-key' } satisfies AccountEncryptionCurrentnessResponse;
const update = (fact: unknown, id = 'account') => ({ id: 'update', seq: 2, createdAt: 2,
    body: { t: 'update-account', id, encryptionCurrentness: fact } });
const unavailable = () => new Error('currentness unavailable');

describe('portable Account encryption observation', () => {
    it('uses the existing HTTP reader when demand precedes any socket snapshot', async () => {
        const readFresh = vi.fn(async () => ({ ...plain, laterHomeField: true }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
            accountE2eeCustody: () => 'absent', readFresh, unavailable });
        let reading: ReturnType<typeof observation.readWitness> | undefined;
        try {
            observation.connected({ refresh: false });
            reading = observation.readWitness();
            await expect(reading).resolves.toEqual(plain);
            expect(readFresh).toHaveBeenCalledTimes(1);
        } finally { observation.dispose(); await reading?.catch(() => {}); }
    });
    it('settles a demanded read when its socket disconnects', async () => {
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
            accountE2eeCustody: () => 'absent', readFresh: async () => plain, unavailable });
        observation.connected({ refresh: false });
        const waiting = observation.readWitness();
        observation.disconnected();
        await expect(waiting).rejects.toThrow('currentness unavailable');
        observation.dispose();
    });
    it('borrows the subscribed handshake witness without HTTP, then consumes a real mode change', async () => {
        const readFresh = vi.fn(async () => plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            observation.update(update({ ...plain, laterHomeField: true }));
            const first = observation.readWitness();
            expect(await first).toEqual(plain);
            expect(readFresh).toHaveBeenCalledTimes(0);
            observation.update(update(encrypted));
            expect((await observation.read()).mode).toBe('e2ee');
            expect(readFresh).toHaveBeenCalledTimes(0);
        } finally { observation.dispose(); }
    });

    it('advances the held Settings version from authenticated Settings updates', async () => {
        const fresh = Promise.withResolvers<AccountEncryptionCurrentnessResponse>();
        const readFresh = vi.fn(() => fresh.promise);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
            accountE2eeCustody: () => 'absent', readFresh, unavailable });
        const settingsUpdate = (id: string, version: number) => ({ id: 'settings-update', seq: version, createdAt: version,
            body: { t: 'update-account', id, settingsV2: { version, content: { t: 'plain', v: {} } } } });
        try {
            observation.connected({ refresh: false });
            const reading = observation.readWitness();
            await Promise.resolve();
            observation.update(settingsUpdate('account', 3));
            fresh.resolve(plain);
            expect(await reading).toEqual({ ...plain, settingsVersion: 3 });
            observation.update(settingsUpdate('other-account', 9));
            observation.update({ id: 'settings-hint', seq: 4, createdAt: 4,
                body: { t: 'account-settings-changed', settingsVersion: 4 } });
            observation.update(settingsUpdate('account', 2));
            expect(await observation.readWitness()).toEqual({ ...plain, settingsVersion: 4 });
            expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(plain));
            expect(readFresh).toHaveBeenCalledTimes(1);
        } finally { observation.dispose(); }
    });

    it('applies a scoped Settings push when the baseline omits the Settings version', async () => {
        const { settingsVersion: _settingsVersion, ...baseline } = plain;
        const readFresh = vi.fn(async () => baseline);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
            accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            expect(await observation.readWitness()).toEqual(baseline);
            observation.update({ id: 'settings-hint', seq: 2, createdAt: 2,
                body: { t: 'account-settings-changed', settingsVersion: 2 } });
            expect(await observation.readWitness()).toEqual({ ...baseline, settingsVersion: 2 });
            expect(readFresh).toHaveBeenCalledTimes(1);
        } finally { observation.dispose(); }
    });

    it('sends a host the held fact, its replacement and synchronous retirement without a second HTTP read', async () => {
        const readFresh = vi.fn(async () => plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        const delivered: Array<AccountEncryptionCurrentnessResponse | null> = [];
        const release = observation.subscribeWitness(witness => { delivered.push(witness); });
        try {
            observation.connected({ refresh: false });
            await observation.readWitness();
            observation.update(update({ ...plain }));
            observation.update(update(encrypted, 'other-account'));
            observation.update(update(encrypted));
            observation.disconnected();
            expect(delivered).toEqual([null, plain, encrypted, null]);
            expect(readFresh).toHaveBeenCalledTimes(1);
        } finally { release(); observation.dispose(); }
    });

    it('retires the pre-switch write policy on existing Account push', async () => {
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
            accountE2eeCustody: () => 'active', readFresh: async () => encrypted, unavailable });
        try {
            observation.connected({ refresh: false });
            const olderHome = await observation.read();
            observation.update(update({ ...encrypted, accountScopedWriteV2At: null }));
            expect(observation.isCurrent(olderHome)).toBe(false);
            const previous = await observation.read();
            expect(previous.accountScopedWriteV2At).toBeNull();
            const current = { ...encrypted, version: 3, accountScopedWriteV2At: 5 };
            observation.update(update(current));
            expect(observation.isCurrent(previous)).toBe(false);
            expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(current));
        } finally { observation.dispose(); }
    });

    it('shares one fresh admission witness with retained identity readers', async () => {
        let settingsVersion = 1;
        const readFresh = vi.fn(async () => ({ ...plain, settingsVersion }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            for (let admissions = 1; admissions <= 3; admissions++) {
                settingsVersion = admissions;
                expect((await observation.readWitness(undefined, { refresh: true })).settingsVersion).toBe(admissions);
                for (let read = 0; read < 5; read++) expect((await observation.read()).mode).toBe('plain');
                expect(readFresh).toHaveBeenCalledTimes(admissions);
            }
        } finally { observation.dispose(); }
    });

    it('reads one fresh witness for each concurrent admission while identity borrowers stay retained', async () => {
        let admissions = 0;
        const readFresh = vi.fn(async () => ({ ...plain, settingsVersion: ++admissions }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            const witnesses = await Promise.all(Array.from({ length: 3 }, () => observation.readWitness(undefined, { refresh: true })));
            expect(witnesses.map(witness => witness.settingsVersion)).toEqual([1, 2, 3]);
            expect(readFresh).toHaveBeenCalledTimes(witnesses.length);
            await Promise.all(Array.from({ length: 5 }, () => observation.read()));
            expect(readFresh).toHaveBeenCalledTimes(witnesses.length);
        } finally { observation.dispose(); }
    });

    it('shares in-flight admission reads with overlapping identity borrowers without coalescing admissions', async () => {
        const replies: Array<() => void> = [];
        let admissions = 0;
        const readFresh = vi.fn(() => {
            const witness = { ...plain, settingsVersion: ++admissions };
            return new Promise<typeof witness>(resolve => { replies.push(() => resolve(witness)); });
        });
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        observation.connected({ refresh: false });
        const witnesses = Promise.allSettled(Array.from({ length: 3 }, () => observation.readWitness(undefined, { refresh: true })));
        const identities = Promise.allSettled(Array.from({ length: 5 }, () => observation.read()));
        try {
            expect(readFresh).toHaveBeenCalledTimes(3);
            for (const reply of replies) reply();
            expect((await witnesses).map(result => result.status === 'fulfilled' ? result.value.settingsVersion : 'refused')).toEqual([1, 2, 3]);
            expect((await identities).every(result => result.status === 'fulfilled' && result.value.mode === 'plain')).toBe(true);
            expect(readFresh).toHaveBeenCalledTimes(3);
        } finally { observation.dispose(); await witnesses; await identities; }
    });

    it('admits with a fresh read when the first pushed fact replaces the read an admission waits on', async () => {
        const replies: Array<(fact: AccountEncryptionCurrentnessResponse) => void> = [];
        const readFresh = vi.fn((signal: AbortSignal) => new Promise<AccountEncryptionCurrentnessResponse>((resolve, reject) => {
            replies.push(resolve);
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'active', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            const admission = observation.readWitness(undefined, { refresh: true });
            const outcome = admission.then(witness => ({ witness }), (error: unknown) => ({ error }));
            // A new Account socket delivers its first fact while the admission's own HTTP read is on its way.
            observation.update(update(encrypted));
            await vi.waitFor(() => expect(readFresh).toHaveBeenCalledTimes(2));
            // The pushed fact alone never admits: its own full, fresh response does.
            const current = { ...encrypted, version: 3, settingsVersion: 7 };
            replies[1]!(current);
            await expect(outcome).resolves.toEqual({ witness: current });

            const refused = observation.readWitness(undefined, { refresh: true });
            const refusal = expect(refused).rejects.toMatchObject({ code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED });
            observation.update(update({ ...plain, version: 4 }));
            await refusal;
            expect(readFresh, 'a refused fact is followed by one fresh read').toHaveBeenCalledTimes(4);
        } finally { observation.dispose(); }
    });

    it('refuses a failed admission witness instead of reusing an older Settings floor', async () => {
        const failure = Object.assign(new Error('Home unavailable for admission'), { canTryAgain: true });
        const readFresh = vi.fn().mockResolvedValueOnce(plain).mockRejectedValueOnce(failure);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected({ refresh: false });
            const first = await observation.readWitness(undefined, { refresh: true });
            await expect(observation.readWitness(undefined, { refresh: true })).rejects.toBe(failure);
            expect(observation.isCurrent(first)).toBe(true);
            expect((await observation.read()).mode).toBe('plain');
            expect(readFresh).toHaveBeenCalledTimes(2);
        } finally { observation.dispose(); }
    });

    it('settles a non-retryable initialization failure across repeated borrowers until real invalidation', async () => {
        const failure = Object.assign(new Error('currentness response unavailable'), { canTryAgain: false });
        let available = false;
        const readFresh = vi.fn(async () => {
            if (!available) throw failure;
            return plain;
        });
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected();
            for (let index = 0; index < 171; index++) await expect(observation.read()).rejects.toBe(failure);
            expect(observation.peek()).toBeNull();
            expect(readFresh).toHaveBeenCalledTimes(1);
            available = true;
            await expect(observation.read()).rejects.toBe(failure);
            expect(readFresh).toHaveBeenCalledTimes(1);
            observation.invalidate();
            await expect(observation.read()).resolves.toEqual(projectAccountEncryptionIdentity(plain));
            expect(readFresh).toHaveBeenCalledTimes(2);
        } finally { observation.dispose(); }
    });

    it('recovers a transient initialization failure on the next demand without an invalidation', async () => {
        const failure = Object.assign(new Error('temporary currentness failure'), { canTryAgain: true });
        const readFresh = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected();
            await expect(observation.read()).rejects.toBe(failure);
            await expect(observation.read()).resolves.toEqual(projectAccountEncryptionIdentity(plain));
            expect(readFresh).toHaveBeenCalledTimes(2);
        } finally { observation.dispose(); }
    });

    it('keeps equal Account identity publications settled while advancing the stale-push witness', async () => {
        const readFresh = vi.fn(async () => plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        try {
            observation.connected();
            const identity = await observation.read();
            let invalidations = 0;
            for (let version = 2; version <= 61; version++) {
                if (observation.update(update({ ...plain, version, settingsVersion: version }))) invalidations++;
            }
            expect(invalidations).toBe(0);
            expect(observation.peek()).toBe(identity);
            expect(readFresh).toHaveBeenCalledOnce();
            // Equal identity does not discard the newer ordering witness.
            expect(observation.update(update(encrypted))).toBe(false);
            expect(observation.peek()).toBe(identity);
            expect(observation.update(update({ ...encrypted, version: 62 }))).toBe(true);
            expect(observation.peek()).toEqual(projectAccountEncryptionIdentity(encrypted));
        } finally { observation.dispose(); }
    });

    it('does no whole-update validation for unrelated feed traffic while strictly checking matching facts', async () => {
        // Pass-through performance instrumentation: the real answer reader runs
        // unchanged; its invocation count is the multiplied feed cost under test.
        const validation = vi.spyOn(updateContainerAnswer, 'safeParse');
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh: async () => plain, unavailable });
        try {
            observation.connected();
            await observation.read();
            for (let index = 0; index < 100; index++) {
                observation.update(update(encrypted, 'other-account'));
                observation.update({ id: 'profile', seq: index, createdAt: 2, body: { t: 'update-account', id: 'account', name: 'Account' } });
                observation.update({ id: 'session', seq: index, createdAt: 2, body: { t: 'update-session', id: 'session' } });
            }
            expect(observation.peek()?.mode).toBe('plain');
            expect(validation).toHaveBeenCalledTimes(0);
            observation.update(update(encrypted));
            expect(validation).toHaveBeenCalledTimes(1);
            expect(observation.peek()?.mode).toBe('e2ee');
            observation.update({ ...update(encrypted), seq: 'malformed' });
            expect(validation).toHaveBeenCalledTimes(2);
            expect(observation.peek()).toBeNull();
        } finally {
            observation.dispose();
            validation.mockRestore();
        }
    });

    it('uses one initialization then synchronous pushes, not per-operation identity reads or cursor witnesses', async () => {
        const readFresh = vi.fn(async () => plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        observation.connected();
        await observation.read();
        expect(await Promise.all(Array.from({ length: 20 }, () => observation.read()))).toEqual(Array(20).fill(projectAccountEncryptionIdentity(plain)));
        expect(await observation.read()).toBe(observation.peek());
        expect(readFresh).toHaveBeenCalledTimes(1);
        observation.update(update(encrypted));
        expect(observation.peek()).toEqual(projectAccountEncryptionIdentity(encrypted));
        expect(observation.peek()).not.toHaveProperty('version');
        expect(observation.peek()).not.toHaveProperty('settingsVersion');
        expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(encrypted));
        observation.update(update(plain));
        expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(encrypted));
        expect(readFresh).toHaveBeenCalledTimes(1);
        observation.dispose();
    });

    it('does not resurrect a delayed HTTP fact after push or disconnect and refreshes a reconnect once', async () => {
        let finish!: (fact: AccountEncryptionCurrentnessResponse) => void;
        const readFresh = vi.fn(() => new Promise<AccountEncryptionCurrentnessResponse>(resolve => { finish = resolve; }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        observation.connected();
        expect(observation.getDiagnosticState()).toEqual({ connected: true, factPresent: false, pending: true, disposed: false });
        const initial = observation.read();
        const late = finish;
        observation.update(update(encrypted));
        await expect(initial).resolves.toEqual(projectAccountEncryptionIdentity(encrypted));
        late(plain);
        expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(encrypted));
        observation.disconnected();
        expect(observation.getDiagnosticState()).toEqual({ connected: false, factPresent: false, pending: false, disposed: false });
        expect(observation.peek()).toBeNull();
        await expect(observation.read()).rejects.toThrow('currentness unavailable');
        observation.connected();
        const peers = Promise.all([observation.read(), observation.read()]);
        finish(encrypted);
        await expect(peers).resolves.toEqual([projectAccountEncryptionIdentity(encrypted), projectAccountEncryptionIdentity(encrypted)]);
        expect(readFresh).toHaveBeenCalledTimes(2);
        observation.dispose();
    });

    it('keeps waiting for the current observation when a reconnect replaces its in-flight initialization', async () => {
        const replies: Array<(fact: AccountEncryptionCurrentnessResponse) => void> = [];
        const readFresh = vi.fn(() => new Promise<AccountEncryptionCurrentnessResponse>(resolve => { replies.push(resolve); }));
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh, unavailable });
        observation.connected();
        let settled = false;
        const result = Promise.all([observation.read(), observation.readWitness()])
            .then(values => ({ values }), error => ({ error }))
            .finally(() => { settled = true; });
        try {
            observation.disconnected();
            observation.connected();
            // Let the retired HTTP read settle while its replacement is still pending.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(false);
            expect(readFresh).toHaveBeenCalledTimes(2);
            replies[1]!(encrypted);
            await expect(result).resolves.toEqual({ values: [projectAccountEncryptionIdentity(encrypted), encrypted] });
            replies[0]!(plain);
            expect(await observation.read()).toEqual(projectAccountEncryptionIdentity(encrypted));
            expect(readFresh).toHaveBeenCalledTimes(2);
        } finally { observation.dispose(); await result; }
    });

    it('ignores foreign updates and withdraws malformed matching facts before any later read', async () => {
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent', readFresh: async () => plain, unavailable });
        observation.connected();
        await observation.read();
        observation.update(update(encrypted, 'other-account'));
        expect(observation.peek()?.mode).toBe('plain');
        observation.update(update({ mode: 'unknown' }));
        expect(observation.peek()).toBeNull();
        expect(observation.isCurrent(plain)).toBe(false);
        observation.update(update(null));
        expect(observation.peek()).toBeNull();
        observation.dispose();
    });

    it('supports legacy AbortSignal readers and cancels one reader without retiring its peer', async () => {
        let finish!: (fact: AccountEncryptionCurrentnessResponse) => void;
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'absent',
            readFresh: () => new Promise(resolve => { finish = resolve; }), unavailable });
        observation.connected();
        const controller = new AbortController();
        // The platform boundary need only implement the original event API.
        const signal = Object.create(controller.signal) as AbortSignal;
        Object.defineProperties(signal, {
            any: { value: undefined }, throwIfAborted: { value: undefined },
            aborted: { get: () => controller.signal.aborted },
            reason: { get: () => controller.signal.reason },
            addEventListener: { value: controller.signal.addEventListener.bind(controller.signal) },
            removeEventListener: { value: controller.signal.removeEventListener.bind(controller.signal) },
        });
        const abandoned = observation.read(signal);
        const peer = observation.read();
        controller.abort(new Error('reader left'));
        await expect(abandoned).rejects.toThrow('reader left');
        finish(plain);
        await expect(peer).resolves.toEqual(projectAccountEncryptionIdentity(plain));
        observation.dispose();
        expect(observation.peek()).toBeNull();
        await expect(observation.read()).rejects.toThrow('currentness unavailable');
    });
});

describe('Account mode downgrade pin', () => {
    const downgrade = { code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, canTryAgain: false };

    it('refuses a pushed plain fact while this device holds active Account E2EE material', async () => {
        const pushed = { ...plain, version: 3, updatedAt: 3 };
        const readFresh = vi.fn(async () => pushed).mockResolvedValueOnce(encrypted);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'active', readFresh, unavailable });
        try {
            observation.connected();
            await observation.read();
            expect(observation.update(update(pushed))).toBe(true);
            expect(observation.peek()).toBeNull();
            await expect(observation.read()).rejects.toMatchObject(downgrade);
            // One fresh read, because only that answer carries the person's own statement. Then locked, not retried.
            await expect(observation.read()).rejects.toMatchObject(downgrade);
            expect(readFresh).toHaveBeenCalledTimes(2);
        } finally { observation.dispose(); }
    });

    it('goes on after a pushed plain fact when its fresh read followed the person\'s statement', async () => {
        const pushed = { ...plain, version: 3, updatedAt: 3 };
        let custody: 'active' | 'historical' = 'active';
        const readFresh = vi.fn(async () => { custody = 'historical'; return pushed; }).mockResolvedValueOnce(encrypted);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => custody, readFresh, unavailable });
        try {
            observation.connected();
            await observation.read();
            observation.update(update(pushed));
            await expect(observation.read()).resolves.toMatchObject({ mode: 'plain' });
        } finally { observation.dispose(); }
    });

    it('confirms again on the next demand when the fresh read after a pushed plain fact fails for a moment', async () => {
        const failure = Object.assign(new Error('temporary currentness failure'), { canTryAgain: true });
        const readFresh = vi.fn().mockResolvedValueOnce(encrypted).mockRejectedValueOnce(failure).mockResolvedValue(encrypted);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'active', readFresh, unavailable });
        try {
            observation.connected();
            await observation.read();
            observation.update(update({ ...plain, version: 3, updatedAt: 3 }));
            await expect(observation.read()).rejects.toBe(failure);
            await expect(observation.read()).resolves.toMatchObject({ mode: 'e2ee' });
            expect(readFresh).toHaveBeenCalledTimes(3);
        } finally { observation.dispose(); }
    });

    it('refuses a refreshed plain fact while this device holds active Account E2EE material', async () => {
        const readFresh = vi.fn(async () => plain);
        const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => 'active', readFresh, unavailable });
        try {
            observation.connected();
            await expect(observation.read()).rejects.toMatchObject(downgrade);
            await expect(observation.read()).rejects.toMatchObject(downgrade);
            expect(readFresh).toHaveBeenCalledTimes(1);
        } finally { observation.dispose(); }
    });

    it('admits plain for historical custody and for a keyless device', async () => {
        for (const accountE2eeCustody of ['historical', 'absent'] as const) {
            const observation = createAccountEncryptionCurrentnessObservation({ accountId: 'account', accountE2eeCustody: () => accountE2eeCustody,
                readFresh: async () => encrypted, unavailable });
            try {
                observation.connected();
                await observation.read();
                observation.update(update({ ...plain, version: 3, updatedAt: 3 }));
                await expect(observation.read()).resolves.toMatchObject({ mode: 'plain' });
            } finally { observation.dispose(); }
        }
    });
});
