import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createAutomationWorkflowRecipeFixture } from '../../../../../apps/server/sources/testkit/automationWorkflowRecipe.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { acceptsHostedTelemetryReader, hostedTelemetryPath, hostedTelemetryProviders, withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';
import { withDatabaseWorkbenchEnvironmentTeam } from './databaseWorkbench.environmentTeam.mjs';

// Run on the matched Home worker with this harness's daemon and App arguments.
// On a managed Home, pass the Team keeper's exact receipt on stdin when prompted.
const config = databaseWorkbenchConfiguration({
    'reader-file': { type: 'string' },
    provider: { type: 'string', default: 'supabase' },
});
const provider = config.values.provider;
const ownServer = provider === 'own';
assert.ok(ownServer || Object.hasOwn(hostedTelemetryProviders, provider), 'Select the fixture provider');
const hostedProvider = hostedTelemetryProviders[provider];
const label = ownServer ? 'Own-server' : hostedProvider.label;
const report = (step, evidence = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...evidence }));

async function replay(fixture, hosted) {
    const { homeId, action, testDir } = fixture;
    await withDatabaseWorkbenchEnvironmentTeam(fixture, {
        report, memberships: [['member', 'member'], ['manager', 'admin']],
    }, async ({ call, mount, retire, teamId, members, principal, machineId }) => {
        await withDatabaseWorkbenchTelemetryFixture(fixture, {
            label, hosted, report, sourceOwner: principal,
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
            if (ownServer) {
                for (const [pathname, status] of [['/checkout?fail=1', 500], ['/flush', 200]]) {
                    const response = await fetch(new URL(pathname, workload));
                    assert.equal(response.status, status);
                    await response.arrayBuffer();
                }
            } else {
                await mount('owner', async page => {
                    const workloadPage = await page.context().newPage();
                    try {
                        assert.ok((await workloadPage.goto(new URL(hostedTelemetryPath(hosted, ''), workload).href, { waitUntil: 'domcontentloaded' }))?.ok());
                        await workloadPage.getByText(hostedProvider.marker, { exact: true }).waitFor();
                        const [fault, receipt] = await Promise.all([
                            workloadPage.waitForEvent('pageerror'),
                            workloadPage.waitForResponse(response => response.url() === new URL(hostedTelemetryPath(hosted, 'browser-error'), workload).href
                                && response.request().method() === 'POST'),
                            workloadPage.getByRole('button', { name: 'Refresh arrivals', exact: true }).click(),
                        ]);
                        assert.ok(fault.message.includes(hostedProvider.browserException));
                        assert.equal(receipt.status(), 204);
                        await workloadPage.getByText('Exception recorded', { exact: true }).waitFor();
                    } finally { await workloadPage.close(); }
                });
            }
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
                report('D42 attached schedule withdrawal PASS', { provider, environmentId, triggerId, siblingId: sibling.triggerId });
            } finally {
                for (const address of triggers) await retire('authored schedule', async () => {
                    if ((await attached()).some(row => row.triggerId === address.triggerId)) {
                        await action(WORKFLOW_TRIGGER_REMOVE_ACTION_ID, address, { change: true });
                    }
                });
            }
        });
    });
}

if (!ownServer) assert.ok(config.values['reader-file'] && isAbsolute(config.values['reader-file']));
if (config.values['check-config']) {
    report('Schedule replay configuration valid', { app: config.app, home: config.home, provider });
} else if (ownServer) {
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture));
} else {
    const databaseUrl = (await readFile(config.values['reader-file'], 'utf8')).trim();
    assert.ok(acceptsHostedTelemetryReader(hostedProvider, databaseUrl), `Use the authorized ${label} reader`);
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, { ...hostedProvider, databaseUrl }));
}
