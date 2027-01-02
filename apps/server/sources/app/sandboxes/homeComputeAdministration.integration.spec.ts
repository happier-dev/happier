import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { CONCURRENT_COMPUTER_LIMIT_REACHED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { CloudComputerOfferV1Schema, CLOUD_COMPUTER_OFFER_PATH_V1, DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1, type HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { HomeAuditListResultV1Schema, HomeComputeMachinesListResultV1Schema, HomeComputeReadV1Schema, TeamComputeReadV1Schema } from '@happier-dev/protocol/home/governance';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createPrivateProvisionBrokerArmSigningInputV1, derivePrivateProvisionBrokerIdsV1, PrivateProvisionBrokerArmV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { registerHomeSettingsRoutes } from '@/app/api/routes/home/homeSettingsRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { auth } from '@/app/auth/auth';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { admitManagedControl } from '@/app/machines/managed/managedMutations';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { readManagedAdmissionState, storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { hostedMachineProvisionerTargets } from '@/app/workers/hostedMachineProvisionerTargets';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { registerTeamRoutes } from '@/app/teams/registerTeamRoutes';
import { db } from '@/storage/db';
import * as blobFiles from '@/storage/blob/files';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { HOME_COMPUTE_INVENTORY_PERIOD_MS, runHomeComputeInventoryPass } from './homeComputeInventory';
import { recordHomeProviderRefusalInTx, reopenHomeComputerInTx } from './homeComputeProviders';
import { areHostedSandboxHoursUsedUpInTx, extendHostedSandboxLeaseInTx, readTeamComputerUsageInTx, resolveSandboxResourceTier } from './sandboxLedger';
import { registerHomeComputeRoutes } from './registerHomeComputeRoutes';

const homeId = `srv_${'h'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
const workers: ReturnType<typeof startHostedPresetWorker>[] = [];

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'home-compute-admin-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => {
    try {
        const stops = await Promise.allSettled(workers.splice(0).map(worker => worker.stop()));
        const failure = stops.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
    } finally {
        vi.unstubAllGlobals();
        try { await harness?.close(); } finally { restoreEnv(initialEnv); }
    }
});

const e2b = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
const key = 'e2b_operator_key';

/** An operator and a person on one Home. Only the provider's web address is a stand-in. */
async function openHome() {
    const web = createE2bWeb(homeId);
    web.state.acceptedKey = key;
    vi.stubGlobal('fetch', web.request);
    const signIn = async (homeRole: 'owner' | 'admin' | 'member') => {
        const { id } = await db.account.create({ data: { encryptionMode: 'plain', homeRole } });
        const token = await auth.createToken(id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const inject = async (method: 'GET' | 'POST', url: string, payload?: object) => {
            let answer: { status: number; body: any; text: string } | undefined;
            await withAuthenticatedTestApp(app => {
                machinesRoutes(app);
                registerTeamRoutes(app);
                registerHomeComputeRoutes(app);
                registerHomeSettingsRoutes(app, { authEmailDelivery: { deliver: async () => { throw new Error('No mail here'); } } as never });
            }, async app => {
                const response = await app.inject({ method, url, payload,
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
                answer = { status: response.statusCode, body: response.json(), text: response.body };
            }, { authentication: 'real' });
            return answer!;
        };
        return { id, post: (url: string, payload: object) => inject('POST', url, payload), get: (url: string) => inject('GET', url) };
    };
    const owner = await signIn('owner');
    const read = async () => {
        const answer = await owner.post('/v1/home/compute/get', {});
        expect(answer.status, answer.text).toBe(200);
        return HomeComputeReadV1Schema.parse(answer.body);
    };
    const connect = async (extra: object = {}) => owner.post('/v1/home/compute/providers/connect',
        { expectedRevision: (await read()).revision, provider: e2b, key, ...extra });
    return { web, owner, signIn, read, connect };
}

async function saveComputerChoice({ owner }: Pick<Awaited<ReturnType<typeof openHome>>, 'owner'>, teamId?: string, size: HomeComputeSizeV1 = 'small') {
    const presetId = randomUUID();
    const saved = await owner.post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: owner.id },
        contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size, ...(teamId ? { teamId } : {}) } } }, recipients: [] });
    expect(saved.status, saved.text).toBe(200);
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    return async () => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return await owner.post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope });
    };
}

async function pressComputer(...args: Parameters<typeof saveComputerChoice>) {
    return await (await saveComputerChoice(...args))();
}

async function requestComputer(home: Parameters<typeof pressComputer>[0], teamId?: string, size?: HomeComputeSizeV1): Promise<string> {
    const pressed = await pressComputer(home, teamId, size);
    expect(pressed.status, pressed.text).toBe(200);
    return pressed.body.machine.id;
}

async function orderComputer(home: Awaited<ReturnType<typeof openHome>>, fetch: typeof globalThis.fetch = home.web.request, teamId?: string, size?: HomeComputeSizeV1) {
    const onError = vi.fn();
    const worker = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch, onError });
    workers.push(worker);
    const managedId = await requestComputer(home, teamId, size);
    const isAt = async (status: string) => { await vi.waitFor(async () => {
        expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).status,
            onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n')).toBe(status);
    }, { timeout: 20_000 }); };
    return { managedId, isAt, worker };
}

async function openComputer(home: Awaited<ReturnType<typeof openHome>>) {
    const ordered = await orderComputer(home);
    await ordered.isAt('running');
    return ordered;
}

it('lists old terminal records and leases, but skips a deletion that finishes during the native page read', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const providerId = (await home.read()).providers[0]!.entry.id;
    const marks = { 'happier-home-id': homeId, 'happier-compute-connection-id': providerId };
    const native = (id: string) => ({ sandboxID: id, metadata: { ...marks, 'happier-managed-id': id } });
    const recordedIds = ['old-absent', 'old-failed', 'deletion-in-flight', 'now-recorded'];
    const nativeIds = [...recordedIds, 'gone-at-provider'];
    const earlier = new Date(Date.now() - 60_000);
    for (const id of recordedIds) {
        const terminal = id !== 'deletion-in-flight';
        if (id !== 'old-failed') {
            await db.managedMachine.create({ data: {
                id, homeId, custodianAccountId: home.owner.id, admittedActionRequestId: randomUUID(),
                admittedInput: {}, launch: {}, desired: 'stop', allocation: terminal ? 'confirmed-absent' : 'bound',
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, updatedAt: earlier,
            } });
        }
        await db.hostedSandboxLease.create({ data: {
            managedMachineId: id, accountId: home.owner.id, provider: providerId, providerResourceId: id,
            resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0, fenceToken: randomUUID(),
            status: id === 'old-failed' ? 'failed' : terminal ? 'settled' : 'running',
            expiresAt: new Date(Date.now() + 60_000), ...(terminal ? { endedAt: earlier } : {}), updatedAt: earlier,
        } });
    }
    const deletedIds: string[] = [];
    const nativeFetch: typeof fetch = async (url, init) => {
        const { pathname } = new URL(String(url));
        if (pathname === '/v2/sandboxes' && init?.method !== 'POST') {
            await inTx(async tx => {
                await tx.managedMachine.update({ where: { id: 'deletion-in-flight' }, data: { allocation: 'confirmed-absent' } });
                await tx.hostedSandboxLease.update({ where: { managedMachineId: 'deletion-in-flight' },
                    data: { status: 'settled', endedAt: new Date() } });
            });
            return Response.json(nativeIds.map(native));
        }
        const id = pathname.split('/').at(-1)!;
        if (pathname.startsWith('/sandboxes/') && nativeIds.includes(id)) {
            if (init?.method !== 'DELETE') {
                if (id === 'gone-at-provider') return new Response(null, { status: 404 });
                if (id === 'deletion-in-flight') {
                    await db.managedMachine.update({ where: { id }, data: { allocation: 'confirmed-absent' } });
                }
                return Response.json(native(id));
            }
            deletedIds.push(id);
            return new Response(null, { status: 204 });
        }
        return home.web.request(url, init);
    };
    vi.stubGlobal('fetch', nativeFetch);
    const worker = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch: nativeFetch });
    workers.push(worker);
    await worker.settled();
    await worker.stop();
    const list = () => home.owner.post('/v1/home/compute/machines/list', { includeInventory: true });
    const [inventory] = HomeComputeMachinesListResultV1Schema.parse((await list()).body).inventory!;
    const items = (ids: string[]) => ids.map(id => ({ nativeId: id, managedId: id }));
    expect(inventory).toEqual({ providerId, status: 'checked', lastCheckedAt: expect.any(Number),
        items: items(['old-absent', 'old-failed', 'now-recorded', 'gone-at-provider']) });

    const remove = (id: string) => home.owner.post(managedMachineActionEndpointPathV1('machines.managed.delete'), {
        homeId, intent: 'delete', reviewedDependencies: true, providerInventory: { providerId, nativeId: id, managedId: id },
    });
    expect(await remove('old-absent')).toMatchObject({ status: 200, body: { kind: 'provider-inventory-deleted' } });
    expect.soft((await list()).body.inventory).toEqual([{ ...inventory,
        items: items(['old-failed', 'now-recorded', 'gone-at-provider']) }]);
    expect(await remove('gone-at-provider')).toMatchObject({ status: 404, body: { code: 'inventory_resource_missing' } });
    expect.soft((await list()).body.inventory).toEqual([{ ...inventory, items: items(['old-failed', 'now-recorded']) }]);
    await db.managedMachine.update({ where: { id: 'now-recorded' }, data: { allocation: 'bound' } });
    expect(await remove('now-recorded')).toMatchObject({ status: 409, body: { code: 'inventory_resource_recorded' } });
    expect.soft((await list()).body.inventory).toEqual([{ ...inventory, items: items(['old-failed']) }]);
    expect(await remove('old-failed')).toMatchObject({ status: 200, body: { kind: 'provider-inventory-deleted' } });
    await db.managedMachine.update({ where: { id: 'deletion-in-flight' }, data: { allocation: 'bound' } });
    expect(await remove('deletion-in-flight')).toMatchObject({ status: 409, body: { code: 'inventory_resource_recorded' } });
    expect(deletedIds).toEqual(['old-absent', 'old-failed']);
    const audit = await home.owner.post('/v1/home/audit/list', {});
    const events = HomeAuditListResultV1Schema.parse(audit.body).items.filter(event => event.action === 'machine.infrastructure_action');
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining(['old-failed', 'old-absent'].map(id => expect.objectContaining({
        actor: expect.objectContaining({ kind: 'account', accountId: home.owner.id }),
        target: expect.objectContaining({ kind: 'machine', id }), summary: { operation: 'delete' },
    }))));
});

it.each([
    { connectionState: 'paused', final: 'blocked' },
    { connectionState: 'draining', final: 'absent' },
] as const)('keeps inventory and pending deletes on a $connectionState connection until $final', async ({ connectionState, final }) => {
    const home = await openHome();
    const provider = { pluginId: 'happier.machine.boat', localId: 'boat' };
    const id = 'bx_23456789';
    const headers: (string | null)[] = [];
    const cursors: (string | null)[] = [];
    let labels: Record<string, string> | undefined;
    let includeLabels = false;
    const rentedNativeId = 'bx_pqrstuvw';
    const rentedManagedId = randomUUID();
    let operationStatus: 'pending' | 'blocked' | 'absent' = 'pending';
    let omitFromList = false;
    let reconciliations = 0;
    const operationId = `bdop_${'a'.repeat(32)}`;
    const nativeFetch: typeof fetch = async (url, init) => {
        const { pathname, searchParams } = new URL(String(url));
        if (pathname === '/api/v1/limits') return Response.json({ ok: true, type: 'limits' });
        if (pathname === '/api/v1/sandboxes') {
            const cursor = searchParams.get('cursor');
            cursors.push(cursor);
            return Response.json({ ok: true, type: 'sandboxes', sandboxes: cursor
                ? (omitFromList ? [] : [{ id, state: 'ready', labels }])
                : [{ id: 'bx_abcdefgh', state: 'ready' },
                    { id: rentedNativeId, state: 'ready', labels: { ...labels, 'happier-managed-id': rentedManagedId } },
                    { id: 'bx_jkmnpqrs', state: 'ready', labels: { ...labels, 'happier-home-id': 'another-home' } }],
                pageInfo: { hasMore: !cursor, nextCursor: cursor ? null : 'boat-cursor' } });
        }
        if (pathname === `/api/v1/sandboxes/${id}`) {
            if (init?.method !== 'DELETE') {
                if (operationStatus === 'absent') return Response.json({ ok: false, code: 'not_found' }, { status: 404 });
                return Response.json({ ok: true, type: 'sandbox', sandbox: { id, state: 'ready', ...(includeLabels ? { labels } : {}) } });
            }
            headers.push(new Headers(init.headers).get('X-Ascii-Confirm-Delete'));
            return Response.json({ ok: true, type: 'deletion',
                operation: { id: operationId, kind: 'sandbox', targetId: id, status: 'pending' } }, { status: 202 });
        }
        if (pathname === `/api/v1/deletion-operations/${operationId}`) {
            reconciliations++;
            if (operationStatus === 'absent') return Response.json({ ok: false, code: 'not_found' }, { status: 404 });
            return Response.json({ ok: true, type: 'deletion',
                operation: { id: operationId, kind: 'sandbox', targetId: id, status: operationStatus } });
        }
        throw new Error(`Unexpected Boat fixture request ${pathname}`);
    };
    vi.stubGlobal('fetch', nativeFetch);
    expect(await home.connect({ provider })).toMatchObject({ status: 200 });
    const providerId = (await home.read()).providers[0]!.entry.id;
    labels = { 'happier-home-id': homeId, 'happier-compute-connection-id': providerId, 'happier-managed-id': 'boat-leftover' };
    await db.hostedSandboxLease.create({ data: {
        managedMachineId: rentedManagedId, accountId: home.owner.id, provider: providerId,
        providerResourceId: rentedNativeId, resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0,
        fenceToken: randomUUID(), status: 'running', expiresAt: new Date(Date.now() + 60_000),
    } });
    const worker = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch: nativeFetch });
    workers.push(worker);
    await worker.settled();
    await worker.stop();
    const listed = await home.owner.post('/v1/home/compute/machines/list', { includeInventory: true });
    expect(listed.body.inventory).toEqual([{ providerId, status: 'checked', lastCheckedAt: expect.any(Number),
        items: [{ nativeId: id, managedId: 'boat-leftover' }] }]);
    expect(cursors).toEqual([null, 'boat-cursor']);

    const remove = () => home.owner.post(managedMachineActionEndpointPathV1('machines.managed.delete'), {
        homeId, intent: 'delete', reviewedDependencies: true, providerInventory: { providerId, nativeId: id, managedId: 'boat-leftover' },
    });
    expect(await remove()).toMatchObject({ status: 409, body: { code: 'inventory_ownership_mismatch' } });
    expect(headers).toEqual([]);
    includeLabels = true;
    const { revision, providers } = await home.read();
    const setState = async () => {
        expect(await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision,
            providers: providers.map(({ entry }) => ({ ...entry, state: connectionState })) })).toMatchObject({ status: 200 });
    };
    if (connectionState === 'paused') await setState();
    const pending = { status: 409, body: { code: 'inventory_delete_pending' } };
    expect(await remove()).toMatchObject(pending);
    if (connectionState === 'draining') await setState();
    const list = (includeInventoryDeleteStatus?: true) => home.owner.post('/v1/home/compute/machines/list',
        { includeInventory: true, ...(includeInventoryDeleteStatus ? { includeInventoryDeleteStatus } : {}) });
    const item = { nativeId: id, managedId: 'boat-leftover' };
    const expectRow = async (deletion: 'pending' | 'native_delete_blocked') => {
        expect((await list(true)).body.inventory).toMatchObject([{ items: [{ ...item, deletion }] }]);
    };
    await expectRow('pending');
    // A strict older reader gets its original row shape, and no client sees the provider's operation.
    expect((await list()).body.inventory).toEqual(listed.body.inventory);
    expect(JSON.stringify((await list(true)).body)).not.toContain(operationId);
    expect(await remove()).toMatchObject(pending);
    expect(headers).toEqual([id]);
    expect(reconciliations).toBe(1);

    const events = async () => HomeAuditListResultV1Schema.parse((await home.owner.post('/v1/home/audit/list', {})).body)
        .items.filter(event => event.action === 'machine.infrastructure_action');
    expect(await events()).toMatchObject([{ target: { kind: 'machine', id: 'boat-leftover' }, summary: { operation: 'delete' } }]);

    // Missing from a list page can precede the provider's terminal answer.
    omitFromList = final === 'absent';
    const now = Date.now() + HOME_COMPUTE_INVENTORY_PERIOD_MS;
    const pass = (at: number) => runHomeComputeInventoryPass({ homeId, now: at, fetch: nativeFetch, signal: new AbortController().signal });
    await pass(now);
    await expectRow('pending');

    operationStatus = final;
    await pass(now + HOME_COMPUTE_INVENTORY_PERIOD_MS);
    expect(reconciliations).toBe(3);
    expect(cursors).toEqual([null, 'boat-cursor', null, 'boat-cursor', null, 'boat-cursor']);
    expect(headers).toEqual([id]);
    expect(await events()).toHaveLength(1);
    if (final === 'blocked') {
        await expectRow('native_delete_blocked');
        expect(await remove()).toMatchObject(pending);
        expect(headers).toEqual([id, id]);
        await expectRow('pending');
    } else {
        expect((await list(true)).body.inventory).toMatchObject([{ items: [] }]);
    }
});

it('lists only the unrecorded E2B computer bearing this Home and connection mark, across provider pages', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const { providers: [provider] } = await home.read();
    const providerId = provider!.entry.id;
    const managedId = randomUUID();
    await db.managedMachine.create({ data: {
        id: managedId, homeId, custodianAccountId: home.owner.id, admittedActionRequestId: randomUUID(),
        presetId: randomUUID(), presetRevision: 1, admittedInput: {}, launch: {},
        allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } });
    await db.hostedSandboxLease.create({ data: {
        managedMachineId: managedId, accountId: home.owner.id, provider: providerId,
        providerResourceId: 'recorded', resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0,
        status: 'running', fenceToken: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
    } });
    const marks = { 'happier-home-id': homeId, 'happier-compute-connection-id': providerId };
    const recorded = { sandboxID: 'recorded', metadata: { ...marks, 'happier-managed-id': managedId } };
    const unrecorded = { sandboxID: 'unrecorded', metadata: { ...marks, 'happier-managed-id': 'missing-record' } };
    const foreign = { sandboxID: 'other-home', metadata: { ...marks, 'happier-home-id': 'another-home', 'happier-managed-id': 'other-record' } };
    const legacy = { sandboxID: 'legacy', metadata: { 'happier-managed-id': 'legacy-record' } };
    const creating = randomUUID();
    await db.hostedSandboxLease.create({ data: { managedMachineId: creating, accountId: home.owner.id, provider: providerId,
        resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0, status: 'reserved',
        fenceToken: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } });
    const reserved = { sandboxID: 'still-creating', metadata: { ...marks, 'happier-managed-id': creating } };
    let fail = false;
    const pages = vi.fn();
    const startInventory = () => startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', onError: error => { throw error; },
        fetch: async (url, init) => {
            const request = new URL(String(url));
            if (request.pathname !== '/v2/sandboxes' || init?.method === 'POST') return home.web.request(url, init);
            const next = request.searchParams.get('nextToken');
            pages(next);
            if (next && fail) return new Response(null, { status: 500 });
            return next ? Response.json([unrecorded, legacy]) : Response.json([recorded, foreign, reserved],
                { headers: { 'x-next-token': 'second-page' } });
        } });
    const first = startInventory();
    const replica = startInventory();
    workers.push(first, replica);
    await Promise.all([first.settled(), replica.settled()]);
    const route = () => home.owner.post('/v1/home/compute/machines/list', { includeInventory: true });
    const result = await route();
    expect(result.status, result.text).toBe(200);
    expect(result.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ managedId })]));
    expect(result.body.inventory).toEqual([{ providerId, status: 'checked', lastCheckedAt: expect.any(Number),
        items: [{ nativeId: 'unrecorded', managedId: 'missing-record' }] }]);
    expect(pages.mock.calls).toEqual([[null], ['second-page']]);

    await Promise.all([first.stop(), replica.stop()]);
    await db.globalLock.updateMany({ where: { key: `home-compute-inventory:${homeId}` }, data: { expiresAt: new Date(0) } });
    const second = startInventory();
    workers.push(second);
    await second.settled();
    const latest = (await route()).body.inventory;
    expect(latest).toEqual([{ ...result.body.inventory[0], lastCheckedAt: expect.any(Number) }]);
    await second.stop();

    fail = true;
    await db.globalLock.updateMany({ where: { key: `home-compute-inventory:${homeId}` }, data: { expiresAt: new Date(0) } });
    const failingPass = startInventory();
    workers.push(failingPass);
    await failingPass.settled();
    expect((await route()).body.inventory).toEqual([{ ...latest[0], status: 'unavailable' }]);
    expect(pages.mock.calls).toEqual(Array.from({ length: 3 }, () => [[null], ['second-page']]).flat());

    const deletePath = managedMachineActionEndpointPathV1('machines.managed.delete');
    const deletion = { homeId, intent: 'delete', reviewedDependencies: true,
        providerInventory: { providerId, nativeId: 'unrecorded', managedId: 'missing-record' } };
    let current = foreign;
    const providerFetch = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(current));
    vi.stubGlobal('fetch', providerFetch);
    try {
        expect((await (await home.signIn('member')).post(deletePath, deletion)).status).toBe(403);
        expect(providerFetch).not.toHaveBeenCalled();
        const changed = await home.owner.post(deletePath, deletion);
        expect(changed.body, changed.text).toMatchObject({ code: 'inventory_ownership_mismatch' });
        current = { ...reserved, sandboxID: 'unrecorded' };
        const withRecord = await home.owner.post(deletePath, { ...deletion,
            providerInventory: { ...deletion.providerInventory, managedId: creating } });
        expect(withRecord.body, withRecord.text).toMatchObject({ code: 'inventory_resource_recorded' });

        current = unrecorded;
        const artifactId = randomUUID();
        let stored: ApprovalRequestV2 | undefined;
        const executor = createActionExecutor({
            isApprovalExecutionOriginCurrent: async () => true,
            approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
            approvalsGet: async () => stored ?? null,
            sessionSendMessage: async () => ({ status: 'accepted', localId: 'approved-delete' }),
            approvalsUpdate: async ({ request, expectedStatus }) => {
                if (!stored) throw new Error('Missing Delete approval');
                const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
                if (!transition.ok) return transition;
                stored = ApprovalRequestV2Schema.parse(request);
                return { ok: true };
            },
            managedInventoryDelete: async ({ input }) => {
                const effect = await home.owner.post(deletePath, input);
                return effect.status === 200 ? effect.body : { ok: false, errorCode: effect.body.code, error: effect.body.code };
            },
        });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            serverId: 'test-home', serverIdentityId: homeId, runtimeAccountId: home.owner.id, actionRequestId: randomUUID() };
        const beforeApproval = await executor.execute('machines.managed.delete', deletion, { ...context,
            surface: 'agent', authority: 'account_automation',
            defaultSessionId: 'agent-session', defaultSessionMachineId: 'agent-machine',
            actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } });
        expect(beforeApproval, JSON.stringify(beforeApproval)).toMatchObject({ ok: true, result: { artifactId } });
        expect(stored).toMatchObject({ status: 'open' });
        expect(providerFetch).toHaveBeenCalledTimes(2);
        const approved = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
            { ...context, actionRequestId: randomUUID() });
        expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
        expect(providerFetch.mock.calls.map(([url, init]) => [new URL(url).pathname, init?.method])).toEqual([
            ['/sandboxes/unrecorded', 'GET'], ['/sandboxes/unrecorded', 'GET'],
            ['/sandboxes/unrecorded', 'GET'], ['/sandboxes/unrecorded', 'DELETE'],
        ]);
    } finally {
        vi.unstubAllGlobals();
    }
}, 60_000);

it('keeps new-computer size restrictions through a legacy provider edit and offers only approved sizes', async () => {
    const home = await openHome();
    const member = await home.signIn('member');
    expect(await home.connect()).toMatchObject({ status: 200 });
    expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).toContain('small');

    const path = '/v1/home/compute/providers/set';
    const { revision, providers: [{ entry }] } = await home.read();
    const updated = await home.owner.post(path, { expectedRevision: revision, includeProviderPolicy: true,
        providers: [{ ...entry, allowedSizes: ['standard'] }] });
    expect(updated).toMatchObject({ status: 200, body: { providers: [{ entry: { allowedSizes: ['standard'] } }] } });
    expect(updated.body.choices).toContainEqual(expect.objectContaining({ provider: e2b, sizes: ['small', 'standard', 'large', 'xlarge'] }));

    const legacy = await home.read();
    expect(legacy.providers[0]!.entry).not.toHaveProperty('allowedSizes');
    expect(legacy.choices[0]).not.toHaveProperty('sizes');
    expect(await home.owner.post(path, { expectedRevision: legacy.revision,
        providers: [{ ...legacy.providers[0]!.entry, machinesAtOnce: 2 }] })).toMatchObject({ status: 200 });
    const readPolicy = () => home.owner.post('/v1/home/compute/get', { includeProviderPolicy: true });
    const reopened = await readPolicy();
    expect(HomeComputeReadV1Schema.parse(reopened.body).providers[0]!.entry)
        .toMatchObject({ allowedSizes: ['standard'], machinesAtOnce: 2 });
    expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).toEqual(['standard']);
    const calls = home.web.calls.length;
    expect(await pressComputer({ owner: member })).toMatchObject({ status: 409, body: { code: 'home_compute_policy_excluded' } });
    expect(home.web.calls).toHaveLength(calls);

    expect(await home.owner.post(path, { expectedRevision: reopened.body.revision,
        providers: [{ ...reopened.body.providers[0].entry, allowedSizes: ['unknown'] }] })).toMatchObject({
        status: 400, body: { error: 'home_compute_provider_options_invalid' },
    });
    expect(await home.owner.post(path, { expectedRevision: reopened.body.revision,
        providers: [{ ...reopened.body.providers[0].entry, allowedSizes: [] }] })).toMatchObject({ status: 200 });
    expect((await readPolicy()).body.providers[0].entry).not.toHaveProperty('allowedSizes');
    expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).toContain('standard');
    const unrestricted = await readPolicy();
    expect(await home.owner.post(path, { expectedRevision: unrestricted.body.revision,
        providers: [{ ...unrestricted.body.providers[0].entry, allowedSizes: ['small'] }] })).toMatchObject({ status: 200 });
    const allowed = await orderComputer({ ...home, owner: member });
    await allowed.isAt('running');
    expect(home.web.state.created).toBe(1);
}, 60_000);

it('retains a saved size while its provider omits it, and refuses a newly selected unavailable size', async () => {
    const home = await openHome();
    const member = await home.signIn('member');
    expect(await home.connect()).toMatchObject({ status: 200 });
    const path = '/v1/home/compute/providers/set';
    const { revision, providers: [{ entry }] } = await home.read();
    const set = (expectedRevision: number, allowedSizes: string[]) =>
        home.owner.post(path, { expectedRevision, includeProviderPolicy: true, providers: [{ ...entry, allowedSizes }] });
    const saved = await set(revision, ['standard']);
    expect(saved).toMatchObject({ status: 200 });
    const sizes = hostedMachineProvisionerTargets[`${e2b.pluginId}/${e2b.localId}`].sizes!;
    const { standard, large } = sizes;
    // Simulate the bundled provider changing its advertised sizes between an earlier save and this edit.
    delete sizes.standard;
    delete sizes.large;
    try {
        expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).not.toContain('standard');
        expect(await set(saved.body.revision, ['small', 'standard', 'large']))
            .toMatchObject({ status: 400, body: { error: 'home_compute_provider_options_invalid' } });
        expect(await set(saved.body.revision, ['small', 'standard']))
            .toMatchObject({ status: 200, body: { providers: [{ entry: { allowedSizes: ['small', 'standard'] } }] } });
        expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).toEqual(['small']);
    } finally {
        sizes.standard = standard;
        sizes.large = large;
    }
    expect((await member.get(CLOUD_COMPUTER_OFFER_PATH_V1)).body.sizes).toEqual(['small', 'standard']);
}, 60_000);

it('shows Access when the Home only has base limits, and keeps its values when plans decide', async () => {
    const home = await openHome();
    process.env.HAPPIER_SESSION_PINS__MAX = '5';
    process.env.HAPPIER_COMPUTE_ACCESS = JSON.stringify({ who: 'everyone', machinesAtOncePerPerson: 1 });
    expect(await home.read()).toMatchObject({ plansDecide: false, access: { machinesAtOncePerPerson: 1 } });

    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    expect(await home.read()).toMatchObject({ plansDecide: true, access: { machinesAtOncePerPerson: 1 } });
}, 60_000);

it('does not open a plaintext operator key when the Home routes compute credentials to its Broker', async () => {
    process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = 'https://broker.example.test';
    process.env.HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY = 'broker';
    const { connect, read } = await openHome();
    const response = await connect();
    expect(response.status, response.text).toBe(400);
    expect(response.body.error).toBe('invalid_home_input');
    expect((await read()).providers).toEqual([]);
});

it.each(['https://api.happier.dev', 'https://api-alpha.happier.dev'])(
    'reports unavailable provider custody at %s without changing compute settings', async url => {
        const home = await openHome();
        expect((await home.connect()).status).toBe(200);
        const before = await home.read();
        const providerId = before.providers[0]!.entry.id;
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', url);
        const replace = await home.owner.post('/v1/home/compute/providers/key/replace', {
            providerId, key: 'next_e2b_key', expectedRevision: before.revision,
        });
        expect.soft(replace).toMatchObject({ status: 503, body: { errorCode: 'broker_operation_unavailable' } });
        expect.soft(await home.connect()).toMatchObject({ status: 503, body: { errorCode: 'broker_operation_unavailable' } });
        const after = await home.read();
        expect(after.revision).toBe(before.revision);
        expect(after.providers.map(slot => slot.entry.id)).toEqual([providerId]);
    }, 60_000);

it('connects a provider with a key the provider accepts, and never shows the key again', async () => {
    const home = await openHome();
    expect((await home.read()).choices).toContainEqual({ provider: e2b, name: 'E2B', service: { pluginId: e2b.pluginId, localId: 'e2b-account' } });
    const refused = await home.connect({ key: 'e2b_wrong_key' });
    expect(refused).toMatchObject({ status: 400, body: { error: 'home_compute_key_refused' } });
    home.web.state.failure = 500;
    expect(await home.connect()).toMatchObject({ status: 503, body: { error: 'home_compute_provider_unavailable' } });
    home.web.state.failure = undefined;
    expect((await home.read()).providers).toEqual([]);

    const connected = await home.connect();
    expect(connected.status, connected.text).toBe(200);
    expect(HomeComputeReadV1Schema.parse(connected.body).providers).toMatchObject([{ entry: { provider: e2b, state: 'active' }, name: 'E2B', hasKey: true, running: 0, stopped: 0 }]);
    const audit = await home.owner.post('/v1/home/audit/list', {});
    expect(HomeAuditListResultV1Schema.parse(audit.body).items.map(item => item.target?.id)).toContain('HAPPIER_COMPUTE_PROVIDER_KEYS');
    const settings = await home.owner.post('/v1/home/settings/get', {});
    for (const { text } of [refused, connected, audit, settings, await home.owner.post('/v1/home/compute/get', {})]) {
        expect(text).not.toContain('operator_key');
        expect(text).not.toContain('wrong_key');
    }
}, 60_000);

it('keeps the order, state and limits the operator saves, and refuses a second provider that way or from an old page', async () => {
    const home = await openHome();
    await home.connect();
    await home.connect();
    const { revision, providers } = await home.read();
    const [first, second] = providers.map(({ entry }) => entry);
    const next = [{ ...second!, state: 'draining', standardHourUsd: 0.4, monthlySpendUsd: 200 }, { ...first!, machinesAtOnce: 5 }];
    const save = (body: object) => home.owner.post('/v1/home/compute/providers/set', body);
    expect(await save({ expectedRevision: revision, providers: next })).toMatchObject({ status: 200 });
    expect((await home.read()).providers.map(({ entry }) => entry)).toEqual(next);
    expect(await save({ expectedRevision: revision, providers: next })).toMatchObject({ status: 409, body: { error: 'home_settings_revision_conflict' } });
    expect(await save({ expectedRevision: revision + 1, providers: [...next, { id: 'smuggled', provider: e2b, state: 'active' }] })).toMatchObject({ status: 400 });
    // The general settings page can't write around these rules.
    expect(await home.owner.post('/v1/home/settings/set', { expectedRevision: revision + 1, values: { HAPPIER_COMPUTE_PROVIDERS: [] } })).toMatchObject({ status: 400 });
}, 60_000);

it('lets the operator say who may start computers', async () => {
    const home = await openHome();
    const { revision, access } = await home.read();
    expect(access).toEqual({ who: 'everyone' });
    const next = { who: 'everyone', machinesAtOncePerPerson: 2, standardHoursPerPersonPerMonth: 40 };
    expect(await home.owner.post('/v1/home/compute/access/set', { expectedRevision: revision, access: next })).toMatchObject({ status: 200, body: { access: next } });
    expect((await home.read()).access).toEqual(next);
}, 60_000);

it('admits named people and Team members, then applies removal on the next Home computer start', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const person = await home.signIn('member');
    const member = await home.signIn('member');
    const outsider = await home.signIn('member');
    const team = await db.team.create({ data: { name: 'Allowed Team',
        memberships: { create: [{ accountId: member.id, role: 'member' }] } } });
    const save = async (accountIds: string[], teamIds: string[]) => {
        const access = { who: 'selected', accountIds, teamIds, standardHoursPerPersonPerMonth: 10 };
        const { revision } = await home.read();
        expect(await home.owner.post('/v1/home/compute/access/set', { expectedRevision: revision, access }))
            .toMatchObject({ status: 200, body: { access } });
        expect((await home.read()).access).toEqual(access);
    };

    const extraTeams = Array.from({ length: 19 }, () => ({ id: randomUUID(), name: 'Other Team' }));
    await db.team.createMany({ data: extraTeams });
    const readMemberOffer = async (count: number) => {
        await save([person.id], [team.id, ...extraTeams.slice(0, count - 1).map(({ id }) => id)]);
        const { result, summary } = await captureSqlTelemetry(() => member.get(CLOUD_COMPUTER_OFFER_PATH_V1));
        expect(result).toMatchObject({ status: 200, body: { sources: [{ includedMillicredits: 10_000 }] } });
        expect(summary!.sqlCount).toBeGreaterThan(0);
        return summary!.sqlCount;
    };
    await member.get(CLOUD_COMPUTER_OFFER_PATH_V1);
    const queriesAtTwo = await readMemberOffer(2);
    expect(await readMemberOffer(20) - queriesAtTwo).toBe(0);
    expect(await pressComputer({ owner: outsider })).toMatchObject({ status: 409, body: { code: 'acquisition_disabled' } });
    expect(await pressComputer({ owner: member })).toMatchObject({ status: 200 });
    const { managedId, isAt } = await orderComputer({ ...home, owner: person });
    await isAt('running');

    await save([randomUUID()], [team.id, randomUUID()]);
    expect(await person.get(CLOUD_COMPUTER_OFFER_PATH_V1)).toMatchObject({ status: 200, body: { sources: [] } });
    expect(await pressComputer({ owner: person })).toMatchObject({ status: 409, body: { code: 'acquisition_disabled' } });
    const before = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    const renewed = await inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: managedId, now: new Date() }));
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
    await isAt('running');
    expect(await person.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, intent: 'stop', when: 'now', expectedRevision:
            (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision },
    })).toMatchObject({ status: 200 });
    await isAt('hibernated');
    await expect(inTx(tx => reopenHomeComputerInTx(tx, { accountId: person.id, managedMachineId: managedId, now: new Date() })))
        .rejects.toMatchObject({ code: 'acquisition_disabled' });
}, 90_000);

it('returns paid-Team seat refusals only for the current guest and only when requested', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    const guest = await home.signIn('member');
    const unrelated = await home.signIn('member');
    const path = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&teamFundingRefusals=1`;
    const addTeams = async (count: number) => {
        const teams = Array.from({ length: count }, () => ({ id: randomUUID(), name: 'Paid Team', paidSeats: 2 }));
        await db.team.createMany({ data: teams });
        await db.teamMembership.createMany({ data: teams.map(({ id }) => ({ teamId: id, accountId: guest.id, role: 'guest' as const })) });
        return teams;
    };
    const read = async (teams: Awaited<ReturnType<typeof addTeams>>) => {
        const { result, summary } = await captureSqlTelemetry(() => guest.get(path));
        expect(result.status, result.text).toBe(200);
        expect(result.body.sources).toEqual([]);
        expect(result.body.teamFundingRefusals).toEqual(teams.toSorted((a, b) => a.id.localeCompare(b.id))
            .map(({ id, name }) => ({ team: { id, name }, code: 'team_seat_required' })));
        expect(summary!.sqlCount).toBeGreaterThan(0);
        return summary!.sqlCount;
    };
    const two = await addTeams(2);
    await guest.get(path);
    const queriesAtTwo = await read(two);
    expect(await read([...two, ...await addTeams(18)]) - queriesAtTwo).toBe(0);
    expect((await guest.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1)).body).not.toHaveProperty('teamFundingRefusals');
    expect((await unrelated.get(path)).body).not.toHaveProperty('teamFundingRefusals');
    await db.team.update({ where: { id: two[0]!.id }, data: { archivedAt: new Date() } });
    expect((await guest.get(path)).body.teamFundingRefusals).not.toContainEqual(
        expect.objectContaining({ team: expect.objectContaining({ id: two[0]!.id }) }),
    );
}, 60_000);

it('sets and clears the daily limit on the compute revision, including when a provider has no price', async () => {
    const home = await openHome();
    expect(await home.read()).not.toHaveProperty('dailySpendUsd');
    expect((await home.connect()).status).toBe(200);
    const { revision, providers } = await home.read();
    const update = (expectedRevision: number, dailySpendUsd: number | null) =>
        home.owner.post('/v1/home/compute/providers/set', { expectedRevision, dailySpendUsd });
    expect(await update(revision, 2.5)).toMatchObject({ status: 200, body: { revision: revision + 1, dailySpendUsd: 2.5, providers } });
    expect(await home.read()).toMatchObject({ dailySpendUsd: 2.5 });
    expect(await update(revision, null)).toMatchObject({ status: 409, body: { error: 'home_settings_revision_conflict' } });
    expect(await home.owner.post('/v1/home/settings/set', {
        expectedRevision: revision + 1, values: { HAPPIER_COMPUTE_DAILY_SPEND_USD: 3 },
    })).toMatchObject({ status: 400 });
    expect(await update(revision + 1, null)).toMatchObject({ status: 200, body: { revision: revision + 2, providers } });
    expect(await home.read()).not.toHaveProperty('dailySpendUsd');
    const audit = await home.owner.post('/v1/home/audit/list', {});
    expect(HomeAuditListResultV1Schema.parse(audit.body).items.filter(item => item.target?.id === 'HAPPIER_COMPUTE_DAILY_SPEND_USD'))
        .toHaveLength(2);
}, 60_000);

it.each(['admin', 'member'] as const)('refuses every read and write to a Home %s, and asks no provider for them', async role => {
    const home = await openHome();
    await home.connect();
    const { revision, providers } = await home.read();
    const { id } = providers[0]!.entry;
    const other = await home.signIn(role);
    const asked = home.web.calls.length;
    for (const [path, body] of [
        ['get', {}], ['providers/set', { expectedRevision: revision, providers: [] }],
        ['providers/connect', { expectedRevision: revision, provider: e2b, key }],
        ['providers/key/replace', { expectedRevision: revision, providerId: id, key }],
        ['providers/remove', { expectedRevision: revision, providerId: id }],
        ['access/set', { expectedRevision: revision, access: { who: 'nobody' } }],
        ['machines/list', {}], ['machines/stop', { managedId: 'any' }],
    ] as const) expect(await other.post(`/v1/home/compute/${path}`, body), path).toMatchObject({ status: 403, body: { error: 'home_governance_forbidden' } });
    expect(home.web.calls).toHaveLength(asked);
    expect((await home.read()).revision).toBe(revision);
}, 60_000);

it('changes nothing where the deployment sets the providers itself', async () => {
    const home = await openHome();
    process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{ id: 'from-env', provider: e2b, state: 'active' }]);
    expect(await home.read()).toMatchObject({ isDeploymentLocked: true, providers: [{ entry: { id: 'from-env' }, hasKey: false }] });
    expect(await home.connect()).toMatchObject({ status: 409, body: { error: 'home_compute_deployment_locked' } });
}, 60_000);

it('reads operator rates, parked billing and retained failed lease counts without a query per lease', async () => {
    process.env.HAPPIER_SQL_TELEMETRY = '1';
    const home = await openHome();
    process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([
        { id: 'priced', provider: e2b, state: 'active', standardHourUsd: 2 },
        { id: 'unpriced', provider: e2b, state: 'paused' },
    ]);
    const addLeases = (length: number, status: 'failed' | 'hibernated') => db.hostedSandboxLease.createMany({
        data: Array.from({ length }, () => ({
            accountId: home.owner.id, provider: 'priced', managedMachineId: randomUUID(), resourceTier: 'small',
            status, expiresAt: new Date(), endedAt: new Date(), reservedCredits: 1, includedReservedCredits: 1, fenceToken: randomUUID(),
        })),
    });
    const read = async (failedLeaseCount: number) => {
        const { result: answer, summary } = await captureSqlTelemetry(() =>
            home.owner.post('/v1/home/compute/get', { includeProviderPolicy: true, includeOperatorDetails: true }));
        expect(answer.status, answer.text).toBe(200);
        const read = HomeComputeReadV1Schema.parse(answer.body);
        expect(read.providers.find(row => row.entry.id === 'priced')).toMatchObject({ stopped: 1 });
        expect(read.operatorDetails).toMatchObject({
            priced: {
                sizeRates: expect.arrayContaining([{ size: 'small', estimatedHourUsd: 1 }, { size: 'standard', estimatedHourUsd: 2 }]),
                billing: { stoppedBilling: 'not-billed' },
                failedLeaseCount,
            },
            unpriced: { sizeRates: [], failedLeaseCount: 0 },
        });
        return summary!.sqlCount;
    };

    await addLeases(1, 'hibernated');
    await addLeases(2, 'failed');
    // Compare steady-state reads after the first authenticated call on this Home.
    const legacy = await home.owner.post('/v1/home/compute/get', { includeProviderPolicy: true });
    expect(legacy.status, legacy.text).toBe(200);
    expect(legacy.body.providers).toHaveLength(2);
    expect(legacy.body).not.toHaveProperty('operatorDetails');
    const two = await read(2);
    await addLeases(18, 'failed');
    const twenty = await read(20);
    expect(two).toBeGreaterThan(0);
    expect(twenty - two).toBe(0);
}, 60_000);

it('names only the paying Team in the Running list', async () => {
    process.env.HAPPIER_SQL_TELEMETRY = '1';
    process.env.HAPPIER_SQL_TELEMETRY_FINGERPRINTS = '1';
    const home = await openHome();
    const team = await db.team.create({ data: { name: 'Research' } });
    const lease = { accountId: home.owner.id, provider: 'first', resourceTier: 'small', status: 'running',
        expiresAt: new Date(), reservedCredits: 1, includedReservedCredits: 1, fenceToken: randomUUID() };
    await db.hostedSandboxLease.createMany({ data: [
        { ...lease, id: 'z-personal', managedMachineId: 'personal' },
        { ...lease, id: 'y-team', managedMachineId: 'team-funded', teamId: team.id },
    ] });
    const read = async (limit: number) => {
        const { result: response, summary } = await captureSqlTelemetry(() =>
            home.owner.post('/v1/home/compute/machines/list', { limit }));
        expect(response.status, response.text).toBe(200);
        const items = HomeComputeMachinesListResultV1Schema.parse(response.body).items;
        const teamReads = summary!.sqlFingerprints!
            .filter(statement => statement.verb === 'SELECT' && statement.table === 'Team')
            .reduce((count, statement) => count + statement.count, 0);
        return { items: new Map(items.map(row => [row.managedId, row])), teamReads };
    };
    const first = await read(1);
    expect([...first.items.keys()]).toEqual(['personal']);
    expect(first.teamReads).toBe(0);
    const listed = await read(2);
    expect(listed.teamReads).toBe(1);
    expect(listed.items.get('personal')).toMatchObject({ managedId: 'personal' });
    expect(listed.items.get('personal')).not.toHaveProperty('teamName');
    expect(listed.items.get('team-funded')).toMatchObject({ teamName: 'Research' });

    const otherTeams = Array.from({ length: 18 }, (_, index) => ({ id: randomUUID(), name: `Team ${index}` }));
    await db.team.createMany({ data: otherTeams });
    await db.hostedSandboxLease.createMany({ data: otherTeams.map(({ id }, index) => ({
        ...lease, id: `x-${index}`, managedMachineId: id, teamId: id,
    })) });
    const wide = await read(20);
    expect(wide.items.size).toBe(20);
    expect(wide.teamReads).toBe(1);

    await db.team.delete({ where: { id: team.id } });
    const afterDeletion = await read(2);
    expect(afterDeletion.items.get('team-funded')).toMatchObject({ managedId: 'team-funded' });
    expect(afterDeletion.items.get('team-funded')).not.toHaveProperty('teamName');
}, 60_000);

it('lists a new request as starting without offering Stop before allocation', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const managedId = await requestComputer(home);
    expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({ allocation: 'unsubmitted' });
    const listed = await home.owner.post('/v1/home/compute/machines/list', {});
    expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'starting', canStop: false }] } });
    expect(await home.owner.post('/v1/home/compute/machines/stop', { managedId })).toMatchObject({ status: 409 });
}, 60_000);

it('offers Stop while an already bound computer is starting again', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const allowConnect = Promise.withResolvers<void>();
    let restarting = false;
    const { managedId, isAt } = await orderComputer(home, async (url, init) => {
        if (restarting && String(url).endsWith('/connect')) await allowConnect.promise;
        return home.web.request(url, init);
    });
    await isAt('running');
    const stop = () => home.owner.post('/v1/home/compute/machines/stop', { managedId });
    expect(await stop()).toMatchObject({ status: 200 });
    await isAt('hibernated');

    restarting = true;
    try {
        const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const start = await home.owner.post('/v1/machines/managed/controller/admit-control', {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, when: 'now', expectedRevision: intentRevision, intent: 'start' },
        });
        expect(start).toMatchObject({ status: 200 });
        await isAt('reserved');
        const listed = await home.owner.post('/v1/home/compute/machines/list', {});
        expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'starting', canStop: true }] } });
        expect(await stop()).toMatchObject({ status: 200 });
    } finally {
        allowConnect.resolve();
    }
}, 90_000);

it('shows a computer that is on, stops it, and only lets go of the provider or its account once no computer is left', async () => {
    const home = await openHome();
    await home.connect();
    const { managedId, isAt } = await openComputer(home);
    const { revision, providers: [connected] } = await home.read();
    const { id } = connected!.entry;
    expect(connected).toMatchObject({ running: 1, stopped: 0, lastStart: { result: 'started' } });
    const provisioned = await home.web.request('https://api.e2b.app/v2/sandboxes', { headers: { 'x-api-key': key } });
    expect(await provisioned.json()).toEqual([expect.objectContaining({ metadata: {
        'happier-home-id': homeId, 'happier-compute-connection-id': id, 'happier-managed-id': managedId,
    } })]);
    const operator = await home.signIn('owner');
    const listed = HomeComputeMachinesListResultV1Schema.parse((await operator.post('/v1/home/compute/machines/list', {})).body);
    expect(listed).toMatchObject({ items: [{ managedId, accountId: home.owner.id, providerId: id, size: 'small', status: 'running', canStop: true }], nextCursor: null });

    const remove = async () => home.owner.post('/v1/home/compute/providers/remove', { expectedRevision: (await home.read()).revision, providerId: id });
    const replace = async (next: string) => home.owner.post('/v1/home/compute/providers/key/replace', { expectedRevision: revision, providerId: id, key: next });
    expect(await remove()).toMatchObject({ status: 409, body: { error: 'home_compute_provider_has_machines' } });
    // Another account's key works, but the computers there would be out of reach.
    home.web.state.seesNothing = true;
    expect(await replace(key)).toMatchObject({ status: 409, body: { error: 'home_compute_key_other_account' } });
    home.web.state.seesNothing = false;
    home.web.state.acceptedKey = 'e2b_new_key';
    expect(await replace('e2b_new_key')).toMatchObject({ status: 200 });

    // The operator, who has no rights on this computer, stops it with the new key; its person sees who did.
    expect(await operator.post('/v1/home/compute/machines/stop', { managedId })).toMatchObject({ status: 200 });
    await isAt('hibernated');
    expect((await home.read()).providers).toMatchObject([{ running: 0, stopped: 1 }]);
    expect(await db.homeAdministrationEvent.findFirst({ where: { targetId: managedId, action: 'machine.infrastructure_action' }, orderBy: { at: 'desc' } }))
        .toMatchObject({ actorAccountId: operator.id });
    expect(await remove()).toMatchObject({ status: 409, body: { error: 'home_compute_provider_has_machines' } });

    const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    const deleted = await home.owner.post('/v1/machines/managed/controller/admit-control', { action: 'machines.managed.delete', requestId: randomUUID(),
        input: { homeId, managedId, when: 'now', expectedRevision: intentRevision, intent: 'delete', reviewedDependencies: true } });
    expect(deleted.status, deleted.text).toBe(200);
    await isAt('settled');
    expect(await remove()).toMatchObject({ status: 200, body: { providers: [] } });
    expect((await home.connect({ key: 'e2b_new_key' })).body.providers[0].entry.id).not.toBe(id);
}, 90_000);

it('keeps the key while a start is open whose answer got lost, because another account could never say whether that computer exists', async () => {
    const home = await openHome();
    await home.connect();
    home.web.state.losesCreate = true;
    // The provider makes the computer, its answer gets lost, and it can't be asked from then on.
    const { managedId, worker } = await orderComputer(home, async (url, init) => {
        const answer = await home.web.request(url, init);
        if (home.web.state.created > 0) home.web.state.failure = 500;
        return answer;
    });
    const recovery = { reference: managedId, reason: 'e2b_acquisition_unconfirmed', consoleUrl: 'https://e2b.dev/dashboard' };
    await vi.waitFor(async () => {
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({ allocation: 'may-exist' });
        expect(home.web.state.failure).toBe(500);
    }, { timeout: 20_000 });
    await worker.stop();
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).toMatchObject({ status: 'reserved', providerResourceId: null });
    // Supply the worker-owned, persisted result at the storage boundary for the Running projection.
    await db.managedMachine.update({ where: { id: managedId }, data: { recovery } });
    const listed = await home.owner.post('/v1/home/compute/machines/list', {});
    expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'starting', canStop: false }] } });
    expect(listed.body.items[0]).not.toHaveProperty('recovery');
    const withRecovery = await home.owner.post('/v1/home/compute/machines/list', { includeRecovery: true });
    expect(withRecovery.status, withRecovery.text).toBe(200);
    expect(HomeComputeMachinesListResultV1Schema.parse(withRecovery.body).items[0]).toMatchObject({
        managedId, status: 'starting', canStop: false, recovery,
    });
    expect(await home.owner.post('/v1/home/compute/machines/stop', { managedId })).toMatchObject({ status: 409 });

    Object.assign(home.web.state, { failure: undefined, acceptedKey: 'e2b_other_account', seesNothing: true });
    const { revision, providers } = await home.read();
    expect(await home.owner.post('/v1/home/compute/providers/key/replace', { expectedRevision: revision, providerId: providers[0]!.entry.id, key: 'e2b_other_account' }))
        .toMatchObject({ status: 409, body: { error: 'home_compute_provider_has_machines' } });
}, 60_000);

it('keeps the saved key when the replacement cannot inspect a retained computer', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const { managedId, isAt } = await openComputer(home);
    const before = await home.read();
    const nextKey = 'e2b_new_key';
    home.web.state.acceptedKey = nextKey;
    vi.stubGlobal('fetch', ((url, init) => String(url) === 'https://api.e2b.app/sandboxes/sandbox-1'
        ? Promise.resolve(new Response(null, { status: 503 })) : home.web.request(url, init)) satisfies typeof fetch);

    const replaced = await home.owner.post('/v1/home/compute/providers/key/replace', {
        expectedRevision: before.revision, providerId: before.providers[0]!.entry.id, key: nextKey,
    });
    expect(replaced).toMatchObject({ status: 503, body: { error: 'home_compute_provider_unavailable' } });
    expect(await home.read()).toEqual(before);

    home.web.state.acceptedKey = key;
    expect(await home.owner.post('/v1/home/compute/machines/stop', { managedId })).toMatchObject({ status: 200 });
    await isAt('hibernated');
}, 60_000);

it('looks past an unavailable retained computer and requires a present one', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const first = await openComputer(home);
    await first.worker.stop();
    await openComputer(home);
    // The unavailable computer is inspected first, whichever response the older one gives.
    await db.hostedSandboxLease.update({ where: { managedMachineId: first.managedId }, data: { updatedAt: new Date(0) } });
    const { revision, providers: [provider] } = await home.read();
    const nextKey = 'e2b_new_key';
    const replace = () => home.owner.post('/v1/home/compute/providers/key/replace', {
        expectedRevision: revision, providerId: provider!.entry.id, key: nextKey,
    });
    home.web.state.acceptedKey = nextKey;
    vi.stubGlobal('fetch', ((url, init) => String(url) === 'https://api.e2b.app/sandboxes/sandbox-2'
        ? Promise.resolve(new Response(null, { status: 503 })) : home.web.request(url, init)) satisfies typeof fetch);

    home.web.state.seesNothing = true;
    expect(await replace()).toMatchObject({ status: 503, body: { error: 'home_compute_provider_unavailable' } });
    home.web.state.seesNothing = false;
    const replaced = await replace();
    expect(replaced.status).toBe(200);
    expect(HomeComputeReadV1Schema.parse(replaced.body).revision).toBeGreaterThan(revision);
}, 60_000);

it('replaces an accepted key when there are no retained computers', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const { revision, providers: [provider] } = await home.read();
    const nextKey = 'e2b_new_key';
    home.web.state.acceptedKey = nextKey;
    const replaced = await home.owner.post('/v1/home/compute/providers/key/replace', {
        expectedRevision: revision, providerId: provider!.entry.id, key: nextKey,
    });
    expect(replaced.status).toBe(200);
    expect(HomeComputeReadV1Schema.parse(replaced.body).revision).toBeGreaterThan(revision);
}, 60_000);

it.each([
    ['ends a refusal about the key', 'e2b_new_key', undefined],
    ['leaves an unpaid bill standing', key, 'native_billing_required'],
] as const)('%s once the operator saves a new key the provider accepts', async (_case, nextKey, unpaid) => {
    const home = await openHome();
    await home.connect();
    // The provider withdrew the saved key: the next start fails.
    home.web.state.acceptedKey = 'e2b_new_key';
    const { isAt, managedId, worker } = await orderComputer(home);
    await isAt('failed');
    await worker.stop();
    const { revision, providers: [failed] } = await home.read();
    const { id } = failed!.entry;
    expect(failed!.lastStart).toMatchObject({ result: 'failed', code: 'native_authorization_failed' });
    if (unpaid) await inTx(tx => recordHomeProviderRefusalInTx(tx, { provider: id, code: unpaid, at: new Date() }));
    home.web.state.acceptedKey = nextKey;

    const replaced = await home.owner.post('/v1/home/compute/providers/key/replace', { expectedRevision: revision, providerId: id, key: nextKey });
    expect(replaced.status, replaced.text).toBe(200);
    const shown = async () => (await home.read()).providers[0]!.lastStart;
    if (unpaid) expect(await shown()).toMatchObject({ result: 'failed', code: unpaid });
    else {
        expect(await shown()).toBeUndefined();
        // A start that fails with the new key is told again.
        await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: { endedAt: new Date(Date.now() + 1) } });
        expect(await shown()).toMatchObject({ result: 'failed' });
    }
}, 60_000);

it('keeps the guest package refusal on the computer after cleanup and tells the operator', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const { managedId, isAt, worker } = await orderComputer(home, (url, init) =>
        new URL(String(url)).pathname.startsWith('/v1/runtime/guest-cli/payloads/')
            ? Promise.resolve(new Response(null, { status: 404 })) : home.web.request(url, init));
    await isAt('failed');
    const read = async () => {
        const response = await home.owner.post(managedMachineActionEndpointPathV1('machines.managed.get'), { homeId, managedId });
        expect(response.status, response.text).toBe(200);
        return unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(response.body));
    };
    await vi.waitFor(async () => expect(await read()).toMatchObject({
        desired: 'delete', allocation: 'confirmed-absent', homeCreation: { errorCode: 'guest_payload_missing' },
    }));
    expect(home.web.state.created).toBe(1);
    expect(home.web.sandboxes.size).toBe(0);
    expect((await home.read()).providers[0]?.lastStart).toMatchObject({ result: 'failed', code: 'guest_payload_missing' });
    await worker.stop();
}, 60_000);

it('keeps a computer in the list whose provider has not deleted it yet', async () => {
    const home = await openHome();
    await home.connect();
    const { managedId, isAt } = await openComputer(home);
    const control = async (action: string, input: object) => await home.owner.post('/v1/machines/managed/controller/admit-control', { action: `machines.managed.${action}`,
        requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision, ...input } });
    const listed = async () => HomeComputeMachinesListResultV1Schema.parse((await home.owner.post('/v1/home/compute/machines/list', {})).body).items;
    await control('power.set', { intent: 'stop' });
    await isAt('hibernated');
    expect(await listed()).toEqual([]);
    home.web.state.failsWhileDeleting = true;
    expect(await control('delete', { intent: 'delete', reviewedDependencies: true })).toMatchObject({ status: 200 });
    expect(await listed()).toMatchObject([{ managedId, accountId: home.owner.id, status: 'deleting' }]);
    home.web.state.failsWhileDeleting = false;
    await isAt('settled');
    expect(await listed()).toEqual([]);
}, 90_000);

async function seedFundedBrokerComputer(accountId: string) {
    const recoverySecret = randomBytes(32);
    const publicKey = async (seed: Uint8Array) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
    const accountSigningPublicKey = await publicKey(deriveAccountSigningSeedV2(recoverySecret));
    const armId = randomUUID();
    const scheduledFor = Date.now();
    const scope = { v: 1 as const, homeId, accountId, automationId: randomUUID(), templateVersion: 1, presetId: randomUUID() };
    const armingDelegation = await signRestrictedArmingDelegationV1({
        scope: { ...scope, armingGrantId: armId, resources: [], capability: 'restrictedEnrollmentAndFirstRun',
            delegate: { kind: 'home', keyId: armId, mlDsa65Pk: await publicKey(randomBytes(32)) } },
        accountMlDsa65Pk: accountSigningPublicKey, recoverySecret, randomBytes,
    });
    if (!armingDelegation) throw new Error('Expected the Broker computer to have a signed arm');
    const unsigned = { ...scope, armId, brokerId: 'private-broker', accountSigningPublicKey, armingDelegation,
        withdrawalPublicKey: await publicKey(randomBytes(32)), startsAt: scheduledFor, issuedAt: scheduledFor - 1_000,
        home: { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
            endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] },
        triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'once' as const, scheduledAt: scheduledFor } },
        funding: { kind: 'home' as const, size: 'small' as const }, maxLeaseSeconds: 300, setupDigest: `sha256:${'a'.repeat(64)}`,
        envelope: { keyId: 'broker-test', ciphertext: 'AA' } };
    const arm = PrivateProvisionBrokerArmV1Schema.parse({ ...unsigned, accountSignature: encodeBase64(await signInitialAccountMlDsa65Proof(
        createPrivateProvisionBrokerArmSigningInputV1(unsigned), recoverySecret, randomBytes), 'base64url') });
    const { managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
    const row = await db.managedMachine.create({ data: {
        id: managedId, homeId, custodianAccountId: accountId, admittedActionRequestId: randomUUID(), presetId: arm.presetId,
        presetRevision: arm.templateVersion,
        admittedInput: { privateProvisionBroker: { arm, scheduledFor } },
        launch: storeOpaquePresetLaunch({
            contentEncryptionMode: 'e2ee',
            content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40)) },
            recipients: [],
        }),
        allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } });
    await db.hostedSandboxLease.create({ data: { accountId, managedMachineId: row.id, provider: 'broker-provider', resourceTier: resolveSandboxResourceTier('small'),
        reservedCredits: 0, includedReservedCredits: 0, expiresAt: new Date(scheduledFor), fenceToken: randomUUID(), status: 'hibernated' } });
    return row;
}

it('keeps a funded Broker computer under Home control until it is gone', async () => {
    const { owner, signIn } = await openHome();
    const member = await signIn('member');
    const { id } = await seedFundedBrokerComputer(member.id);
    const control = { actorAccountId: member.id, custodianAccountId: member.id };
    const target = { homeId, managedId: id, expectedIntentRevision: 0 };
    const retire = { action: 'machines.managed.retire', input: { ...target, manualResponsibility: true } } as const;
    for (const request of [
        retire,
        { action: 'machines.managed.rebuild', input: { homeId, managedMachineId: id, kind: 'rebuild', expectedRevision: 0, reviewedEffectDigest: 'reviewed-rebuild' } },
        { action: 'machines.managed.controller.update', input: { ...target, controller: null, reviewedPendingEffects: true } },
    ] as const) {
        await expect(admitManagedControl({ ...control, input: { ...request, requestId: randomUUID() } })).rejects.toMatchObject({ code: 'permission_denied' });
    }
    expect(await db.managedMachine.findUniqueOrThrow({ where: { id } })).toMatchObject({ archivedAt: null, intentRevision: 0 });
    const stopped = await owner.post('/v1/home/compute/machines/stop', { managedId: id });
    expect(stopped.status, stopped.text).toBe(200);
    const stoppedRow = await db.managedMachine.findUniqueOrThrow({ where: { id } });
    expect(stoppedRow.desired).toBe('stop');
    await admitManagedControl({ ...control, input: { action: 'machines.managed.delete', requestId: randomUUID(),
        input: { homeId, managedId: id, intent: 'delete', when: 'now', expectedRevision: stoppedRow.intentRevision, reviewedDependencies: true } } });
    const deletingRow = await db.managedMachine.findUniqueOrThrow({ where: { id } });
    expect(deletingRow).toMatchObject({ desired: 'delete', archivedAt: null });
    await db.managedMachine.update({ where: { id }, data: { allocation: 'confirmed-absent' } });
    await admitManagedControl({ ...control, input: { ...retire, input: { ...retire.input, expectedIntentRevision: deletingRow.intentRevision }, requestId: randomUUID() } });
    expect(await db.managedMachine.findUniqueOrThrow({ where: { id } })).toMatchObject({ archivedAt: expect.any(Date) });
}, 60_000);

it('pages sleeping Broker computers with pending Delete into Running', async () => {
    const { owner, signIn } = await openHome();
    const member = await signIn('member');
    const deleting = await seedFundedBrokerComputer(member.id);
    const asleep = await seedFundedBrokerComputer(member.id);
    const running = await seedFundedBrokerComputer(member.id);
    await db.managedMachine.update({ where: { id: deleting.id }, data: { desired: 'delete', desiredWhen: 'now',
        cleanup: { disposition: 'pending', reason: 'delete_requested' } } });
    await db.hostedSandboxLease.update({ where: { managedMachineId: running.id }, data: { status: 'running' } });

    const list = async (cursor?: string | null) => {
        const answer = await owner.post('/v1/home/compute/machines/list', { limit: 1, ...(cursor ? { cursor } : {}) });
        expect(answer.status, answer.text).toBe(200);
        return HomeComputeMachinesListResultV1Schema.parse(answer.body);
    };
    const first = await list();
    expect(first.items).toMatchObject([{ managedId: running.id, status: 'running' }]);
    expect(first.nextCursor).toBeTruthy();
    const second = await list(first.nextCursor);
    expect(second.items).toMatchObject([{ managedId: deleting.id, status: 'deleting' }]);
    expect(second.items.map(item => item.managedId)).not.toContain(asleep.id);
    expect(second.nextCursor).toBeNull();
}, 60_000);

it('wakes pending deletion when the operator replaces a refused key', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const { managedId, isAt, worker } = await openComputer(home);
    const control = async (action: string, input: object) => home.owner.post('/v1/machines/managed/controller/admit-control', {
        action: `machines.managed.${action}`, requestId: randomUUID(),
        input: { homeId, managedId, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision, ...input },
    });
    expect(await control('power.set', { intent: 'stop' })).toMatchObject({ status: 200 });
    await isAt('hibernated');

    home.web.state.acceptedKey = 'e2b_new_key';
    expect(await control('delete', { intent: 'delete', reviewedDependencies: true })).toMatchObject({ status: 200 });
    await worker.settled();
    expect(home.web.sandboxes.size).toBe(1);
    const listed = await home.owner.post('/v1/home/compute/machines/list', {});
    expect(HomeComputeMachinesListResultV1Schema.parse(listed.body).items).toMatchObject([{ managedId, status: 'deleting', canStop: false }]);

    const wake = vi.fn();
    onTestFinished(subscribeHostedPresetWake(wake));
    const { revision, providers } = await home.read();
    const replace = (expectedRevision: number) => home.owner.post('/v1/home/compute/providers/key/replace', {
        expectedRevision, providerId: providers[0]!.entry.id, key: 'e2b_new_key',
    });
    expect(await replace(revision - 1)).toMatchObject({ status: 409, body: { error: 'home_settings_revision_conflict' } });
    expect(wake).not.toHaveBeenCalled();
    expect(await replace(revision)).toMatchObject({ status: 200 });
    expect(wake).toHaveBeenCalledWith({ kind: 'lifecycle' });
    await isAt('settled');
    expect(home.web.sandboxes.size).toBe(0);
}, 60_000);

it('uses a seated member Team provider through start, stop, wake and delete without consuming Team hours', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const guest = await home.signIn('member');
    const outsider = await home.signIn('member');
    const unseated = await home.signIn('member');
    const unseatedTeam = await db.team.create({ data: { name: 'Team without a seat', memberships: { create: [{ accountId: unseated.id, role: 'owner' }] } } });
    const team = await db.team.create({ data: { name: 'Team compute', paidSeats: 2, memberships: { create: [
        { accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }, { accountId: guest.id, role: 'guest' },
    ] } } });
    const teamKey = 'e2b_team_provider_key';
    home.web.state.acceptedKey = teamKey;
    const call = (path: string, input: object = {}, actor = admin) =>
        actor.post('/v1/teams/compute/' + path, { teamId: team.id, ...input });
    expect(await call('get', {}, home.owner)).toMatchObject({ status: 403 });
    expect(await call('get', {}, member)).toMatchObject({ status: 403 });
    const initial = await call('get');
    expect(initial.status).toBe(200);
    const connected = await call('providers/connect', { expectedRevision: initial.body.revision, provider: e2b, key: teamKey });
    expect(connected.status).toBe(200);
    for (const response of [initial, connected]) {
        expect(Object.keys(response.body)).not.toContain('access');
        expect(Object.keys(response.body)).not.toContain('plansDecide');
    }
    const providerId = connected.body.providers[0].entry.id;
    for (const response of [connected, await call('get')]) expect(response.text.includes(teamKey)).toBe(false);

    const pressSavedChoice = await saveComputerChoice({ owner: member }, team.id);
    const policyOfferPath = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&sizePolicyRefusals=1`;
    const homePolicyPath = '/v1/home/compute/providers/set';
    const homeState = await home.read();
    const homeEntry = homeState.providers[0]!.entry;
    const setTeamSizes = (expectedRevision: number, allowedSizes: string[]) => call('providers/set', {
        expectedRevision, includeProviderPolicy: true, providers: [{ ...connected.body.providers[0].entry, allowedSizes }],
    });
    const restrictedTeam = await setTeamSizes(connected.body.revision, ['large']);
    expect(restrictedTeam).toMatchObject({ status: 200, body: { providers: [{ entry: { allowedSizes: ['large'] } }] } });
    const withFallback = await member.get(policyOfferPath);
    expect(withFallback).toMatchObject({ status: 200, body: { sizes: expect.arrayContaining(['small']) } });
    expect(withFallback.body.sizePolicyRefusals ?? []).not.toContainEqual(
        expect.objectContaining({ teamId: team.id, size: 'small' }),
    );
    expect(await home.owner.post(homePolicyPath, { expectedRevision: homeState.revision,
        providers: [{ ...homeEntry, allowedSizes: ['standard'] }] })).toMatchObject({ status: 200 });
    const restrictedOffer = await member.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1);
    expect(restrictedOffer.body.sizes).toEqual(['standard']);
    expect(restrictedOffer.body.sources).toContainEqual(expect.objectContaining({
        team: expect.objectContaining({ id: team.id }), directTeamProviderSizes: ['large'],
    }));
    const callsBeforeStart = home.web.calls.length;
    expect(await pressSavedChoice()).toMatchObject({ status: 409, body: { code: 'team_compute_policy_excluded' } });
    expect(home.web.calls).toHaveLength(callsBeforeStart);
    expect(await db.hostedSandboxLease.count({ where: { accountId: member.id } })).toBe(0);
    expect(restrictedOffer.body).not.toHaveProperty('sizePolicyRefusals');
    expect(await member.get(policyOfferPath)).toMatchObject({ status: 200, body: { sizePolicyRefusals: expect.arrayContaining([
        { size: 'small', teamId: team.id, code: 'team_compute_policy_excluded' },
        { size: 'small', code: 'home_compute_policy_excluded' },
    ]) } });
    expect(((await guest.get(policyOfferPath)).body.sizePolicyRefusals ?? []).some(
        (refusal: { teamId?: string }) => refusal.teamId === team.id,
    )).toBe(false);
    expect(await setTeamSizes(restrictedTeam.body.revision, ['small'])).toMatchObject({ status: 200 });
    expect(await home.owner.post(homePolicyPath, { expectedRevision: (await home.read()).revision,
        providers: [{ ...homeEntry, allowedSizes: [] }] })).toMatchObject({ status: 200 });

    expect(await pressComputer({ owner: outsider }, team.id)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    expect(await pressComputer({ owner: unseated }, unseatedTeam.id)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    expect.soft(await pressComputer({ owner: guest }, team.id)).toMatchObject({ status: 403, body: { code: 'team_seat_required' } });
    expect(await db.hostedSandboxLease.count({ where: { accountId: guest.id } })).toBe(0);
    const offer = (path: string) => member.get(path);
    expect(await offer(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1)).toMatchObject({ status: 200, body: { sources: expect.arrayContaining([
        expect.objectContaining({ team: expect.objectContaining({ id: team.id }), directTeamProviderSizes: expect.arrayContaining(['small']) }),
    ]) } });
    const brokerOffer = await offer(CLOUD_COMPUTER_OFFER_PATH_V1);
    expect(brokerOffer.status).toBe(200);
    expect(brokerOffer.body.sources.find((source: { team?: { id: string } }) => source.team?.id === team.id)).toMatchObject({ team: { id: team.id } });
    expect(brokerOffer.text).not.toContain('directTeamProviderSizes');

    const events: Array<{ path: string; usesTeamKey: boolean }> = [];
    const fetch: typeof globalThis.fetch = async (url, init) => {
        const { origin, pathname } = new URL(String(url));
        const isInventoryRead = pathname === '/v2/sandboxes' && (!init?.method || init.method === 'GET');
        if (origin === 'https://api.e2b.app' && !isInventoryRead) {
            events.push({ path: pathname, usesTeamKey: new Headers(init?.headers).get('x-api-key') === teamKey });
        }
        return await home.web.request(url, init);
    };
    const { managedId, isAt } = await orderComputer({ ...home, owner: member }, fetch, team.id);
    await isAt('running');
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
        .toMatchObject({ accountId: member.id, teamId: team.id, provider: providerId, reservedCredits: 0 });
    const control = async (intent: 'start' | 'stop' | 'delete') => {
        const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const response = await member.post('/v1/machines/managed/controller/admit-control', {
            action: intent === 'delete' ? 'machines.managed.delete' : 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent, when: 'now', expectedRevision: intentRevision,
                ...(intent === 'delete' ? { reviewedDependencies: true } : {}) },
        });
        expect(response.text.includes(teamKey)).toBe(false);
        expect(response.status).toBe(200);
    };
    const remove = async () => call('providers/remove', { expectedRevision: (await call('get')).body.revision, providerId });
    expect(await remove()).toMatchObject({ status: 409, body: { error: 'home_compute_provider_has_machines' } });
    expect(await admin.post('/v1/teams/archive', { v: 1, teamId: team.id })).toMatchObject({
        status: 409, body: { error: 'team_compute_provider_has_machines' },
    });
    expect(await home.owner.post('/v1/home/compute/machines/stop', { managedId })).toMatchObject({ status: 409 });
    home.web.state.seesNothing = true;
    const rejectedKey = 'different_team_provider_account';
    home.web.state.acceptedKey = rejectedKey;
    const replacement = await call('providers/key/replace', { expectedRevision: connected.body.revision, providerId, key: rejectedKey });
    expect(replacement).toMatchObject({ status: 409, body: { error: 'home_compute_key_other_account' } });
    expect(replacement.text).not.toContain(rejectedKey);
    Object.assign(home.web.state, { seesNothing: false, acceptedKey: teamKey });
    await control('stop');
    await isAt('hibernated');
    await control('start');
    await isAt('running');
    await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: { startedAt: new Date(Date.now() - 60_000) } });
    await control('delete');
    await isAt('settled');
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
        .toMatchObject({ teamId: team.id, provider: providerId });
    expect(await remove()).toMatchObject({ status: 200, body: { providers: [] } });
    await db.hostedSandboxLease.delete({ where: { managedMachineId: managedId } });
    const usage = await inTx(tx => readTeamComputerUsageInTx(tx, team.id, new Date()));
    expect(usage.get(member.id)?.teamProvider).toBeGreaterThan(0);
    const quota = await admin.post('/v1/teams/usage', { v: 1, teamId: team.id });
    expect(quota).toMatchObject({ status: 200, body: { members: [{
        accountId: member.id, meters: [], teamProviderStandardHoursThisMonth: expect.any(Number),
    }] } });

    expect((await home.read()).providers.map(({ entry }) => entry.id)).not.toContain(providerId);
    expect(await db.sandboxCreditEntry.count({ where: { accountId: member.id, teamId: team.id, kind: 'adjustment' } })).toBe(0);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(event => event.usesTeamKey)).toBe(true);
}, 90_000);

async function connectTeamProvider(admin: Parameters<typeof pressComputer>[0]['owner'], teamId: string) {
    const connected = await admin.post('/v1/teams/compute/providers/connect', { teamId, expectedRevision: 0, provider: e2b, key });
    expect(connected.status, connected.text).toBe(200);
    return { entry: connected.body.providers[0].entry, revision: connected.body.revision };
}

it('keeps custody of a Team provider computer across Account erasure sweeps during an outage', async () => {
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team with a provider outage',
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const { entry } = await connectTeamProvider(admin, teamId);
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, teamId);
    await isAt('running');
    await worker.stop();
    const { providerResourceId } = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    const remove = async () => admin.post('/v1/teams/compute/providers/remove', {
        teamId, providerId: entry.id, expectedRevision: (await admin.post('/v1/teams/compute/get', { teamId })).body.revision,
    });
    home.web.state.failure = 500;
    const sawProviderSince = (index: number) => home.web.calls.slice(index).some(call => call.endsWith(`/sandboxes/${providerResourceId}`));

    const session = await db.session.create({ data: { accountId: member.id, tag: 'owned', metadata: '{}' } });
    const message = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content: { t: 'plain', v: {} } } });
    const foreign = await db.session.create({ data: { accountId: admin.id, tag: 'foreign', metadata: '{}' } });
    const artifact = await db.artifact.create({ data: {
        id: randomUUID(), accountId: member.id, header: Buffer.from('header'), headerVersion: 1,
        body: Buffer.from('body'), bodyVersion: 1, dataEncryptionKey: Buffer.from('key'),
    } });
    await db.usageReport.create({ data: { accountId: member.id, key: 'test', data: { tokens: { total: 0 }, cost: { total: 0 } } } });
    await db.uploadedFile.create({ data: { accountId: member.id, path: 'erasure-upload' } });
    const removeFile = vi.spyOn(blobFiles, 'deletePublicFile').mockResolvedValue(undefined);
    onTestFinished(() => { removeFile.mockRestore(); });

    const beforeErasure = home.web.calls.length;
    expect(await deleteAccountForErasure({ accountId: member.id }))
        .toMatchObject({ status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId }] });
    expect(sawProviderSince(beforeErasure)).toBe(true);
    expect(await db.session.findUnique({ where: { id: session.id } })).toBeNull();
    expect(await db.sessionMessage.findUnique({ where: { id: message.id } })).toBeNull();
    expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toBeNull();
    expect(await db.usageReport.count({ where: { accountId: member.id } })).toBe(0);
    expect(await db.uploadedFile.count({ where: { accountId: member.id } })).toBe(0);
    expect(removeFile).toHaveBeenCalledWith('erasure-upload');
    expect(await db.session.findUnique({ where: { id: foreign.id } })).toMatchObject({ accountId: admin.id });

    expect(await deleteAccountForErasure({ accountId: member.id,
        actor: { kind: 'home_administration', actorAccountId: home.owner.id },
    })).toMatchObject({ status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId }] });
    const beforeSweep = home.web.calls.length;
    await finishPendingAccountErasures();
    expect(sawProviderSince(beforeSweep)).toBe(true);
    expect(await db.account.findUnique({ where: { id: member.id } })).toMatchObject({ status: 'disabled' });
    expect(await db.managedMachine.findUnique({ where: { id: managedId } })).toMatchObject({ allocation: 'bound' });
    expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } })).toMatchObject({
        teamId, provider: entry.id, status: 'running',
    });
    expect(home.web.sandboxes.has(providerResourceId!)).toBe(true);
    expect(await remove()).toMatchObject({ status: 409, body: { error: 'home_compute_provider_has_machines' } });

    home.web.state.failure = undefined;
    await finishPendingAccountErasures();
    await finishPendingAccountErasures();
    expect(home.web.sandboxes.has(providerResourceId!)).toBe(false);
    expect(await db.account.findUnique({ where: { id: member.id } })).toBeNull();
    expect(await db.managedMachine.findUnique({ where: { id: managedId } })).toBeNull();
    expect(await db.session.findUnique({ where: { id: foreign.id } })).toMatchObject({ accountId: admin.id });
    expect(await remove()).toMatchObject({ status: 200, body: { providers: [] } });
}, 90_000);

it.each(['only member', 'another active admin'] as const)('resumes a Team computer erasure after the provider rejects the key with %s', async (scenario) => {
    const home = await openHome();
    const person = await home.signIn('member');
    const admin = scenario === 'another active admin' ? await home.signIn('member') : null;
    const owner = admin ? await home.signIn('member') : person;
    const { id: teamId } = await db.team.create({ data: {
        name: 'Team with a rejected provider key',
        memberships: { create: [
            { accountId: owner.id, role: 'owner' },
            ...(admin ? [{ accountId: admin.id, role: 'admin' as const }, { accountId: person.id, role: 'member' as const }] : []),
        ] },
    } });
    const { entry } = await connectTeamProvider(owner, teamId);
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: person }, home.web.request, teamId);
    await isAt('running');
    await worker.stop();
    const { providerResourceId } = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    if (admin) {
        // Leave the admin as the only active Team member who can replace the key once erasure starts.
        await db.teamMembership.update({
            where: { teamId_accountId: { teamId, accountId: owner.id } }, data: { status: 'suspended' },
        });
    }

    const nextKey = 'e2b_replacement_key';
    home.web.state.acceptedKey = nextKey;
    expect(await deleteAccountForErasure({ accountId: person.id })).toMatchObject({
        status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId, name: 'Cloud computer' }],
    });
    const account = () => db.account.findUnique({ where: { id: person.id } });
    expect(await account()).toMatchObject({ status: 'disabled' });
    await finishPendingAccountErasures();

    if (admin) {
        expect(await account()).toMatchObject({ status: 'disabled' });
        expect(home.web.sandboxes.has(providerResourceId!)).toBe(true);
        const listed = await admin.post('/v1/teams/compute/machines/list', { teamId });
        expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'deleting' }] } });
        const settings = await admin.post('/v1/teams/compute/get', { teamId });
        expect(settings.status, settings.text).toBe(200);
        const replaced = await admin.post('/v1/teams/compute/providers/key/replace', {
            teamId, providerId: entry.id, expectedRevision: settings.body.revision, key: nextKey,
        });
        expect(replaced.status, replaced.text).toBe(200);
        await finishPendingAccountErasures();
        expect(home.web.sandboxes.has(providerResourceId!)).toBe(false);
    }

    expect(await account()).toBeNull();
    if (!admin) {
        expect(await db.team.findUnique({ where: { id: teamId } })).toBeNull();
        expect(await db.teamComputeProvider.findUnique({ where: { id: entry.id } })).toBeNull();
    }
}, 90_000);

it('continues the erasure sweep after an empty Team cannot be deleted', async () => {
    const home = await openHome();
    const first = 'erasure-sweep-a';
    const second = 'erasure-sweep-b';
    for (const id of [first, second]) {
        await db.team.create({ data: { id, name: id, memberships: { create: { accountId: home.owner.id, role: 'owner' } } } });
        await connectTeamProvider(home.owner, id);
        await db.teamMembership.deleteMany({ where: { teamId: id } });
    }
    await db.$executeRawUnsafe(`
        CREATE TRIGGER "refuse_first_team_delete" BEFORE DELETE ON "Team"
        WHEN OLD."id" = 'erasure-sweep-a'
        BEGIN SELECT RAISE(ABORT, 'fixture Team deletion refused'); END
    `);
    const team = (id: string) => db.team.findUnique({ where: { id } });
    try {
        await expect(finishPendingAccountErasures()).resolves.toBeUndefined();
        expect(await team(first)).not.toBeNull();
        expect(await team(second)).toBeNull();
    } finally {
        await db.$executeRawUnsafe('DROP TRIGGER "refuse_first_team_delete"');
    }
    await finishPendingAccountErasures();
    expect(await team(first)).toBeNull();
});

it.each(['the member is removed', 'the member is at their limit'] as const)('refuses to extend a running Team provider lease when %s', async (cause) => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const team = await db.team.create({ data: { name: 'Team with a running computer', paidSeats: 2, memberships: { create: [
        { accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' },
    ] } }, include: { memberships: { where: { accountId: member.id } } } });
    const { entry, revision } = await connectTeamProvider(admin, team.id);
    let now = new Date();
    const onError = vi.fn();
    const worker = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch: home.web.request, now: () => now, onError });
    workers.push(worker);
    const managedId = await requestComputer({ owner: member }, team.id);
    await vi.waitFor(async () => {
        expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } })).toMatchObject({ status: 'running' });
    }, { timeout: 20_000 });
    await worker.settled();
    const running = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    await db.machine.update({ where: { id: running.enrolledMachineId! },
        data: { active: true, lastActiveAt: now, managedActivityKind: 'busy', managedActivityIdleSince: null } });
    const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    expect(lease).toMatchObject({ provider: entry.id, teamId: team.id });

    if (cause === 'the member is removed') {
        expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
            actorAccountId: admin.id, teamId: team.id, membershipId: team.memberships[0]!.id,
        }))).toMatchObject({ ok: true });
    } else {
        expect(await admin.post('/v1/teams/compute/providers/set', { teamId: team.id, expectedRevision: revision,
            memberLimit: { expectedRevision: 0, standardHoursPerMemberPerMonth: 0 },
        })).toMatchObject({ status: 200, body: { memberLimit: { standardHoursPerMemberPerMonth: 0 } } });
    }
    await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: managedId, now: lease.expiresAt })))
        .rejects.toMatchObject({ code: 'insufficient_credits' });
    now = lease.expiresAt;
    worker.wake();
    await worker.settled();
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).toMatchObject({
        status: 'hibernated', expiresAt: lease.expiresAt, providerResourceId: lease.providerResourceId,
    });
    expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({
        observation: { availability: 'present', power: 'stopped', storage: 'retained' },
    });
    expect(home.web.sandboxes.get(lease.providerResourceId!)).toMatchObject({ state: 'paused' });
}, 60_000);

it('keeps idle Account erasure sweep reads flat as retained Team providers grow', async () => {
    process.env.HAPPIER_SQL_TELEMETRY_FINGERPRINTS = '1';
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const seedStandingTeams = async (count: number) => {
        const teams = Array.from({ length: count }, () => ({ id: randomUUID(), name: 'Team with a standing computer' }));
        const providers = teams.map(({ id: teamId }) => ({
            id: randomUUID(), teamId, position: 0, revision: 1, entry: {}, encryptedSecrets: new Uint8Array([1]),
        }));
        await db.team.createMany({ data: teams });
        await db.teamComputeProvider.createMany({ data: providers });
        await db.hostedSandboxLease.createMany({ data: providers.map(({ id: provider, teamId }) => ({
            accountId, teamId, provider, managedMachineId: randomUUID(), resourceTier: 'small',
            status: 'hibernated', expiresAt: new Date(), reservedCredits: 1, includedReservedCredits: 1,
            fenceToken: randomUUID(),
        })) });
        return providers;
    };
    const measureSweep = async () => {
        const { summary } = await captureSqlTelemetry(finishPendingAccountErasures);
        const queries = summary!.sqlFingerprints!
            .filter(statement => statement.verb === 'SELECT')
            .reduce((count, statement) => count + statement.count, 0);
        return { queries, transactions: summary!.txCount };
    };

    const firstProviders = await seedStandingTeams(2);
    const first = firstProviders[0]!;
    const spare = { ...first, id: randomUUID(), position: 1 };
    await db.teamComputeProvider.create({ data: spare });
    const atTwo = await measureSweep();
    const providers = [...firstProviders, ...await seedStandingTeams(18)];
    const atTwenty = await measureSweep();
    expect(await db.teamComputeProvider.count({ where: { id: { in: providers.map(({ id }) => id) } } })).toBe(20);
    expect({ atTwo, atTwenty }).toEqual({
        atTwo: { queries: 2, transactions: 0 },
        atTwenty: { queries: 2, transactions: 0 },
    });
    expect(await db.teamComputeProvider.findUnique({ where: { id: spare.id } })).not.toBeNull();

    await db.hostedSandboxLease.updateMany({
        where: { teamId: first.teamId, provider: first.id }, data: { status: 'settled' },
    });
    await finishPendingAccountErasures();
    expect(await db.team.findUnique({ where: { id: first.teamId } })).toBeNull();
    expect(await db.teamComputeProvider.count({ where: { teamId: first.teamId } })).toBe(0);
    expect(await db.teamComputeProvider.count({ where: { id: { in: providers.slice(1).map(({ id }) => id) } } })).toBe(19);
});

it('ends an empty Team on the erasure sweep after its former member’s stopped computer is deleted', async () => {
    const { deleteAccountForErasure, finishPendingAccountErasures } = await import('@/app/plugins/data/accountDataErase');
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const team = await db.team.create({ data: { name: 'Team with a former member’s computer',
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] },
    }, include: { memberships: { where: { accountId: member.id } } } });
    const { entry } = await connectTeamProvider(admin, team.id);
    const { managedId, isAt } = await orderComputer({ ...home, owner: member }, home.web.request, team.id);
    await isAt('running');
    const control = async (intent: 'stop' | 'delete') => {
        const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const response = await member.post('/v1/machines/managed/controller/admit-control', {
            action: intent === 'delete' ? 'machines.managed.delete' : 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent, when: 'now', expectedRevision: intentRevision,
                ...(intent === 'delete' ? { reviewedDependencies: true } : {}) },
        });
        expect(response.status, response.text).toBe(200);
    };
    await control('stop');
    await isAt('hibernated');
    expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
        actorAccountId: admin.id, teamId: team.id, membershipId: team.memberships[0]!.id,
    }))).toMatchObject({ ok: true });
    expect(await deleteAccountForErasure({ accountId: admin.id })).toMatchObject({ status: 'deleted' });

    const teamRow = () => db.team.findUnique({ where: { id: team.id }, include: { memberships: true } });
    const providerRow = () => db.teamComputeProvider.findUnique({ where: { id: entry.id }, select: { id: true } });
    await finishPendingAccountErasures();
    expect(await teamRow()).toMatchObject({ memberships: [] });
    expect(await providerRow()).toEqual({ id: entry.id });

    await control('delete');
    await isAt('settled');
    expect(home.web.sandboxes.size).toBe(0);
    await finishPendingAccountErasures();
    expect(await teamRow()).toBeNull();
    expect(await providerRow()).toBeNull();
    expect(await db.account.findUnique({ where: { id: member.id } })).toMatchObject({ status: 'active' });
}, 90_000);

it('keeps an independent revision for the Team member limit, including without providers', async () => {
    const home = await openHome();
    const admin = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team policy', managedDefaults: { userBrowserExtension: 'deny' },
        memberships: { create: { accountId: admin.id, role: 'owner' } } } });
    const setLimit = (expectedRevision: number, standardHoursPerMemberPerMonth: number | null) =>
        admin.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: 0,
            memberLimit: { expectedRevision, standardHoursPerMemberPerMonth } });
    expect(await setLimit(0, 4)).toMatchObject({ status: 200, body: { revision: 0,
        memberLimit: { revision: 1, standardHoursPerMemberPerMonth: 4 } } });
    expect(await setLimit(0, null)).toMatchObject({ status: 409, body: { error: 'home_settings_revision_conflict' } });
    expect(await setLimit(1, null)).toMatchObject({ status: 200, body: { memberLimit: { revision: 2, standardHoursPerMemberPerMonth: null } } });
    expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toMatchObject({ userBrowserExtension: 'deny' });
});

it('applies named Team hours to only that member and keeps a flat policy read', async () => {
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const outsider = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Named Team compute hours',
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const { revision } = await connectTeamProvider(admin, teamId);
    const set = (actor: typeof admin, memberLimit: object) => actor.post('/v1/teams/compute/providers/set', {
        teamId, expectedRevision: revision, memberLimit,
    });
    const read = () => admin.post('/v1/teams/compute/get', { teamId, includeMemberOverrides: true });
    const change = (expectedRevision: number, accountId: string, standardHoursPerMonth?: number | null) => ({
        expectedRevision, memberOverride: { accountId, standardHoursPerMonth },
    });
    expect(await set(admin, { expectedRevision: 0, standardHoursPerMemberPerMonth: 0 })).toMatchObject({ status: 200 });
    expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    const saved = await set(admin, change(1, member.id, 0.25));
    expect(saved.status, saved.text).toBe(200);
    expect(TeamComputeReadV1Schema.parse(saved.body)).toMatchObject({
        memberLimit: { revision: 2, standardHoursPerMemberPerMonth: 0 },
        memberOverrides: { [member.id]: 0.25 },
    });
    expect(await set(admin, change(1, member.id, null))).toMatchObject({ status: 409, body: { error: 'home_settings_revision_conflict' } });
    expect(await set(member, change(2, member.id, null))).toMatchObject({ status: 403 });
    expect(await set(admin, change(2, outsider.id, null))).toMatchObject({ status: 400, body: { error: 'invalid_home_input' } });
    expect((await admin.post('/v1/teams/compute/get', { teamId })).body).not.toHaveProperty('memberOverrides');

    const offer = await member.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1);
    expect(offer.status, offer.text).toBe(200);
    expect(CloudComputerOfferV1Schema.parse(offer.body).sources.find(source => source.team?.id === teamId)?.directTeamProviderSizes).toContain('small');
    expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 200 });
    expect(await pressComputer({ owner: admin }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    expect(await set(admin, change(2, member.id))).toMatchObject({ status: 200, body: { memberOverrides: {} } });
    expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });

    process.env.HAPPIER_SQL_TELEMETRY_FINGERPRINTS = '1';
    const measure = async (count: number, previous: number) => {
        for (let index = previous; index < count; index += 1) {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { teamId, accountId: account.id, role: 'member' } });
            expect(await set(admin, change(3 + index, account.id, null))).toMatchObject({ status: 200 });
        }
        const { result, summary } = await captureSqlTelemetry(read);
        expect(result.status, result.text).toBe(200);
        expect(Object.keys(TeamComputeReadV1Schema.parse(result.body).memberOverrides ?? {})).toHaveLength(count);
        return summary!.sqlFingerprints!.reduce((total, statement) => total + statement.count, 0);
    };
    const atTwo = await measure(2, 0);
    const atTwenty = await measure(20, 2);
    expect(atTwo).toBeGreaterThan(0);
    expect(atTwenty - atTwo).toBe(0);
});

it.each([false, true])('counts member holds across Team providers and offers the right payer (Team plan: %s)', async (hasPlan) => {
    if (hasPlan) process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    else delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Partial Team provider hour', paidSeats: 2,
        managedDefaults: { computeMemberLimit: { revision: 1, standardHoursPerMemberPerMonth: 0.25 } },
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const { entry, revision } = await connectTeamProvider(admin, teamId);
    const second = await admin.post('/v1/teams/compute/providers/connect', { teamId, expectedRevision: revision, provider: e2b, key });
    expect(second.status, second.text).toBe(200);
    const [first, next] = second.body.providers.map((provider: { entry: object }) => provider.entry);
    expect(await admin.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: second.body.revision,
        providers: [{ ...first, machinesAtOnce: 1 }, next] })).toMatchObject({ status: 200 });

    const reserved = await requestComputer({ owner: member }, teamId);
    const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: reserved } });
    expect(lease).toMatchObject({ provider: entry.id, status: 'reserved' });
    expect(lease.expiresAt.getTime() - lease.createdAt.getTime()).toBe(1_800_000);
    expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    const offer = async (actor: typeof member) => {
        const response = await actor.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1);
        expect(response.status, response.text).toBe(200);
        const { sizes, sources } = CloudComputerOfferV1Schema.parse(response.body);
        return { sizes, source: sources.find(source => source.team?.id === teamId) };
    };
    expect.soft(await offer(member)).toMatchObject({ sizes: [], source: { availableMillicredits: 0, directTeamProviderSizes: [] } });
    expect.soft((await offer(admin)).source?.directTeamProviderSizes).toContain('small');
    expect(await pressComputer({ owner: admin }, teamId)).toMatchObject({ status: 200 });

    const homeProvider = await home.connect();
    expect(homeProvider.status, homeProvider.text).toBe(200);
    const atHome = await offer(member);
    expect.soft(atHome.sizes).toContain('small');
    expect.soft(atHome.source?.directTeamProviderSizes ?? []).toEqual([]);
    if (hasPlan) {
        expect(atHome.source?.availableMillicredits).toBeGreaterThan(0);
        const fallback = await requestComputer({ owner: member }, teamId);
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: fallback } }))
            .toMatchObject({ provider: homeProvider.body.providers[0].entry.id, teamId, status: 'reserved' });
    } else {
        expect(atHome.source?.availableMillicredits).toBe(0);
        expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    }
});

it.each(['personal', 'Team'] as const)('reports a paused Home provider before Start with %s hours', async payer => {
    if (payer === 'Team') process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    else delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    const member = await home.signIn('member');
    const team = payer === 'Team' ? await db.team.create({ data: { name: 'Team hours', paidSeats: 1,
        memberships: { create: { accountId: member.id, role: 'owner' } } } }) : undefined;
    expect(await home.connect()).toMatchObject({ status: 200 });
    const { managedId, isAt } = await orderComputer({ ...home, owner: member }, home.web.request, team?.id);
    await isAt('running');
    const readLease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    const power = async (intent: 'start' | 'stop') => member.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, intent, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision },
    });
    expect(await power('stop')).toMatchObject({ status: 200 });
    await isAt('hibernated');
    expect(await home.connect()).toMatchObject({ status: 200 });
    const stopped = await readLease();
    const setState = async (state: 'active' | 'draining' | 'paused') => {
        const { revision, providers } = await home.read();
        expect(await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision,
            providers: providers.map(({ entry }) => entry.id === stopped.provider ? { ...entry, state } : entry) }))
            .toMatchObject({ status: 200 });
    };
    const legacyPath = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&existingManagedId=${encodeURIComponent(managedId)}`;
    const path = `${legacyPath}&existingStartRefusal=1`;
    const readOffer = async () => {
        const response = await member.get(path);
        expect(response.status, response.text).toBe(200);
        return response.body;
    };
    expect(await readOffer()).toMatchObject({ sizes: expect.arrayContaining(['small']) });
    await setState('paused');
    expect.soft(await readOffer()).toMatchObject({ sizes: expect.arrayContaining(['small']), existingStartRefusal: 'acquisition_disabled' });
    expect((await member.get(legacyPath)).body).not.toHaveProperty('existingStartRefusal');
    expect((await home.owner.get(path)).body).not.toHaveProperty('existingStartRefusal');
    expect(await power('start')).toMatchObject({ status: 200 });
    await vi.waitFor(async () => {
        const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        expect(readManagedAdmissionState(machine.admittedInput).refusedStart).toMatchObject({ errorCode: 'acquisition_disabled' });
    });
    expect(await readLease()).toEqual(stopped);
    await setState('active');
    expect(await readOffer()).not.toHaveProperty('existingStartRefusal');
    await setState('draining');
    expect(await readOffer()).not.toHaveProperty('existingStartRefusal');
    expect(await power('start')).toMatchObject({ status: 200 });
    await isAt('running');
    expect(await readLease()).toMatchObject({ provider: stopped.provider, teamId: team?.id ?? null });
}, 90_000);

it('offers a new Team provider computer while the stopped Home computer still needs Team hours', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const [homeProvider] = (await home.read()).providers;
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team with a Home fallback', paidSeats: 2,
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const { entry, revision } = await connectTeamProvider(admin, teamId);
    const setCapacity = (expectedRevision: number, machinesAtOnce: number) => admin.post('/v1/teams/compute/providers/set', {
        teamId, expectedRevision, providers: [{ ...entry, machinesAtOnce }],
    });
    const full = await setCapacity(revision, 1);
    expect(full.status, full.text).toBe(200);
    const first = await requestComputer({ owner: admin }, teamId);
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: first } })).toMatchObject({ provider: entry.id });

    const { managedId, isAt } = await orderComputer({ ...home, owner: member }, home.web.request, teamId, 'xlarge');
    await isAt('running');
    const readLease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    expect(await readLease()).toMatchObject({ teamId, provider: homeProvider!.entry.id, resourceTier: resolveSandboxResourceTier('xlarge') });
    const power = async (intent: 'start' | 'stop') => member.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, intent, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision },
    });
    expect(await power('stop')).toMatchObject({ status: 200 });
    await isAt('hibernated');

    const path = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&existingManagedId=${encodeURIComponent(managedId)}`;
    const readOffer = async () => {
        const response = await member.get(path);
        expect(response.status, response.text).toBe(200);
        return CloudComputerOfferV1Schema.parse(response.body);
    };
    const source = (offer: Awaited<ReturnType<typeof readOffer>>) => offer.sources.find(source => source.team?.id === teamId);
    const remaining = source(await readOffer())?.availableMillicredits;
    expect(remaining).toBeGreaterThan(0);
    const adjust = (credits: number) => db.sandboxCreditEntry.create({ data: {
        key: randomUUID(), accountId: member.id, teamId, kind: 'adjustment', bucket: 'included', credits,
    } });
    await adjust(-remaining!);
    expect(await setCapacity(full.body.revision, 2)).toMatchObject({ status: 200 });
    const offer = await readOffer();
    expect(source(offer)).toMatchObject({ availableMillicredits: 0, directTeamProviderSizes: expect.arrayContaining(['small']) });
    expect.soft(offer.existingTeamFunding).toBe('usedUp');
    await expect(inTx(tx => reopenHomeComputerInTx(tx, { accountId: member.id, managedMachineId: managedId, now: new Date() })))
        .rejects.toMatchObject({ code: 'insufficient_credits' });

    await adjust(1);
    const belowOneSecond = await readOffer();
    expect(source(belowOneSecond)?.availableMillicredits).toBe(1);
    expect.soft(belowOneSecond.existingTeamFunding).toBe('usedUp');
    await expect(inTx(tx => reopenHomeComputerInTx(tx, { accountId: member.id, managedMachineId: managedId, now: new Date() })))
        .rejects.toMatchObject({ code: 'insufficient_credits' });

    await adjust(1);
    const oneSecond = await readOffer();
    expect(source(oneSecond)?.availableMillicredits).toBe(2);
    expect(oneSecond.existingTeamFunding).toBeUndefined();

    await adjust(remaining! - 2);
    expect((await readOffer()).existingTeamFunding).toBeUndefined();
    expect(await power('start')).toMatchObject({ status: 200 });
    await isAt('running');
    expect(await readLease()).toMatchObject({ provider: homeProvider!.entry.id });
}, 90_000);

it('refuses renewal with exhausted Team provider hours and wakes only below the member limit', async () => {
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team hour boundaries',
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const { entry, revision } = await connectTeamProvider(admin, teamId);
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, teamId);
    try {
        await isAt('running');
        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
        const runningAt = new Date();
        await db.hostedSandboxLease.update({ where: { id: lease.id }, data: { startedAt: new Date(runningAt.getTime() - 3_600_000) } });
        await db.team.update({ where: { id: teamId }, data: { managedDefaults: {
            computeMemberLimit: { revision: 1, standardHoursPerMemberPerMonth: 0.25 },
        } } });
        await expect.soft(inTx(tx => areHostedSandboxHoursUsedUpInTx(tx, { managedMachineId: managedId, now: lease.expiresAt })))
            .resolves.toBe(true);
        await expect.soft(inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: managedId, now: lease.expiresAt })))
            .rejects.toMatchObject({ code: 'insufficient_credits' });
        const control = async (intent: 'start' | 'stop') => member.post('/v1/machines/managed/controller/admit-control', {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision },
        });
        expect(await control('stop')).toMatchObject({ status: 200 });
        await isAt('hibernated');
        const now = new Date();
        const usage = await inTx(tx => readTeamComputerUsageInTx(tx, teamId, now, { accountId: member.id }));
        const used = usage.get(member.id)!.teamProvider;
        expect(used).toBeGreaterThan(0);
        const setLimit = async (expectedRevision: number, millicredits: number, providerRevision = revision) => {
            const result = await admin.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: providerRevision, memberLimit: {
                expectedRevision, standardHoursPerMemberPerMonth: millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
            } });
            expect(result).toMatchObject({ status: 200, body: { memberLimit: { revision: expectedRevision + 1 } } });
        };
        await setLimit(1, used);
        const path = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&existingManagedId=${encodeURIComponent(managedId)}`;
        expect(await member.get(path)).toMatchObject({ status: 200, body: { existingTeamFunding: 'usedUp' } });
        const crowded = await requestComputer({ owner: admin }, teamId);
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: crowded } }))
            .toMatchObject({ provider: entry.id });
        const setProvider = (expectedRevision: number, settings: { machinesAtOnce?: number; monthlySpendUsd?: number }) =>
            admin.post('/v1/teams/compute/providers/set', { teamId, expectedRevision, providers: [{ ...entry, ...settings, standardHourUsd: 1 }] });
        expect(await setProvider(revision, { machinesAtOnce: 1, monthlySpendUsd: 0 })).toMatchObject({ status: 200 });
        const wake = () => inTx(tx => reopenHomeComputerInTx(tx, { accountId: member.id, managedMachineId: managedId, now }));
        await expect(wake()).rejects.toMatchObject({ code: 'spend_limit_reached' });
        expect(await setProvider(revision + 1, { machinesAtOnce: 1 })).toMatchObject({ status: 200 });
        const stoppedLease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
        const stoppedMachine = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        await expect.soft(wake()).rejects.toMatchObject({ code: 'insufficient_credits' });
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).toEqual(stoppedLease);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toEqual(stoppedMachine);

        expect(await setProvider(revision + 2, {})).toMatchObject({ status: 200 });
        await setLimit(2, used + 1, revision + 3);
        expect(await control('start')).toMatchObject({ status: 200 });
        await isAt('running');
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
            .toMatchObject({ provider: entry.id, teamId, accountId: member.id, reservedCredits: 0 });
    } finally { await worker.stop(); }
}, 60_000);

it('lets Team admins list, stop and delete a former member’s Team-provider computer', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Provider machines', paidSeats: 2,
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } });
    const otherTeam = await db.team.create({ data: { name: 'Other Team', memberships: { create: { accountId: admin.id, role: 'owner' } } } });
    const { entry, revision } = await connectTeamProvider(admin, teamId);
    expect(await admin.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: revision,
        providers: [{ ...entry, standardHourUsd: 2 }] })).toMatchObject({ status: 200 });
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, teamId);
    try {
        await isAt('running');
        await worker.settled();
        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
        await db.hostedSandboxLease.update({ where: { id: lease.id }, data: { startedAt: new Date(Date.now() - 360_000) } });
        await db.teamMembership.deleteMany({ where: { teamId, accountId: member.id } });
        await db.hostedSandboxLease.create({ data: { accountId: member.id, teamId, managedMachineId: 'home-plan-machine',
            provider: 'home-entry', resourceTier: 'small', reservedCredits: 1_000, includedReservedCredits: 1_000, status: 'reserved', expiresAt: lease.expiresAt, fenceToken: randomUUID() } });
        const machine = (operation: string, input: object = {}, actor = admin, scope = teamId) =>
            actor.post('/v1/teams/compute/machines/' + operation, { teamId: scope, ...input });
        expect(await machine('list', { limit: 1 }, home.owner)).toMatchObject({ status: 403 });
        expect(await machine('list', {}, admin, otherTeam.id)).toMatchObject({ status: 200, body: { items: [] } });
        const listed = await machine('list', { limit: 1 });
        expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, accountId: member.id, size: 'small', status: 'running',
            standardHoursThisMonth: expect.any(Number), estimatedCostUsd: expect.any(Number) }], nextCursor: null } });
        expect(listed.body.items[0].estimatedCostUsd).toBeCloseTo(0.1, 2);
        expect(listed.text).not.toContain('home-plan-machine');
        expect(listed.text).not.toContain('Cloud computer');
        expect(await machine('stop', { managedId }, admin, otherTeam.id)).toMatchObject({ status: 409 });
        expect(await machine('stop', { managedId })).toMatchObject({ status: 200, body: { ok: true } });
        await isAt('hibernated');
        expect(home.web.sandboxes.get(lease.providerResourceId!)).toMatchObject({ state: 'paused' });
        expect(await machine('list')).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'stopped' }] } });
        const remove = () => admin.post('/v1/teams/compute/providers/remove', { teamId, expectedRevision: revision + 1, providerId: entry.id });
        expect(await remove()).toMatchObject({ status: 409 });
        // A Stop pressed on an older page keeps a Delete that the provider hasn't confirmed.
        const { desired } = await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'delete' } });
        expect(await machine('stop', { managedId })).toMatchObject({ status: 409, body: { error: 'home_compute_machine_changed' } });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({ desired });
        expect(await machine('delete', { managedId, reviewedDependencies: true })).toMatchObject({ status: 200, body: { ok: true } });
        await isAt('settled');
        expect(await remove()).toMatchObject({ status: 200 });
    } finally { await worker.stop(); }
}, 60_000);

async function managedNotices(accountId: string) {
    const artifacts = await db.artifact.findMany({ where: { accountId } });
    return artifacts.flatMap(artifact => {
        const bytes = openArtifactStoredContentBytes({ accountId, artifactId: artifact.id,
            field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey });
        const parsed = AccountNoticeArtifactHeaderV1Schema.safeParse(bytes && decodePlainArtifactStoredContent(bytes));
        if (!parsed.success) return [];
        const { source, title } = parsed.data;
        return source.kind === 'host' && source.topic === 'managed_computer' ? [{ ...source, title }] : [];
    });
}

async function noticeCounts(...accountIds: string[]) {
    return await Promise.all(accountIds.map(async id => (await managedNotices(id)).length));
}

it('opens and recovers leftover notices for current Home and Team managers at a fixed SQL cost', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const homeProviderId = (await home.read()).providers[0]!.entry.id;
    const second = await home.signIn('owner');
    const teamOwner = await home.signIn('member');
    const teamAdmin = await home.signIn('member');
    const member = await home.signIn('member');
    const inactive = await home.signIn('owner');
    await db.account.update({ where: { id: inactive.id }, data: { status: 'suspended' } });
    const { id: teamId } = await db.team.create({ data: { name: 'Team inventory',
        memberships: { create: [{ accountId: teamOwner.id, role: 'owner' }, { accountId: teamAdmin.id, role: 'admin' },
            { accountId: member.id, role: 'member' }, { accountId: inactive.id, role: 'admin' }] } } });
    const { entry } = await connectTeamProvider(teamOwner, teamId);
    const counts = () => noticeCounts(home.owner.id, second.id, teamOwner.id, teamAdmin.id, member.id, inactive.id);
    let quantity = 1;
    let fail = true;
    let listReads = 0;
    let generation = 0;
    let now = Date.now();
    const pass = () => runHomeComputeInventoryPass({ homeId, now, signal: new AbortController().signal,
        fetch: async (url, init) => {
            if (new URL(String(url)).pathname !== '/v2/sandboxes') return home.web.request(url, init);
            listReads++;
            if (fail) return new Response(null, { status: 500 });
            return Response.json([homeProviderId, entry.id].flatMap(connectionId => Array.from({ length: quantity }, (_, index) => ({
                sandboxID: `leftover-${generation}-${index}`,
                metadata: { 'happier-home-id': homeId, 'happier-compute-connection-id': connectionId,
                    'happier-managed-id': `missing-${generation}-${index}` },
            }))));
        } }).then(next => { now = next; });
    await pass();
    expect(await counts()).toEqual([0, 0, 0, 0, 0, 0]);

    fail = false;
    await pass();
    expect.soft(await counts()).toEqual([1, 1, 1, 1, 0, 0]);
    expect.soft(await managedNotices(home.owner.id)).toMatchObject([{ cause: 'unmatched_provider_resource',
        target: { kind: 'provider', provider: e2b, serverId: homeId, providerId: homeProviderId } }]);
    expect.soft(await managedNotices(teamOwner.id)).toMatchObject([{ cause: 'unmatched_provider_resource',
        target: { kind: 'provider', provider: e2b, serverId: homeId, providerId: entry.id, teamId } }]);
    quantity = 2;
    const two = await captureSqlTelemetry(pass);
    quantity = 20;
    const twenty = await captureSqlTelemetry(pass);
    expect(two.summary!.sqlCount).toBeGreaterThan(0);
    expect(twenty.summary!.sqlCount).toBe(two.summary!.sqlCount);
    console.info('Leftover inventory SQL statements (2 and 20 per connection)', two.summary!.sqlCount, twenty.summary!.sqlCount);
    expect.soft(await counts()).toEqual([1, 1, 1, 1, 0, 0]);

    fail = true;
    await pass();
    fail = false;
    await pass();
    expect.soft(await counts()).toEqual([1, 1, 1, 1, 0, 0]);
    quantity = 0;
    await pass();
    expect.soft(await counts()).toEqual([1, 1, 1, 1, 0, 0]);
    generation++;
    quantity = 1;
    await pass();
    expect.soft(await counts()).toEqual([2, 2, 2, 2, 0, 0]);
    expect(listReads).toBe(16);

    quantity = 0;
    await pass();
    await db.$executeRawUnsafe(`CREATE TRIGGER fail_one_notice BEFORE INSERT ON SimpleCache
        WHEN substr(NEW.key, 1, length('managed-computer-notice:${home.owner.id}:')) = 'managed-computer-notice:${home.owner.id}:'
        BEGIN SELECT RAISE(ABORT, 'notice sink unavailable'); END`);
    quantity = 1;
    await pass();
    expect(listReads).toBe(20);
    expect(await counts()).toEqual([2, 3, 3, 3, 0, 0]);
}, 60_000);

it('sets the Home monthly payer limit without adding a field to legacy reads', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const { revision } = await home.read();
    const update = await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision, monthlySpendUsd: 0 });
    expect(update.status, update.text).toBe(200);
    expect(await home.read()).not.toHaveProperty('payerSpendLimits');
    const read = await home.owner.post('/v1/home/compute/get', { includePayerSpendLimits: true });
    expect(read).toMatchObject({ status: 200, body: { payerSpendLimits: { monthlySpendUsd: 0 } } });
    expect(await pressComputer(home)).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    await vi.waitFor(async () => expect(await managedNotices(home.owner.id)).toMatchObject([{
        title: 'Monthly cloud limit reached', cause: 'spending_limit', target: { period: 'month', serverId: homeId },
    }]));
    expect(await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision + 1, monthlySpendUsd: null }))
        .toMatchObject({ status: 200, body: { payerSpendLimits: {} } });
    expect(await pressComputer(home)).toMatchObject({ status: 200 });
});

it.each(['dailySpendUsd', 'monthlySpendUsd'] as const)('enforces the Team payer %s across its providers', async window => {
    const home = await openHome();
    const owner = await home.signIn('member');
    const member = await home.signIn('member');
    const otherMember = await home.signIn('member');
    const team = await db.team.create({ data: { name: 'Compute payer',
        memberships: { create: [{ accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' },
            { accountId: otherMember.id, role: 'member' }] } } });
    const outside = await db.team.create({ data: { name: 'Other compute payer', memberships: { create: [{ accountId: owner.id, role: 'owner' }] } } });
    const outsideProvider = await connectTeamProvider(owner, outside.id);
    const { revision } = await connectTeamProvider(owner, team.id);
    const second = await owner.post('/v1/teams/compute/providers/connect', { teamId: team.id, expectedRevision: revision, provider: e2b, key });
    expect(second.status, second.text).toBe(200);
    const entries = TeamComputeReadV1Schema.parse(second.body).providers.map(({ entry }) => ({ ...entry, standardHourUsd: 1 }));
    const saved = await owner.post('/v1/teams/compute/providers/set', { teamId: team.id, expectedRevision: second.body.revision,
        providers: entries, memberLimit: { expectedRevision: 0, payerSpendLimits: { [window]: 1 } } });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body).toMatchObject({ memberLimit: { revision: 1 }, payerSpendLimits: { [window]: 1 } });
    expect((await owner.post('/v1/teams/compute/get', { teamId: team.id })).body).not.toHaveProperty('payerSpendLimits');

    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const spend = (teamId: string, bucket: string, credits: number) => ({
        accountId: member.id, teamId, bucket, credits, key: randomUUID(), kind: 'team_provider_spend', createdAt: today,
    });
    await db.sandboxCreditEntry.createMany({ data: [
        spend(team.id, entries[0]!.id, 500), spend(team.id, entries[1]!.id, 495), { ...spend(outside.id, outsideProvider.entry.id, 1000), settledSpendMilliUsd: 1000n },
    ] });
    const startFirst = await saveComputerChoice({ owner: member }, team.id);
    const startSecond = await saveComputerChoice({ owner: otherMember }, team.id);
    const results = await Promise.all([startFirst(), startSecond()]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(results.find(result => result.status === 409)?.body).toMatchObject({ code: 'spend_limit_reached' });
    const period = window === 'dailySpendUsd' ? 'day' : 'month';
    await vi.waitFor(async () => expect(await managedNotices(owner.id)).toMatchObject([{
        title: period === 'day' ? 'Team’s daily cloud limit reached' : 'Team’s monthly cloud limit reached',
        cause: 'spending_limit', target: { period, serverId: homeId, teamId: team.id },
    }]));
    const managedId = results.find(result => result.status === 200)!.body.machine.id;

    const startsAt = new Date();
    await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: { status: 'running', startedAt: startsAt } });
    await db.sandboxCreditEntry.create({ data: spend(team.id, entries[1]!.id, 5) });
    await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: managedId, now: startsAt })))
        .rejects.toMatchObject({ code: 'spend_limit_reached', spendingLimit: { teamId: team.id, period: window === 'dailySpendUsd' ? 'day' : 'month' } });
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).toMatchObject({ status: 'running' });

    const current = await owner.post('/v1/teams/compute/get', { teamId: team.id, includePayerSpendLimits: true });
    expect(current).toMatchObject({ status: 200, body: { payerSpendLimits: { [window]: 1 } } });
    expect(await owner.post('/v1/teams/compute/providers/set', { teamId: team.id, expectedRevision: current.body.revision,
        memberLimit: { expectedRevision: 0, standardHoursPerMemberPerMonth: 3 } })).toMatchObject({ status: 409 });
    if (window === 'monthlySpendUsd') {
        const refusedAt = async () => {
            const { result, summary } = await captureSqlTelemetry(startSecond);
            expect(result).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
            expect(summary!.sqlCount).toBeGreaterThan(0);
            return summary!.sqlCount;
        };
        const atTwo = await refusedAt();
        await db.teamComputeProvider.createMany({ data: Array.from({ length: 18 }, (_, position) => {
            const id = randomUUID();
            return { id, teamId: team.id, position: position + 2, revision: current.body.revision,
                entry: { ...entries[0]!, id, state: 'paused' }, encryptedSecrets: new Uint8Array() };
        }) });
        expect(await refusedAt() - atTwo).toBe(0);
    }
}, 60_000);

it.each([
    { payer: 'Home', window: 'dailySpendUsd', change: 'remove' },
    { payer: 'Home', window: 'dailySpendUsd', change: 'reprice' },
    { payer: 'Home', window: 'monthlySpendUsd', change: 'remove' },
    { payer: 'Home', window: 'monthlySpendUsd', change: 'reprice' },
    { payer: 'Team', window: 'monthlySpendUsd', change: 'remove' },
    { payer: 'Team', window: 'monthlySpendUsd', change: 'reprice' },
] as const)('applies the $payer $window after a $change of a used provider', async ({ payer, window, change }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2029-01-31T22:30:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });

    const home = await openHome();
    const member = await home.signIn('member');
    const admin = payer === 'Team' ? await home.signIn('member') : home.owner;
    const team = payer === 'Team' ? await db.team.create({ data: { name: 'Compute payer',
        memberships: { create: [{ accountId: admin.id, role: 'owner' }, { accountId: member.id, role: 'member' }] } } }) : undefined;
    const scope = team ? { teamId: team.id } : {};
    const route = team ? '/v1/teams/compute' : '/v1/home/compute';
    const read = async () => {
        const response = await admin.post(route + '/get', scope);
        expect(response.status, response.text).toBe(200);
        return (team ? TeamComputeReadV1Schema : HomeComputeReadV1Schema).parse(response.body);
    };
    for (let i = 0; i < 2; i++) {
        const { revision } = await read();
        const connected = await admin.post(route + '/providers/connect', { ...scope, expectedRevision: revision, provider: e2b, key });
        expect(connected.status, connected.text).toBe(200);
    }
    const { revision, providers } = await read();
    const first = { ...providers[0]!.entry, allowedSizes: ['small'], standardHourUsd: 4 };
    const second = { ...providers[1]!.entry, allowedSizes: ['standard'], standardHourUsd: 0.5 };
    const limits = { [window]: 1 };
    const configured = await admin.post(route + '/providers/set', {
        ...scope, expectedRevision: revision, providers: [first, second],
        ...(team ? { memberLimit: { expectedRevision: 0, payerSpendLimits: limits } } : limits),
    });
    expect(configured.status, configured.text).toBe(200);

    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, team?.id);
    await isAt('running');
    const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    expect(lease.provider).toBe(first.id);

    vi.setSystemTime(new Date('2029-01-31T23:00:00Z'));
    const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    expect(await member.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.delete', requestId: randomUUID(),
        input: { homeId, managedId, when: 'now', expectedRevision: intentRevision, intent: 'delete', reviewedDependencies: true },
    })).toMatchObject({ status: 200 });
    await isAt('settled');
    await worker.stop();
    expect(home.web.sandboxes.has(lease.providerResourceId!)).toBe(false);
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: member.id, bucket: first.id } }))
        .toMatchObject([{ credits: 250, kind: team ? 'team_provider_spend' : 'provider_spend' }]);

    const startSecond = await saveComputerChoice({ owner: member }, team?.id, 'standard');
    expect(await startSecond()).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    const current = await read();
    const edited = change === 'remove'
        ? await admin.post(route + '/providers/remove', { ...scope, expectedRevision: current.revision, providerId: first.id })
        : await admin.post(route + '/providers/set', {
            ...scope, expectedRevision: current.revision, providers: [{ ...first, standardHourUsd: 0.5 }, second],
        });
    expect(edited.status, edited.text).toBe(200);

    const retry = await startSecond();
    if (window === 'dailySpendUsd') {
        expect(retry.status, retry.text).toBe(200);
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: retry.body.machine.id } }))
            .toMatchObject({ provider: second.id });
    } else {
        expect.soft(retry).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });

        vi.setSystemTime(new Date('2029-02-01T00:00:00Z'));
        const nextMonth = await startSecond();
        expect(nextMonth.status, nextMonth.text).toBe(200);
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: nextMonth.body.machine.id } }))
            .toMatchObject({ provider: second.id });
    }
}, 60_000);

it.each(['Home', 'Team'] as const)('keeps the %s installation spent after a rate cut until the UTC month changes', async ownerKind => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2029-01-31T22:30:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });
    delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    const spender = await home.signIn('member');
    const requester = await home.signIn('member');
    const admin = ownerKind === 'Team' ? await home.signIn('member') : home.owner;
    const createTeam = (name: string, memberIds: readonly string[]) => db.team.create({ data: { name, memberships: { create: [
        { accountId: admin.id, role: 'owner' }, ...memberIds.map(accountId => ({ accountId, role: 'member' as const })),
    ] } } });
    const team = ownerKind === 'Team' ? await createTeam('Compute payer', [spender.id, requester.id]) : undefined;
    const scope = team ? { teamId: team.id } : {};
    const route = team ? '/v1/teams/compute' : '/v1/home/compute';
    const read = async () => {
        const response = await admin.post(route + '/get', scope);
        expect(response.status, response.text).toBe(200);
        return (team ? TeamComputeReadV1Schema : HomeComputeReadV1Schema).parse(response.body);
    };
    const connected = await admin.post(route + '/providers/connect', { ...scope, expectedRevision: (await read()).revision, provider: e2b, key });
    expect(connected.status, connected.text).toBe(200);
    const configure = async (standardHourUsd: number) => {
        const { revision, providers } = await read();
        const response = await admin.post(route + '/providers/set', {
            ...scope, expectedRevision: revision, providers: [{ ...providers[0]!.entry, standardHourUsd, monthlySpendUsd: 1 }],
        });
        expect(response.status, response.text).toBe(200);
    };
    await configure(4);

    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: spender }, home.web.request, team?.id);
    await isAt('running');
    vi.setSystemTime(new Date('2029-01-31T23:00:00Z'));
    const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    expect(await spender.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.delete', requestId: randomUUID(),
        input: { homeId, managedId, when: 'now', expectedRevision: intentRevision, intent: 'delete', reviewedDependencies: true },
    })).toMatchObject({ status: 200 });
    await isAt('settled');
    const providerId = (await read()).providers[0]!.entry.id;
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: spender.id, bucket: providerId } }))
        .toMatchObject([{ credits: 250, settledSpendMilliUsd: 1000n }]);

    const start = await saveComputerChoice({ owner: requester }, team?.id);
    const spent = { status: 409, body: { code: 'spend_limit_reached' } };
    expect(await start()).toMatchObject(spent);
    await configure(0.5);
    expect.soft(await start()).toMatchObject(spent);
    await worker.settled();
    expect.soft(home.web.state.created).toBe(1);
    expect.soft(await db.hostedSandboxLease.count({ where: { accountId: requester.id } })).toBe(0);
    expect(await deleteAccountForErasure({ accountId: spender.id })).toMatchObject({ status: 'deleted' });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: spender.id, bucket: providerId } })).toBe(0);
    expect(await start()).toMatchObject(spent);
    await worker.settled();
    expect(home.web.state.created).toBe(1);

    if (team) {
        const second = await createTeam('Another compute payer', [requester.id]);
        const { entry, revision } = await connectTeamProvider(admin, second.id);
        expect(await admin.post('/v1/teams/compute/providers/set', { teamId: second.id, expectedRevision: revision,
            providers: [{ ...entry, standardHourUsd: 0.5, monthlySpendUsd: 1 }] })).toMatchObject({ status: 200 });
        const offer = await requester.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1);
        expect(offer.status, offer.text).toBe(200);
        const sources = CloudComputerOfferV1Schema.parse(offer.body).sources;
        expect.soft(sources.find(source => source.team?.id === team.id)).toBeUndefined();
        expect(sources.find(source => source.team?.id === second.id)?.directTeamProviderSizes).toContain('small');
        expect(await pressComputer({ owner: requester }, second.id)).toMatchObject({ status: 200 });
    }
    vi.setSystemTime(new Date('2029-02-01T00:00:00Z'));
    expect(await start()).toMatchObject({ status: 200 });
}, 60_000);

it('notifies the Home owners once for a refused start at the daily limit', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const second = await home.signIn('owner');
    const member = await home.signIn('member');
    const { revision, providers } = await home.read();
    const updated = await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision, dailySpendUsd: 0,
        providers: providers.map(({ entry }) => ({ ...entry, standardHourUsd: 1 })) });
    expect(updated.status, updated.text).toBe(200);
    const refuse = () => pressComputer({ owner: member });
    expect(await refuse()).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    await vi.waitFor(async () => expect(await noticeCounts(home.owner.id, second.id, member.id)).toEqual([1, 1, 0]));
    expect(await refuse()).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    expect(await noticeCounts(home.owner.id, second.id, member.id)).toEqual([1, 1, 0]);
    expect(await managedNotices(home.owner.id)).toMatchObject([{ cause: 'spending_limit', target: { period: 'day', serverId: homeId } }]);
}, 60_000);

it.each(['wake', 'renewal'] as const)('reports a Home provider monthly limit on a refused %s', async operation => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const member = await home.signIn('member');
    const { managedId, isAt, worker } = await openComputer({ ...home, owner: member });
    const control = async (intent: 'start' | 'stop') => member.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, intent, when: 'now', expectedRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).intentRevision },
    });
    if (operation === 'wake') {
        expect(await control('stop')).toMatchObject({ status: 200 });
        await isAt('hibernated');
    }
    await worker.stop();
    const { revision, providers } = await home.read();
    const { entry } = providers[0]!;
    expect(await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision,
        providers: [{ ...entry, standardHourUsd: 1, monthlySpendUsd: 0 }] })).toMatchObject({ status: 200 });
    if (operation === 'renewal') await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: { expiresAt: new Date() } });
    else expect(await control('start')).toMatchObject({ status: 200 });
    const current = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch: home.web.request, onError: vi.fn() });
    workers.push(current);
    await current.settled();
    await isAt('hibernated');
    await vi.waitFor(async () => expect(await managedNotices(home.owner.id)).toMatchObject([
        { cause: 'spending_limit', target: { period: 'month', serverId: homeId, providerId: entry.id } },
    ]));
    expect(await noticeCounts(member.id)).toEqual([0]);
}, 60_000);

it('keeps count refusals and accepted provider fallbacks out of the Inbox', async () => {
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const member = await home.signIn('member');
    expect((await home.connect()).status).toBe(200);
    const { providers, revision } = await home.read();
    const [monthlyCap, countCap] = providers.map(({ entry }) => entry);
    const configured = await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: revision,
        providers: [{ ...monthlyCap, standardHourUsd: 1, monthlySpendUsd: 0 }, { ...countCap, machinesAtOnce: 1 }] });
    expect(configured.status, configured.text).toBe(200);
    const first = await requestComputer({ owner: member });
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: first } })).toMatchObject({ provider: countCap!.id });
    expect(await pressComputer({ owner: member })).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    expect(await noticeCounts(home.owner.id, member.id)).toEqual([0, 0]);
}, 60_000);

it('notifies the Team provider managers when there is no Home provider for fallback', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    const owner = await home.signIn('member');
    const admin = await home.signIn('member');
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team at its monthly limit', paidSeats: 3,
        memberships: { create: [{ accountId: owner.id, role: 'owner' }, { accountId: admin.id, role: 'admin' },
            { accountId: member.id, role: 'member' }] } } });
    const { entry, revision } = await connectTeamProvider(owner, teamId);
    const saved = await owner.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: revision,
        providers: [{ ...entry, monthlySpendUsd: 0, standardHourUsd: 1 }] });
    expect(saved.status, saved.text).toBe(200);
    expect(await pressComputer({ owner: member }, teamId)).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    await vi.waitFor(async () => expect(await noticeCounts(owner.id, admin.id, member.id, home.owner.id)).toEqual([1, 1, 0, 0]));
    expect(await managedNotices(owner.id)).toMatchObject([
        { cause: 'spending_limit', target: { period: 'month', serverId: homeId, providerId: entry.id, teamId } },
    ]);
}, 60_000);

it.each(['count', 'monthly spend'] as const)('reports existing Team funding independently of the provider %s limit', async limit => {
    delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    expect((await home.connect()).status).toBe(200);
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team provider',
        memberships: { create: { accountId: member.id, role: 'owner' } } } });
    const { entry, revision } = await connectTeamProvider(member, teamId);
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, teamId);
    await isAt('running');
    const setting = limit === 'count' ? { machinesAtOnce: 1 } : { monthlySpendUsd: 0, standardHourUsd: 1 };
    const saved = await member.post('/v1/teams/compute/providers/set', { teamId, expectedRevision: revision, providers: [{ ...entry, ...setting }] });
    expect(saved.status, saved.text).toBe(200);

    const legacy = await member.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1);
    expect(legacy).toMatchObject({ status: 200, body: { sizes: expect.arrayContaining(['small']) } });
    expect(legacy.body.sources.some((source: { team?: { id: string } }) => source.team?.id === teamId)).toBe(false);
    expect(legacy.body).not.toHaveProperty('existingTeamFunding');
    const path = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&existingManagedId=${encodeURIComponent(managedId)}`;
    const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    expect(await member.post('/v1/machines/managed/controller/admit-control', {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, intent: 'stop', when: 'now', expectedRevision: machine.intentRevision },
    })).toMatchObject({ status: 200 });
    await isAt('hibernated');
    await worker.stop();
    if (limit === 'count') {
        expect((await member.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1)).body.sources)
            .toContainEqual(expect.objectContaining({ team: expect.objectContaining({ id: teamId }) }));
        await requestComputer({ owner: member }, teamId);
    }
    await expect(inTx(tx => reopenHomeComputerInTx(tx, { accountId: member.id, managedMachineId: managedId, now: new Date() })))
        .rejects.toMatchObject({ code: 'spend_limit_reached' });
    const existing = await member.get(path);
    expect(existing.status, existing.text).toBe(200);
    expect(CloudComputerOfferV1Schema.parse(existing.body)).toEqual({ ...legacy.body, existingTeamFunding: 'provider' });
    expect((await home.owner.get(path)).body).not.toHaveProperty('existingTeamFunding');
    await db.teamMembership.deleteMany({ where: { teamId, accountId: member.id } });
    expect((await member.get(path)).body).toHaveProperty('existingTeamFunding', 'gone');
}, 60_000);

it('offers and starts a Team provider for seated roles on a Home without plans', async () => {
    delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    const owner = await home.signIn('member');
    const member = await home.signIn('member');
    const guest = await home.signIn('member');
    const outsider = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team without a plan', paidSeats: 0, memberships: { create: [
        { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' }, { accountId: guest.id, role: 'guest' },
    ] } } });
    await db.team.create({ data: { name: 'Another Team', memberships: { create: { accountId: outsider.id, role: 'owner' } } } });
    const { entry } = await connectTeamProvider(owner, teamId);
    for (const actor of [guest, outsider]) {
        expect(await pressComputer({ owner: actor }, teamId)).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    }
    expect(await member.get(DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1)).toMatchObject({ status: 200, body: { sources: expect.arrayContaining([
        expect.objectContaining({ team: expect.objectContaining({ id: teamId }), directTeamProviderSizes: expect.arrayContaining(['small']),
            includedMillicredits: 0, availableMillicredits: 0 }),
    ]) } });
    const { managedId, isAt, worker } = await orderComputer({ ...home, owner: member }, home.web.request, teamId);
    try {
        await isAt('running');
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
            .toMatchObject({ teamId, provider: entry.id, reservedCredits: 0 });
    } finally {
        await worker.stop();
    }
}, 60_000);

it('counts only Home-funded computers against the Home limit per person', async () => {
    delete process.env.HAPPIER_PLANS__CONFIG;
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    process.env.HAPPIER_COMPUTE_ACCESS = JSON.stringify({ who: 'everyone', machinesAtOncePerPerson: 1 });
    const member = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Team with its own provider', paidSeats: 1,
        memberships: { create: { accountId: member.id, role: 'owner' } } } });
    const { entry } = await connectTeamProvider(member, teamId);
    const teamComputer = await requestComputer({ owner: member }, teamId);
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: teamComputer } }))
        .toMatchObject({ provider: entry.id });

    const homeComputer = await requestComputer({ owner: member });
    const [homeProvider] = (await home.read()).providers;
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: homeComputer } }))
        .toMatchObject({ provider: homeProvider!.entry.id });
    expect(await pressComputer({ owner: member })).toMatchObject({
        status: 409, body: { code: CONCURRENT_COMPUTER_LIMIT_REACHED },
    });
}, 60_000);

it('skips unavailable Team entries, tries one next provider, and keeps an unknown create on its original entry', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const owner = await home.signIn('member');
    const { id: teamId } = await db.team.create({ data: { name: 'Ordered Team', paidSeats: 1,
        memberships: { create: { accountId: owner.id, role: 'owner' } } } });
    const post = (path: string, input: object = {}) => owner.post('/v1/teams/compute/' + path, { teamId, ...input });
    type Entry = NonNullable<Awaited<ReturnType<typeof home.read>>['providers'][number]>['entry'];
    const entries: Entry[] = [];
    const read = () => post('get');
    for (const teamKey of ['malformed', 'paused', 'draining', 'limited', 'first', 'second']) {
        home.web.state.acceptedKey = teamKey;
        const connected = await post('providers/connect', { expectedRevision: (await read()).body.revision, provider: e2b, key: teamKey });
        expect(connected.status, connected.text).toBe(200);
        entries.push(connected.body.providers.at(-1).entry);
        expect(connected.text).not.toContain('"key":"' + teamKey + '"');
    }
    const [malformed, paused, draining, limited, first, second] = entries;
    const updated = await post('providers/set', { expectedRevision: (await read()).body.revision, providers: [
        malformed, { ...paused, state: 'paused' }, { ...draining, state: 'draining' },
        { ...limited, monthlySpendUsd: 0, standardHourUsd: 1 }, first, second,
    ] });
    expect(updated.status, updated.text).toBe(200);
    await db.teamComputeProvider.update({ where: { id: malformed!.id }, data: { entry: { state: ['wrong shape'] } } });
    expect(await read()).toMatchObject({ status: 200, body: {
        invalidProviders: [{ id: malformed!.id, code: 'invalid_compute_provider_entry' }],
    } });

    home.web.state.acceptedKey = undefined;
    const refusedKeys = new Set(['first']);
    const attemptedKeys: string[] = [];
    let loseFirstCreate = false;
    const emulate = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const { origin, pathname } = new URL(String(url));
        if (origin === 'https://api.e2b.app') {
            const credential = new Headers(init?.headers).get('x-api-key')!;
            if (pathname === '/v2/sandboxes' && init?.method === 'POST') {
                attemptedKeys.push(credential);
                if (refusedKeys.has(credential)) return new Response(null, { status: 401 });
            }
            if (loseFirstCreate && credential === 'first' && home.web.state.created > 2) return new Response(null, { status: 500 });
        }
        return await home.web.request(url, init);
    };
    const { isAt, managedId, worker } = await orderComputer({ ...home, owner }, emulate, teamId);
    await isAt('running');
    expect(attemptedKeys).toEqual(['first', 'second']);
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
        .toMatchObject({ provider: second!.id, teamId, reservedCredits: 0 });

    refusedKeys.add('second');
    const refusedId = await requestComputer({ owner }, teamId);
    await worker.settled();
    expect(attemptedKeys).toEqual(['first', 'second', 'first', 'second']);
    expect(readManagedAdmissionState((await db.managedMachine.findUniqueOrThrow({ where: { id: refusedId } })).admittedInput).homeCreation)
        .toMatchObject({ errorCode: 'provider_unavailable' });
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: refusedId } }))
        .toMatchObject({ provider: second!.id, teamId, status: 'failed', settledCredits: 0 });

    refusedKeys.clear();
    loseFirstCreate = true;
    home.web.state.losesCreate = true;
    const uncertainId = await requestComputer({ owner }, teamId);
    await vi.waitFor(async () => {
        expect(attemptedKeys.at(-1)).toBe('first');
        expect(home.web.state.losesCreate).toBe(false);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: uncertainId } })).toMatchObject({ allocation: 'may-exist' });
    }, { timeout: 20_000 });
    await worker.stop();
    expect(attemptedKeys.slice(4)).toEqual(['first']);
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: uncertainId } }))
        .toMatchObject({ provider: first!.id, teamId, reservedCredits: 0, status: 'reserved' });
}, 90_000);

it('names a Team size refusal to a person the Home access leaves out', async () => {
    const home = await openHome();
    expect(await home.connect()).toMatchObject({ status: 200 });
    const owner = await home.signIn('member');
    const team = await db.team.create({ data: { name: 'Sized Team', memberships: { create: [{ accountId: owner.id, role: 'owner' }] } } });
    const { revision, entry } = await connectTeamProvider(owner, team.id);
    const saved = await owner.post('/v1/teams/compute/providers/set', { teamId: team.id, expectedRevision: revision, includeProviderPolicy: true,
        providers: [{ ...entry, allowedSizes: ['small'] }] });
    expect(saved.status, saved.text).toBe(200);
    const read = async () => (await owner.get(`${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&sizePolicyRefusals=1`)).body.sizePolicyRefusals;
    const access = async (value: object) => expect(await home.owner.post('/v1/home/compute/access/set',
        { expectedRevision: (await home.read()).revision, access: value })).toMatchObject({ status: 200 });
    const homeEntry = (await home.read()).providers[0]!.entry;
    expect(await home.owner.post('/v1/home/compute/providers/set', { expectedRevision: (await home.read()).revision,
        includeProviderPolicy: true, providers: [{ ...homeEntry, allowedSizes: ['small'] }] })).toMatchObject({ status: 200 });
    const refusal = { size: 'standard', teamId: team.id, code: 'team_compute_policy_excluded' };
    await access({ who: 'nobody' });
    expect(await read()).toContainEqual(refusal);
    const start = await saveComputerChoice({ owner }, team.id, 'standard');
    await access({ who: 'selected', accountIds: [] });
    expect(await start()).toMatchObject({ status: 409, body: { code: 'team_compute_policy_excluded' } });
    expect(await read()).toContainEqual(refusal);
}, 90_000);
