import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';

import { WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createAutomationWorkflowRecipeFixture } from '../../../../../apps/server/sources/testkit/automationWorkflowRecipe.ts';
import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload.ts';
import { createPqEnrolledTestAccount } from '../auth.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { withHostedTelemetryFixture } from './databaseWorkbench.hostedTelemetryFixture.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

// Run on the matched Home worker with this harness's daemon and App arguments.
// On a managed Home, pass the Team keeper's exact receipt on stdin when prompted.
const config = databaseWorkbenchConfiguration({ 'reader-file': { type: 'string' } });
const marker = 'supabase-omitted-1214';
const app = new URL('./fixtures/dbwHostedTelemetry/supabase.cjs', import.meta.url);
const report = (step, evidence = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...evidence }));

async function replay(fixture, databaseUrl) {
    const { home, homeId, action, accountId, signed, testDir, browserStep } = fixture;
    const actors = { owner: { accountId, auth: fixture.auth } };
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
        for (const role of ['manager', 'member', 'outsider']) {
            const { auth } = await createPqEnrolledTestAccount(home, homeId);
            actors[role] = { auth, accountId: readAccountIdFromToken(auth.token) };
        }
        assert.equal(new Set(Object.values(actors).map(actor => actor.accountId)).size, 4);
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
            report('Schedule Team nomination', { accountId, name, homeId });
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
        for (const [actor, role] of [['member', 'member'], ['manager', 'admin']]) {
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

        await withHostedTelemetryFixture(fixture, {
            label: 'Supabase', databaseUrl, app, endpoint: '/postgresql/key-flow', marker, report, sourceOwner: principal,
        }, async ({ sourceId, environmentId, workload }) => {
            const path = `/deployments/${sourceId}`;
            const env = { serverId: homeId, projectSourceId: sourceId, environmentId };
            const subject = { kind: 'environment', serverId: homeId, environmentId };
            const environmentRead = `/v1/deployments/environments/${environmentId}?serverId=${encodeURIComponent(homeId)}`;
            for (const [role, manage] of [['manager', true], ['member', false]]) {
                const detail = await call(role, environmentRead);
                assert.equal(detail.status, 200);
                assert.equal(detail.data.environment.id, environmentId);
                assert.equal(detail.data.environment.capabilities.manage, manage);
            }
            await mount('owner', async page => {
                const workloadPage = await page.context().newPage();
                try {
                    assert.ok((await workloadPage.goto(new URL('/postgresql/', workload).href, { waitUntil: 'domcontentloaded' }))?.ok());
                    await workloadPage.getByText(marker, { exact: true }).waitFor();
                    const [fault, receipt] = await Promise.all([
                        workloadPage.waitForEvent('pageerror'),
                        workloadPage.waitForResponse(response => response.url() === new URL('/postgresql/browser-error', workload).href
                            && response.request().method() === 'POST'),
                        workloadPage.getByRole('button', { name: 'Refresh arrivals', exact: true }).click(),
                    ]);
                    assert.ok(fault.message.includes('SupabaseArrivalUnavailable1218'));
                    assert.equal(receipt.status(), 204);
                    await workloadPage.getByText('Exception recorded', { exact: true }).waitFor();
                } finally { await workloadPage.close(); }
            });
            const byId = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
            const readMemberOptIn = () => mount('member', async (page, open) => {
                assert.ok((await open(path, { deploymentEnvironment: environmentId, deploymentTab: 'telemetry' }))?.ok());
                const tab = byId(page, 'project-deployments.environment.tab:telemetry');
                await tab.waitFor();
                if (await tab.getAttribute('aria-selected') !== 'true') await tab.press('Enter');
                await byId(page, 'project-deployments.telemetry.recording').waitFor();
                await byId(page, 'project-deployments.telemetry.exceptions.summary').waitFor();
                const prefix = 'project-deployments.telemetry.tab';
                const more = byId(page, `${prefix}.more`);
                if (await more.isVisible()) await more.click();
                const hasTab = async id => await byId(page, `${prefix}:${id}`).or(byId(page, `${prefix}.more:${id}`)).count() > 0;
                assert.deepEqual({ metrics: await hasTab('metrics'), events: await hasTab('product'), appLlmCost: await hasTab('llmCalls') },
                    { metrics: true, events: true, appLlmCost: false });
            });
            await readMemberOptIn();

            const definitionId = randomUUID();
            const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: testDir, prompt: 'D42 private fixture workflow' });
            await action(WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1, {
                definitionId, definition: recipe.workflow.v.inlineDefinition, metadata: { title: 'D42 manager withdrawal QA' },
            }, { change: true });
            const triggers = [];
            const register = async day => {
                const result = WorkflowTriggerWriteResultV1Schema.parse(await action(WORKFLOW_TRIGGER_ADD_ACTION_ID, {
                    workflow: definitionId, project: { machineId, directory: testDir }, executionTarget: { kind: 'detached_run' },
                    deploymentEnvironment: env, trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'cron', scheduleExpr: `0 5 ${day} 11 *`, everyMs: null, timezone: 'UTC' } },
                }, { change: true }));
                assert.ok(result.triggerId);
                const address = { automationId: result.set.automationId, triggerId: result.triggerId };
                triggers.push(address);
                return address;
            };
            const attached = async () => {
                const result = await call('owner', '/v3/automations/query', 'POST', { subject });
                assert.equal(result.status, 200);
                return result.data.attached;
            };
            try {
                const first = await register(2);
                const second = await register(3);
                const { automationId, triggerId } = first;
                assert.equal(second.automationId, automationId);
                assert.notEqual(second.triggerId, triggerId);
                const readSet = async () => (await attached()).filter(row => row.automationId === automationId);
                const before = await readSet();
                const selected = before.find(row => row.triggerId === triggerId);
                const sibling = before.find(row => row.triggerId === second.triggerId);
                assert.ok(selected?.enabled && sibling?.enabled);
                assert.equal(selected.workflowDefinitionId, definitionId);
                const route = `/v3/automations/${automationId}/triggers`;
                const denied = async (role, method, body, requestPath = route) => {
                    const result = await call(role, requestPath, method, body);
                    assert.equal(result.status, 404);
                    assert.equal(result.data.error, 'automation_not_found');
                };
                const privateRecipe = () => denied('manager', 'GET', undefined, `/v3/automations/${automationId}`);
                await privateRecipe();
                const withdrawal = (operation, revision) => mount('manager', async (page, open) => {
                    assert.ok((await open(path, { deploymentEnvironment: environmentId, deploymentTab: 'overview' }))?.ok());
                    const row = id => byId(page, `subject-triggers-read-only:${automationId}:${id}`);
                    await row(triggerId).waitFor();
                    await row(sibling.triggerId).waitFor();
                    await byId(page, `subject-triggers:${automationId}:${triggerId}-more`).click();
                    const pause = operation === 'pause';
                    const press = async () => {
                        await page.getByTestId(`${operation}-attached-schedule`).click();
                        if (!pause) await page.getByTestId('web-modal-confirm').click();
                    };
                    const [response] = await Promise.all([
                        page.waitForResponse(response => new URL(response.url()).pathname === route
                            && response.request().method() === (pause ? 'PATCH' : 'DELETE')),
                        press(),
                    ]);
                    assert.deepEqual(response.request().postDataJSON(), { triggerId, expectedRevision: revision, ...(pause ? { enabled: false } : {}) });
                    assert.equal(response.status(), 200);
                    assert.deepEqual(await response.json(), { withdrawn: true });
                    if (pause) await row(triggerId).getByText(/\bOff\b/u).waitFor();
                    else await row(triggerId).waitFor({ state: 'hidden' });
                    await row(sibling.triggerId).waitFor();
                });
                for (const role of ['member', 'outsider']) await denied(role, 'PATCH', {
                    triggerId, expectedRevision: selected.revision, enabled: false,
                });
                await withdrawal('pause', selected.revision);
                const afterPause = await readSet();
                assert.deepEqual(afterPause.find(row => row.triggerId === sibling.triggerId), sibling);
                const paused = afterPause.find(row => row.triggerId === triggerId);
                assert.equal(paused?.enabled, false);
                const locator = { triggerId, expectedRevision: paused.revision };
                await denied('manager', 'PATCH', { ...locator, enabled: true });
                for (const role of ['member', 'outsider']) await denied(role, 'DELETE', locator);
                await withdrawal('remove', paused.revision);
                assert.deepEqual(await readSet(), [sibling]);
                await privateRecipe();
                await readMemberOptIn();
                const removed = await call('owner', '/v1/teams/members/remove', 'POST', { v: 1, teamId, membershipId: members.manager });
                assert.equal(removed.status, 200);
                assert.equal(removed.data.membershipId, members.manager);
                assert.equal(removed.data.status, 'removed');
                await denied('manager', 'PATCH', { triggerId: sibling.triggerId, expectedRevision: sibling.revision, enabled: false });
                assert.deepEqual(await readSet(), [sibling]);
                await readMemberOptIn();
                report('D42 attached schedule withdrawal PASS', { environmentId, triggerId, siblingId: sibling.triggerId });
            } finally {
                for (const address of triggers) await retire('authored schedule', async () => {
                    if ((await attached()).some(row => row.triggerId === address.triggerId)) {
                        await action(WORKFLOW_TRIGGER_REMOVE_ACTION_ID, address, { change: true });
                    }
                });
            }
        });
    } finally {
        if (machineShared) await retire('Team Machine view', async () => assert.equal(
            (await call('owner', machineAccess, 'DELETE', { principal: { kind: 'team', teamId } })).status, 200));
        if (teamId) await retire('Team', async () => assert.equal((await call('owner', '/v1/teams/archive', 'POST', { v: 1, teamId })).status, 200));
        for (const role of ['outsider', 'manager', 'member']) if (actors[role]) {
            await retire(role, async () => {
                assert.equal((await call(role, '/v1/auth/account/delete', 'POST', { confirmation: 'DELETE' })).status, 200);
                assert.equal((await call(role, '/v1/account/profile')).status, 401);
            });
            actors[role].auth.accountSigningSeed.fill(0);
            actors[role].auth.accountMachineKey.fill(0);
        }
    }
}

assert.ok(config.values['reader-file'] && isAbsolute(config.values['reader-file']));
if (config.values['check-config']) {
    report('Schedule replay configuration valid', { app: config.app, home: config.home });
} else {
    const databaseUrl = (await readFile(config.values['reader-file'], 'utf8')).trim();
    const address = URL.parse(databaseUrl);
    assert.ok(address && /^[a-z0-9-]+\.pooler\.supabase\.com$/u.test(address.hostname), 'Use the authorized Supabase reader');
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, databaseUrl));
}
