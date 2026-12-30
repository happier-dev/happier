import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PassThrough } from 'node:stream';

import { chromium } from '@playwright/test';

import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload.ts';
import { createSkillStore } from '../../../../../apps/cli/src/prompts/skills/store/skillStore.ts';
import { applyCliRuntimeLaunchProvenanceEnv, resolveCliRuntimeLaunchSpec } from '../../../../../apps/stack/scripts/runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { sourceDaemonCommandEnv } from '../../../../../apps/stack/scripts/runtime/launch/sourceDaemonCommandEnv.mjs';
import { readSelectedSourceRuntimeRecord } from '../../../../../apps/stack/scripts/runtime/shared/source_bundle_record.mjs';
import { assertCanonicalManagedStackName } from '../../../../../apps/stack/scripts/utils/stack/names.mjs';
import { resolveStacksStorageRoot } from '../../../../../apps/stack/scripts/utils/stack/repo_stack_identity.mjs';
import { runQaBrowserWorker } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser.mjs';
import { createPqEnrolledTestAccount, createTestAuth, createTestAuthWithRecoveryCustody, createTestTerminalAuth } from '../auth.ts';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../cliAuth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { pairRecoveryMachineFixture } from '../recoveryMachinePairing.ts';
import { buildCredentialsAuthBootstrapStorageSnapshot } from '../uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { installAuthBootstrapStorageSnapshot } from '../uiE2e/readLegacyAuthSecretFromLocalStorage.ts';
import { gotoCommittedWithRetries, openOwnedAppRoute } from '../uiE2e/pageNavigation.ts';
import { requestToFixtureHome, retireLiveUsageAccount, writeLiveAccountRecoveryCustody } from './usageLiveAccount.mjs';

export function databaseWorkbenchConfiguration(options = {}, args = process.argv.slice(2)) {
    const { values } = parseArgs({ args, options: {
        'bed-url': { type: 'string' },
        'home-url': { type: 'string' },
        'home-id': { type: 'string' },
        'home-stack': { type: 'string' },
        'home-observation': { type: 'string' },
        'app-asset': { type: 'string' },
        'app-asset-sri': { type: 'string' },
        'loaded-sha': { type: 'string' },
        'home-loaded-sha': { type: 'string' },
        'daemon-loaded-sha': { type: 'string' },
        'daemon-stack': { type: 'string' },
        'storage-scope': { type: 'string', default: '' },
        'check-config': { type: 'boolean' },
        ...options,
    } });
    const origin = name => {
        const url = new URL(values[name] ?? '');
        assert.equal(url.protocol, 'https:');
        assert.equal(url.href, url.origin + '/');
        return url.origin;
    };
    assert.match(values['loaded-sha'] ?? '', /^[a-f0-9]{40}$/u, 'Pass the observed App source SHA');
    for (const component of ['home', 'daemon']) {
        const key = `${component}-loaded-sha`;
        if (values[key] !== undefined) assert.match(values[key], /^[a-f0-9]{40}$/u, `Pass the observed ${component} source SHA`);
    }
    assert.ok(isAbsolute(values['daemon-stack'] ?? ''), 'Pass the local prepared daemon stack path');
    values['home-stack'] = assertCanonicalManagedStackName(values['home-stack'], 'worker Home');
    assert.ok(values['app-asset'], 'Pass the served App entry script path');
    return { app: origin('bed-url'), home: origin('home-url'), values };
}

export async function attestDatabaseWorkbenchRuntime({ app, home, values }) {
    const stackName = assertCanonicalManagedStackName(values['home-stack'], 'worker Home');
    const homeRevision = values['home-loaded-sha'] ?? values['loaded-sha'];
    const asset = new URL(values['app-asset'], app);
    assert.equal(asset.origin, app, 'App entry script must be same-origin');
    const integrity = values['app-asset-sri'];
    if (integrity) assert.match(integrity, /^sha256-[A-Za-z0-9+/]{43}=$/u, 'Use the observed App entry SHA-256 SRI');
    else assert.match(asset.pathname, /-[a-f0-9]{32}\.js$/u, 'A mutable App entry needs its observed SHA-256 SRI');
    const fetchOptions = { redirect: 'error', cache: 'no-store' };
    const [page, health, baseline] = await Promise.all([
        fetch(app, fetchOptions),
        fetch(new URL('/health', home), fetchOptions),
        fetch(new URL('/v1/features', home), fetchOptions),
    ]);
    assert.ok(health.ok && baseline.ok, 'Expected a live Home');
    assert.ok(page.ok, 'Expected a live App');
    const scripts = (await page.text()).matchAll(/<script\s[^>]*?\bsrc\s*=\s*(["'])(.*?)\1/giu);
    assert.ok([...scripts].some(([, , src]) => new URL(src.replaceAll('&amp;', '&'), app).href === asset.href), 'App entry script mismatch');
    const bundle = await fetch(asset, fetchOptions);
    assert.ok(bundle.ok && bundle.body, 'Expected the attached App entry script');
    if (integrity) {
        const hash = createHash('sha256');
        for await (const chunk of bundle.body) hash.update(chunk);
        assert.equal('sha256-' + hash.digest('base64'), integrity, 'App entry script content mismatch');
    } else {
        await bundle.body.cancel();
    }
    const homeId = (await baseline.json()).capabilities?.serverIdentity?.serverIdentityId;
    assert.ok(homeId);
    if (values['home-id']) assert.equal(homeId, values['home-id'], 'Home server identity mismatch');
    if (values['home-observation'] !== undefined) {
        // The controller observes the owned listener on its worker before dispatching a split-host fixture.
        const observation = JSON.parse(values['home-observation']);
        assert.equal(observation?.operation, 'paired-home-loaded', 'Expected the controller Home listener observation');
        assert.equal(`app-seat-${observation.label}`, stackName, 'Observed Home Stack mismatch');
        assert.equal(observation.home, home, 'Observed Home route mismatch');
        assert.equal(observation.app, app, 'Observed App route mismatch');
        assert.equal(observation.homeId, homeId, 'Observed Home identity mismatch');
        assert.equal(observation.source, homeRevision, 'Observed Home source mismatch');
        assert.ok(Number.isInteger(observation.ownedListenerPid) && observation.ownedListenerPid > 0);
        assert.match(observation.homeBundle, /^[a-f0-9]{16}$/u, 'Expected the observed Home bundle identity');
        return homeId;
    }
    const { readStackInfoSnapshot } = await import('../../../../../apps/stack/scripts/stack/stack_info_snapshot.mjs');
    const { baseDir, urls, runtime } = await readStackInfoSnapshot({
        rootDir: fileURLToPath(new URL('../../../../../apps/stack/', import.meta.url)),
        stackName,
        observeRemoteSourceRuntime: false,
        synchronizeDaemonState: false,
    });
    assert.ok(urls.canonicalServerUrl, 'Home Stack evidence has no canonical route');
    assert.equal(new URL(urls.canonicalServerUrl).origin, home, 'Home Stack route mismatch');
    const listener = runtime.serverProxy?.mode === 'proxy' ? runtime.components.serverBackend : runtime.components.server;
    assert.equal(listener.ownershipStatus, 'owned', 'Home Stack does not own the active listener');
    const capture = await readSelectedSourceRuntimeRecord({ stackBaseDir: baseDir, component: 'server', required: false });
    assert.ok(capture?.sourceCapture?.revision === homeRevision && !capture.sourceCapture.overlayDigest, 'Home loaded source mismatch');
    if (runtime.script === 'dev.mjs') {
        // Paired worker seats start through dev --no-watch. Bind the selected bundle to
        // the actual owned listener because ordinary dev startup has no reload verdict.
        const commands = await Promise.all(listener.ownedListenerPids.map(pid =>
            readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')));
        assert.ok(commands.some(command => command.split('\0').includes(capture.entrypoint)), 'Home loaded source mismatch');
    } else {
        const identity = runtime.sourceRuntimeIdentities?.server;
        assert.ok(identity?.loaded === capture.identity && identity.selected === capture.identity, 'Home loaded source mismatch');
    }
    return homeId;
}

export async function createDatabaseWorkbenchAccountFixture() {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'dbw-live-'));
    // Routed execution owns testDir and may remove it even when signed retirement fails.
    const signerRoot = join(resolveStacksStorageRoot(), 'dbw-qa-signers');
    let cliHome;
    try {
        await mkdir(signerRoot, { recursive: true, mode: 0o700 });
        cliHome = await mkdtemp(join(signerRoot, 'account-'));
    } catch (error) {
        await rm(testDir, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
    const cleanupFailures = [];
    let signedRetirementFailed = false;
    /** A signed resource the Account still owns keeps the Account and its signer for a later retirement. */
    function recordSignedRetirementFailure(resource) {
        signedRetirementFailed = true;
        cleanupFailures.push(`retire disposable ${resource}`);
    }
    async function finish({ accountId, retireAccount, recoveryLocator }) {
        let accountRetirementFailed = Boolean(recoveryLocator && !accountId);
        if (accountRetirementFailed) cleanupFailures.push('Account provisioning unconfirmed');
        if (retireAccount && !signedRetirementFailed) {
            try {
                await retireAccount();
            } catch {
                accountRetirementFailed = true;
                cleanupFailures.push('retire disposable Account');
            }
        }
        if (signedRetirementFailed || accountRetirementFailed) {
            console.error('Cleanup incomplete for disposable Account %s (signer directory %s): %s%s',
                accountId ?? 'unknown', cliHome, cleanupFailures.join(', '),
                recoveryLocator ? ` (recovery locator ${recoveryLocator})` : '');
            return false;
        }
        await createSkillStore({ happyHomeDir: cliHome }).retire().catch(error => {
            cleanupFailures.push(`retire disposable Skills (${error.code ?? error.name})`);
        });
        await rm(cliHome, { recursive: true, force: true }).catch(error => {
            cleanupFailures.push(`remove fixture signer directory (${error.code ?? error.name})`);
        });
        await rm(testDir, { recursive: true, force: true }).catch(error => {
            cleanupFailures.push(`remove fixture directory (${error.code ?? error.name})`);
        });
        if (cleanupFailures.length) {
            console.error('Cleanup incomplete for disposable Account %s: %s', accountId ?? 'unknown', cleanupFailures.join(', '));
        }
        return cleanupFailures.length === 0;
    }
    return { testDir, cliHome, cleanupFailures, recordSignedRetirementFailure, finish };
}

export async function readDatabaseWorkbenchDaemonCapture(values) {
    const capture = await readSelectedSourceRuntimeRecord({ stackBaseDir: values['daemon-stack'], component: 'daemon' });
    assert.equal(capture.sourceCapture.revision, values['daemon-loaded-sha'] ?? values['loaded-sha'], 'Daemon selected source mismatch');
    assert.ok(!capture.sourceCapture.overlayDigest, 'Use an origin-backed daemon capture');
    return capture;
}

export async function withDatabaseWorkbenchAccount({ app, home, values }, run, { accountMode = 'e2ee', machineSignIn = 'seeded', prepareDaemonEnv } = {}) {
    assert.ok(accountMode === 'e2ee' || accountMode === 'plain');
    const capture = await readDatabaseWorkbenchDaemonCapture(values);
    const spec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: {
        entrypoint: capture.entrypoint, cliDir: capture.cliDir, env: capture.env ?? {},
    } });
    const homeId = await attestDatabaseWorkbenchRuntime({ app, home, values });
    const homeOrigin = new URL(home);
    const fixture = await createDatabaseWorkbenchAccountFixture();
    const { testDir, cliHome, cleanupFailures } = fixture;
    let failed = false;
    let auth;
    let accountId;
    let recovery;
    let daemon;
    try {
        let terminal;
        if (accountMode === 'plain') {
            auth = await createTestAuth(home, { allowPlain: true });
            accountId = readAccountIdFromToken(auth.token);
            assert.ok(accountId);
            terminal = await createTestTerminalAuth(home, auth);
        } else {
            auth = await createTestAuthWithRecoveryCustody(home, async seed => {
                recovery = await writeLiveAccountRecoveryCustody({ home: homeOrigin, serverId: homeId, directory: cliHome, seed });
            });
            accountId = readAccountIdFromToken(auth.token);
            await recovery.bindAccount(accountId);
            const enrolled = await createPqEnrolledTestAccount(home, homeId, auth);
            auth = enrolled.auth;
            terminal = enrolled.terminal;
        }
        const mode = accountMode === 'plain' ? 'tokenOnly' : 'dataKey';
        const account = { mode, auth };
        const daemonEnv = await prepareDaemonEnv?.(testDir);
        const env = await sourceDaemonCommandEnv({ cliHomeDir: cliHome, cliLaunchSpec: spec,
            env: applyCliRuntimeLaunchProvenanceEnv({ cliLaunchSpec: spec, env: {
                ...process.env, ...daemonEnv, HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: home, HAPPIER_PUBLIC_SERVER_URL: home,
                HAPPIER_LOCAL_SERVER_URL: home, HAPPIER_WEBAPP_URL: app, HAPPIER_NO_BROWSER_OPEN: '1',
                HAPPIER_MANAGED_TOOLS_ROOT: join(testDir, 'tools'), XDG_CONFIG_HOME: join(testDir, 'agent-config'),
                XDG_DATA_HOME: join(testDir, 'agent-data'), OPENCODE_AUTH_CONTENT: '{}',
            } }),
        });
        const invokeCli = (label, args, stdin) => runCliJson({ testDir, cliHomeDir: cliHome, serverUrl: home, webappUrl: app,
            label: label + '-' + randomUUID(), args: [...args, '--json'], cliLaunchSpec: spec, env,
            ...(stdin === undefined ? {} : { stdin }), acceptedExitCodes: [1] });
        async function cli(label, args, stdin) {
            const response = await invokeCli(label, args, stdin);
            if (!response.ok || response.data?.ok === false) {
                const phase = response.error?.phase;
                const status = response.error?.status;
                const phaseLabel = typeof phase === 'string' && /^[a-z_]{1,48}$/u.test(phase) ? ` during ${phase}` : '';
                const statusLabel = Number.isInteger(status) && status >= 100 && status <= 599 ? `, HTTP ${status}` : '';
                throw new Error(label + ' failed' + phaseLabel + ' (' + (response.error?.code ?? response.data?.errorCode ?? response.kind) + statusLabel + ')');
            }
            return response.data;
        }
        let signed;
        if (machineSignIn === 'recovery') {
            assert.equal(accountMode, 'e2ee');
            signed = await pairRecoveryMachineFixture({ homeUrl: home, cliHome, accountId,
                recoverySeed: auth.accountSigningSeed, login: (args, stdin) => cli('recovery sign-in', args, stdin) });
        } else {
            signed = await seedCliAuthForTestAccount({
                cliHome, serverUrl: home, expectedHomeServerIdentityId: homeId, mode, auth: terminal,
            });
        }
        daemon = await startTestDaemon({ testDir, happyHomeDir: cliHome, requireMachineControlReady: true, env, cliLaunchSpec: spec });
        let storage;
        const browserStep = async (operation, { restoreAccount = false, bootstrapAccount, managedSession } = {}) => {
            const input = managedSession ? new PassThrough() : undefined;
            const ready = Promise.withResolvers();
            const managed = input && runQaBrowserWorker({ sessionName: managedSession, input,
                writeReady: ({ port }) => ready.resolve(`http://127.0.0.1:${port}`),
            });
            let browser;
            try {
                browser = managed ? await chromium.connectOverCDP(await Promise.race([ready.promise,
                    managed.then(() => { throw new Error('Managed browser closed before announcing its endpoint'); }),
                ])) : await chromium.launch({ args: ['--renderer-process-limit=3'] });
                const useStoredBrowserState = storage && !restoreAccount && !bootstrapAccount;
                const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'en-US',
                    ...(useStoredBrowserState ? { storageState: storage } : {}) });
                const page = await context.newPage();
                page.setDefaultTimeout(65_000);
                const failedRequests = [];
                page.on('requestfailed', request => failedRequests.push(
                    `${new URL(request.url()).pathname} ${request.failure()?.errorText ?? 'failed'}`.slice(0, 200)));
                if (bootstrapAccount || (!storage && !restoreAccount)) {
                    await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
                        serverUrl: home, credentials: buildTestAccountCliAuthCredentials(bootstrapAccount ?? account),
                        serverIdentityId: homeId, storageScope: values['storage-scope'],
                    }));
                }
                const openIn = page => (path, params = {}, ready) => {
                    const url = new URL(path, app);
                    url.search = new URLSearchParams({ serverId: homeId, server: home, happier_hmr: '0', ...params }).toString();
                    if (ready) return openOwnedAppRoute({ page, url: url.href, ready });
                    return gotoCommittedWithRetries(page, url.href);
                };
                const open = openIn(page);
                try { await operation(page, open, openIn); }
                catch (error) {
                    // The browser closes before the run settles, so the page is the only witness of what it showed.
                    // Visible text excludes field values, which hold the recovery key.
                    const shown = await page.locator('body').innerText().catch(() => 'page unavailable');
                    // A loading state has only an accessible name, so visible text alone reads as an empty page.
                    const states = await page.locator('[role="progressbar"],[role="alert"],[aria-busy="true"]').evaluateAll(
                        elements => elements.filter(element => element.checkVisibility()).map(element =>
                            `${element.getAttribute('role') ?? 'busy'}: ${element.getAttribute('aria-label') ?? ''}`)).catch(() => []);
                    console.log(JSON.stringify({ step: 'browser-step-failed', path: new URL(page.url()).pathname, shown, states,
                        failedRequests: failedRequests.slice(-20) }));
                    throw error;
                }
                if (!bootstrapAccount) storage = await context.storageState();
            } finally {
                try { await browser?.close(); }
                catch { cleanupFailures.push('close disposable browser'); }
                if (managed) {
                    input.end('close\n');
                    await managed.catch(() => cleanupFailures.push('stop managed browser'));
                }
            }
        };
        const actionArgs = (id, input, { onMachine = true, change = false, wait = false } = {}) => [
            'actions', 'invoke', id, '--input-json', JSON.stringify(input), '--server-id', signed.serverId,
            ...(onMachine ? ['--machine-id', signed.machineId] : []), ...(change ? ['--yes'] : []), ...(wait ? ['--wait'] : []),
        ];
        const action = (id, input, options) => cli(id, actionArgs(id, input, options));
        const invokeAction = (id, input, options) => invokeCli(id, actionArgs(id, input, options));
        async function reviewed(actionId, call, matches) {
            const first = await call;
            if (first?.kind !== 'approval_request_created') return first;
            const { artifactId } = first;
            const read = () => action('approval.request.get', { artifactId });
            const pending = await read();
            assert.equal(pending.artifactId, artifactId);
            assert.equal(pending.request.actionId, actionId);
            assert.equal(pending.request.status, 'open');
            assert.ok(matches(pending.request.actionArgs));
            await action('approval.request.decide', { artifactId, decision: 'approve' }, { change: true });
            const { request } = await read();
            assert.equal(request.decision?.kind, 'approve');
            assert.equal(request.status, 'executed');
            return request.execution.result;
        }
        const { installationId } = JSON.parse(await readFile(join(cliHome, 'installation-identity.json'), 'utf8'));
        assert.ok(installationId);
        await run({ action, invokeAction, reviewed, cli, browserStep, signed, accountId, homeId, home, app, installationId, testDir, spec, env, capture, auth,
            daemonState: daemon.state, recordSignedRetirementFailure: fixture.recordSignedRetirementFailure });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (daemon) await daemon.stop().catch(() => cleanupFailures.push('stop disposable Machine'));
        const recoveryLocator = recovery?.locator;
        const retireAccount = accountId && (async () => {
            const retired = await retireLiveUsageAccount({ home: homeOrigin, accountId, locator: recoveryLocator,
                request: (...args) => requestToFixtureHome(homeOrigin, auth.token, ...args),
            });
            assert.equal(retired.status, 'deleted');
        });
        if (!await fixture.finish({ accountId, retireAccount, recoveryLocator }) && !failed) process.exitCode = 1;
    }
}

export async function retireDatabaseWorkbenchEnvironment(
    { action, accountId, homeId, signed, recordSignedRetirementFailure }, { environmentId, sourceId, linkId },
) {
    let outstanding = `Environment ${environmentId}`;
    try {
        const address = { serverId: homeId, environmentId };
        const { environment } = await action('deployments.environments.get', address);
        assert.equal(environment.id, environmentId);
        assert.equal(environment.projectSourceId, sourceId);
        assert.equal(environment.createdByAccountId, accountId);
        assert.equal(environment.runtimeTargetLinkId, linkId);
        assert.equal(environment.controllerMachineId, signed.machineId);
        const request = { ...address, reason: 'manual', targetLinkId: linkId, removeEnvironment: true };
        const preview = await action('deployments.teardown', { ...request, mode: 'preview' });
        assert.ok(preview.volumes.every(volume => volume.machineId === signed.machineId));
        const volumes = preview.volumes.map(({ machineId, name }) => ({ machineId, name, disposition: 'delete', confirmation: name }));
        const removed = await action('deployments.teardown', { ...request, volumes }, { change: true, wait: true });
        assert.equal(removed.environmentRemoved, true);
        outstanding = `Project Source ${sourceId}`;
        const source = await action('projects.sources.read', { serverId: homeId, sourceId }, { onMachine: false });
        assert.equal(source.source.id, sourceId);
        assert.equal(source.canManage, true);
        assert.deepEqual(source.source.audience, []);
        const deleted = await action('projects.sources.delete', { serverId: homeId, sourceId,
            expectedRevision: source.source.revision }, { onMachine: false, change: true });
        assert.equal(deleted.sourceId, sourceId);
    } catch (error) {
        recordSignedRetirementFailure?.(outstanding);
        throw error;
    }
}
