import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { listHomeComputeMachines } from '@/app/sandboxes/homeComputeAdministration';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { readSandboxWalletInTx } from '@/app/sandboxes/sandboxLedger';
import { startHostedPresetWorker } from './hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const homeId = `srv_${'h'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
let worker: ReturnType<typeof startHostedPresetWorker>;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'home-compute-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => { try { await worker.stop(); await harness?.close(); } finally { restoreEnv(initialEnv); } });

const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
const entry = (id: string, more: Partial<HomeComputeProviderV1> = {}): HomeComputeProviderV1 => ({ id, provider, state: 'active', ...more });

/** What the operator set, and a person with no provider account who presses for a computer. Only the provider's web address is a stand-in. */
async function openHome(entries: readonly HomeComputeProviderV1[], access?: object) {
    return await openHomeWith(entries, () => createE2bWeb(homeId), access);
}
async function openHomeWith<Web extends Readonly<{ request: typeof fetch }>>(entries: readonly HomeComputeProviderV1[],
    openWeb: (now: () => number) => Web, access?: object,
    /** 'all' also looks by itself, as a Home does. */ serverRole?: 'all', withPresetRetention = true) {
    const configure = (next: readonly HomeComputeProviderV1[]) => { process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify(next); };
    configure(entries);
    process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify(Object.fromEntries(entries.map(({ id }) => [id, `key-of-${id}`])));
    if (access) process.env.HAPPIER_COMPUTE_ACCESS = JSON.stringify(access);
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const post = async (url: string, payload: object) => {
        let answer: { status: number; body: any } | undefined;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
            answer = { status: response.statusCode, body: response.json() };
        }, { authentication: 'real' });
        return answer!;
    };
    const presetId = randomUUID();
    const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
        contentEncryptionMode: 'plain', wakeOnAcceptedMessage: true,
        ...(withPresetRetention ? { retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' } } : {}),
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small' } } }, recipients: [] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const onError = vi.fn();
    const clock = { ahead: 0 };
    /** The way to the provider: `before` holds a request back, `answer` replaces what comes back. */
    const net: { before?: (path: string, init?: RequestInit) => Promise<void> | void; answer?: (path: string, init?: RequestInit) => Response | undefined } = {};
    const web = openWeb(() => Date.now() + clock.ahead);
    worker = startHostedPresetWorker({ redisEnabled: false, serverRole, fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        await net.before?.(path, init);
        const answer = await web.request(url, init);
        return net.answer?.(path, init) ?? answer;
    }, onError, now: () => new Date(Date.now() + clock.ahead) });
    const press = async (retention?: { kind: 'deadline'; at: number; effect: 'delete' }) => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision }, ...(retention ? { retention } : {}) };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return await post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope });
    };
    const lease = (managedMachineId: string) => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId } });
    const row = (id: string) => db.managedMachine.findUniqueOrThrow({ where: { id } });
    const signedIn = async (id: string) => { await vi.waitFor(async () => {
        expect((await row(id)).enrolledMachineId, onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n')).toBeTruthy();
        expect((await lease(id)).status).toBe('running');
    }, { timeout: 20_000 }); };
    const control = async (managedId: string, action: 'power.set' | 'delete', input: object) => await post('/v1/machines/managed/controller/admit-control',
        { action: `machines.managed.${action}`, requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await row(managedId)).intentRevision, ...input } });
    const power = async (managedId: string, intent: 'stop' | 'start') => await control(managedId, 'power.set', { intent });
    const look = async (managedId: string) => {
        emitHostedPresetWake({ kind: 'machine', machineId: (await row(managedId)).enrolledMachineId! });
        await worker.settled();
    };
    return { account, configure, web, net, clock, press, post, row, lease, signedIn, power, control, look, onError };
}

const day = 24 * 60 * 60_000;

it('can Keep a Home-provided computer made with a personal delete deadline', async () => {
    const { net, press, post, row, signedIn } = await openHomeWith([entry('first')], () => createE2bWeb(homeId),
        undefined, undefined, false);
    let createBody: unknown;
    net.before = async (path, init) => {
        if (path === '/v2/sandboxes' && init?.method === 'POST') createBody = await new Response(init.body).json();
    };
    const deadline = { kind: 'deadline', at: Date.now() + day, effect: 'delete' } as const;
    const created = await press(deadline);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const id = created.body.machine.id;
    await signedIn(id);
    await worker.settled();
    expect(await row(id)).toMatchObject({ retention: deadline });
    expect(createBody).toMatchObject({ autoPause: true, timeout: 3600 });

    const keep = { kind: 'until-delete' } as const;
    const updated = await post('/v1/machines/managed/controller/admit-control', {
        action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: id,
            expectedIntentRevision: (await row(id)).intentRevision, retention: keep, wakeOnAcceptedMessage: false },
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(await row(id)).toMatchObject({ retention: keep });
}, 60_000);

it.each(['before', 'after'] as const)('starts a Home-provided computer %s its fixed suspend time', async when => {
    const { web, press, lease, signedIn, look, power, post, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    await worker.settled();
    const deadline = { kind: 'deadline', at: Date.now() + 60_000, effect: 'stop' } as const;
    const retention = await post('/v1/machines/managed/controller/admit-control', {
        action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: id,
            expectedIntentRevision: (await row(id)).intentRevision, retention: deadline, wakeOnAcceptedMessage: true },
    });
    expect(retention.status, JSON.stringify(retention.body)).toBe(200);
    expect(await power(id, 'stop')).toMatchObject({ status: 200 });
    await worker.settled();
    expect(await lease(id)).toMatchObject({ status: 'hibernated' });
    expect(await row(id)).toMatchObject({ retention: deadline });

    const passDeadline = () => vi.useFakeTimers({ toFake: ['Date'], now: deadline.at + 1 });
    try {
        if (when === 'after') passDeadline();
        expect(await power(id, 'start')).toMatchObject({ status: 200 });
        await worker.settled();
        await look(id);
        expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
        expect(await lease(id)).toMatchObject({ status: 'running' });
        if (when === 'before') {
            expect(await row(id)).toMatchObject({ retention: deadline });
            passDeadline();
            await look(id);
            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
        }
        expect(await row(id)).toMatchObject({ retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' } });
    } finally { vi.useRealTimers(); }
}, 60_000);

it('keeps the files of a stopped computer for 30 days, says so from the start, and then deletes it', async () => {
    const { web, press, lease, signedIn, clock, look, power, post, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const shown = async () => (await post(managedMachineActionEndpointPathV1('machines.managed.get'), { homeId, managedId: id })).body.machine;
    expect(await power(id, 'stop')).toMatchObject({ status: 200 });
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    // The App reminds the person of this day.
    const { stoppedAt, deleteAt } = (await shown()).hostedLifecycle;
    expect(Math.round((deleteAt - stoppedAt) / day)).toBe(30);

    clock.ahead = 29 * day;
    await look(id);
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
    expect((await shown()).hostedLifecycle).toMatchObject({ state: 'stopped', deleteAt });

    clock.ahead = 30 * day + 60_000;
    await look(id);
    await vi.waitFor(async () => { expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' }); }, { timeout: 20_000 });
    expect(web.sandboxes.size).toBe(0);
    expect(await shown()).toMatchObject({ allocation: 'confirmed-absent' });
}, 60_000);

it.each(['took the provider away', 'has a key there that is refused'] as const)('never tells the person to look after an account when the operator %s', async why => {
    const { configure, web, press, signedIn, control, look, row, onError } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    // Enrollment is visible before the worker finishes the original Start.
    await worker.settled();
    if (why === 'took the provider away') {
        configure([]);
        process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = '{}';
    } else web.state.failure = 401;
    onError.mockClear();
    expect(await control(id, 'delete', { intent: 'delete', reviewedDependencies: true })).toMatchObject({ status: 200 });
    await look(id);
    expect(onError.mock.calls.map(([error]) => error?.code)).toContain('credential_unavailable');
    expect(await row(id)).toMatchObject({ desired: 'delete', allocation: 'bound', cleanup: { disposition: 'pending' } });
    expect(web.sandboxes.size).toBe(1);
}, 60_000);

it('ends the hold on credits once when Delete was pressed twice while the provider was down', async () => {
    const { web, press, lease, signedIn, control, clock, look, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    web.state.failure = 500;
    for (let time = 0; time < 2; time++) {
        expect(await control(id, 'delete', { intent: 'delete', reviewedDependencies: true })).toMatchObject({ status: 200 });
        await look(id);
    }
    expect(await lease(id)).toMatchObject({ status: 'running' });
    web.state.failure = undefined;
    clock.ahead = 60 * 60_000;
    await look(id);
    expect(web.sandboxes.size).toBe(0);
    expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
    const ended = await lease(id);
    expect(ended).toMatchObject({ status: 'settled' });
    const booked = await db.sandboxCreditEntry.count();
    clock.ahead += 60 * 60_000;
    await look(id);
    expect(await lease(id)).toEqual(ended);
    expect(await db.sandboxCreditEntry.count()).toBe(booked);
}, 60_000);

it('retries a failed Boat renewal Stop without replacing the hold or deletion day', async () => {
    const boat = { pluginId: 'happier.machine.boat', localId: 'boat' };
    const { web, net, press, lease, signedIn, clock, look, power, row, onError } = await openHomeWith(
        [entry('first', { provider: boat })], now => createBoatWeb(homeId, now));
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    expect(await power(id, 'stop')).toMatchObject({ status: 200 });
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); });
    await worker.settled();
    const held = await lease(id);
    const lifecycle = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle;
    let refused = false;
    net.before = path => {
        if (!refused && path.endsWith('/stop')) {
            refused = true;
            throw new TypeError('fetch failed');
        }
    };
    onError.mockClear();
    clock.ahead = 11 * day;
    await look(id);
    expect(refused).toBe(true);
    expect(onError).toHaveBeenCalled();
    expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toEqual(lifecycle);
    clock.ahead += 60_000;
    await look(id);
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['archived']);
    expect(await lease(id)).toEqual(held);
    expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toMatchObject({ deleteAt: lifecycle?.deleteAt });
}, 60_000);

it('keeps them as long at a provider that deletes a stopped computer earlier, at no cost to the person', async () => {
    const boat = { pluginId: 'happier.machine.boat', localId: 'boat' };
    const { web, press, lease, signedIn, clock, look, power, row, onError } = await openHomeWith([entry('first', { provider: boat })],
        now => createBoatWeb(homeId, now));
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    expect(await power(id, 'stop')).toMatchObject({ status: 200 });
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    const held = await lease(id);
    const charged = await db.sandboxCreditEntry.count();
    const { deleteAt } = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!;
    const resumes = () => web.calls.filter(call => call.endsWith('/resume')).length;

    // The first try fails: somebody hears of it, and the next look tries again.
    onError.mockClear();
    web.state.refusesResume = { status: 503, code: 'unavailable' };
    clock.ahead = 11 * day;
    await look(id);
    expect(onError).toHaveBeenCalled();
    web.state.refusesResume = undefined;
    for (const days of [11, 22, 29]) {
        clock.ahead = days * day;
        await look(id);
        expect([...web.sandboxes.values()].map(({ state }) => state), `day ${days}`).toEqual(['archived']);
        expect(await row(id)).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
    }
    expect(resumes()).toBe(3);
    expect(await lease(id)).toEqual(held);
    expect(await db.sandboxCreditEntry.count()).toBe(charged);
    expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toMatchObject({ deleteAt });

    clock.ahead = 30 * day + 60_000;
    await vi.waitFor(async () => { await look(id); expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' }); }, { timeout: 20_000 });
    expect(web.sandboxes.size).toBe(0);
}, 90_000);

it('paces Boat authentication refusals during stopped storage renewal and keeps the original deletion day', async () => {
    const boat = { pluginId: 'happier.machine.boat', localId: 'boat' };
    try {
        const { web, press, lease, signedIn, look, power, row, onError } = await openHomeWith([entry('first', { provider: boat })],
            now => createBoatWeb(homeId, now));
        const { body: { machine: { id } } } = await press();
        await signedIn(id);
        expect(await power(id, 'stop')).toMatchObject({ status: 200 });
        await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
        await worker.settled();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
        const held = await lease(id);
        expect(held.status).toBe('hibernated');
        const { deleteAt, stoppedAt } = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!;
        const resumes = () => web.calls.filter(call => call.endsWith('/resume')).length;
        const renewAt = stoppedAt! + 10.5 * day;
        const hour = 60 * 60_000;
        const at = async (after: number) => {
            vi.setSystemTime(renewAt + after);
            await look(id);
        };

        onError.mockClear();
        web.state.refusesResume = { status: 401, code: 'unauthorized' };
        await at(0);
        await at(5_000);
        await at(10_000);
        expect(onError.mock.calls.map(([error]) => error.code)).toContain('credential_unavailable');
        const earlyAttempts = resumes();
        await at(15_000);
        expect(resumes()).toBe(earlyAttempts);
        await at(2 * hour);
        const lateAttempts = resumes();
        expect(lateAttempts).toBe(earlyAttempts + 1);
        await at(3 * hour - 1_000);
        expect(resumes()).toBe(lateAttempts);

        const hourly = hour + 60_000;
        for (let attempt = 1; attempt <= 22; attempt++) await at(2 * hour + attempt * hourly);
        expect(resumes()).toBe(lateAttempts + 22);
        web.state.refusesResume = undefined;
        await at(2 * hour + 23 * hourly);
        expect(resumes()).toBe(lateAttempts + 23);
        expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['archived']);
        expect(await lease(id)).toEqual(held);
        expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toMatchObject({ deleteAt });
    } finally { vi.useRealTimers(); }
}, 60_000);

it('keeps the files of a computer that went quiet by itself, with no wake but its own', async () => {
    const boat = { pluginId: 'happier.machine.boat', localId: 'boat' };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
        const { web, press, lease, signedIn, row, onError } = await openHomeWith([entry('first', { provider: boat })], now => createBoatWeb(homeId, now), undefined, 'all');
        const { body: { machine: { id } } } = await press();
        await signedIn(id);
        await worker.settled();
        // Its Happier died, so nothing is heard from it any more, not even that it goes off.
        const [sandbox] = [...web.sandboxes.values()];
        Object.assign(sandbox!.guest, { registration: () => undefined });
        await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: false } });
        const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await worker.settled(); };
        const said = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
        for (let minutes = 0; minutes < 180 && (await lease(id)).status !== 'hibernated'; minutes++) await pass(60_000);
        expect(await lease(id), said()).toMatchObject({ status: 'hibernated' });
        const held = await lease(id);
        const charged = await db.sandboxCreditEntry.count();
        const deleteAt = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!.deleteAt!;
        expect(Math.round((deleteAt - Date.now()) / day)).toBe(30);

        const resumes = () => web.calls.filter(call => call.endsWith('/resume')).length;
        const before = resumes();
        for (let hours = 0; hours < 31 * 24 && web.sandboxes.size === 1; hours++) {
            if (Date.now() < deleteAt) {
                expect(await lease(id)).toEqual(held);
                expect(await db.sandboxCreditEntry.count()).toBe(charged);
                expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toMatchObject({ state: 'stopped', deleteAt });
            }
            await pass(60 * 60_000);
        }
        expect(web.sandboxes.size).toBe(0);
        expect(Date.now(), said()).toBeGreaterThanOrEqual(deleteAt);
        expect(resumes() - before).toBeGreaterThanOrEqual(2);
        expect(web.calls.filter(call => call.startsWith('DELETE '))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
}, 120_000);

it('goes on deleting a computer that never signed in for as long as its provider refuses, and shows it to the operator', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
        const { web, net, clock, press, post, lease, row, account, onError } = await openHomeWith([entry('first')], () => createE2bWeb(homeId), undefined, 'all');
        const operator = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        net.before = path => { if (path === '/process.Process/Start') throw new TypeError('fetch failed'); };
        const { body: { machine: { id } } } = await press();
        const said = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
        await vi.waitFor(async () => { expect(await row(id), said()).toMatchObject({ allocation: 'bound', enrolledMachineId: null }); }, { timeout: 20_000 });
        const [made] = [...web.sandboxes];
        const asked: number[] = [];
        net.answer = (_path, init) => {
            if (init?.method !== 'DELETE') return undefined;
            asked.push(Date.now());
            web.sandboxes.set(...made!);
            return new Response(null, { status: 503 });
        };
        expect(await post(managedMachineActionEndpointPathV1('machines.managed.cancel'),
            { homeId, managedId: id, expectedIntentRevision: (await row(id)).intentRevision })).toMatchObject({ status: 200 });
        const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await worker.settled(); };
        for (let steps = 0; steps < 20 && asked.length < 2; steps++) await pass(5_000);
        expect(asked.length, said()).toBeGreaterThanOrEqual(2);
        // Nobody ever got it, so nothing of the person's hours stays held for it.
        expect(await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, { kind: 'limited', value: 5 }))).toMatchObject({ availableIncluded: 5_000 });
        clock.ahead = 35 * day;
        const before = asked.length;
        emitHostedPresetWake({ kind: 'lifecycle' });
        await pass(60_000);
        expect(await row(id), said()).toMatchObject({ desired: 'delete', allocation: 'bound', archivedAt: null });
        expect(asked.length - before).toBe(1);
        expect(await listHomeComputeMachines({ actorAccountId: operator.id })).toMatchObject({ ok: true, result: { items: [{ managedId: id, status: 'deleting' }] } });
        net.answer = undefined;
        for (let hours = 0; hours < 40 * 24 && (await row(id)).allocation === 'bound'; hours++) await pass(60 * 60_000);
        expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
        expect((await lease(id)).status).not.toMatch(/reserved|running|hibernated/);
        expect(web.sandboxes.size).toBe(0);
    } finally { vi.useRealTimers(); }
}, 120_000);

it.each(['answers 503', 'says it is still there'])('goes on deleting a computer whose provider %s on the day its files go, less and less often', async problem => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
        const { web, net, press, lease, signedIn, power, row, onError } = await openHomeWith([entry('first')], () => createE2bWeb(homeId), undefined, 'all');
        const { body: { machine: { id } } } = await press();
        await signedIn(id);
        await power(id, 'stop');
        await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
        await worker.settled();
        const deleteAt = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!.deleteAt!;
        const [kept] = [...web.sandboxes];
        const asked: number[] = [];
        net.answer = (_path, init) => {
            if (init?.method !== 'DELETE') return undefined;
            asked.push(Date.now());
            web.sandboxes.set(...kept!);
            return new Response(null, { status: problem === 'answers 503' ? 503 : 204 });
        };
        const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await worker.settled(); };
        const said = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
        while (Date.now() < deleteAt - 60 * 60_000) await pass(60 * 60_000);
        await pass(deleteAt - Date.now() - 10_000);
        for (let steps = 0; steps < 200 && asked.length < 7; steps++) await pass(5_000);
        expect(asked, said()).toHaveLength(7);
        expect(asked[0]).toBeGreaterThanOrEqual(deleteAt);
        expect(asked[6]! - asked[5]!).toBeGreaterThan(1.5 * (asked[5]! - asked[4]!));
        while (Date.now() < deleteAt + 30 * day) await pass(60 * 60_000);
        expect(asked.length).toBeLessThan(30);
        // It stays known for as long as it is there, and its own next try deletes it once the provider does.
        expect(await row(id)).toMatchObject({ desired: 'delete', allocation: 'bound', archivedAt: null });
        expect(await lease(id)).toMatchObject({ status: 'hibernated' });
        net.answer = undefined;
        for (let hours = 0; hours < 35 * 24 && (await row(id)).allocation === 'bound'; hours++) await pass(60 * 60_000);
        expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
        expect(await lease(id)).toMatchObject({ status: 'settled' });
        expect(web.sandboxes.size).toBe(0);
    } finally { vi.useRealTimers(); }
}, 120_000);
