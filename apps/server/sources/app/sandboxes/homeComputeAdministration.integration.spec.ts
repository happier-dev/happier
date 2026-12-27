import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { HomeAuditListResultV1Schema, HomeComputeMachinesListResultV1Schema, HomeComputeReadV1Schema } from '@happier-dev/protocol/home/governance';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createPrivateProvisionBrokerArmSigningInputV1, derivePrivateProvisionBrokerIdsV1, PrivateProvisionBrokerArmV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { registerHomeSettingsRoutes } from '@/app/api/routes/home/homeSettingsRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { admitManagedControl } from '@/app/machines/managed/managedMutations';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { recordHomeProviderRefusalInTx } from './homeComputeProviders';
import { resolveSandboxResourceTier } from './sandboxLedger';
import { registerHomeComputeRoutes } from './registerHomeComputeRoutes';

const homeId = `srv_${'h'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'home-compute-admin-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => { vi.unstubAllGlobals(); try { await harness?.close(); } finally { restoreEnv(initialEnv); } });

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
        const post = async (url: string, payload: object) => {
            let answer: { status: number; body: any; text: string } | undefined;
            await withAuthenticatedTestApp(app => {
                machinesRoutes(app);
                registerHomeComputeRoutes(app);
                registerHomeSettingsRoutes(app, { authEmailDelivery: { deliver: async () => { throw new Error('No mail here'); } } as never });
            }, async app => {
                const response = await app.inject({ method: 'POST', url, payload,
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
                answer = { status: response.statusCode, body: response.json(), text: response.body };
            }, { authentication: 'real' });
            return answer!;
        };
        return { id, post };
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

async function requestComputer({ owner }: Awaited<ReturnType<typeof openHome>>): Promise<string> {
    const presetId = randomUUID();
    const saved = await owner.post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: owner.id },
        contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small' } } }, recipients: [] });
    expect(saved.status, saved.text).toBe(200);
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const requestId = randomUUID();
    const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
    const originalActionEnvelope = { v: 1 as const, requestId, input };
    const pressed = await owner.post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope });
    expect(pressed.status, pressed.text).toBe(200);
    return pressed.body.machine.id;
}

async function orderComputer(home: Awaited<ReturnType<typeof openHome>>, fetch: typeof globalThis.fetch = home.web.request) {
    const onError = vi.fn();
    const worker = startHostedPresetWorker({ redisEnabled: false, serverRole: 'all', fetch, onError });
    onTestFinished(() => worker.stop());
    const managedId = await requestComputer(home);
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

it('shows Access when the Home only has base limits, and keeps its values when plans decide', async () => {
    const home = await openHome();
    process.env.HAPPIER_SESSION_PINS__MAX = '5';
    process.env.HAPPIER_COMPUTE_ACCESS = JSON.stringify({ who: 'everyone', machinesAtOncePerPerson: 1 });
    expect(await home.read()).toMatchObject({ plansDecide: false, access: { machinesAtOncePerPerson: 1 } });

    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    expect(await home.read()).toMatchObject({ plansDecide: true, access: { machinesAtOncePerPerson: 1 } });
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
    await vi.waitFor(async () => { expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({ allocation: 'may-exist' });
        expect(home.web.state.failure).toBe(500); }, { timeout: 20_000 });
    await worker.stop();
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).toMatchObject({ status: 'reserved', providerResourceId: null });
    const listed = await home.owner.post('/v1/home/compute/machines/list', {});
    expect(listed).toMatchObject({ status: 200, body: { items: [{ managedId, status: 'starting', canStop: false }] } });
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
