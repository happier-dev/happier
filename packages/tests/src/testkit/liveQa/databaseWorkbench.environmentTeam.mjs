import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { withLiveUsageAccountLifetime } from './usageLiveAccount.mjs';

export async function withDatabaseWorkbenchEnvironmentTeam(fixture, { memberships, report }, run) {
    const { home, homeId, accountId } = fixture;
    const actors = { owner: { accountId, auth: fixture.auth } };
    const roles = [...memberships.map(([actor]) => actor), 'outsider'];
    const withTeam = () => runEnvironmentTeam(fixture, { memberships, report, actors }, run);
    const withActors = roles.reduceRight((next, role) => async () => {
        try {
            return await withLiveUsageAccountLifetime({
                home: new URL(home), label: `dbw-d42-${role}`,
                emit(event, details) {
                    if (event === 'fixture_recovery_locator') {
                        report('Schedule fixture recovery', { role, locator: details.path });
                    } else if (event === 'fixture_account_erasure_result') {
                        report('Schedule fixture cleanup', { label: role, accountId: actors[role]?.accountId, ok: true, ...details });
                    } else if (event === 'fixture_retirement_failed') {
                        report('Schedule fixture cleanup', { label: role, accountId: actors[role]?.accountId, ok: false, ...details });
                        process.exitCode = 1;
                    }
                },
            }, async ({ auth, terminal, accountId: roleAccountId, serverId }) => {
                assert.equal(serverId, homeId);
                actors[role] = { auth, terminal, accountId: roleAccountId };
                return next();
            });
        } finally {
            actors[role]?.auth.accountSigningSeed.fill(0);
            actors[role]?.auth.accountMachineKey.fill(0);
        }
    }, withTeam);
    return withActors();
}

async function runEnvironmentTeam(fixture, { memberships, report, actors }, run) {
    const { home, homeId, accountId, signed, browserStep } = fixture;
    const call = async (role, path, method = 'GET', body) => {
        const headers = { authorization: `Bearer ${actors[role].auth.token}`, 'content-type': 'application/json' };
        const response = await fetch(new URL(path, home), { method, headers, redirect: 'error',
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, data: await response.json() };
    };
    const mount = (role, run) => browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: { ...actors[role], home }, page, open });
        return run(page, open);
    }, { restoreAccount: true });
    const retire = async (label, effect) => {
        try { await effect(); report('Schedule fixture cleanup', { label, ok: true }); }
        catch (error) {
            report('Schedule fixture cleanup', { label, ok: false, error: error.name });
            process.exitCode = 1;
        }
    };
    let teamId;
    let machineShared = false;
    const machineId = signed.machineId;
    const machineAccess = `/v1/machines/${machineId}/access`;
    try {
        assert.equal(new Set(Object.values(actors).map(actor => actor.accountId)).size, memberships.length + 2);
        const name = `DBW D42 ${randomUUID()}`;
        const eligibility = await call('owner', '/v1/home/governance/eligibility/get', 'POST', {});
        assert.equal(eligibility.status, 200);
        if (eligibility.data.createTeam === true) {
            const created = await call('owner', '/v1/teams/create', 'POST', {
                v: 1, name, initialOwnerAccountId: accountId, requestKey: randomUUID(),
            });
            assert.equal(created.status, 200);
            teamId = created.data.teamId ?? created.data.id;
        } else {
            assert.equal(eligibility.data.teamCreationPolicy, 'managed_only');
            report('D42 Team nomination', { accountId, name, homeId });
            const receipt = createInterface({ input: process.stdin, crlfDelay: Infinity });
            try {
                for await (const id of receipt) {
                    assert.match(id, /^[a-zA-Z0-9_-]+$/u);
                    const team = await call('owner', '/v1/teams/get', 'POST', { v: 1, teamId: id });
                    assert.equal(team.status, 200);
                    assert.equal(team.data.name, name);
                    assert.equal(team.data.id, id);
                    assert.equal(team.data.viewerRole, 'owner');
                    teamId = id;
                    break;
                }
            } finally { receipt.close(); }
        }
        assert.equal(typeof teamId, 'string');
        const members = {};
        for (const [actor, role] of memberships) {
            const added = await call('owner', '/v1/teams/members/add', 'POST', {
                v: 1, teamId, accountId: actors[actor].accountId, role, historyAccess: 'all_existing',
            });
            assert.equal(added.status, 200);
            assert.equal(added.data.accountId, actors[actor].accountId);
            assert.equal(typeof added.data.id, 'string');
            members[actor] = added.data.id;
        }
        const principal = { kind: 'team', teamId };
        const grant = await call('owner', machineAccess, 'PUT', { principal, level: 'view' });
        machineShared = grant.status === 200;
        assert.ok(machineShared);
        assert.deepEqual(grant.data.grant.principal, principal);

        await run({ actors, call, mount, retire, teamId, members, principal, machineId });
    } finally {
        if (machineShared) await retire('Team Machine view', async () => assert.equal(
            (await call('owner', machineAccess, 'DELETE', { principal: { kind: 'team', teamId } })).status, 200));
        if (teamId) await retire('Team', async () => assert.equal((await call('owner', '/v1/teams/archive', 'POST', { v: 1, teamId })).status, 200));
    }
}
