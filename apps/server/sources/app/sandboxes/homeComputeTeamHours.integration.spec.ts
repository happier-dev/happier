import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AccountPlanResponseV1Schema, HAPPIER_CLOUD_PLANS_CONFIG_V1, TeamUsageResponseV1Schema } from '@happier-dev/protocol';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { CLOUD_COMPUTER_OFFER_PATH_V1, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableMonitoring } from '@/app/api/utils/enableMonitoring';
import { adjustPrepaidCreditsInTx, readPrepaidBalanceInTx } from '@/app/plans/creditLedgerFacade';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { registerTeamRoutes } from '@/app/teams/registerTeamRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readCloudComputerOfferInTx } from './cloudComputerOffer';
import { readHomeCompute } from './homeComputeAdministration';
import {
    beginHostedSandboxLeaseInTx, extendHostedSandboxLeaseInTx, readSandboxWalletInTx, recordSandboxCreditEntryInTx,
    reserveHostedSandboxLeaseInTx, settleHostedSandboxLeaseInTx,
} from './sandboxLedger';

function computeEnv(rates: Record<string, number>, plansConfig?: 'cloud') {
    const providers = Object.entries(rates).map(([id, standardHourUsd]): HomeComputeProviderV1 => ({
        id, standardHourUsd, state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
    }));
    return {
        HAPPIER_PLANS__CONFIG: plansConfig,
        HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }),
        HAPPIER_COMPUTE_PROVIDERS: JSON.stringify(providers),
        HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify(Object.fromEntries(providers.map(({ id }) => [id, 'test-key']))),
    };
}

const rates = { personal: 2, amber: 3, violet: 4 };
const teamEnv = computeEnv(rates, 'cloud');
let harness: LightSqliteHarness | undefined;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'home-compute-team-hours-', initEncrypt: true, env: { ...teamEnv, HAPPIER_SQL_TELEMETRY: '1' },
    });
}, 120_000);
afterAll(async () => { await harness?.close(); });

async function start(input: Pick<Parameters<typeof reserveHostedSandboxLeaseInTx>[1], 'accountId' | 'teamId' | 'provider' | 'now' | 'env' | 'suppliedByTeam'>) {
    return await inTx(async tx => {
        const lease = await reserveHostedSandboxLeaseInTx(tx, {
            ...input, managedMachineId: randomUUID(), resourceTier: 'large_4vcpu_8gb',
        });
        await beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken, startedAt: input.now,
            providerResourceId: lease.managedMachineId, resource: { sandboxId: lease.managedMachineId },
        });
        return lease;
    });
}

async function settle(lease: Awaited<ReturnType<typeof start>>, endedAt: Date, status: 'settled' | 'hibernated' = 'settled') {
    return await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt, status }));
}

async function operatorView(env: NodeJS.ProcessEnv, now: Date) {
    const operator = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const answer = await readHomeCompute({ actorAccountId: operator.id, env, revision: 0, now });
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    return answer.result.providers;
}

it.each(['included', 'purchased'] as const)('does not credit a wallet when measured provider spend uses the %s bucket', async bucket => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const env = computeEnv({ [bucket]: 2 });
    const now = new Date('2029-03-02T00:00:00Z');
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId, kind: bucket, credits: 1000, createdAt: now }));
    const lease = await start({ accountId, provider: bucket, now, env });
    const endedAt = new Date('2029-03-02T00:15:00Z');
    expect(await settle(lease, endedAt)).toMatchObject({ settledCredits: 250 });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, {
        key: randomUUID(), accountId, kind: 'refund', bucket, credits: -125, createdAt: endedAt,
    }));

    const readAt = new Date('2029-03-04T00:00:00Z');
    const { wallet, paid } = await inTx(async tx => ({
        wallet: await readSandboxWalletInTx(tx, { accountId, teamId: null }, { kind: 'disabled' }, readAt),
        paid: await readPrepaidBalanceInTx(tx, { meter: 'sandbox_credits', accountId }, readAt),
    }));
    expect.soft(wallet).toMatchObject({
        availableIncluded: bucket === 'included' ? 625 : 0,
        availablePurchased: bucket === 'purchased' ? 625 : 0,
    });
    expect.soft(paid).toBe(bucket === 'purchased' ? 625 : 0);
    expect(await operatorView(env, readAt)).toMatchObject([{ entry: { id: bucket }, standardHoursThisMonth: 0.25 }]);
});

it('shows the paid seat hours in Plans and keeps prepaid hours in the personal wallet', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'plus', planSource: 'admin' } });
    const { id: proId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro', planSource: 'admin' } });
    const { id: teamId } = await db.team.create({ data: { name: 'Paid seat hours', paidSeats: 2, memberships: {
        create: [{ accountId, role: 'member' }],
    } } });
    const app = createAuthenticatedTestApp();
    registerAccountPlanRoute(app);
    const plan = async (id: string) => {
        const response = await app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1', headers: { 'x-test-user-id': id } });
        expect(response.statusCode, response.body).toBe(200);
        return AccountPlanResponseV1Schema.parse(response.json());
    };
    const balances = (included: number, available: number, purchased: number) => ({
        sandboxIncludedMillicredits: included, sandboxAvailableMillicredits: available, sandboxPurchasedMillicredits: purchased,
    });
    const sources = async (now: Date) => Object.fromEntries(
        (await inTx(tx => readCloudComputerOfferInTx(tx, accountId, now))).sources
            .map(({ team, availableMillicredits }) => [team?.id ?? 'personal', availableMillicredits]),
    );
    const startedAt = new Date('2029-03-02T00:00:00Z');
    const stoppedAt = new Date('2029-03-02T00:15:00Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        vi.setSystemTime(startedAt);
        const unused = await plan(accountId);
        expect(unused).toMatchObject({ plan: { via: 'team' }, limits: { cloudComputerHoursPerMonth: 30 } });
        expect(await sources(startedAt)).toEqual({ [teamId]: 30_000 });
        expect.soft(unused.quota?.live, 'unused Team seat').toMatchObject(balances(30_000, 30_000, 0));

        const teamComputer = await start({ accountId, teamId, provider: 'amber', now: startedAt });
        expect(await sources(startedAt)).toEqual({ [teamId]: 29_000 });
        expect.soft((await plan(accountId)).quota?.live, 'Team hold').toMatchObject(balances(29_000, 29_000, 0));

        vi.setSystemTime(stoppedAt);
        expect(await settle(teamComputer, stoppedAt)).toMatchObject({ settledCredits: 250 });
        await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId, key: randomUUID(), amount: 10_000 }));
        expect(await sources(stoppedAt)).toEqual({ personal: 10_000, [teamId]: 29_750 });
        expect.soft((await plan(accountId)).quota?.live, 'settled Team use and personal prepaid credit')
            .toMatchObject(balances(29_750, 39_750, 10_000));

        const personalComputer = await start({ accountId, provider: 'personal', now: stoppedAt });
        expect(await sources(stoppedAt)).toEqual({ personal: 9_000, [teamId]: 29_750 });
        expect.soft((await plan(accountId)).quota?.live, 'personal prepaid hold')
            .toMatchObject(balances(29_750, 38_750, 10_000));

        const pro = await plan(proId);
        expect(pro).toMatchObject({ plan: { via: 'account' }, limits: { cloudComputerHoursPerMonth: 30 } });
        expect(pro.quota?.live).toMatchObject(balances(30_000, 30_000, 0));

        const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
            ...config,
            plans: config.plans.map(tier => tier.id === config.teams?.limitsFromPlanId
                ? { ...tier, limits: { ...tier.limits, cloudComputerHoursPerMonth: 0 } }
                : tier),
        }));
        const noSeatHours = await plan(accountId);
        expect(noSeatHours).toMatchObject({ plan: { via: 'team' }, limits: { cloudComputerHoursPerMonth: 0 } });
        expect(await sources(stoppedAt)).toEqual({ personal: 9_000 });
        expect(noSeatHours.quota?.live).toMatchObject({ sandboxAvailableMillicredits: 9_000, sandboxPurchasedMillicredits: 10_000 });
        expect(noSeatHours.quota?.live).not.toHaveProperty('sandboxIncludedMillicredits');
        await settle(personalComputer, new Date('2029-03-02T00:16:00Z'));
    } finally {
        vi.unstubAllEnvs();
        vi.useRealTimers();
        await app.close();
    }
});

it('shows no Team plan hours when only the person has included cloud hours', async () => {
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const plans = config.plans.map(tier => {
        if (tier.id === config.teams?.limitsFromPlanId) return { ...tier, limits: { ...tier.limits, cloudComputerHoursPerMonth: 0 } };
        if (tier.id === 'plus') return { ...tier, limits: { ...tier.limits, cloudComputerHoursPerMonth: 5 } };
        return tier;
    });
    const homeId = `srv_${'h'.repeat(32)}`;
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({ ...config, plans }));
    const app = createAuthenticatedTestApp();
    try {
        await machinesRoutes(app);
        registerAccountPlanRoute(app);
        registerTeamRoutes(app, process.env);
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'plus', planSource: 'admin' } });
        const { id: teamId } = await db.team.create({ data: { name: 'Team without cloud hours', paidSeats: 2, memberships: {
            create: [{ accountId, role: 'owner' }],
        } } });
        const headers = { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' };
        const plan = await app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1', headers });
        expect(plan.statusCode, plan.body).toBe(200);
        const planView = AccountPlanResponseV1Schema.parse(plan.json());
        expect(planView).toMatchObject({ plan: { via: 'team' }, limits: { cloudComputerHoursPerMonth: 0 } });
        expect.soft(planView.quota?.live).toMatchObject({ sandboxAvailableMillicredits: 0 });
        expect.soft(planView.quota?.live).not.toHaveProperty('sandboxIncludedMillicredits');

        const usage = await app.inject({ method: 'POST', url: '/v1/teams/usage', headers, payload: { v: 1, teamId } });
        expect(usage.statusCode, usage.body).toBe(200);
        expect(TeamUsageResponseV1Schema.parse(usage.json()).members).toEqual([]);

        const offer = async () => {
            const response = await app.inject({ method: 'GET', url: CLOUD_COMPUTER_OFFER_PATH_V1, headers });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const personalHours = await offer();
        expect(personalHours.sources).toEqual([{ includedMillicredits: 5_000, availableMillicredits: 5_000 }]);

        const id = randomUUID();
        const saved = await app.inject({ method: 'POST', url: '/v1/machines/presets/create', headers, payload: {
            homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small', teamId } } },
        } });
        expect(saved.statusCode, saved.body).toBe(200);
        const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
        const input = { selection: { kind: 'preset', homeId, id, revision } };
        const requestId = randomUUID();
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        const admission = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit', headers, payload: {
            input, requestId, continuationPresent: false, originalActionEnvelope,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
        } });
        expect(admission.statusCode, admission.body).toBe(409);
        expect(admission.json()).toMatchObject({ code: 'insufficient_credits' });
        expect(await db.hostedSandboxLease.count({ where: { accountId } })).toBe(0);
        expect(await offer()).toEqual(personalHours);
    } finally {
        vi.unstubAllEnvs();
        await app.close();
    }
});

it('keeps three sources and each UTC month separate when a member leaves a Team with an active computer', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro', planSource: 'admin' } });
    const makeTeam = async (name: string) => {
        const { id: ownerId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: teamId } = await db.team.create({ data: { name, paidSeats: 2, memberships: {
            create: [{ accountId: ownerId, role: 'owner' }, { accountId, role: 'member' }],
        } } });
        const { id: adminId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: guestId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [{ teamId, accountId: adminId, role: 'admin' }, { teamId, accountId: guestId, role: 'guest' }] });
        return { ownerId, adminId, guestId, teamId };
    };
    const amber = await makeTeam('Amber');
    const violet = await makeTeam('Violet');
    const may = (time: string) => new Date(`2029-05-31T${time}Z`);
    const june = (time: string) => new Date(`2029-06-01T${time}Z`);
    const memberView = async (now: Date) => Object.fromEntries(
        (await inTx(tx => readCloudComputerOfferInTx(tx, accountId, now))).sources
            .map(({ team, availableMillicredits }) => [team?.id ?? 'personal', availableMillicredits]),
    );

    const personal = await start({ accountId, provider: 'personal', now: may('22:00:00') });
    await settle(personal, may('22:06:00'));
    const overnight = await start({ accountId, teamId: amber.teamId, provider: 'amber', now: may('23:36:00') });
    expect(await memberView(may('23:59:00'))).toEqual({ personal: 29_900, [amber.teamId]: 29_000, [violet.teamId]: 30_000 });

    const other = await start({ accountId, teamId: violet.teamId, provider: 'violet', now: june('00:01:00') });
    expect(await memberView(june('00:15:00'))).toEqual({ personal: 30_000, [amber.teamId]: 29_400, [violet.teamId]: 29_000 });
    expect(await operatorView(teamEnv, june('00:15:00'))).toMatchObject([
        { running: 0, standardHoursThisMonth: 0 },
        { running: 1, standardHoursThisMonth: 0.25 },
        { running: 1, standardHoursThisMonth: 0.234 },
    ]);

    expect(await inTx(tx => removeTeamMemberForActorInTx(tx, { teamId: amber.teamId, actorAccountId: accountId })))
        .toMatchObject({ ok: true, value: { status: 'removed' } });
    expect(await db.hostedSandboxLease.findUnique({ where: { id: overnight.id } })).toMatchObject({ status: 'running', teamId: amber.teamId });
    await settle(other, june('00:19:00'));
    await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: overnight.managedMachineId, now: june('00:36:00') })))
        .rejects.toMatchObject({ code: 'insufficient_credits' });
    await settle(overnight, june('00:36:00'), 'hibernated');
    expect(await memberView(june('00:37:00'))).toEqual({ personal: 30_000, [violet.teamId]: 29_700 });

    const entries = await db.sandboxCreditEntry.findMany({
        where: { accountId, kind: 'adjustment' }, orderBy: { createdAt: 'asc' }, select: { teamId: true, createdAt: true, credits: true },
    });
    expect(entries.map(({ teamId, createdAt, credits }) => [teamId, createdAt.toISOString().slice(0, 7), credits])).toEqual([
        [null, '2029-05', -100], [amber.teamId, '2029-05', -400], [amber.teamId, '2029-06', -600], [violet.teamId, '2029-06', -300],
    ]);
    const mayProviders = await operatorView(teamEnv, may('23:59:00'));
    const juneProviders = await operatorView(teamEnv, june('00:37:00'));
    const hours = (view: typeof mayProviders) => view.map(row => row.standardHoursThisMonth);
    const priced = (view: typeof mayProviders) => view.map(row => row.standardHoursThisMonth * row.entry.standardHourUsd!);
    expect(hours(mayProviders)).toEqual([0.1, 0.4, 0]);
    expect(hours(juneProviders)).toEqual([0, 0.6, 0.3]);
    expect(priced(mayProviders).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1.40);
    expect(priced(juneProviders).reduce((sum, value) => sum + value, 0)).toBeCloseTo(3.00);

    // An owner of one Team who works in the other: a computer that still runs, and one on their own hours.
    const colleague = amber.ownerId;
    await db.teamMembership.create({ data: { teamId: violet.teamId, accountId: colleague, role: 'member' } });
    await db.account.update({ where: { id: colleague }, data: { plan: 'pro', planSource: 'admin' } });
    const running = await start({ accountId: colleague, teamId: violet.teamId, provider: 'violet', now: june('00:25:00') });
    const private_ = await start({ accountId: colleague, provider: 'personal', now: june('00:25:00') });

    const app = createAuthenticatedTestApp();
    registerTeamRoutes(app, teamEnv);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        vi.setSystemTime(june('00:37:00'));
        const usage = (actor: string, teamId: string) => app.inject({
            method: 'POST', url: '/v1/teams/usage', headers: { 'x-test-user-id': actor }, payload: { v: 1, teamId },
        });
        for (const team of [amber, violet]) expect((await usage(team.guestId, team.teamId)).statusCode).toBe(403);
        expect((await usage(amber.ownerId, violet.teamId)).statusCode).toBe(403);
        expect((await usage(violet.ownerId, amber.teamId)).statusCode).toBe(404);
        expect((await usage(accountId, amber.teamId)).statusCode).toBe(404);
        expect((await usage(accountId, violet.teamId)).statusCode).toBe(403);
        const cloud = (millicredits: number) => [{ metric: 'sandbox_credits', reserved: 0, settled: millicredits }];
        const expected = [
            // Only June's part of the night, also for somebody who has left.
            { team: amber, members: [{ accountId, meters: cloud(600) }] },
            { team: violet, members: [{ accountId, meters: cloud(300) }, { accountId: colleague, meters: cloud(200) }] },
        ];
        for (const { team, members } of expected) for (const reader of [team.ownerId, team.adminId]) {
            const response = await usage(reader, team.teamId);
            expect(response.statusCode, response.body).toBe(200);
            const view = TeamUsageResponseV1Schema.parse(response.json());
            expect(view.quota.period).toBe('2029-06');
            expect(view.members).toHaveLength(members.length);
            expect(view.members).toEqual(expect.arrayContaining(members));
            for (const lease of [personal, overnight, other, running, private_]) expect(response.body).not.toContain(lease.managedMachineId);
            expect(response.body).not.toContain((team === amber ? violet : amber).teamId);
        }
    } finally {
        vi.useRealTimers();
        await app.close();
    }
});

it('shows Team admins cost estimates only for priced Team provider hours, with constant SQL count', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: teamId } = await db.team.create({ data: { name: 'Team provider costs', paidSeats: 50, memberships: {
        create: [{ accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' }],
    } } });
    const [first, second, unpriced] = [randomUUID(), randomUUID(), randomUUID()] as const;
    await db.teamComputeProvider.createMany({ data: [
        { id: first, standardHourUsd: 3 }, { id: second, standardHourUsd: 6 }, { id: unpriced },
    ].map(({ id, standardHourUsd }, position) => ({
        id, teamId, position, revision: 1, encryptedSecrets: new Uint8Array(),
        entry: { id, standardHourUsd, state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } },
    })) });

    const started = new Date('2029-06-02T10:00:00Z');
    const now = new Date('2029-06-02T10:30:00Z');
    const ownProvider = (accountId: string, provider: string) => start({ accountId, teamId, provider, now: started, suppliedByTeam: true });
    const included = await start({ accountId: member.id, teamId, provider: 'personal', now: started });
    await settle(included, now);
    const priced = await ownProvider(member.id, first);
    await settle(priced, now);
    const running = await ownProvider(member.id, second);

    const app = createAuthenticatedTestApp();
    enableMonitoring(app);
    registerTeamRoutes(app, teamEnv);
    const usage = (actor: string) => app.inject({
        method: 'POST', url: '/v1/teams/usage', headers: { 'x-test-user-id': actor }, payload: { v: 1, teamId },
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    async function read() {
        const result = await usage(owner.id);
        expect(result.statusCode, result.body).toBe(200);
        const stats = result.headers['x-happier-sql-stats'];
        const sql = /^orm=\d+;sql=(\d+);tx=\d+$/u.exec(String(stats));
        if (!sql) throw new Error(`Missing or malformed SQL telemetry: ${String(stats)}`);
        return { body: TeamUsageResponseV1Schema.parse(result.json()), sqlCount: Number(sql[1]), text: result.body };
    }
    try {
        expect((await usage(member.id)).statusCode).toBe(403);
        const small = await read();
        expect.soft(small.body.members).toEqual([{
            accountId: member.id,
            meters: [{ metric: 'sandbox_credits', reserved: 0, settled: 500 }],
            teamProviderStandardHoursThisMonth: 1,
            teamProviderEstimatedCostUsdThisMonth: 4.5,
        }]);
        for (const lease of [included, priced, running]) expect(small.text).not.toContain(lease.managedMachineId);

        const others = Array.from({ length: 48 }, () => ({ id: randomUUID(), encryptionMode: 'plain' }));
        await db.account.createMany({ data: others });
        await db.teamMembership.createMany({ data: others.map(({ id: accountId }) => ({ teamId, accountId, role: 'member' })) });
        for (const { id } of others) {
            await ownProvider(id, first);
            await ownProvider(id, unpriced);
        }
        const large = await read();
        expect(large.body.members).toHaveLength(49);
        expect(large.body.members.find(row => row.accountId === others[0]!.id)).toEqual({
            accountId: others[0]!.id, meters: [], teamProviderStandardHoursThisMonth: 1,
        });
        expect(small.sqlCount).toBeGreaterThan(0);
        expect(large.sqlCount).toBe(small.sqlCount);
    } finally {
        vi.useRealTimers();
        await app.close();
    }
});
