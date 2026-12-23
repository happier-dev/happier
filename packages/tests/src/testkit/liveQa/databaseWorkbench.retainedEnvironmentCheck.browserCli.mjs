import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { seedCliAuthForTestAccount } from '../cliAuth.ts';
import { sleep, waitFor } from '../timing.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { withDatabaseWorkbenchEnvironmentTeam } from './databaseWorkbench.environmentTeam.mjs';
import { acceptsHostedTelemetryReader, hostedTelemetryPath, hostedTelemetryProviders, withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';

// Run on a matched Home worker. Supply the bed and daemon attestation arguments
// and the selected provider's scoped SQL reader file. On managed Home, pass the Team keeper's
// exact receipt through stdin when prompted.
const config = databaseWorkbenchConfiguration({ 'reader-file': { type: 'string' }, provider: { type: 'string' },
    'sampled-own-trend': { type: 'boolean' }, 'sampled-own-recovery': { type: 'boolean' } });
const report = (step, evidence = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...evidence }));
const providerId = config.values.provider ?? 'neon';
assert.ok(Object.hasOwn(hostedTelemetryProviders, providerId), 'Choose a hosted fixture provider');
const provider = hostedTelemetryProviders[providerId];
const checkName = `D42 shared ${provider.label} p95`;
const id = (page, testId) => page.getByTestId(testId).filter({ visible: true }).last();
const unwrap = reply => reply?.liveExecution?.result ?? reply?.execution?.result ?? reply?.result ?? reply;

async function saveAndOpen(page, open, sourceId, environmentId, {
    name: nameForCheck = checkName, endpoint = hostedTelemetryPath(provider, 'key-flow'), requireTrend = false,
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
    await saveThreshold(page, 60000);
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
    return checkId;
}

async function saveThreshold(page, limit) {
    const form = id(page, 'health-setup-form');
    await form.waitFor();
    const field = 'health-setup-contributed-threshold-value';
    const threshold = form.locator(`input[data-testid="${field}"], [data-testid="${field}"] input`).last();
    await threshold.fill(String(limit));
    await threshold.press('Tab');
    await id(page, 'health-setup-add').or(id(page, 'health-setup-save')).last().click();
    const approve = page.getByRole('dialog').getByRole('button', { name: /^(Approve|Approve and run|Allow once|Confirm)$/iu }).last();
    const approvalLink = page.locator('[data-testid$="-approval"]').getByRole('button').filter({ visible: true }).last();
    await Promise.any([form.waitFor({ state: 'hidden' }), approve.waitFor(), approvalLink.waitFor()]);
    if (await approvalLink.isVisible()) await approvalLink.click();
    if (await form.isVisible()) await approve.click();
    await form.waitFor({ state: 'hidden' });
}

async function runFreshCheck(page, expected) {
    const results = page.locator('[data-testid^="services.check.result."]:visible');
    const previous = await results.count() ? await results.first().getAttribute('data-testid') : null;
    await id(page, 'services.check.checkNow').click();
    await page.waitForFunction(last => {
        const row = document.querySelector('[data-testid^="services.check.result."]');
        return row && row.getAttribute('data-testid') !== last;
    }, previous);
    const observedAt = (await results.first().getAttribute('data-testid'))?.match(/^services\.check\.result\.(\d+)$/u)?.[1];
    const label = (await results.first().innerText()).match(expected)?.[0];
    assert.ok(observedAt && label, `Expected current result to match ${expected}`);
    return { observedAt, label };
}

async function saveAndRun(page, open, sourceId, environmentId, options) {
    const checkId = await saveAndOpen(page, open, sourceId, environmentId, options);
    return { checkId, ...(await runFreshCheck(page, /\b(Passing|Healthy)\b/u)) };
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

async function replaySampledOwnRecovery(fixture) {
    const { action, browserStep, homeId } = fixture;
    const endpoint = '/orders';
    const name = 'DBW Own Key Flow recovery';
    const thresholdMs = 250;
    const slowCount = 3;
    // Keep actual slow observations below 5% of the final p95 population.
    const fastCount = slowCount * 25;
    const mount = operation => browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
        await operation(page, open);
    }, { restoreAccount: true });

    await withDatabaseWorkbenchTelemetryFixture(fixture, { label: 'Own Key Flow recovery', report },
        async ({ sourceId, environmentId, workload }) => {
            const hit = async (path, options) => {
                const response = await fetch(new URL(path, workload), options);
                if (!response.ok) throw new Error(`Fixture ${path} returned ${response.status}`);
                return response;
            };
            const flush = async () => {
                await (await hit('/flush')).json();
                const metrics = await (await hit('/metrics-flush')).json();
                assert.equal(metrics.enabled, true);
            };
            const exact = async checkId => {
                const { healthSources } = unwrap(await action(WORKFLOW_TRIGGER_LIST_ACTION_ID, { healthSource: { environmentId } }));
                const item = healthSources.find(row => row.source.checks.some(check => check.checkId === checkId));
                const check = item?.source.checks.find(check => check.checkId === checkId);
                assert.ok(check && item.triggerId);
                return { triggerId: item.triggerId, check };
            };
            const observe = async ({ config: { measure, serviceName, windowMs } }, predicate, stage) => {
                let observed;
                await waitFor(async () => {
                    const until = Date.now();
                    // This Action's own answer is { result, trend }, so it is not unwrapped a second time.
                    const { result } = await action(TELEMETRY_METRICS_READ_ACTION_ID_V1, {
                        serverId: homeId, environmentId, serviceName, measure, since: until - windowMs, until,
                    });
                    assert.ok(result?.measurements, `${stage}: metrics read answered ${result?.status ?? 'without a result'}`
                        + ` (${result?.cause?.reason ?? 'no cause'})`);
                    observed = result.measurements;
                    return typeof observed.value === 'number' && predicate(observed);
                }, { context: stage, intervalMs: 1000, failFast: true });
                report(stage, { value: observed.value, requestCount: observed.requestCount, basis: observed.basis });
            };
            let checkId;
            let definition;
            let detail;
            let failed;
            let passed;
            await mount(async (page, open) => {
                checkId = await saveAndOpen(page, open, sourceId, environmentId, { name, endpoint });
                const before = await exact(checkId);
                assert.equal(before.check.config.threshold.value, 60000);
                await id(page, 'services.check.menu').click();
                await id(page, 'services.check.menu.edit').click();
                await saveThreshold(page, thresholdMs);
                definition = await exact(checkId);
                assert.equal(definition.triggerId, before.triggerId);
                assert.deepEqual(definition.check.config.threshold, { operator: 'above', value: thresholdMs });
                assert.deepEqual(definition.check.config.measure, { kind: 'route', routes: [{ method: 'GET', route: endpoint }], statistic: 'p95' });
                detail = new URL(page.url());
                report('Own Monitoring threshold saved', { checkId, triggerId: definition.triggerId, thresholdMs });
                for (let index = 0; index < slowCount; index++) {
                    const control = new AbortController();
                    const end = hit(endpoint + '?paceCapture=1', { signal: control.signal })
                        .then(async response => ({ body: await response.arrayBuffer() })).catch(error => ({ error }));
                    try {
                        for (let query = 0; query < 3; query++) {
                            // This delay is part of the measured HTTP workload.
                            await sleep(thresholdMs);
                            await waitFor(async () => {
                                const response = await fetch(new URL('/f7/continue', workload), { method: 'POST' });
                                if (response.status === 409) return false;
                                assert.equal(response.status, 204);
                                return true;
                            }, { context: 'release one paced Orders query', failFast: true });
                        }
                        const outcome = await end;
                        if ('error' in outcome) throw outcome.error;
                    } finally {
                        control.abort();
                        await end;
                    }
                }
                await flush();
                await observe(definition.check, row => row.value > thresholdMs, 'Own Monitoring slow p95');
                failed = await runFreshCheck(page, /\bFailing\b/u);
                report('Own Monitoring retained failing result', { checkId, ...failed });

                for (let index = 0; index < fastCount; index++) await (await hit(endpoint)).arrayBuffer();
                await flush();
                await observe(definition.check, row => row.requestCount >= fastCount && row.value < thresholdMs, 'Own Monitoring fast p95');
                passed = await runFreshCheck(page, /\b(Passing|Healthy)\b/u);
                assert.notEqual(passed.observedAt, failed.observedAt);
                assert.deepEqual(await exact(checkId), definition);
                report('Own Monitoring retained passing result', { checkId, ...passed });
            });
            await mount(async (page, open) => {
                await open(detail.pathname, Object.fromEntries(detail.searchParams));
                for (const result of [failed, passed]) {
                    const row = id(page, `services.check.result.${result.observedAt}`);
                    await row.waitFor();
                    assert.ok((await row.innerText()).includes(result.label));
                }
                assert.deepEqual(await exact(checkId), definition);
                report('Own Monitoring unchanged-check cold reopen PASS', { checkId, triggerId: definition.triggerId,
                    thresholdMs, failed, passed });
            });
        });
}

if (!config.values['sampled-own-trend'] && !config.values['sampled-own-recovery']) {
    assert.ok(isAbsolute(config.values['reader-file'] ?? ''), 'Pass the scoped SQL reader file');
}
if (config.values['check-config']) report('configuration-ok');
else if (config.values['sampled-own-recovery']) await withDatabaseWorkbenchAccount(config, replaySampledOwnRecovery, { machineSignIn: 'recovery' });
else if (config.values['sampled-own-trend']) await withDatabaseWorkbenchAccount(config, replaySampledOwnTrend);
else {
    const databaseUrl = (await readFile(config.values['reader-file'], 'utf8')).trim();
    assert.ok(acceptsHostedTelemetryReader(provider, databaseUrl),
        `Use the authorized scoped ${provider.label} reader`);
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, databaseUrl));
}
