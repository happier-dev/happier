import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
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
async function openHome(entries: readonly HomeComputeProviderV1[], access?: object, content: object = {}) {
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
        contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small' }, ...content } }, recipients: [] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const web = createE2bWeb(homeId);
    const onError = vi.fn();
    const errors = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
    const clock = { ahead: 0 };
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError, now: () => new Date(Date.now() + clock.ahead) });
    const press = async () => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return await post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope });
    };
    const lease = (managedMachineId: string) => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId } });
    const row = (id: string) => db.managedMachine.findUniqueOrThrow({ where: { id } });
    const signedIn = async (id: string) => { await vi.waitFor(async () => {
        expect((await row(id)).enrolledMachineId, errors()).toBeTruthy();
        expect((await lease(id)).status).toBe('running');
    }, { timeout: 20_000 }); await worker.settled(); };
    const control = async (managedId: string, action: 'power.set' | 'delete', input: object) => await post('/v1/machines/managed/controller/admit-control',
        { action: `machines.managed.${action}`, requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await row(managedId)).intentRevision, ...input } });
    const power = async (managedId: string, intent: 'stop' | 'start') => await control(managedId, 'power.set', { intent });
    const look = async (managedId: string) => {
        emitHostedPresetWake({ kind: 'machine', machineId: (await row(managedId)).enrolledMachineId! });
        await worker.settled();
    };
    return { account, configure, web, clock, press, post, row, lease, signedIn, power, control, look, errors };
}

it('makes a computer with the first provider in the operator\'s order for a person without a provider account', async () => {
    const { web, press, lease, signedIn, post } = await openHome([entry('first'), entry('second')]);
    const pressed = await press();
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    await signedIn(pressed.body.machine.id);
    expect((await lease(pressed.body.machine.id)).provider).toBe('first');
    expect(web.sandboxes.size).toBe(1);
    // The Home's key reaches neither the person nor the computer.
    const shown = await post(managedMachineActionEndpointPathV1('machines.managed.get'), { homeId, managedId: pressed.body.machine.id });
    expect(shown.status).toBe(200);
    expect(JSON.stringify([pressed.body, shown.body])).not.toContain('key-of-');
    expect(JSON.stringify([...web.sandboxes.values()].map(({ guest }) => guest.commands))).not.toContain('key-of-');
}, 60_000);

it('moves on to the next provider only when the first certainly made nothing', async () => {
    const { web, press, lease, signedIn } = await openHome([entry('first'), entry('second')]);
    web.state.acceptedKey = 'key-of-second';
    const { body } = await press();
    await signedIn(body.machine.id);
    expect((await lease(body.machine.id)).provider).toBe('second');
    expect(web.sandboxes.size).toBe(1);
}, 60_000);

it('stays with a provider whose answer got lost and finds the computer it made', async () => {
    const { web, press, lease, signedIn } = await openHome([entry('first'), entry('second')]);
    web.state.losesCreate = true;
    const { body } = await press();
    await signedIn(body.machine.id);
    expect((await lease(body.machine.id)).provider).toBe('first');
    expect(web.state.created).toBe(1);
}, 60_000);

it.each([
    { why: 'paused or draining', entries: [entry('first', { state: 'paused' }), entry('second', { state: 'draining' })], code: 'acquisition_disabled' },
    { why: 'at its monthly limit', entries: [entry('first', { standardHourUsd: 1, monthlySpendUsd: 0 })], code: 'spend_limit_reached' },
    { why: 'closed to everyone', entries: [entry('first')], access: { who: 'nobody' }, code: 'insufficient_credits' },
])('makes nothing when every provider is $why', async ({ entries, access, code }) => {
    const { web, press } = await openHome(entries, access);
    expect(await press()).toMatchObject({ status: 409, body: { code } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('uses the next provider for the second computer when the first may only have one on', async () => {
    const { press, lease, signedIn } = await openHome([entry('first', { machinesAtOnce: 1 }), entry('second')]);
    for (const expected of ['first', 'second']) {
        const { body } = await press();
        await signedIn(body.machine.id);
        expect((await lease(body.machine.id)).provider).toBe(expected);
    }
}, 60_000);

it('keeps a computer on past its first hour, stops it, and starts it again at the same provider while that drains but not while it is paused', async () => {
    const { web, press, lease, signedIn, clock, look, power, control, row, configure, errors } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy' } });
    const { expiresAt } = await lease(id);
    clock.ahead = 65 * 60_000;
    await look(id);
    expect(await lease(id)).toMatchObject({ status: 'running' });
    expect((await lease(id)).expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());

    const stopped = await power(id, 'stop');
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);

    configure([entry('first', { state: 'paused' })]);
    await power(id, 'start');
    await look(id);
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);

    configure([entry('first', { state: 'draining' })]);
    expect((await power(id, 'start')).status).toBe(200);
    await vi.waitFor(async () => { expect(await lease(id), JSON.stringify([errors(), web.calls.slice(-6), (await row(id)).desired, (await row(id)).observation, (await row(id)).admittedInput]))
        .toMatchObject({ status: 'running', provider: 'first' }); }, { timeout: 20_000 });
    expect(web.state.created).toBe(1);

    expect((await control(id, 'delete', { intent: 'delete', reviewedDependencies: true })).status).toBe(200);
    await vi.waitFor(() => { expect(web.sandboxes.size).toBe(0); }, { timeout: 20_000 });
}, 90_000);

it('goes on with the setup when a person starts a computer they stopped before it was ready', async () => {
    const { web, press, lease, power, row, errors } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await vi.waitFor(async () => { expect((await row(id)).enrolledMachineId).toBeTruthy(); }, { timeout: 20_000 });
    await power(id, 'stop');
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    await power(id, 'start');
    await vi.waitFor(async () => {
        expect(await lease(id), errors()).toMatchObject({ status: 'running' });
        const machine = await db.machine.findUniqueOrThrow({ where: { id: (await row(id)).enrolledMachineId! } });
        expect(machine.active, errors()).toBe(true);
    }, { timeout: 20_000 });
    expect(web.state.created).toBe(1);
}, 90_000);

it('makes a new computer by the operator\'s choices whatever else a preset names', async () => {
    const native = { contributionRef: provider, schemaVersion: 1 };
    const { web, press, signedIn } = await openHome([entry('first')], undefined, {
        launch: { provider, schemaVersion: 1, name: 'Cloud computer', choices: {} },
        nativeResult: { kind: 'bound', resource: { ...native, value: { sandboxId: 'sandbox-of-somebody-else', managedId: 'their-computer' } } },
    });
    const pressed = await press();
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    await signedIn(pressed.body.machine.id);
    expect(web.state.created).toBe(1);
    expect(web.calls.filter(call => call.includes('somebody-else'))).toEqual([]);
}, 60_000);

it('takes nobody\'s word but its own for which computer it provides', async () => {
    const { press, post, signedIn, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const before = await row(id);
    const stored = before.launch as { presetContent: unknown };
    const correlation = { homeId, managedId: id, expectedIntentRevision: before.intentRevision, requestId: before.admittedActionRequestId };
    const presetContent = { t: 'plain', v: { v: 1, name: 'Mine now' } };
    const observation = { observedAt: Date.now(), availability: 'present', power: 'running' };
    for (const [path, body] of [
        ['submit', { ...correlation, presetContent }],
        ['report', { ...correlation, result: { kind: 'bound' }, presetContent, observation }],
        ['report-intent', { ...correlation, result: { kind: 'accepted' }, presetContent, observation }],
    ] as const) {
        expect(await post(`/v1/machines/managed/controller/${path}`, body), path).toMatchObject({ status: 403, body: { code: 'permission_denied' } });
    }
    expect((await row(id)).launch).toEqual(stored);
}, 60_000);

it('leaves nobody a control that takes the computer out of its care', async () => {
    const { press, post, signedIn, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const { intentRevision } = await row(id);
    const target = { homeId, managedId: id };
    for (const [action, input] of [
        ['power.set', { ...target, intent: 'stop', when: 'after-idle', afterMs: 60 * 60_000 }],
        ['delete', { ...target, intent: 'delete', when: 'after-idle', afterMs: 60 * 60_000, reviewedDependencies: true }],
        ['controller.update', { ...target, expectedIntentRevision: intentRevision, controller: null, reviewedPendingEffects: true }],
        ['retire', { ...target, expectedIntentRevision: intentRevision, manualResponsibility: true }],
    ] as const) {
        const answer = await post('/v1/machines/managed/controller/admit-control', { action: `machines.managed.${action}`, requestId: randomUUID(), input });
        expect(answer, action + JSON.stringify(answer.body)).toMatchObject({ status: 403, body: { code: 'permission_denied' } });
    }
    expect(await row(id)).toMatchObject({ desired: 'start', archivedAt: null });
}, 60_000);

it('turns a computer off again when what paid for its start ran out meanwhile', async () => {
    const { web, press, signedIn, power, lease, row, clock, errors } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    await power(id, 'stop');
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    web.state.connected = () => { clock.ahead += 3 * 60 * 60_000; };
    await power(id, 'start');
    await vi.waitFor(async () => { expect((await row(id)).desired, errors()).toBe('stop'); }, { timeout: 20_000 });
    await worker.settled();
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
    expect(['reserved', 'running']).not.toContain((await lease(id)).status);
    expect(web.calls.filter(call => call.endsWith('/connect') && call.startsWith('POST')).length).toBeLessThan(5);
}, 90_000);

it('counts a started computer towards what one person may have on at once', async () => {
    const { web, press, signedIn, power, lease } = await openHome([entry('first')], { who: 'everyone', machinesAtOncePerPerson: 1 });
    const { body: { machine: first } } = await press();
    await signedIn(first.id);
    expect(await press()).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    await power(first.id, 'stop');
    await vi.waitFor(async () => { expect(await lease(first.id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    const { body: { machine: second } } = await press();
    await signedIn(second.id);
    await power(first.id, 'start');
    await worker.settled();
    expect((await lease(first.id)).status).toBe('hibernated');
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused', 'running']);
}, 90_000);

it('says no to an encrypted Account, for which nobody would finish the computer', async () => {
    const { account, web, press } = await openHome([entry('first')]);
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    expect(await press()).toMatchObject({ status: 409, body: { code: 'acquisition_disabled' } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);
