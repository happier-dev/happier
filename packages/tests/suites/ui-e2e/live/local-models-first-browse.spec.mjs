import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { formatRecoveryKey } from '../../../../../packages/protocol/src/auth/recoveryKey.ts';
import {
    BIREFNET_LITE_MODEL_PACK_ID, isPublishedModelPackCatalogEntry, listModelPackCatalogEntries,
} from '../../../../../packages/protocol/src/modelPacks/catalog.ts';
import { RPC_METHODS } from '../../../../../packages/protocol/src/rpc/methods.ts';
import { readStackEnvObject } from '../../../../../apps/stack/scripts/stack/stack_environment.mjs';
import { runQaBrowserSession } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser_session.mjs';
import { browserStep } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser_signin_page.mjs';
import { resolveControlledQaBrowserTarget } from '../../../../../apps/stack/scripts/utils/dev_targets/service_placement.mjs';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { observeBrowserMachineRpcCalls } from '../../../src/testkit/uiE2e/browserMachineRpcObservation.ts';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';

const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, stack: { type: 'string' },
    'browser-target': { type: 'string' },
} });
const app = httpsOrigin(values.app);
const home = httpsOrigin(values.home);
const stackName = values.stack;
assert.ok(stackName, 'Pass the named QA Stack with --stack');

function httpsOrigin(value) {
    const url = new URL(value);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.href, `${url.origin}/`);
    return url.origin;
}

function appRoute(path) {
    const url = new URL(path, app);
    url.searchParams.set('server', home);
    return url;
}

async function replay(page, auth, accountId) {
    const calls = observeBrowserMachineRpcCalls(page);
    await page.goto(appRoute('/restore/manual').href, { waitUntil: 'commit' });
    await expect(page.getByTestId('restore-manual-secret-input')).toBeVisible({ timeout: 180_000 });
    const profile = page.waitForResponse(async response => {
        const url = new URL(response.url());
        return url.origin === home && url.pathname === '/v1/account/profile' && response.ok()
            && (await response.json().catch(() => null))?.id === accountId;
    }, { timeout: 90_000 });
    const restore = new Function(`return args => (${browserStep})(args.step, args.key, args.options);`)();
    const [, state] = await Promise.all([profile, page.evaluate(restore, { step: 'restore',
        key: formatRecoveryKey(auth.accountSigningSeed), options: { expectedHomeUrl: home } })]);
    assert.equal(state, 'home', 'Sign in to the same disposable Account as the signed CLI');

    await page.goto(appRoute('/settings/local-models').href, { waitUntil: 'commit' });
    const knownPack = page.getByTestId(`local-model-${BIREFNET_LITE_MODEL_PACK_ID}`);
    const unpublished = listModelPackCatalogEntries().filter(entry => !isPublishedModelPackCatalogEntry(entry));
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        for (const colorScheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme });
            await expect(knownPack).toBeVisible({ timeout: 180_000 });
            await expect(page.getByTestId('local-models-target.chip')).toContainText('Choose a machine');
            await expect(page.getByTestId(/^local-model-.+-download$/u)).toHaveCount(0);
            for (const { packId } of unpublished) await expect(page.getByTestId(`local-model-${packId}`)).toHaveCount(0);
            console.info(JSON.stringify({ view: 'catalog-only', ...viewport, colorScheme, excludedPacks: unpublished.length }));
        }
    }
    assert.deepEqual(calls.filter(method => method === RPC_METHODS.DAEMON_INFERENCE_MODELS_LIST
        || method === RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS), []);
}

const descriptor = await fetch(new URL('/v1/features', home), { redirect: 'error' });
assert.equal(descriptor.status, 200);
const homeId = (await descriptor.json()).homeConnectionDescriptor?.homeServerIdentityId;
assert.match(homeId, /^srv_[\w-]+$/u);
const { env: stackEnv } = await readStackEnvObject(stackName);
const env = { ...process.env, ...stackEnv, HAPPIER_STACK_REPO_DIR: repoRootDir() };
const { target, authority } = await resolveControlledQaBrowserTarget({ stackName, targetName: values['browser-target'], env });
const testDir = await mkdtemp(join(tmpdir(), 'happier-local-models-browse-'));
let auth;
let failure;
try {
    auth = await createTestAuth(home);
    const enrolled = await createPqEnrolledTestAccount(home, homeId, auth);
    const cliHomeDir = join(testDir, 'cli');
    const { serverId } = await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: home, auth: enrolled.terminal, mode: 'dataKey' });
    const cli = await runCliJson({ testDir, cliHomeDir, serverUrl: home, webappUrl: app, env,
        label: 'profile', args: ['account', 'profile', 'get', '--server-id', serverId, '--json'],
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true } });
    const accountId = cli.data?.profile?.id ?? cli.data?.id;
    assert.ok(cli.ok && typeof accountId === 'string', 'Signed CLI read the fixture Account');

    const lifecycle = new EventEmitter();
    const stop = () => lifecycle.emit('SIGINT');
    let journey;
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
        await runQaBrowserSession({ target, stackName, stackBaseDir: authority.producerStackBaseDir,
            sessionName: `local-models-browse-${randomUUID()}`, url: appRoute('/').href, extraUrls: [home], env,
            onReady(seat) {
                journey = (async () => {
                    const browser = await chromium.connectOverCDP(seat.cdpHttpUrl, { noDefaults: true });
                    const context = await browser.newContext();
                    await replay(await context.newPage(), auth, accountId);
                })().catch(error => { failure = error; }).finally(stop);
            },
        }, { signalSource: lifecycle });
        assert.ok(journey, 'Managed browser reached readiness');
    } finally {
        await journey;
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
    }
} catch (error) {
    failure ??= error;
} finally {
    try {
        if (auth) {
            const erase = async token => fetch(new URL('/v1/auth/account/delete', home), { method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ confirmation: 'DELETE' }) });
            let erased = await erase(auth.token);
            if (erased.status === 403) erased = await erase((await createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65')).token);
            assert.equal(erased.status, 200, 'Remove the disposable Account');
            const former = await fetch(new URL('/v1/account/profile', home), { headers: { authorization: `Bearer ${auth.token}` } });
            assert.equal(former.status, 401, 'Revoked fixture credential is refused');
        }
        await rm(testDir, { recursive: true, force: true });
    } catch (error) {
        console.error('Local Models fixture cleanup failed', error);
        failure ??= error;
    }
}
if (failure) throw failure;
