import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { cancelManagedCreation } from '@/app/machines/managed/managedRead';
import { admitManagedControl } from '@/app/machines/managed/managedMutations';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { connectHomeComputeProvider, readHomeCompute, removeHomeComputeProvider } from '@/app/sandboxes/homeComputeAdministration';
import { loadHomeCompute, moveToNextHomeProviderInTx } from '@/app/sandboxes/homeComputeProviders';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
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
afterEach(async () => { try { await worker?.stop(); await harness?.close(); } finally { vi.unstubAllGlobals(); worker = undefined; restoreEnv(initialEnv); } });

/** A Home whose operator set Boat, and a person without a Boat account who asks for a computer. Only Boat's web address is a stand-in. */
async function openHome(size: HomeComputeSizeV1 = 'small', ids: readonly string[] = ['boat']) {
    if (ids.length > 0) {
        process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify(ids.map(id => ({ id, state: 'active',
            provider: { pluginId: 'happier.machine.boat', localId: 'boat' } })));
        process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify(Object.fromEntries(ids.map(id => [id, `key-of-${id}`])));
    }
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
    /** The person takes it off their list. */
    const remove = async (managedId: string) => await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
        action: 'machines.managed.retire', requestId: randomUUID(),
        input: { homeId, managedId, expectedIntentRevision: (await row(managedId)).intentRevision, manualResponsibility: true } } });
    const cancel = async (managedId: string) => await cancelManagedCreation({ actorAccountId: account.id,
        input: { homeId, managedId, expectedIntentRevision: (await row(managedId)).intentRevision } });
    /** What the person and the operator were charged for one computer. */
    const charged = async (id: string) => (await db.sandboxCreditEntry.findMany({ where: { key: { contains: (await lease(id)).id } }, orderBy: { key: 'asc' } }))
        .map(({ kind, bucket, credits }) => ({ kind, bucket, credits }));
    const online = async (id: string) => (await db.machine.findUniqueOrThrow({ where: { id: (await row(id)).enrolledMachineId! } })).active;
    /** What the operator's page says about the last start at each provider. */
    const lastStarts = async () => {
        const { id: actorAccountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const read = await readHomeCompute({ env: process.env, revision: 0, actorAccountId, now: new Date() });
        if (!read.ok) throw new Error(read.error);
        return Object.fromEntries(read.result.providers.map(({ entry, lastStart }) => [entry.id, lastStart]));
    };
    return { accountId: account.id, web, press, row, lease, signedIn, control, remove, cancel, charged, online, errors, lastStarts };
}

it('makes a Boat computer, stops it, starts the same one, and deletes it when its guest is degraded', async () => {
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

    sandbox.health = 'degraded';
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'settled' }); }, { timeout: 30_000 });
    expect(web.calls).toContain(`DELETE /api/v1/sandboxes/${sandboxId}`);
    expect(web.sandboxes.size).toBe(0);
}, 120_000);

it('lets the Home remove Boat after an Account erasure whose delete confirms later', async () => {
    const { accountId, web, press, lease, signedIn } = await openHome('small', []);
    const { id: actorAccountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    vi.stubGlobal('fetch', web.request);
    const connected = await connectHomeComputeProvider({
        actorAccountId, env: process.env, revision: 0, expectedRevision: 0, now: new Date(),
        provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, key: 'key-of-boat',
        signal: new AbortController().signal, fetch: web.request,
    });
    if (!connected.ok) throw new Error(connected.error);
    const { revision, providers } = connected.result;
    const providerId = providers[0]!.entry.id;
    const read = async () => readHomeCompute({ env: await readHomeConfigEnv(), revision, actorAccountId, now: new Date() });
    const removeBoat = async () => removeHomeComputeProvider({
        actorAccountId, env: await readHomeConfigEnv(), revision, expectedRevision: revision, providerId, now: new Date(),
    });
    const id = await press();
    await signedIn(id);
    await worker!.stop();
    const { providerResourceId } = await lease(id);
    web.state.deferDeletion = true;

    expect(await deleteAccountForErasure({ accountId, actor: { kind: 'home_administration', actorAccountId } }))
        .toMatchObject({ status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId: id }] });
    expect(web.calls).toContain(`DELETE /api/v1/sandboxes/${providerResourceId}`);
    expect(await lease(id)).toMatchObject({ status: 'running' });
    expect(await removeBoat()).toMatchObject({ ok: false, error: 'home_compute_provider_has_machines' });

    await finishPendingAccountErasures();
    expect(await db.account.findUnique({ where: { id: accountId } })).toMatchObject({ status: 'disabled' });
    expect(await lease(id)).toMatchObject({ status: 'running' });

    web.sandboxes.delete(providerResourceId!);
    expect(await read()).toMatchObject({ ok: true, result: { providers: [{ running: 1 }] } });
    await finishPendingAccountErasures();
    const operationReads = web.calls.filter(call => call.startsWith('GET /api/v1/deletion-operations/'));
    expect(operationReads).toHaveLength(2);
    expect(new Set(operationReads).size).toBe(1);
    expect(web.calls.filter(call => call === `DELETE /api/v1/sandboxes/${providerResourceId}`)).toHaveLength(1);
    expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
    expect(await read()).toMatchObject({ ok: true, result: { providers: [{ running: 0, stopped: 0 }] } });
    expect(await removeBoat()).toMatchObject({ ok: true, result: { providers: [] } });
}, 90_000);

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

it('lets the person remove a computer paid by credits once nothing is left of it, and not before', async () => {
    const { web, press, row, lease, signedIn, remove, errors } = await openHome();
    const works = await press();
    await signedIn(works);
    await expect(remove(works)).rejects.toMatchObject({ code: 'permission_denied' });
    expect(await row(works)).toMatchObject({ archivedAt: null, allocation: 'bound' });
    expect((await lease(works)).status).toBe('running');

    web.state.refusesCreate = { status: 402, code: 'billing_required' };
    const refused = await press();
    await vi.waitFor(async () => { expect(await row(refused), errors()).toMatchObject({ allocation: 'confirmed-absent',
        admittedInput: { homeCreation: { errorCode: 'provider_unavailable' } } }); }, { timeout: 30_000 });
    await remove(refused);
    const removed = await row(refused);
    expect(removed.archivedAt).not.toBeNull();
    // Pressed again, on another device for example.
    await remove(refused);
    expect(await row(refused)).toEqual(removed);
}, 120_000);

it('closes the hold of a computer that the person removed first, once and like that of one they left', async () => {
    const { web, press, row, lease, remove, cancel, charged, errors } = await openHome();
    await worker!.stop();
    const [left, removed] = [await press(), await press()];
    for (const id of [left, removed]) {
        await cancel(id);
        expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
        expect((await lease(id)).status).toBe('reserved');
    }
    await remove(removed);
    const onError = vi.fn();
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError });
    await vi.waitFor(async () => { for (const id of [left, removed]) expect((await lease(id)).status, errors()).toBe('settled'); }, { timeout: 30_000 });
    const closed = await lease(removed);
    expect(closed.settledCredits).toBe((await lease(left)).settledCredits);
    expect(await charged(removed)).toEqual(await charged(left));
    await remove(removed);
    await worker.settled();
    emitHostedPresetWake({ kind: 'lifecycle' });
    await worker.settled();
    expect(await lease(removed)).toEqual(closed);
    expect(await charged(removed)).toEqual(await charged(left));
    expect(web.state.created).toBe(0);
    expect(onError).not.toHaveBeenCalled();
}, 120_000);

it.each(['retire', 'delete'] as const)('never asks the next provider after the person requests %s following the first refusal', async (action) => {
    const { web, press, row, lease, control, remove, errors } = await openHome('small', ['first', 'second']);
    await worker!.stop();
    const id = await press();
    await db.managedMachine.update({ where: { id }, data: { allocation: 'confirmed-absent' } });
    if (action === 'delete') {
        await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    } else {
        await remove(id);
    }
    expect(await inTx(async tx => await moveToNextHomeProviderInTx(tx, await loadHomeCompute(), { managedMachineId: id, refusal: 'native_billing_required', now: new Date() }))).toBeNull();
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError: vi.fn() });
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'settled', provider: 'first', settledCredits: 0 }); }, { timeout: 30_000 });
    expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
    expect(web.state.created).toBe(0);
}, 60_000);

it('keeps the hold and the record of a deleted computer together when the Server stops in between', async () => {
    const { web, press, row, lease, signedIn, control } = await openHome();
    const id = await press();
    await signedIn(id);
    // Stands in for a Server that stops before it has closed the hold.
    await db.$executeRawUnsafe(`CREATE TRIGGER "stops" BEFORE UPDATE ON "HostedSandboxLease" WHEN NEW."status" = 'settled' BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(() => { expect(web.sandboxes.size).toBe(0); }, { timeout: 30_000 });
    await worker!.settled();
    await worker!.stop();
    expect((await lease(id)).status).toBe('running');
    await db.$executeRawUnsafe('DROP TRIGGER "stops"');
    const onError = vi.fn();
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError });
    await vi.waitFor(async () => { expect((await lease(id)).status, String(onError.mock.calls)).toBe('settled'); }, { timeout: 10_000 });
    expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
}, 90_000);

it.each([
    { why: 'never reported, although it is still connected', daemonStateVersion: 0, isCharged: false },
    { why: 'worked', daemonStateVersion: 1, isCharged: true },
])('charges a deleted computer by whether it $why', async ({ daemonStateVersion, isCharged }) => {
    const { press, row, lease, signedIn, control, errors } = await openHome();
    const id = await press();
    await signedIn(id);
    await worker!.settled();
    await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: true, daemonStateVersion } });
    await db.hostedSandboxLease.update({ where: { managedMachineId: id }, data: { startedAt: new Date(Date.now() - 30 * 60_000) } });
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(async () => { expect((await lease(id)).status, errors()).toBe('settled'); }, { timeout: 30_000 });
    expect((await lease(id)).settledCredits > 0).toBe(isCharged);
}, 60_000);
