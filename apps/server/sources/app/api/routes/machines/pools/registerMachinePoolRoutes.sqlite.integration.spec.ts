import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { getMachineSocketRoom } from "@/app/api/socketRooms";
import { ensureOtherComputerSignInInTx } from "@/app/auth/accountSignIns";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { countScopedTeamMachinePoolsInTx } from "@/app/machines/pools/machinePoolService";
import { databaseQueryDurationHistogram } from "@/app/monitoring/metrics/databaseDriverMetrics";
import { MachinePoolListOutputV1Schema, MachinePoolResolveResultV1Schema } from "@happier-dev/protocol/machines/pools/v1";
import { plainPrivateLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

const readLabel = (value: string) => ({ kind: "available", label: { content: { t: "plain", v: value }, recipientEnvelope: null } });
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import { createAuthenticatedTestApp } from "../../../testkit/sqliteFastify";
import { registerMachinePoolRoutes } from "./registerMachinePoolRoutes";

const accountId = "pool-http-owner";
const otherAccountId = "pool-http-other";
const machineId = "pool-http-machine";
const fallbackMachineId = "pool-http-fallback";
const foreignMachineId = "pool-http-foreign";
const poolId = "72ca3a14-59d7-4aef-bcd3-589a84605545";

const headers = { "x-test-user-id": accountId };
const otherHeaders = { "x-test-user-id": otherAccountId };

/**
 * Socket.IO is the only genuine system boundary faked here: everything below the route — the
 * Machine Pool domain service, its transaction, the selector and SQLite persistence — is real.
 */
function presenceOf(connectedMachineIds: readonly string[]): MachineDaemonPresenceSocketServer {
    return {
        in: () => ({
            fetchSockets: async () => connectedMachineIds.map((connectedId) => ({
                data: { clientType: "machine-scoped", userId: accountId, machineId: connectedId },
            })),
        }),
    };
}

async function withPoolRoutes(
    run: (app: ReturnType<typeof createAuthenticatedTestApp>) => Promise<void>,
    io: MachineDaemonPresenceSocketServer = presenceOf([machineId]),
    authentication: "fixture" | "real" = "fixture",
): Promise<void> {
    const app = createAuthenticatedTestApp({ authentication });
    registerMachinePoolRoutes(app, { io });
    await app.ready();
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

async function seedAccounts(): Promise<void> {
    await db.account.createMany({
        data: [
            { id: accountId, publicKey: null, encryptionMode: "plain" },
            { id: otherAccountId, publicKey: null, encryptionMode: "plain" },
        ],
    });
    await db.machine.createMany({
        data: [
            { id: machineId, accountId, metadata: "{}", active: false },
            { id: fallbackMachineId, accountId, metadata: "{}", active: false },
            { id: foreignMachineId, accountId: otherAccountId, metadata: "{}", active: false },
        ],
    });
}

async function countOwnerChanges(): Promise<number> {
    return await db.accountChange.count({ where: { accountId, kind: "machinePool" } });
}

describe("Machine Pool HTTP routes (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-machine-pool-http-", initAuth: true,
            env: { METRICS_ENABLED: '1' } });
    }, 120_000);

    afterAll(async () => await harness.close());

    afterEach(async () => {
        delete process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machinePoolMember.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('keeps saved limits when an older App saves other Pool changes', async () => {
        await seedAccounts();
        await withPoolRoutes(async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: {
                poolId, name: plainPrivateLabel('Initial Pool'), members: [],
                maximumCpuBusyPercent: 75, minimumFreeMemoryPercent: 20,
            } });
            expect(created.statusCode).toBe(200);
            const saved = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers, payload: {
                poolId, name: plainPrivateLabel('Renamed Pool'), members: [], expectedRevision: 0,
            } });
            expect(saved.statusCode).toBe(200);
            expect(await db.machinePool.findUniqueOrThrow({ where: { id: poolId } }))
                .toMatchObject({ maximumCpuBusyPercent: 75, minimumFreeMemoryPercent: 20, revision: 1 });
        });
    });

    it('clears limits on explicit null even when the remaining Pool definition is identical', async () => {
        await seedAccounts();
        await withPoolRoutes(async app => {
            const definition = { poolId, name: plainPrivateLabel('Builders'), members: [] };
            const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: {
                ...definition, maximumCpuBusyPercent: 1, minimumFreeMemoryPercent: 100,
            } });
            expect(created.statusCode).toBe(200);
            const saved = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers, payload: {
                ...definition, expectedRevision: 0, maximumCpuBusyPercent: null, minimumFreeMemoryPercent: null,
            } });
            expect(saved.statusCode).toBe(200);
            expect(await db.machinePool.findUniqueOrThrow({ where: { id: poolId } }))
                .toMatchObject({ maximumCpuBusyPercent: null, minimumFreeMemoryPercent: null, revision: 1 });
        });
    });

    it('refuses non-integer or out-of-range percentages on both writes', async () => {
        await seedAccounts();
        await withPoolRoutes(async app => {
            const definition = { poolId, name: plainPrivateLabel('Builders'), members: [] };
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: definition })).statusCode).toBe(200);
            for (const field of ['maximumCpuBusyPercent', 'minimumFreeMemoryPercent']) {
                for (const value of [0, 101, 2.5, '20']) {
                    for (const operation of ['create', 'update']) {
                        const payload = {
                            ...definition, [field]: value, ...(operation === 'update' ? { expectedRevision: 0 } : {}),
                        };
                        const result = await app.inject({ method: 'POST', url: '/v1/machines/pools/' + operation, headers, payload });
                        expect(result.statusCode).toBe(400);
                    }
                }
            }
        });
    });

    it('projects Pool load limits only when the App asks for them', async () => {
        await seedAccounts();
        await withPoolRoutes(async app => {
            const accept = 'application/json; happier-pool-load-limits=1';
            const projectedHeaders = { ...headers, accept };
            const list = (requestHeaders: typeof headers) => app.inject({ method: 'POST',
                url: '/v1/machines/pools/list', headers: requestHeaders, payload: {} });
            expect((await list(projectedHeaders)).json()).toEqual({ pools: [], loadLimitsSupported: true });
            const definition = { poolId, name: plainPrivateLabel('Builders'), members: [] };
            const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create',
                headers: projectedHeaders, payload: definition });
            expect(created.statusCode).toBe(200);
            expect(created.json().pool).toMatchObject({ maximumCpuBusyPercent: null, minimumFreeMemoryPercent: null });
            const updated = await app.inject({ method: 'POST', url: '/v1/machines/pools/update',
                headers: projectedHeaders, payload: { ...definition, expectedRevision: 0,
                    maximumCpuBusyPercent: 75, minimumFreeMemoryPercent: 20 } });
            expect(updated.statusCode).toBe(200);
            const limits = { maximumCpuBusyPercent: 75, minimumFreeMemoryPercent: 20 };
            expect(updated.json().pool).toMatchObject(limits);
            expect((await list(projectedHeaders)).json()).toMatchObject({ pools: [{ pool: limits }], loadLimitsSupported: true });
            const get = (requestHeaders: typeof headers) => app.inject({ method: 'POST', url: '/v1/machines/pools/get',
                headers: requestHeaders, payload: { poolId } });
            expect((await get(projectedHeaders)).json().pool).toMatchObject(limits);
            const legacyView = (await get(headers)).json();
            expect(legacyView.pool).not.toHaveProperty('maximumCpuBusyPercent');
            expect(legacyView.pool).not.toHaveProperty('minimumFreeMemoryPercent');
            expect((await list(headers)).json()).toEqual({ pools: [legacyView] });
        });
    });

    it('includes saved limits in the same list queries for Pools of two and twenty computers', async () => {
        await seedAccounts();
        const extra = Array.from({ length: 18 }, (_, index) => `load-limit-computer-${index}`);
        await db.machine.createMany({ data: extra.map(id => ({ id, accountId, metadata: '{}', active: false })) });
        await withPoolRoutes(async app => {
            const read = (accept?: string) => app.inject({ method: 'POST', url: '/v1/machines/pools/list', payload: {},
                headers: { ...headers, ...(accept ? { accept } : {}) } });
            const statements = async () => {
                const metric = await databaseQueryDurationHistogram.get();
                return metric.values.find(sample => sample.metricName === `${metric.name}_count`)?.value ?? 0;
            };
            const queryCount = async (count: number, accept?: string) => {
                const before = await statements();
                const response = await read(accept);
                const queries = (await statements()) - before;
                expect(response.statusCode).toBe(200);
                expect(response.json().pools[0].pool.members).toHaveLength(count);
                return queries;
            };
            let first = 0;
            for (const [index, count] of [2, 20].entries()) {
                const computers = [machineId, fallbackMachineId, ...extra].slice(0, count);
                const saved = await app.inject({ method: 'POST', url: '/v1/machines/pools/' + (index ? 'update' : 'create'), headers, payload: {
                    poolId, name: plainPrivateLabel('Builders'), members: computers.map(id => ({ machineId: id, priorityTier: 0, enabled: true })),
                    maximumCpuBusyPercent: 75, ...(index ? { expectedRevision: 0 } : {}),
                } });
                expect(saved.statusCode, saved.body).toBe(200);
                const legacyCount = await queryCount(count);
                const projectedCount = await queryCount(count, 'application/json; happier-pool-load-limits=1');
                expect(projectedCount - legacyCount).toBe(0);
                if (index === 0) first = projectedCount;
                else expect(projectedCount - first).toBe(0);
            }
        }, presenceOf([machineId, fallbackMachineId, ...extra]));
    });

    it('filters selected Team pools and withdraws access without changing the global inventory', async () => {
        await seedAccounts();
        const selectedTeam = await db.team.create({ data: { name: 'Selected Team' } });
        const foreignTeam = await db.team.create({ data: { name: 'Other Team' } });
        for (const teamId of [selectedTeam.id, foreignTeam.id]) await db.teamMembership.createMany({ data: [
            { teamId, accountId, role: 'admin' },
            { teamId, accountId: otherAccountId, role: 'member' },
        ] });
        const foreignPoolId = '589396c1-a343-4d42-83e6-27d90bbc2e16';
        const privatePoolId = 'fe09f4cd-3b5f-43db-a981-963c8bdbe542';
        await withPoolRoutes(async app => {
            for (const [id, teamId] of [[poolId, selectedTeam.id], [foreignPoolId, foreignTeam.id]]) {
                const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: {
                    poolId: id, name: plainPrivateLabel('Team builders'), audience: { kind: 'team', teamId },
                    members: [{ machineId, priorityTier: 0, enabled: true }],
                } });
                expect(created.statusCode).toBe(200);
            }
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers: otherHeaders, payload: {
                poolId: privatePoolId, name: plainPrivateLabel('Private builders'), audience: { kind: 'private' }, members: [],
            } })).statusCode).toBe(200);
            const globalBefore = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} });
            expect(globalBefore.statusCode).toBe(200);
            expect(globalBefore.json().pools.map((view: { pool: { id: string } }) => view.pool.id).sort())
                .toEqual([poolId, foreignPoolId, privatePoolId].sort());
            const ownerBefore = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers, payload: {} });
            expect(ownerBefore.statusCode).toBe(200);

            const selected = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders,
                payload: { sharedWithTeamId: selectedTeam.id } });
            expect(selected.statusCode).toBe(200);
            expect(selected.json()).toMatchObject({ pools: [{ pool: { id: poolId, members: [] }, sharedWithTeamScope: 'team',
                access: { canManage: false, canResolve: false, canViewMembers: false } }] });
            expect(selected.json().pools).toHaveLength(1);
            expect(selected.body).not.toContain(machineId);
            const foreign = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders,
                payload: { sharedWithTeamId: foreignTeam.id } });
            expect(foreign.statusCode).toBe(200);
            expect(foreign.json()).toMatchObject({ pools: [{ pool: { id: foreignPoolId }, sharedWithTeamScope: 'team' }] });
            expect(foreign.json().pools).toHaveLength(1);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} })).json())
                .toEqual(globalBefore.json());

            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: selectedTeam.id, accountId: otherAccountId } } });
            const refused = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders,
                payload: { sharedWithTeamId: selectedTeam.id } });
            expect(refused.statusCode).toBe(200);
            expect(refused.json()).toEqual({ pools: [] });
            const globalAfter = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} });
            expect(globalAfter.statusCode).toBe(200);
            expect(globalAfter.json().pools.map((view: { pool: { id: string } }) => view.pool.id).sort())
                .toEqual([foreignPoolId, privatePoolId].sort());
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers, payload: {} })).json())
                .toEqual(ownerBefore.json());
            expect(await db.machinePool.count()).toBe(3);
        });
    });

    it.each([
        { policy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            reason: 'team_authentication_required' },
        { policy: { v: 99, mode: 'restricted', accepted: [] }, reason: 'team_authentication_unavailable' },
    ])('retains custodial rows and exposes $reason only to the current Team member', async ({ policy, reason }) => {
        await seedAccounts();
        const team = await db.team.create({ data: { name: 'Selected Team' } });
        await db.teamMembership.createMany({ data: [accountId, otherAccountId].map(id => ({
            teamId: team.id, accountId: id, role: 'admin',
        })) });
        const ownedPoolId = 'fe09f4cd-3b5f-43db-a981-963c8bdbe542';
        await withPoolRoutes(async app => {
            for (const [id, actorHeaders] of [[poolId, headers], [ownedPoolId, otherHeaders]] as const) {
                const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers: actorHeaders,
                    payload: { poolId: id, name: plainPrivateLabel(id), audience: { kind: 'team', teamId: team.id }, members: [] } });
                expect(created.statusCode, created.body).toBe(200);
            }
            const statementCount = async () => {
                const metric = await databaseQueryDurationHistogram.get();
                return metric.values.find(sample => sample.metricName === `${metric.name}_count`)?.value ?? 0;
            };
            const list = async () => {
                const before = await statementCount();
                const response = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders,
                    payload: { sharedWithTeamId: team.id } });
                expect(response.statusCode, response.body).toBe(200);
                return { body: MachinePoolListOutputV1Schema.parse(response.json()), statements: (await statementCount()) - before };
            };
            const count = () => inReadSnapshot(tx => countScopedTeamMachinePoolsInTx(tx, {
                actorAccountId: otherAccountId, sharedWithTeamId: team.id,
            }));
            const { body: qualified, statements: qualifiedStatements } = await list();
            expect(qualified.pools.map(view => view.pool.id)).toEqual([poolId, ownedPoolId]);
            expect(qualified).not.toHaveProperty('teamUnavailable');
            expect(await count()).toEqual({ ok: true, count: qualified.pools.length });

            const own = qualified.pools.filter(view => view.pool.id === ownedPoolId);
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: policy } });
            const { body: unqualified, statements: unqualifiedStatements } = await list();
            expect(unqualified.pools).toEqual(own);
            expect(await count()).toMatchObject({ ok: true, count: unqualified.pools.length });

            await db.account.update({ where: { id: otherAccountId }, data: { status: 'suspended' } });
            expect((await list()).body).toEqual({ pools: own });
            expect(await count()).toEqual({ ok: true, count: own.length });
            await db.account.update({ where: { id: otherAccountId }, data: { status: 'active' } });
            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: otherAccountId } } });
            expect((await list()).body).toEqual({ pools: own });
            expect(await count()).toEqual({ ok: true, count: own.length });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: otherAccountId, role: 'admin' } });
            await db.machinePool.createMany({ data: Array.from({ length: 40 }, () => ({
                id: crypto.randomUUID(), accountId: otherAccountId, teamId: team.id, name: storedPlainPrivateLabel('Builders'),
            })) });
            const bigger = await list();
            expect(bigger.body.pools).toHaveLength(41);
            expect(await count()).toMatchObject({ ok: true, count: bigger.body.pools.length });
            expect(unqualifiedStatements).toBeGreaterThan(0);
            expect(bigger.statements).toBe(unqualifiedStatements);
            console.info('Pool list SQL statements', { reason, qualified: qualifiedStatements, unqualified: unqualifiedStatements,
                unqualifiedWith41Pools: bigger.statements });
            expect(unqualified).toHaveProperty('teamUnavailable', reason);
        });
    });

    it.each(['connected', 'offline', 'unavailable'] as const)('shares aggregate %s availability without Machine identities or controller resolution', async presence => {
        await seedAccounts();
        const team = await db.team.create({ data: { name: 'Build team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId, role: 'admin' },
            { teamId: team.id, accountId: otherAccountId, role: 'member' },
        ] });
        await withPoolRoutes(async app => {
            const definition = { poolId, name: plainPrivateLabel('Shared builders'), audience: { kind: 'team', teamId: team.id },
                members: [{ machineId, priorityTier: 0, enabled: true }] };
            const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: definition });
            expect(created.statusCode).toBe(200);
            expect(created.json()).toMatchObject({ pool: { audience: definition.audience },
                access: { canManage: true, canResolve: true, canViewMembers: true } });
            const memberRead = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(memberRead.statusCode).toBe(200);
            expect(memberRead.json()).toMatchObject({ pool: { name: { kind: 'available', label: { content: definition.name.content, recipientEnvelope: null } }, audience: definition.audience, members: [] },
                availability: presence === 'unavailable' ? { state: 'unknown' }
                    : { state: 'known', enabledCount: 1, connectedCount: presence === 'connected' ? 1 : 0 },
                access: { canManage: false, canResolve: false, canViewMembers: false } });
            expect(JSON.stringify(memberRead.json())).not.toContain(machineId);
            const listed = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} });
            expect(listed.json()).toEqual({ pools: [memberRead.json()] });
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: otherAccountId }, data: { role: 'guest' } });
            await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
            const unseated = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(unseated.statusCode).toBe(403);
            expect(unseated.json()).toEqual({ code: 'team_seat_required' });
            await db.team.update({ where: { id: team.id }, data: { paidSeats: 0 } });
            const freeGuest = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(freeGuest.statusCode).toBe(200);
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: otherAccountId }, data: { role: 'member' } });
            const resolved = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve', headers: otherHeaders,
                payload: { poolId, requestKey: 'member-must-not-spawn' } });
            expect(resolved.statusCode).toBe(404);
            expect(resolved.json()).toEqual({ code: 'pool_not_found' });
            const edited = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers: otherHeaders,
                payload: { ...definition, expectedRevision: 0, members: [] } });
            expect(edited.statusCode).toBe(404);
            expect(await db.machinePoolMember.count({ where: { poolId } })).toBe(1);
            await db.teamMembership.deleteMany({ where: { accountId: otherAccountId } });
            const removed = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(removed.statusCode).toBe(404);
            expect(removed.json()).toEqual({ code: 'pool_not_found' });
            const ownerRead = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers, payload: { poolId } });
            expect(ownerRead.statusCode).toBe(200);
            await db.teamMembership.create({ data: { teamId: team.id, accountId: otherAccountId, role: 'member' } });
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 99 } } });
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } })).statusCode).toBe(404);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} })).json()).toEqual({ pools: [] });
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode: 'inherit' }, archivedAt: new Date() } });
            const archived = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(archived.statusCode).toBe(404);
            expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId } })).toBe(0);
        }, presence === 'unavailable' ? { in: () => ({ fetchSockets: async () => { throw new Error('presence unavailable'); } }) }
            : presenceOf(presence === 'connected' ? [machineId] : []));
    });

    it.each(['removed', 'suspended'] as const)('makes a %s custodian publication unavailable to the Team while preserving custodian management', async withdrawal => {
        await seedAccounts();
        const team = await db.team.create({ data: { name: 'Former Team' } });
        const retainedTeam = await db.team.create({ data: { name: 'Current Team' } });
        for (const teamId of [team.id, retainedTeam.id]) await db.teamMembership.createMany({ data: [
            { teamId, accountId, role: 'admin' },
            { teamId, accountId: otherAccountId, role: 'member' },
        ] });
        await withPoolRoutes(async app => {
            const definition = { poolId, name: plainPrivateLabel('Published builders'), audience: { kind: 'team', teamId: team.id },
                members: [{ machineId, priorityTier: 0, enabled: true }] };
            const retainedPoolId = '589396c1-a343-4d42-83e6-27d90bbc2e16';
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: definition })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: {
                ...definition, poolId: retainedPoolId, audience: { kind: 'team', teamId: retainedTeam.id },
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } })).statusCode).toBe(200);
            if (withdrawal === 'removed') await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId } } });
            else await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId } }, data: { status: 'suspended' } });
            const unavailable = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(unavailable.statusCode).toBe(404);
            expect(unavailable.json()).toEqual({ code: 'pool_not_found' });
            const listed = await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} });
            expect(listed.json().pools.map((pool: { pool: { id: string } }) => pool.pool.id)).toEqual([retainedPoolId]);
            expect(listed.json().pools[0]).toMatchObject({ pool: { members: [] }, access: { canViewMembers: false } });
            expect(JSON.stringify(listed.json())).not.toContain(machineId);
            const ownerRead = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers, payload: { poolId } });
            expect(ownerRead.statusCode).toBe(200);
            expect(ownerRead.json()).toMatchObject({ pool: { members: [{ machineId }] }, access: { canManage: true, canViewMembers: true } });
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers, payload: {
                ...definition, name: plainPrivateLabel('Still owned'), expectedRevision: 0,
            } })).statusCode).toBe(200);
        });
    });

    it('publishes sharing and withdrawal to both audiences and refuses a non-admin Team publication', async () => {
        await seedAccounts();
        const team = await db.team.create({ data: { name: 'Build team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId, role: 'member' },
            { teamId: team.id, accountId: otherAccountId, role: 'member' },
        ] });
        await withPoolRoutes(async app => {
            const definition = { poolId, name: plainPrivateLabel('Builders'), members: [{ machineId, priorityTier: 0, enabled: true }] };
            const denied = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers,
                payload: { ...definition, audience: { kind: 'team', teamId: team.id } } });
            expect(denied.statusCode).toBe(404);
            expect(await db.machinePool.count()).toBe(0);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: definition })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } })).statusCode).toBe(404);
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId } }, data: { role: 'admin' } });
            const shared = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers,
                payload: { ...definition, expectedRevision: 0, audience: { kind: 'team', teamId: team.id } } });
            expect(shared.statusCode).toBe(200);
            expect(await db.accountChange.count({ where: { accountId: otherAccountId, kind: 'machinePool', entityId: poolId } })).toBe(1);
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId } }, data: { role: 'member' } });
            const explicitUnchangedAudience = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers,
                payload: { ...definition, name: plainPrivateLabel('Renamed builders'), expectedRevision: 1, audience: { kind: 'team', teamId: team.id } } });
            expect(explicitUnchangedAudience.statusCode).toBe(200);
            const omittedAudience = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers,
                payload: { ...definition, name: plainPrivateLabel('Renamed again'), expectedRevision: 2 } });
            expect(omittedAudience.statusCode).toBe(200);
            expect(omittedAudience.json().pool.audience).toEqual(explicitUnchangedAudience.json().pool.audience);
            const before = await db.account.findUniqueOrThrow({ where: { id: otherAccountId }, select: { seq: true } });
            const withdrawn = await app.inject({ method: 'POST', url: '/v1/machines/pools/update', headers,
                payload: { ...definition, expectedRevision: 3, audience: { kind: 'private' } } });
            expect(withdrawn.statusCode).toBe(200);
            const after = await db.account.findUniqueOrThrow({ where: { id: otherAccountId }, select: { seq: true } });
            expect(after.seq).toBeGreaterThan(before.seq);
            const hidden = await app.inject({ method: 'POST', url: '/v1/machines/pools/get', headers: otherHeaders, payload: { poolId } });
            expect(hidden.statusCode).toBe(404);
            expect(hidden.json()).toEqual({ code: 'pool_not_found' });
            expect((await app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers: otherHeaders, payload: {} })).json()).toEqual({ pools: [] });
        });
    });

    it('projects exact member eligibility with one lookup and no Pool graph or presence read', async () => {
        await seedAccounts();
        let censuses = 0;
        const presence = presenceOf([machineId]);
        await withPoolRoutes(async app => {
            for (let index = 0; index < 4; index++) {
                const created = await app.inject({ method: 'POST', url: '/v1/machines/pools/create', headers, payload: {
                    poolId: `72ca3a14-59d7-4aef-bcd3-589a8460554${index}`,
                    name: plainPrivateLabel('Pool'), members: [{ machineId, priorityTier: 0, enabled: true }],
                } });
                expect(created.statusCode, created.body).toBe(200);
            }
            const memberMachineIds = [machineId, fallbackMachineId, foreignMachineId];
            const read = (payload: object) => app.inject({ method: 'POST', url: '/v1/machines/pools/list', headers, payload });
            const statements = async () => {
                const metric = await databaseQueryDurationHistogram.get();
                return metric.values.find(sample => sample.metricName === `${metric.name}_count`)?.value ?? 0;
            };
            censuses = 0;
            const beforeEmpty = await statements();
            const empty = await read({ memberMachineIds: [], projection: 'eligibility' });
            expect(empty.statusCode, empty.body).toBe(200);
            expect(empty.json()).toEqual({ pools: [], memberEligibility: [] });
            const requestOverhead = (await statements()) - beforeEmpty;
            expect(censuses).toBe(0);

            const before = await statements();
            const combined = await read({ memberMachineIds });
            expect(combined.statusCode, combined.body).toBe(200);
            expect(MachinePoolListOutputV1Schema.parse(combined.json()).pools).toHaveLength(4);
            expect((await statements()) - before).toBeGreaterThan(requestOverhead + 1);
            expect(censuses).toBeGreaterThan(0);
            censuses = 0;
            const beforeEligibility = await statements();
            const only = await read({ memberMachineIds, projection: 'eligibility' });
            expect(only.statusCode, only.body).toBe(200);
            expect((await statements()) - beforeEligibility).toBe(requestOverhead + 1);
            expect(censuses).toBe(0);
            expect(MachinePoolListOutputV1Schema.parse(only.json())).toEqual({ pools: [], memberEligibility: [
                { machineId, eligible: true }, { machineId: fallbackMachineId, eligible: true },
                { machineId: foreignMachineId, eligible: false, reason: 'not_owned_or_missing' },
            ] });
        }, { in: room => {
            const adapter = presence.in(room);
            return { fetchSockets: async () => { censuses++; return adapter.fetchSockets(); } };
        } });
    });

    it('intersects Workflow placement with allowed connected Computers that have Session room', async () => {
        await seedAccounts();
        await db.account.update({ where: { id: otherAccountId }, data: { encryptionMode: 'e2ee' } });
        const team = await db.team.create({ data: { name: 'Lead placement' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId, role: 'admin' },
            { teamId: team.id, accountId: otherAccountId, role: 'member' },
        ] });
        await db.machinePool.create({ data: {
            id: poolId, accountId, teamId: team.id, name: storedPlainPrivateLabel('Build Pool'),
        } });
        await db.machinePoolMember.create({ data: { poolId, machineId: fallbackMachineId, priorityTier: 0 } });
        await db.machineGrant.createMany({ data: [machineId, fallbackMachineId].map(machineId => ({
            machineId, principalKind: 'team', teamId: team.id, createdByAccountId: accountId,
            accessLevel: 'view', accessClass: 'restricted',
        })) });

        const homeId = `srv_${'c'.repeat(32)}`;
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: accountId, name: 'Build preset' } });
        await db.machinePoolPresetMember.create({ data: {
            poolId, presetId: preset.id, priorityTier: 1, sessionsPerMachine: 2, maximumMachines: 1,
        } });
        await db.managedMachine.create({ data: {
            homeId, custodianAccountId: accountId, admittedActionRequestId: crypto.randomUUID(),
            admittedInput: {}, launch: {}, retention: {}, wakeOnAcceptedMessage: false,
            machinePoolId: poolId, presetId: preset.id, enrolledMachineId: machineId, allocation: 'bound',
        } });
        const addActiveSession = async (sessionAccountId: string) => {
            const id = crypto.randomUUID();
            await db.session.create({ data: { id, tag: id, accountId: sessionAccountId, metadata: '{}', active: true,
                runtimeMachineTarget: { accountId: sessionAccountId, machineId, sessionId: id, homeId, installationId: crypto.randomUUID() } } });
        };
        await addActiveSession(accountId);
        await addActiveSession(otherAccountId);

        const signInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, otherAccountId, machineId));
        const token = await auth.createToken(otherAccountId, { otherComputer: { v: 1, machineId } }, {
            signIn: { existing: signInId }, kind: 'terminal', authority: 'account_automation',
        });
        const connected = new Set([machineId, fallbackMachineId, foreignMachineId]);
        const observedRooms: string[] = [];
        const io: MachineDaemonPresenceSocketServer = {
            in: room => ({
                fetchSockets: async () => {
                    const rooms = Array.isArray(room) ? room : [room];
                    observedRooms.push(...rooms);
                    return [...connected].filter(id => rooms.includes(getMachineSocketRoom(accountId, id))).map(id => ({
                        data: { clientType: 'machine-scoped', userId: accountId, machineId: id },
                    }));
                },
            }),
        };
        await withPoolRoutes(async app => {
            const place = async (allowedMachineIds?: string[]) => {
                const reply = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve', headers: { authorization: `Bearer ${token}` },
                    payload: { purpose: 'workflow', poolId, requestKey: 'invocation',
                        ...(allowedMachineIds ? { allowedMachineIds } : {}) } });
                expect(reply.statusCode, reply.payload).toBe(200);
                return MachinePoolResolveResultV1Schema.parse(reply.json());
            };
            const lead = { kind: 'resolved', poolId, machineId, priorityTier: 1 };
            const fallback = { kind: 'resolved', poolId, machineId: fallbackMachineId, priorityTier: 0 };
            const unavailable = { kind: 'unavailable', poolId, reason: 'no_available_machine' };
            expect(await place()).toEqual(fallback);
            observedRooms.length = 0;
            expect(await place([machineId])).toEqual(lead);
            expect(observedRooms).toEqual([getMachineSocketRoom(accountId, machineId)]);
            expect(await place([foreignMachineId, fallbackMachineId, machineId])).toEqual(fallback);

            observedRooms.length = 0;
            expect(await place([])).toEqual(unavailable);
            expect(await place([foreignMachineId])).toEqual(unavailable);
            expect(observedRooms).toEqual([]);

            connected.delete(machineId);
            expect(await place([machineId])).toEqual(unavailable);
            connected.add(machineId);
            await addActiveSession(otherAccountId);
            // A person's own start goes ahead of a full group and says so; automatic steps wait on their own route.
            expect(await place([machineId])).toEqual({ ...lead, overfull: true });
            expect(await place([machineId, fallbackMachineId])).toEqual(fallback);
            await db.session.updateMany({ where: { accountId: otherAccountId }, data: { active: false } });
            expect(await place([machineId])).toEqual(lead);
            await db.machinePoolPresetMember.update({ where: { poolId_presetId: { poolId, presetId: preset.id } },
                data: { enabled: false } });
            expect(await place([machineId])).toEqual(unavailable);
        }, io, "real");
    });

    it("creates, lists, gets, resolves, updates and deletes one aggregate through the authenticated contract", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            const created = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: {
                    poolId,
                    name: plainPrivateLabel("HTTP pool"),
                    description: null,
                    members: [
                        { machineId: fallbackMachineId, priorityTier: 3, enabled: true },
                        { machineId, priorityTier: 0, enabled: true },
                    ],
                },
            });
            expect(created.statusCode).toBe(200);
            expect(created.json()).toEqual({
                pool: {
                    id: poolId,
                    name: readLabel("HTTP pool"),
                    description: null,
                    audience: { kind: 'private' },
                    routing: 'least_busy',
                    revision: 0,
                    createdAt: expect.any(Number),
                    updatedAt: expect.any(Number),
                    members: [
                        { machineId, priorityTier: 0, enabled: true, state: "connected" },
                        { machineId: fallbackMachineId, priorityTier: 3, enabled: true, state: "offline" },
                    ],
                },
                availability: { state: "known", enabledCount: 2, connectedCount: 1 },
                access: { canManage: true, canResolve: true, canViewMembers: true },
            });
            expect(await db.machinePoolMember.count({ where: { poolId } })).toBe(2);
            expect(await countOwnerChanges()).toBe(1);

            const listed = await app.inject({ method: "POST", url: "/v1/machines/pools/list", headers, payload: {} });
            expect(listed.statusCode).toBe(200);
            expect(listed.json()).toEqual({ pools: [created.json()] });

            const eligibility = await app.inject({ method: "POST", url: "/v1/machines/pools/list", headers,
                payload: { memberMachineIds: [machineId, "not-owned-or-missing"] } });
            expect(eligibility.statusCode).toBe(200);
            expect(eligibility.json()).toMatchObject({ memberEligibility: [
                { machineId, eligible: true },
                { machineId: "not-owned-or-missing", eligible: false, reason: "not_owned_or_missing" },
            ] });

            const fetched = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/get",
                headers,
                payload: { poolId },
            });
            expect(fetched.statusCode).toBe(200);
            expect(fetched.json()).toEqual(created.json());

            const resolved = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/resolve",
                headers,
                payload: { poolId, requestKey: "http-request" },
            });
            expect(resolved.statusCode).toBe(200);
            expect(resolved.json()).toEqual({ kind: "resolved", poolId, machineId, priorityTier: 0 });

            const updated = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/update",
                headers,
                payload: {
                    poolId,
                    expectedRevision: 0,
                    name: plainPrivateLabel("Renamed pool"),
                    description: plainPrivateLabel("Primary then fallback"),
                    members: [{ machineId: fallbackMachineId, priorityTier: 0, enabled: true }],
                },
            });
            expect(updated.statusCode).toBe(200);
            expect(updated.json()).toMatchObject({
                pool: {
                    revision: 1,
                    name: readLabel("Renamed pool"),
                    description: readLabel("Primary then fallback"),
                    members: [{ machineId: fallbackMachineId, priorityTier: 0, enabled: true, state: "offline" }],
                },
                availability: { state: "known", enabledCount: 1, connectedCount: 0 },
            });
            expect(await db.machinePoolMember.count({ where: { poolId } })).toBe(1);
            // AccountChange is the canonical coalesced per-entity projection: each
            // mutation advances Account.seq and replaces this Pool's one change row.
            expect(await countOwnerChanges()).toBe(1);

            // A pool whose members are all disconnected is a successful observation, not an HTTP failure.
            const unavailable = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/resolve",
                headers,
                payload: { poolId, requestKey: "http-request" },
            });
            expect(unavailable.statusCode).toBe(200);
            expect(unavailable.json()).toEqual({ kind: "unavailable", poolId, reason: "no_available_machine" });

            const deleted = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/delete",
                headers,
                payload: { poolId, expectedRevision: 1 },
            });
            expect(deleted.statusCode).toBe(200);
            expect(deleted.json()).toEqual({ poolId, deleted: true });
            expect(await db.machinePool.findUnique({ where: { id: poolId } })).toBeNull();
            expect(await db.machinePoolMember.count({ where: { poolId } })).toBe(0);
            expect(await countOwnerChanges()).toBe(1);
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
                .toEqual({ seq: 3 });
        });
    });

    it("retries create and keeps a repeated delete opaque without duplicating durable effects", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            const payload = {
                poolId,
                name: plainPrivateLabel("Retried pool"),
                members: [{ machineId, priorityTier: 0, enabled: true }],
            };
            const first = await app.inject({ method: "POST", url: "/v1/machines/pools/create", headers, payload });
            expect(first.statusCode).toBe(200);

            const replay = await app.inject({ method: "POST", url: "/v1/machines/pools/create", headers, payload });
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(first.json());
            expect(await db.machinePool.count({ where: { accountId } })).toBe(1);
            expect(await countOwnerChanges()).toBe(1);

            // The same ID carrying a different definition is a conflict, never a silent overwrite.
            const diverged = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { ...payload, name: plainPrivateLabel("Different definition") },
            });
            expect(diverged.statusCode).toBe(409);
            expect(diverged.json()).toMatchObject({
                code: "pool_changed",
                current: { pool: { name: readLabel("Retried pool"), revision: 0 } },
            });

            for (const attempt of [0, 1]) {
                const deleted = await app.inject({
                    method: "POST",
                    url: "/v1/machines/pools/delete",
                    headers,
                    payload: { poolId, expectedRevision: 0 },
                });
                expect(deleted.statusCode, `delete attempt ${attempt}`).toBe(attempt === 0 ? 200 : 404);
                expect(deleted.json()).toEqual(attempt === 0 ? { poolId, deleted: true } : { code: "pool_not_found" });
            }
            expect(await countOwnerChanges()).toBe(1);
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
                .toEqual({ seq: 2 });
        });
    });

    it("maps stale revisions to 409 and rolls the whole aggregate back on an ineligible member", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { poolId, name: plainPrivateLabel("Guarded"), members: [{ machineId, priorityTier: 0, enabled: true }] },
            });
            await app.inject({
                method: "POST",
                url: "/v1/machines/pools/update",
                headers,
                payload: {
                    poolId,
                    expectedRevision: 0,
                    name: plainPrivateLabel("Guarded v1"),
                    members: [{ machineId, priorityTier: 1, enabled: true }],
                },
            });

            const staleUpdate = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/update",
                headers,
                payload: {
                    poolId,
                    expectedRevision: 0,
                    name: plainPrivateLabel("Stale writer"),
                    members: [{ machineId, priorityTier: 9, enabled: false }],
                },
            });
            expect(staleUpdate.statusCode).toBe(409);
            expect(staleUpdate.json()).toMatchObject({
                code: "pool_changed",
                current: { pool: { name: readLabel("Guarded v1"), revision: 1 } },
            });

            const staleDelete = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/delete",
                headers,
                payload: { poolId, expectedRevision: 0 },
            });
            expect(staleDelete.statusCode).toBe(409);
            expect(staleDelete.json()).toMatchObject({ code: "pool_changed", current: { pool: { revision: 1 } } });

            const ineligible = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/update",
                headers,
                payload: {
                    poolId,
                    expectedRevision: 1,
                    name: plainPrivateLabel("Must roll back"),
                    members: [
                        { machineId: fallbackMachineId, priorityTier: 0, enabled: true },
                        { machineId: foreignMachineId, priorityTier: 1, enabled: true },
                    ],
                },
            });
            expect(ineligible.statusCode).toBe(400);
            expect(ineligible.json()).toEqual({
                code: "member_machine_not_eligible",
                machineIds: [foreignMachineId],
            });

            const unchanged = await db.machinePool.findUniqueOrThrow({
                where: { id: poolId },
                include: { members: true },
            });
            expect(unchanged).toMatchObject({ name: storedPlainPrivateLabel("Guarded v1"), revision: 1 });
            expect(unchanged.members).toEqual([
                expect.objectContaining({ machineId, priorityTier: 1, enabled: true }),
            ]);
            expect(await countOwnerChanges()).toBe(1);

            const missing = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/get",
                headers,
                payload: { poolId: "9dd3f4bb-0f2b-4f0e-a34c-7b52c0d7f5b6" },
            });
            expect(missing.statusCode).toBe(404);
            expect(missing.json()).toEqual({ code: "pool_not_found" });
        });
    });

    it("keeps another Account's Pool undiscoverable and unmutable", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            const foreign = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers: otherHeaders,
                payload: { poolId, name: plainPrivateLabel("Private pool"), members: [] },
            });
            expect(foreign.statusCode).toBe(200);

            const read = await app.inject({ method: "POST", url: "/v1/machines/pools/get", headers, payload: { poolId } });
            expect(read.statusCode).toBe(404);
            expect(read.json()).toEqual({ code: "pool_not_found" });

            const listed = await app.inject({ method: "POST", url: "/v1/machines/pools/list", headers, payload: {} });
            expect(listed.statusCode).toBe(200);
            expect(listed.json()).toEqual({ pools: [] });

            const collision = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { poolId, name: plainPrivateLabel("Mine now"), members: [] },
            });
            expect(collision.statusCode).toBe(409);
            // The nondisclosing conflict carries no data owned by the other Account.
            expect(collision.json()).toEqual({ code: "pool_changed" });

            const hijack = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/update",
                headers,
                payload: { poolId, expectedRevision: 0, name: plainPrivateLabel("Hijacked"), members: [] },
            });
            expect(hijack.statusCode).toBe(404);
            expect(hijack.json()).toEqual({ code: "pool_not_found" });

            const resolve = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/resolve",
                headers,
                payload: { poolId, requestKey: "foreign" },
            });
            expect(resolve.statusCode).toBe(404);
            expect(resolve.json()).toEqual({ code: "pool_not_found" });

            const destroy = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/delete",
                headers,
                payload: { poolId, expectedRevision: 0 },
            });
            expect(destroy.statusCode).toBe(404);
            expect(destroy.json()).toEqual({ code: "pool_not_found" });

            expect(await db.machinePool.findUniqueOrThrow({ where: { id: poolId } }))
                .toMatchObject({ accountId: otherAccountId, name: storedPlainPrivateLabel("Private pool") });
            expect(await countOwnerChanges()).toBe(0);
        });
    });

    it("refuses malformed and unknown-field requests before the domain owner runs", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            const malformedId = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/get",
                headers,
                payload: { poolId: "not-a-uuid" },
            });
            expect(malformedId.statusCode).toBe(400);
            expect(malformedId.json()).toMatchObject({ code: "invalid_request" });

            const unknownField = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: {
                    poolId,
                    name: plainPrivateLabel("Unknown field"),
                    accountId: otherAccountId,
                    members: [{ machineId, priorityTier: 0, enabled: true }],
                },
            });
            expect(unknownField.statusCode).toBe(400);
            expect(unknownField.json()).toMatchObject({ code: "invalid_request" });

            const unknownMemberField = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: {
                    poolId,
                    name: plainPrivateLabel("Unknown member field"),
                    members: [{ machineId, priorityTier: 0, enabled: true, weight: 5 }],
                },
            });
            expect(unknownMemberField.statusCode).toBe(400);

            const duplicateMember = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: {
                    poolId,
                    name: plainPrivateLabel("Duplicate member"),
                    members: [
                        { machineId, priorityTier: 0, enabled: true },
                        { machineId, priorityTier: 1, enabled: true },
                    ],
                },
            });
            expect(duplicateMember.statusCode).toBe(400);

            const blankName = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { poolId, name: { content: { t: "encrypted", c: "malformed" }, recipients: [] }, members: [] },
            });
            expect(blankName.statusCode).toBe(400);

            const missingRevision = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/delete",
                headers,
                payload: { poolId },
            });
            expect(missingRevision.statusCode).toBe(400);

            expect(await db.machinePool.count()).toBe(0);
            expect(await countOwnerChanges()).toBe(0);
        });
    });

    it("rejects unauthenticated callers on every Pool operation without touching persistence", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { poolId, name: plainPrivateLabel("Owned"), members: [{ machineId, priorityTier: 0, enabled: true }] },
            });

            for (const [url, payload] of [
                ["/v1/machines/pools/list", {}],
                ["/v1/machines/pools/get", { poolId }],
                ["/v1/machines/pools/create", { poolId, name: plainPrivateLabel("Anonymous"), members: [] }],
                ["/v1/machines/pools/update", { poolId, expectedRevision: 0, name: plainPrivateLabel("Anonymous"), members: [] }],
                ["/v1/machines/pools/delete", { poolId, expectedRevision: 0 }],
                ["/v1/machines/pools/resolve", { poolId, requestKey: "anonymous" }],
            ] as const) {
                const response = await app.inject({ method: "POST", url, payload });
                expect(response.statusCode, url).toBe(401);
            }

            expect(await db.machinePool.findUniqueOrThrow({ where: { id: poolId }, include: { members: true } }))
                .toMatchObject({ name: storedPlainPrivateLabel("Owned"), revision: 0, members: [expect.objectContaining({ machineId })] });
            expect(await countOwnerChanges()).toBe(1);
        });
    });

    it("fails closed for an authenticated owner while the Machine Pool feature is disabled", async () => {
        await seedAccounts();

        await withPoolRoutes(async (app) => {
            await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: { poolId, name: plainPrivateLabel("Existing"), members: [{ machineId, priorityTier: 0, enabled: true }] },
            });

            process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = "0";

            const listed = await app.inject({ method: "POST", url: "/v1/machines/pools/list", headers, payload: {} });
            expect(listed.statusCode).toBe(404);
            expect(listed.json()).toEqual({ error: "not_found" });

            const created = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/create",
                headers,
                payload: {
                    poolId: "6e8b8e8f-6b1a-4c53-9f0b-6bd47a58f4d2",
                    name: plainPrivateLabel("Blocked"),
                    members: [],
                },
            });
            expect(created.statusCode).toBe(404);

            const destroyed = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/delete",
                headers,
                payload: { poolId, expectedRevision: 0 },
            });
            expect(destroyed.statusCode).toBe(404);

            expect(await db.machinePool.count({ where: { accountId } })).toBe(1);
            expect(await db.machinePool.findUniqueOrThrow({ where: { id: poolId } })).toMatchObject({ name: storedPlainPrivateLabel("Existing") });
            expect(await countOwnerChanges()).toBe(1);
        });
    });
});
