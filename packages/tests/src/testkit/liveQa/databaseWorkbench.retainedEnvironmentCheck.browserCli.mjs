import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { seedCliAuthForTestAccount } from '../cliAuth.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { withDatabaseWorkbenchEnvironmentTeam } from './databaseWorkbench.environmentTeam.mjs';
import { acceptsHostedTelemetryReader, hostedKeyFlowEndpoint, hostedTelemetryProviders, withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';

// Run on a matched Home worker. Supply the bed and daemon attestation arguments
// and the selected provider's scoped SQL reader file. On managed Home, pass the Team keeper's
// exact receipt through stdin when prompted.
const config = databaseWorkbenchConfiguration({ 'reader-file': { type: 'string' }, provider: { type: 'string' },
    'sampled-own-trend': { type: 'boolean' } });
const report = (step, evidence = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...evidence }));
const providerId = config.values.provider ?? 'neon';
assert.ok(Object.hasOwn(hostedTelemetryProviders, providerId), 'Choose neon or supabase');
const provider = hostedTelemetryProviders[providerId];
const checkName = `D42 shared ${provider.label} p95`;
const id = (page, testId) => page.getByTestId(testId).filter({ visible: true }).last();
const unwrap = reply => reply?.liveExecution?.result ?? reply?.execution?.result ?? reply?.result ?? reply;

async function saveAndRun(page, open, sourceId, environmentId, {
    name: nameForCheck = checkName, endpoint = hostedKeyFlowEndpoint, requireTrend = false,
} = {}) {
    await open(`/deployments/${sourceId}`, { deploymentEnvironment: environmentId });
    await id(page, 'project-deployments.environment.tab:telemetry').click();
    await id(page, 'project-deployments.telemetry.tab:endpoints').click();
    await id(page, 'project-deployments.telemetry.window:day').click();
    const route = `GET ${endpoint}`;
    await id(page, `telemetry.capture.endpoint.${route}`).hover();
    await page.getByLabel(`Actions for ${route}`, { exact: true }).last().click();
    await page.getByText(/Add (a )?check/iu).filter({ visible: true }).last().click();
    const form = id(page, 'health-setup-form');
    await form.waitFor();
    const field = name => form.locator(`input[data-testid="${name}"], [data-testid="${name}"] input`).last();
    const name = field('health-setup-name');
    if (!await name.isVisible()) await id(page, 'health-setup-more.header').click();
    await name.fill(nameForCheck);
    await name.press('Tab');
    await field('health-setup-contributed-windowMs').fill('86400000');
    const threshold = field('health-setup-contributed-threshold-value');
    await threshold.fill('60000');
    await threshold.press('Tab');
    await id(page, 'health-setup-add').or(id(page, 'health-setup-save')).last().click();
    const approve = page.getByRole('dialog').getByRole('button', { name: /^(Approve|Approve and run|Allow once|Confirm)$/iu }).last();
    const approvalLink = page.locator('[data-testid$="-approval"]').getByRole('button').filter({ visible: true }).last();
    await Promise.any([form.waitFor({ state: 'hidden' }), approve.waitFor(), approvalLink.waitFor()]);
    if (await approvalLink.isVisible()) await approvalLink.click();
    if (await form.isVisible()) await approve.click();
    await form.waitFor({ state: 'hidden' });
    await open('/monitoring');
    await page.getByRole('button', { name: new RegExp(`^${nameForCheck},`, 'u') }).filter({ visible: true }).last().click();
    const openPage = id(page, 'services.checks.detailPane.openAsPage');
    const exactPage = page.waitForURL(/\/projects\/deployments\/check/u);
    if (await Promise.any([openPage.waitFor().then(() => true), exactPage.then(() => false)])) await openPage.click();
    await exactPage;
    if (requireTrend) {
        await id(page, 'services.check.keyFlow.latency').waitFor();
        await id(page, 'services.check.keyFlow.routes').getByText(route, { exact: true }).waitFor();
    }
    const checkId = new URL(page.url()).searchParams.get('check');
    assert.ok(checkId);
    const results = page.locator('[data-testid^="services.check.result."]:visible');
    const previous = await results.count() ? await results.first().getAttribute('data-testid') : null;
    await id(page, 'services.check.checkNow').click();
    await page.waitForFunction(last => {
        const row = document.querySelector('[data-testid^="services.check.result."]');
        return row && row.getAttribute('data-testid') !== last;
    }, previous);
    const observedAt = (await results.first().getAttribute('data-testid'))?.match(/^services\.check\.result\.(\d+)$/u)?.[1];
    const label = (await results.first().innerText()).match(/\b(Passing|Healthy)\b/u)?.[1];
    assert.ok(observedAt && label);
    return { checkId, observedAt, label };
}

async function readRetainedAsMember(fixture, member, selector, machineId) {
    const { home, homeId, app, testDir, env, spec } = fixture;
    const cliHomeDir = join(testDir, 'member-cli');
    const signed = await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: home,
        expectedHomeServerIdentityId: homeId, mode: 'dataKey', auth: member.terminal });
    const actionId = formatQualifiedPluginActionId(ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1);
    const reply = await runCliJson({ testDir, cliHomeDir, serverUrl: home, webappUrl: app, cliLaunchSpec: spec,
        env: { ...env, HAPPIER_HOME_DIR: cliHomeDir }, label: 'D42 admitted member saved check',
        args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify(selector),
            '--server-id', signed.serverId, '--machine-id', machineId, '--yes', '--json'] });
    assert.equal(reply.ok, true);
    return unwrap(reply.data);
}

async function replay(fixture, databaseUrl) {
    const { action, homeId } = fixture;
    const { label } = provider;
    await withDatabaseWorkbenchEnvironmentTeam(fixture, { report, memberships: [['member', 'member']] }, async team => {
        await withDatabaseWorkbenchTelemetryFixture(fixture, { label, hosted: { ...provider, databaseUrl }, report,
            sourceOwner: team.principal }, async ({ sourceId, environmentId }) => {
            let saved;
            await team.mount('owner', async (page, open) => {
                saved = await saveAndRun(page, open, sourceId, environmentId);
            });
            const { healthSources } = unwrap(await action(WORKFLOW_TRIGGER_LIST_ACTION_ID, { healthSource: { environmentId } }));
            const exact = healthSources.find(item => item.source.checks.some(check => check.checkId === saved.checkId));
            assert.ok(exact?.automationId && exact.triggerId);
            const { automationId, triggerId } = exact;
            const query = { savedHealthWatchers: { serverId: homeId, environmentId } };
            const member = await team.call('member', '/v3/automations/query', 'POST', query);
            assert.equal(member.status, 200);
            const watcher = member.data.savedHealthWatchers.find(item => item.triggerId === triggerId);
            assert.equal(watcher?.authorAccountId, fixture.accountId);
            assert.equal(watcher.environmentId, environmentId);
            const retained = await readRetainedAsMember(fixture, team.actors.member,
                { serverId: homeId, environmentId, triggerIds: [triggerId] }, team.machineId);
            const selected = retained.items.find(item => item.triggerId === triggerId && item.checkId === saved.checkId);
            assert.ok(selected?.retained && [selected.retained.result, ...(selected.retained.recentResults ?? [])]
                .some(sample => String(sample?.observedAt) === saved.observedAt));
            const outsider = await team.call('outsider', '/v3/automations/query', 'POST', query);
            assert.equal(outsider.status, 403);
            assert.equal(outsider.data.errorCode ?? outsider.data.error, 'source_access_denied');
            await team.mount('member', async (page, open) => {
                const read = async testId => {
                    await id(page, testId).click();
                    const result = id(page, `services.check.result.${saved.observedAt}`);
                    await result.waitFor();
                    assert.match(await result.innerText(), new RegExp(`\\b${saved.label}\\b`, 'u'));
                    assert.equal(await id(page, 'services.check.checkNow').isVisible(), false);
                };
                await open('/monitoring');
                await read(`services.checks.row.${automationId}.${triggerId}`);
                await open(`/deployments/${sourceId}`, { deploymentEnvironment: environmentId, deploymentTab: 'settings', deploymentSection: 'checks-alerts' });
                await read(`project-deployments.environment.settings.checks-alerts.shared.${triggerId}.${saved.checkId}`);
            });
            report(`D42 ${label} retained Check PASS`, { environmentId, triggerId, ...saved });
        });
    });
}

async function replaySampledOwnTrend(fixture) {
    const endpoint = '/orders';
    const name = 'DBW sampled Own Key Flow';
    await withDatabaseWorkbenchTelemetryFixture(fixture, { label: 'Sampled Own Key Flow', report },
        async ({ sourceId, environmentId, workload }) => {
            for (let index = 0; index < 3; index++) {
                const response = await fetch(new URL(endpoint + '?captureLog=1', workload));
                assert(response.ok);
                await response.arrayBuffer();
            }
            assert((await fetch(new URL('/flush', workload))).ok);
            await fixture.browserStep(async (page, open) => {
                const outcome = await saveAndRun(page, open, sourceId, environmentId, { name, endpoint, requireTrend: true });
                report('Sampled Own Key Flow chart and fresh Check Now PASS', outcome);
            });
        });
}

if (!config.values['sampled-own-trend']) assert.ok(isAbsolute(config.values['reader-file'] ?? ''), 'Pass the scoped SQL reader file');
if (config.values['check-config']) report('configuration-ok');
else if (config.values['sampled-own-trend']) await withDatabaseWorkbenchAccount(config, replaySampledOwnTrend);
else {
    const databaseUrl = (await readFile(config.values['reader-file'], 'utf8')).trim();
    assert.ok(acceptsHostedTelemetryReader(provider, databaseUrl),
        `Use the authorized TLS-verified ${provider.label} reader`);
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, databaseUrl));
}
