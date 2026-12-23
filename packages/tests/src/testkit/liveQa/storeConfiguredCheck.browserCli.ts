/**
 * Signed Store Installed Check replay on a Linux host with a user systemd instance.
 *
 * ./apps/stack/bin/hstack-exec --local --local-reason='Own the disposable local Machine fixtures' -- \
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeConfiguredCheck.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA --fixture-ip=LOCAL_IPV4
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { chromium } from '@playwright/test';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { HEALTH_CHECK_SETUP_ACTION_REF_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HealthCheckSetupInputV1Schema, HealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { MachineServicesDiscoveryResultV1Schema, MachineServicesListResultV1Schema, MachineServiceWatchMutationResultV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';

import { createTestAccountRecoveryAuth, createTestAuth } from '../auth';
import { startTestDaemon } from '../daemon/daemon';
import { fetchMachineIdentities } from '../machineIdentity';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' }, 'fixture-ip': { type: 'string' },
    } });
    const origin = (value: string | undefined) => {
        const url = new URL(value ?? '');
        assert.equal(url.href, url.origin + '/');
        assert(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)));
        return url.origin;
    };
    const homeId = values['home-id'] ?? '';
    const appSha = values['app-sha'] ?? '';
    assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    const fixtureIp = values['fixture-ip'];
    assert(fixtureIp && Object.values(networkInterfaces()).flat().some(address =>
        address?.family === 'IPv4' && !address.internal && address.address === fixtureIp));
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        fixtureIp, checkOnly: values['check-config'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-configured-check-'));
    const targetHome = join(testDir, 'target');
    const observerHome = join(testDir, 'observer');
    const daemonEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: config.home, HAPPIER_WEBAPP_URL: config.app,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' };
    delete daemonEnv.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
    const run = promisify(execFile);
    const cleanup: [string, () => Promise<unknown>][] = [];
    let step = 'create the disposable Account';
    const asRecord = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : {};
    const cli = (cliHomeDir: string, args: string[], stdin?: string) => runCliJson({
        testDir, cliHomeDir, serverUrl: config.home, webappUrl: config.app, env: daemonEnv,
        label: randomUUID(), args, stdin, timeoutMs: null, acceptedExitCodes: [1, 2],
        launchOptions: { preferSourceEntrypoint: true },
    });
    const action = async (id: string, input: unknown, machineId?: string, approve = false): Promise<unknown> => {
        const response = await cli(targetHome, ['actions', 'invoke', id, '--input-json', JSON.stringify(input),
            ...(machineId ? ['--machine-id', machineId] : []), ...(approve ? ['--yes'] : []), '--json']);
        if (!response.ok) {
            const safe = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9_]{1,90}$/.test(value) ? value : null;
            const error = asRecord(response.error);
            const cause = asRecord(error.failureCause);
            console.log(JSON.stringify({ journey: 'store-configured-check', action: id, error: safe(error.code),
                cause: safe(cause.errorCode), status: typeof cause.httpStatus === 'number' ? cause.httpStatus : null }));
        }
        assert(response.ok, `Signed ${id} refused`);
        const data = asRecord(response.data);
        const output = asRecord(asRecord(data.execution).result ?? data.result ?? response.data);
        if (output.kind !== 'approval_request_created') return output;
        assert(approve && typeof output.artifactId === 'string');
        const decision = asRecord(await action('approval.request.decide', { artifactId: output.artifactId, decision: 'approve' }));
        const settled = asRecord(await action('approval.request.get', { artifactId: output.artifactId }));
        const execution = asRecord(asRecord(settled.request).execution ?? settled.execution ?? asRecord(decision.liveExecution).execution);
        assert.equal(execution.ok, true, `Approval refused ${id}`);
        return execution.result;
    };
    try {
        const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        const initial = await createTestAuth(config.home, { allowPlain: true });
        let token = initial.token;
        cleanup.push(['erase disposable Account and retire its token', async () => {
            const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
            const erase = () => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
            });
            let erased = await erase();
            if (erased.status === 401 || erased.status === 403) {
                await erased.body?.cancel();
                token = (await createTestAccountRecoveryAuth(config.home, initial, 'ml-dsa-65')).token;
                headers.Authorization = `Bearer ${token}`;
                erased = await erase();
            }
            assert.equal(erased.status, 200);
            assert.equal((await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' })).status, 401);
        }]);
        const recovery = formatRecoveryKey(initial.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const auth = await createTestAccountRecoveryAuth(config.home, initial);
        token = auth.token;

        const signedProfile = await fetch(new URL(profilePath, config.home), { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(signedProfile.status, 200);
        const accountId = (await signedProfile.json()).id;
        assert.equal(typeof accountId, 'string');

        step = 'recover the same Account in the shared App';
        const browser = await chromium.launch();
        cleanup.push(['close Chromium', () => browser.close()]);
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        step = 'mount the shared App Existing Home door';
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        step = 'open manual recovery on that Home';
        const manual = visible('restore-open-manual');
        const recoveryInput = visible('restore-manual-secret-input');
        await manual.or(recoveryInput).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        await fillSecretField(recoveryInput, recovery, 'the recovery key');
        const profile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void profile.catch(() => {});
        step = 'submit manual recovery and receive the signed Account Profile';
        await visible('restore-manual-submit').click();
        await profile;
        step = 'match the signed Account ID in native Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });

        step = 'enroll separate subject and observer Machines in the same disposable Account';
        const login = async (cliHome: string) => {
            const logged = await cli(cliHome, ['auth', 'login', '--secrets-json-stdin', '--json'],
                JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
            assert(logged.ok);
            const daemon = await startTestDaemon({ testDir: join(testDir, `daemon-${basename(cliHome)}`),
                happyHomeDir: cliHome, requireMachineControlReady: true, env: daemonEnv });
            cleanup.push(['stop the disposable daemon', daemon.stop]);
        };
        const machines = () => fetchMachineIdentities({ baseUrl: config.home, token });
        await login(targetHome);
        const [target] = await machines();
        assert(target);
        await login(observerHome);
        const [observer] = (await machines()).filter(row => row.id !== target.id);
        assert(observer && observer.id !== target.id);

        step = 'watch a disposable systemd unit on the subject Machine';
        const unit = `qa-store-check-${randomUUID().slice(0, 8)}.service`;
        await run('systemd-run', ['--user', '--quiet', '--unit', unit, '--property=Type=exec', '/usr/bin/sleep', 'infinity']);
        cleanup.push(['stop the test unit', () => run('systemctl', ['--user', 'stop', unit])]);
        const address = { serverId: config.homeId, machineId: target.id };
        const discovery = MachineServicesDiscoveryResultV1Schema.parse(await action('machines.services.discovery', address, target.id));
        assert(discovery.kind === 'snapshot');
        const candidate = discovery.candidates.find(row => row.nativeResourceId === `user/${unit}`);
        assert(candidate);
        const watched = MachineServiceWatchMutationResultV1Schema.parse(await action('machines.services.watch',
            { ...address, candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'development' }, target.id, true));
        assert(watched.kind === 'applied' || watched.kind === 'unchanged');
        const list = MachineServicesListResultV1Schema.parse(await action('machines.services.list', address, target.id));
        assert(list.kind === 'snapshot');
        const service = list.services.find(row => row.nativeInstance?.nativeResourceId === candidate.nativeResourceId);
        assert(service?.watchId && service.watchRevision);
        cleanup.push(['retire the exact watch', () => action('machines.services.unwatch', {
            ...address, watchId: service.watchId, expectedRevision: service.watchRevision,
        }, target.id, true)]);

        step = 'configure one saved HTTP check through the producer for the subject service';
        let hits = 0;
        let healthy = true;
        const fixturePath = `/health/${randomUUID()}`;
        const endpoint = createServer((request, reply) => {
            if (request.url !== fixturePath) return reply.writeHead(404).end();
            hits++;
            reply.writeHead(healthy ? 204 : 503).end();
        });
        endpoint.listen(0, config.fixtureIp);
        cleanup.push(['close the owned endpoint', () => new Promise((resolve, reject) => endpoint.close(error => error ? reject(error) : resolve(undefined)))]);
        await once(endpoint, 'listening');
        const local = endpoint.address();
        assert(local && typeof local !== 'string');
        const name = `QA HTTP ${randomUUID().slice(0, 8)}`;
        const subject = { kind: 'machineService', machineId: target.id, serviceId: service.serviceId } as const;
        const setup = HealthCheckSetupInputV1Schema.parse({ v: 1, subject, checks: [{
            checkId: 'http', name, kind: { pluginId: HEALTH_CHECK_SETUP_ACTION_REF_V1.pluginId, localId: 'http' },
            binding: { kind: 'healthCheck' }, config: { endpoint: `http://${config.fixtureIp}:${local.port}${fixturePath}`, expectStatus: 204 },
            periodMs: 300_000, consecutiveFailuresBeforeAlerting: 1,
        }], investigation: { mode: 'inbox' } });
        const plugin = (actionRef: { pluginId: string; localId: string }, input: unknown, approve = false) =>
            action('action.invoke', { action: actionRef, input }, observer.id, approve);
        const prepared = asRecord(await plugin(HEALTH_CHECK_SETUP_ACTION_REF_V1, setup, true));
        assert(typeof prepared.sourceInstanceId === 'string' && typeof prepared.sourceContractVersion === 'number');
        const source = HealthCheckSourceConfigV1Schema.parse(prepared.sourceConfig);
        assert.deepEqual(source.subject, subject);

        step = 'read the Home-reported materialization for the selected observer';
        const pluginId = HEALTH_CHECK_SETUP_ACTION_REF_V1.pluginId;
        const availability = await fetch(new URL(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'], config.home), {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ pluginIds: [pluginId] }), redirect: 'error',
        });
        assert.equal(availability.status, 200);
        const materializations = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(await availability.json());
        const candidates = materializations.snapshots.filter(snapshot => snapshot.machineId === observer.id)
            .flatMap(snapshot => snapshot.materializations).filter(item => item.pluginId === pluginId && item.enabled && item.trustState === 'trusted');
        console.log(JSON.stringify({ journey: 'store-configured-check', step, observerMachine: observer.id,
            installationPublished: Boolean(observer.installationId), candidates: candidates.map(item => item.materializationId),
            inventoryComplete: materializations.inventoryComplete }));
        assert.equal(candidates.length, 1, 'Expected one published, enabled and trusted materialization for the owned observer');
        const { materializationId } = candidates[0];

        step = 'enroll the prepared source on the separate observer and read the private assignment';
        const request = {
            name, observationOnly: { kind: 'observationOnly' }, includeEventDefinition: true,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceInstanceId: prepared.sourceInstanceId,
                sourceContractVersion: prepared.sourceContractVersion, sourceConfig: source, displayLabel: name,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: observer.id, pluginId, materializationId,
                } }, filter: null, maximumObservationAgeMs: null },
        };
        const parsed = WorkflowTriggerAddRequestV1Schema.safeParse(request);
        if (!parsed.success) {
            const issues = parsed.error.issues.flatMap(issue => issue.code === 'invalid_union' ? issue.errors.flat() : [issue]);
            console.log(JSON.stringify({ journey: 'store-configured-check', action: 'workflow.trigger.add',
                issues: issues.map(issue => ({ path: issue.path, code: issue.code })) }));
            assert.fail('The current Workflow schema refused saved Check enrollment');
        }
        const enrolled = WorkflowTriggerWriteResultV1Schema.parse(await action('workflow.trigger.add', parsed.data, undefined, true));
        const automationId = enrolled.set.automationId;
        const triggerId = enrolled.triggerId;
        assert(automationId && triggerId);
        cleanup.push(['remove the exact saved check', () => action('workflow.trigger.remove', { automationId }, undefined, true)]);
        const listed = WorkflowTriggerListResultV1Schema.parse(await action('workflow.trigger.list', {
            healthSource: { sourceInstanceIds: [prepared.sourceInstanceId] },
        }));
        const saved = listed.healthSources?.find(row => row.automationId === automationId && row.triggerId === triggerId);
        assert(saved && saved.observer);
        assert.equal(saved.observer.machineId, observer.id);
        assert.deepEqual(saved.source.subject, subject);
        console.log(JSON.stringify({ journey: 'store-configured-check', step: 'signed-native-target-and-observer',
            appSha: config.appSha, automationId, triggerId, subjectMachine: target.id, observerMachine: observer.id, serviceId: service.serviceId }));

        step = 'mount the phone Installed page and find its exact trigger row';
        const hitsBeforeOpen = hits;
        await open('/plugins?view=installed');
        const check = page.getByTestId(/^store\.installed\.section\.configuredCheck\.row\./)
            .and(page.locator(`[data-testid*="${triggerId}"]`)).filter({ visible: true }).first();
        await check.waitFor();
        assert.equal(hits, hitsBeforeOpen, 'Installed started a new request to the configured endpoint');
        step = 'open the Installed row and verify the exact native Check address';
        await check.click();
        await page.waitForURL(url => url.searchParams.get('automation') === automationId
            && url.searchParams.get('trigger') === triggerId && url.searchParams.get('check') === 'http');
        const detail = visible(`services.check.${automationId}.${triggerId}`);
        await detail.waitFor();
        step = 'verify the native Check shows its saved source';
        await visible('services.check.settings.from').waitFor();
        const now = visible('services.check.checkNow');
        for (const [available, code, expectedStatus] of [[false, 503, 'Down'], [true, 204, 'Passing']] as const) {
            step = `trigger the native phone Check now for HTTP ${code}`;
            healthy = available;
            const hitsBeforeCheck = hits;
            const latestResult = detail.getByTestId(/^services\.check\.result\.[0-9]+$/).first();
            const prior = await latestResult.count() ? await latestResult.getAttribute('data-testid') : null;
            if (!(await now.isVisible())) await visible('page-header-actions.trigger').click();
            await now.click();
            step = `read the new native ${expectedStatus} result for HTTP ${code}`;
            await latestResult.filter({ hasText: new RegExp(`\\b${code}\\b`) }).getByText(expectedStatus, { exact: true }).waitFor();
            const recorded = await latestResult.getAttribute('data-testid');
            assert.notEqual(recorded, prior);
            assert(hits > hitsBeforeCheck);
            console.log(JSON.stringify({ journey: 'store-configured-check', step, result: recorded, status: expectedStatus, code }));
        }
        step = 'return to the same Check row with Back';
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await page.waitForURL(url => url.pathname === '/plugins' && url.searchParams.get('view') === 'installed');
        await check.waitFor();
        console.log(JSON.stringify({ journey: 'store-configured-check', appSha: config.appSha, result: 'passed',
            nativeHits: hits, automationId, triggerId, subjectMachine: target.id, observerMachine: observer.id }));
    } catch (error) {
        console.error(`Store configured Check stopped at ${step} (${error instanceof Error ? error.name : 'unknown error'})`);
        process.exitCode = 1;
    } finally {
        let cleaned = true;
        for (const [label, close] of cleanup.reverse()) {
            try { await close(); } catch { console.error(`Fixture cleanup failed: ${label}`); cleaned = false; process.exitCode = 1; }
        }
        if (cleaned) {
            await rm(testDir, { recursive: true, force: true });
            console.log('Owned fixture retired, Account erased and former credential refused.');
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID, observed full App SHA and the fixture interface IPv4 address.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store configured Check configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
