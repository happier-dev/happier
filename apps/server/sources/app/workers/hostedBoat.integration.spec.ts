import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { readHomeCompute } from '@/app/sandboxes/homeComputeAdministration';
import { db } from '@/storage/db';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createBoatWeb } from './hostedBoatWeb.testkit';
import { homeGuestCliEnv } from './hostedE2bWeb.testkit';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'b'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
let worker: ReturnType<typeof startHostedPresetWorker> | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-boat-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => { try { await worker?.stop(); await harness?.close(); } finally { worker = undefined; restoreEnv(initialEnv); } });

/** A Home whose operator set Boat, and a person without a Boat account who asks for a computer. Only Boat's web address is a stand-in. */
async function openHome(size: HomeComputeSizeV1 = 'small', ids: readonly string[] = ['boat']) {
    process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify(ids.map(id => ({ id, state: 'active',
        provider: { pluginId: 'happier.machine.boat', localId: 'boat' } })));
    process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify(Object.fromEntries(ids.map(id => [id, `key-of-${id}`])));
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const post = async (url: string, payload: object) => {
        let answer: { status: number; body: any } | undefined;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
            answer = { status: response.statusCode, body: response.json() };
        }, { authentication: 'real' });
        expect(answer!.status, JSON.stringify(answer!.body)).toBe(200);
        return answer!.body;
    };
    const presetId = randomUUID();
    await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
        contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size } } }, recipients: [] });
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const web = createBoatWeb(homeId);
    const onError = vi.fn();
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError });
    const press = async (): Promise<string> => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return (await post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope })).machine.id;
    };
    const lease = (managedMachineId: string) => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId } });
    const row = (id: string) => db.managedMachine.findUniqueOrThrow({ where: { id } });
    const errors = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
    const signedIn = async (id: string) => { await vi.waitFor(async () => {
        expect((await row(id)).enrolledMachineId, errors()).toBeTruthy();
        expect((await lease(id)).status).toBe('running');
    }, { timeout: 30_000 }); };
    const control = async (managedId: string, action: 'power.set' | 'delete', input: object) => await post('/v1/machines/managed/controller/admit-control',
        { action: `machines.managed.${action}`, requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await row(managedId)).intentRevision, ...input } });
    const online = async (id: string) => (await db.machine.findUniqueOrThrow({ where: { id: (await row(id)).enrolledMachineId! } })).active;
    /** What the operator's page says about the last start at each provider. */
    const lastStarts = async () => {
        const { id: actorAccountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const read = await readHomeCompute({ env: process.env, revision: 0, actorAccountId, now: new Date() });
        if (!read.ok) throw new Error(read.error);
        return Object.fromEntries(read.result.providers.map(({ entry, lastStart }) => [entry.id, lastStart]));
    };
    return { web, press, row, lease, signedIn, control, online, errors, lastStarts };
}

it('makes a Boat computer, stops it, starts the same one with Happier back on it, and deletes it', async () => {
    const { web, press, row, lease, signedIn, control, online, errors } = await openHome();
    const id = await press();
    await signedIn(id);
    const [sandboxId, sandbox] = [...web.sandboxes][0]!;
    expect(sandbox).toMatchObject({ managedId: id, type: 'small', state: 'ready' });
    // Boat's own auto-stop is the last safety for a Home that is gone.
    expect(sandbox.ttlSeconds).toBe(2 * 60 * 60);

    // An open computer keeps moving that safety ahead.
    emitHostedPresetWake({ kind: 'machine', machineId: (await row(id)).enrolledMachineId! });
    await worker!.settled();
    expect(web.calls, errors()).toContain(`PATCH /api/v1/sandboxes/${sandboxId}`);

    await control(id, 'power.set', { intent: 'stop' });
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' }); }, { timeout: 30_000 });
    expect(sandbox.state).toBe('archived');
    expect(await online(id)).toBe(false);

    await control(id, 'power.set', { intent: 'start' });
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'running' }); }, { timeout: 30_000 });
    expect(await online(id)).toBe(true);
    expect(sandbox.ttlSeconds).toBe(2 * 60 * 60);
    expect([...web.sandboxes.keys()]).toEqual([sandboxId]);
    expect(web.state.created).toBe(1);

    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(() => { expect(web.sandboxes.size, errors()).toBe(0); }, { timeout: 30_000 });
}, 120_000);

it.each([
    { why: 'the account is out of credit', status: 402, code: 'billing_required' },
    { why: 'the key is wrong', status: 401, code: 'unauthorized' },
    { why: 'the plan does not have this size', status: 403, code: 'machine_class_plan_required' },
    { why: 'the account has too many computers', status: 429, code: 'rate_limited' },
])('moves on to the next provider when $why, because Boat made nothing', async ({ status, code }) => {
    const { web, press, lease } = await openHome('large', ['first', 'second']);
    web.state.refusesCreate = { status, code };
    const id = await press();
    await vi.waitFor(async () => { expect((await lease(id)).provider).toBe('second'); }, { timeout: 30_000 });
    expect(web.state.created).toBe(0);
}, 60_000);

it('tells the person that no provider can start it, and the operator that the bill at each of them is unpaid', async () => {
    const { web, press, row, signedIn, control, errors, lastStarts } = await openHome('small', ['first', 'second']);
    const unpaid = { result: 'failed', code: 'native_billing_required' };
    web.state.refusesCreate = { status: 402, code: 'billing_required' };
    const refused = await press();
    await vi.waitFor(async () => { expect((await row(refused)).admittedInput, errors()).toMatchObject({ homeCreation: { errorCode: 'provider_unavailable' } }); }, { timeout: 30_000 });
    expect(await lastStarts()).toMatchObject({ first: unpaid, second: unpaid });

    // The operator paid. The next computer starts, and its provider has nothing to tell any more.
    web.state.refusesCreate = undefined;
    const id = await press();
    await signedIn(id);
    expect(await lastStarts()).toEqual({ first: { result: 'started', at: expect.any(Number) }, second: expect.objectContaining(unpaid) });

    await control(id, 'power.set', { intent: 'stop' });
    await vi.waitFor(async () => { expect(await row(id), errors()).toMatchObject({ desired: 'stop' }); expect([...web.sandboxes.values()][0]!.state).toBe('archived'); }, { timeout: 30_000 });
    await worker!.settled();
    web.state.refusesResume = { status: 402, code: 'billing_required' };
    await control(id, 'power.set', { intent: 'start' });
    await vi.waitFor(async () => { expect((await row(id)).admittedInput, errors()).toMatchObject({ refusedStart: { errorCode: 'provider_unavailable' } }); }, { timeout: 30_000 });
    expect(await lastStarts()).toMatchObject({ first: unpaid });
}, 120_000);

it.each(['after', 'before'] as const)('makes one computer when the answer gets lost %s Boat made it', async losesCreate => {
    const { web, press, lease, signedIn } = await openHome('small', ['first', 'second']);
    web.state.losesCreate = losesCreate;
    const id = await press();
    await signedIn(id);
    expect((await lease(id)).provider).toBe('first');
    expect([...web.sandboxes.values()].map(({ managedId }) => managedId)).toEqual([id]);
    expect(web.state.created).toBe(1);
}, 60_000);
