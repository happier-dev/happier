import { randomUUID } from 'node:crypto';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { BUNDLED_HOME_MONITOR_SUBJECT_KINDS, configuredHomeMonitorWhere } from '@/app/workers/homeMonitorStorage';
import { countAccountServerMonitorsInTx } from './accountPlanEntitlement';
import { previewPlanConfigImpactInTx } from './planConfigImpact';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'plan-impact-',
    initAuth: false, initEncrypt: false, initFiles: false }); });
afterAll(async () => { await harness?.close(); });
afterEach(async () => {
    await db.teamMembership.deleteMany();
    await db.team.deleteMany();
    await db.automationTrigger.deleteMany();
    await db.automation.deleteMany();
    await db.machine.deleteMany();
    await db.account.deleteMany();
    await db.simpleCache.deleteMany();
});

it.each([
    { edit: 'both capacities', limits: { includedManagedServers: 0, includedServerMonitors: 0 }, managedOver: 1, monitorOver: 1 },
    { edit: 'only managed server capacity', limits: { includedManagedServers: 0 }, managedOver: 1, monitorOver: 0 },
    { edit: 'only monitor capacity', limits: { includedServerMonitors: 0 }, managedOver: 0, monitorOver: 1 },
])('counts both Always-On enrollments and impact after editing $edit', async ({ limits, managedOver, monitorOver }) => {
    const accounts = await Promise.all([0, 1].map(() => db.account.create({ data: {
        publicKey: randomUUID(), plan: 'pro', planSource: 'polar',
    } })));
    const [purchased, unpurchased] = accounts;
    if (!purchased || !unpurchased) throw new Error('missing fixture Accounts');
    const inherited = await db.account.create({ data: { publicKey: randomUUID() } });
    const team = await db.team.create({ data: { name: 'Paid Team', paidSeats: 1 } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: inherited.id, role: 'member' } });
    for (const account of accounts) {
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        await db.simpleCache.create({ data: { key: `deployment.managed-server-enrollment.v1:${account.id}:${machineId}`, value: 'alwaysOn' } });
    }
    const automation = await db.automation.create({ data: {
        accountId: unpurchased.id, name: 'Monitor', templateCiphertext: 'fixture',
    } });
    await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'pluginEvent',
        eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId,
        eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
        sourceSelectorId: 'fixture', sourceContractVersion: 1,
        observationTransport: 'checkpointedPull', definitionEnvelope: '{}',
    } });
    const config = { ...HAPPIER_CLOUD_PLANS_CONFIG_V1, alwaysOn: {
        planId: 'pro', managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
        serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 },
    } };
    const addOns = config.alwaysOn;
    await db.simpleCache.create({ data: { key: `billing.polar-monthly-add-ons.v1:${purchased.id}`,
        value: JSON.stringify({ managedServers: { productId: addOns.managedServers.polarProductId, units: 1 },
            serverMonitors: null }) } });
    const candidate = { ...config,
        plans: config.plans.map(plan => plan.id === 'pro'
            ? { ...plan, limits: { ...plan.limits, ...limits } }
            : plan) };
    const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
        env: { HAPPIER_PLANS__CONFIG: JSON.stringify(config) }, candidate, now: new Date('2026-12-06T12:00:00.000Z'),
    }));
    expect(result).toMatchObject({ status: 'ok', affectedAccounts: 3,
        plans: [{ planId: 'pro', affectedAccounts: 3, affectedTeams: 1 }],
        alwaysOn: { managedServers: { enrolled: 2, overLimit: managedOver },
            serverMonitors: { configured: 1, overLimit: monitorOver } },
    });
});

it('returns one aggregate per Account in the monitor capacity preview', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), plan: 'pro', planSource: 'polar' } });
    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Monitors', templateCiphertext: 'fixture',
    } });
    const watcher = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
    const variants = [
        {},
        {},
        {},
        { enabled: false },
        { subjectKind: BUNDLED_HOME_MONITOR_SUBJECT_KINDS[0], subjectKey: watcher.id },
        { subjectKind: BUNDLED_HOME_MONITOR_SUBJECT_KINDS[1], subjectKey: watcher.id },
        {
            watcherMachineId: watcher.id,
            watcherMachineInstallationId: 'fixture-installation',
            watcherPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId,
            watcherMaterializationId: 'fixture-materialization',
        },
        { deletedAt: new Date(), enabled: false, observationTransport: null, definitionEnvelope: null },
        { eventLocalId: 'other-event' },
    ];
    await db.automationTrigger.createMany({ data: variants.map((variant, index) => ({
        automationId: automation.id, kind: 'pluginEvent',
        enabled: true,
        eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId,
        eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
        sourceSelectorId: `monitor-${index}`, sourceContractVersion: 1,
        observationTransport: 'checkpointedPull', definitionEnvelope: '{}',
        ...variant,
    })) });
    const configured = await db.automationTrigger.count({
        where: { ...configuredHomeMonitorWhere, automationId: automation.id, subjectKind: null },
    });
    expect(configured).toBe(3);
    await expect(inReadSnapshot(tx => countAccountServerMonitorsInTx(tx, owner.id))).resolves.toBe(configured);
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const candidate = { ...config, plans: config.plans.map(plan => plan.id === 'pro'
        ? { ...plan, limits: { ...plan.limits, includedServerMonitors: 0 } }
        : plan) };
    let detailReads = 0;
    let groupedReads = 0;
    const stop = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
        if (model === 'AutomationTrigger' && action === 'findMany') detailReads++;
        if (rawSql?.includes('"AutomationTrigger"') && /GROUP BY/i.test(rawSql)) groupedReads++;
    } });
    try {
        const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
            env: { HAPPIER_PLANS__CONFIG: 'cloud' }, candidate, now: new Date('2026-12-06T12:00:00.000Z'),
        }));
        expect(result).toMatchObject({ status: 'ok', alwaysOn: { serverMonitors: { configured: 3, overLimit: 3 } } });
        expect({ detailReads, groupedReads }).toEqual({ detailReads: 0, groupedReads: 1 });
    } finally { stop(); }
});

it('includes an Account newly protected by a longer grace period', async () => {
    await db.account.create({ data: { publicKey: randomUUID(), plan: 'pro', planSource: 'polar',
        planEndsAt: new Date('2026-12-05T12:00:00.000Z') } });
    const config = { ...HAPPIER_CLOUD_PLANS_CONFIG_V1, graceDays: 0 };
    const candidate = { ...config, graceDays: 90 };
    const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
        env: { HAPPIER_PLANS__CONFIG: JSON.stringify(config) }, candidate,
        now: new Date('2026-12-06T12:00:00.000Z'),
    }));
    expect(result).toMatchObject({ status: 'ok', graceChanged: true, affectedAccounts: 1 });
});

it('counts impacted Accounts without querying Always-On enrollments for unchanged capacity', async () => {
    await db.account.create({ data: { publicKey: randomUUID(), plan: 'pro', planSource: 'polar' } });
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const candidate = { ...config, plans: config.plans.map(plan => plan.id === 'pro'
        ? { ...plan, limits: { ...plan.limits, pinnedSessions: 100 } }
        : plan) };
    const enrollmentQueries: string[] = [];
    const stop = observeSqliteRequests({ before: ({ action, args, model }) => {
        const sql = action === 'queryRaw' ? JSON.stringify(args) : '';
        if (model === 'SimpleCache' || model === 'AutomationTrigger' || /managed-server-enrollment|Machine/.test(sql)) {
            enrollmentQueries.push(model ?? action);
        }
    } });
    try {
        const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
            env: { HAPPIER_PLANS__CONFIG: 'cloud' }, candidate, now: new Date('2026-12-06T12:00:00.000Z'),
        }));
        expect(result).toMatchObject({ status: 'ok', plans: [{ planId: 'pro', affectedAccounts: 1 }],
            alwaysOn: { managedServers: { enrolled: 0, overLimit: 0 },
                serverMonitors: { configured: 0, overLimit: 0 } } });
        expect(enrollmentQueries).toEqual([]);
    } finally { stop(); }
});

it('refuses a price change in a limits preview', async () => {
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const candidate = { ...config, plans: config.plans.map(plan => plan.id === 'pro'
        ? { ...plan, prices: plan.prices.map(price => ({ ...price, amountMinor: price.amountMinor + 1 })) }
        : plan) };
    const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
        env: { HAPPIER_PLANS__CONFIG: JSON.stringify(config) }, candidate,
        now: new Date('2026-12-06T12:00:00.000Z'),
    }));
    expect(result).toEqual({ status: 'invalid' });
});

it.each([
    { edit: 'personal managed-server allowance', limits: { includedManagedServers: 0 }, affectedAccounts: 1, affectedTeams: 0 },
    { edit: 'inherited pin limit', limits: { pinnedSessions: 100 }, affectedAccounts: 2, affectedTeams: 1 },
])('uses effective Cloud Team limits when editing the $edit', async ({ limits, affectedAccounts, affectedTeams }) => {
    await db.account.create({ data: { publicKey: randomUUID(), plan: 'pro', planSource: 'polar' } });
    const member = await db.account.create({ data: { publicKey: randomUUID() } });
    const team = await db.team.create({ data: { name: 'Paid Team', paidSeats: 1 } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const candidate = { ...config, plans: config.plans.map(plan => plan.id === 'pro'
        ? { ...plan, limits: { ...plan.limits, ...limits } }
        : plan) };

    const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
        env: { HAPPIER_PLANS__CONFIG: 'cloud' }, candidate, now: new Date('2026-12-06T12:00:00.000Z'),
    }));

    expect(result).toMatchObject({ status: 'ok', affectedAccounts,
        plans: [{ planId: 'pro', affectedAccounts, affectedTeams }] });
});

it('does not count a Team in grace for a spend-only limit edit', async () => {
    await db.team.create({ data: { name: 'Team in grace', paidSeats: 1,
        planEndsAt: new Date('2026-12-05T12:00:00.000Z') } });
    const config = HAPPIER_CLOUD_PLANS_CONFIG_V1;
    const candidate = { ...config, plans: config.plans.map(plan => plan.id === 'pro'
        ? { ...plan, limits: { ...plan.limits, includedManagedServers: 0 } }
        : plan) };
    const result = await inReadSnapshot(tx => previewPlanConfigImpactInTx(tx, {
        env: { HAPPIER_PLANS__CONFIG: JSON.stringify(config) }, candidate,
        now: new Date('2026-12-06T12:00:00.000Z'),
    }));
    expect(result).toMatchObject({ status: 'ok', plans: [{ planId: 'pro', affectedTeams: 0 }] });
});
