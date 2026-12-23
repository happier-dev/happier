import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { ArtifactActionOutputSchemasV1, StorageInventoryV1Schema } from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { decodeStoredCredentials } from '../../../../../apps/cli/src/persistence.ts';
import { createCliActionExecutorFromCredentials } from '../../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials.ts';
import { formatHappierDataBytes } from '../../../../plugin-ui/src/presentation/data/formatBytes.ts';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { buildTestAccountCliAuthCredentials } from '../../../src/testkit/cliAuth.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { seedDismissedPendingSetupIntent } from '../../../src/testkit/uiE2e/pendingSetupIntent.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: {
    app: { type: 'string' },
    home: { type: 'string' },
    'app-asset': { type: 'string' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
assert.equal(app.href, `${app.origin}/`);
assert.equal(home.href, `${home.origin}/`);
assert.match(cdpUrl ?? '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/u);

const storageUrl = new URL('/settings/storage', app);
storageUrl.searchParams.set('server', home.origin);
storageUrl.searchParams.set('happier_hmr', '0');
const usagePath = '/v1/artifacts/storage/usage';
const changesPath = '/v2/changes';
const expectedAsset = values['app-asset'];
if (expectedAsset) {
    const asset = new URL(expectedAsset, app);
    assert.ok(asset.origin === app.origin && expectedAsset === asset.pathname + asset.search, 'Pass the exact App asset path');
}
const compatibility = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
const formatBytes = bytes => formatHappierDataBytes(bytes, { kind: 'storage' });
const assertMounted = expect.configure({ timeout: 90_000 });

let erasureCredential;
let browser;
const contexts = [];
const traces = [];

function signedFetch(path, auth, init = {}) {
    return fetch(new URL(path, home), {
        ...init, redirect: 'error', headers: { ...compatibility, authorization: `Bearer ${auth.token}`, ...init.headers },
    });
}

async function createArtifact(executor, homeId, title, body) {
    const actionId = 'artifact.create';
    const result = await executor.execute(actionId, { header: { title, kind: 'artifact.legacy' }, body }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: homeId, serverIdentityId: homeId, actionRequestId: randomUUID(), presentUserConfirmation: { actionId },
    });
    if (!result.ok) throw new Error(`Fixture Action ${actionId} failed (${result.errorCode})`);
    return { title, id: ArtifactActionOutputSchemasV1[actionId].parse(result.result).artifactId };
}

function isHomeGet(request, path) {
    const url = new URL(request.url());
    return url.origin === home.origin && url.pathname === path && request.method() === 'GET';
}

function trackStorage(page, label, targets) {
    let navigations = 0;
    const responses = [];
    const inventoryRequests = [];
    const assets = [];
    const pushes = [];
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    page.on('request', request => {
        if (isHomeGet(request, usagePath)) inventoryRequests.push(Date.now());
    });
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === app.origin) {
            const expected = expectedAsset === url.pathname || expectedAsset === url.pathname + url.search;
            if (expected || (!expectedAsset && url.pathname.startsWith('/_expo/static/js/web/index-'))) {
                assets.push({ path: url.pathname, expected, status: response.status() });
            }
        }
        if (url.origin === home.origin && (
            url.pathname === usagePath || url.pathname === changesPath ||
            (response.request().method() === 'DELETE' && targets.some(item => url.pathname.startsWith(`/v1/artifacts/${item.id}/`)))
        )) {
            responses.push({ response, route: url.pathname, at: Date.now() });
        }
    });
    page.on('websocket', socket => {
        socket.on('framereceived', ({ payload }) => {
            const frame = Buffer.isBuffer(payload) ? payload.toString() : payload;
            if (!frame.includes('delete-artifact')) return;
            for (const { id } of targets) {
                if (frame.includes(id)) pushes.push({ id, at: Date.now() });
            }
        });
    });
    const trace = { label, width: page.viewportSize()?.width, get navigations() { return navigations; }, responses, inventoryRequests, assets, pushes };
    traces.push(trace);
    return trace;
}

async function holdObserverFeed(page) {
    // Delay the observer's real request at its transport boundary. Home still reads
    // and returns the actual catch-up page from the observer's original cursor.
    const gate = Promise.withResolvers();
    let pending = 0;
    const isChanges = url => url.origin === home.origin && url.pathname === changesPath;
    const forward = async route => {
        if (route.request().method() === 'GET') {
            pending++;
            await gate.promise;
        }
        await route.continue();
    };
    await page.route(isChanges, forward);
    return {
        get pending() { return pending; },
        release: gate.resolve,
    };
}

function waitForFeed(page, artifacts) {
    return page.waitForResponse(async response => {
        if (!isHomeGet(response.request(), changesPath) || response.status() !== 200) return false;
        const body = ChangesResponseSchema.safeParse(await response.json());
        if (!body.success) return false;
        const ids = new Set(body.data.changes.filter(change => change.kind === 'artifact').map(change => change.entityId));
        return artifacts.every(item => ids.has(item.id));
    }, { timeout: 90_000 });
}

async function deleteFromStorage(actor, auth, artifact) {
    const cell = actor.page.getByTestId(`storage:item:${artifact.id}:cell`);
    await cell.getByRole('button', { name: /more actions/i }).click();
    await actor.page.getByText('Delete…', { exact: true }).click();
    const [deletion] = await Promise.all([
        actor.page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home.origin && url.pathname.startsWith(`/v1/artifacts/${artifact.id}/`)
                && response.request().method() === 'DELETE';
        }),
        actor.page.getByTestId('web-modal-confirm').click(),
    ]);
    assert.equal(deletion.status(), 200, 'Mounted actor delete');
    const exact = await signedFetch(`/v1/artifacts/${artifact.id}`, auth);
    assert.equal(exact.status, 404, 'Deleted artifact should be absent from the signed exact read');
    await assertMounted(actor.row(artifact)).toHaveCount(0);
    console.log(JSON.stringify({ step: 'mounted Delete', id: artifact.id,
        status: deletion.status(), exactGetStatus: exact.status }));
}

async function mountStorage(context, label, auth, setup, targets) {
    const page = await context.newPage();
    const trace = trackStorage(page, label, targets);
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
        ...setup, storageScope: '', mode: 'dataKey', auth,
    }));
    await seedDismissedPendingSetupIntent(page, '', setup);
    const [response, navigation] = await Promise.all([
        page.waitForResponse(response => isHomeGet(response.request(), usagePath), { timeout: 360_000 }),
        page.goto(storageUrl.href, { waitUntil: 'domcontentloaded', timeout: 360_000 }),
    ]);
    assert.equal(navigation?.status(), 200, `${label} Storage navigation`);
    assert.equal(response.status(), 200, `${label} initial signed inventory`);
    if (expectedAsset) {
        await assertMounted.poll(() => trace.assets.some(asset => asset.expected && asset.status === 200),
            { message: `${label} did not load the expected App asset` }).toBe(true);
    }
    const inventory = StorageInventoryV1Schema.parse(await response.json());
    const row = item => page.getByTestId(`storage:item:${item.id}`);
    const used = page.getByTestId('storage:account-figure');
    return { page, trace, inventory, row, used };
}

function findArtifact(inventory, fixture) {
    return inventory.page?.items.find(item => item.kind === 'artifacts' && item.id === fixture.id);
}

try {
    const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
    assert.equal(features.status, 200);
    const { homeServerIdentityId } = HomeConnectionDescriptorV1Schema.parse((await features.json()).homeConnectionDescriptor);
    const account = await createTestAuth(home.origin);
    erasureCredential = account;
    const enrollment = await createPqEnrolledTestAccount(home.origin, homeServerIdentityId, account);
    erasureCredential = enrollment.auth;
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth: enrollment.terminal, mode: 'dataKey' }));
    assert.ok(credentials, 'Fixture terminal credential could not be decoded');
    const executor = createCliActionExecutorFromCredentials({
        credentials, readCredentials: async () => credentials, serverApiUrl: home.origin,
        serverId: homeServerIdentityId, serverIdentityId: homeServerIdentityId,
    });
    const first = await createArtifact(executor, homeServerIdentityId, 'Peer deletion rehearsal', 'Removal performance and verification notes.\n'.repeat(320));
    const second = await createArtifact(executor, homeServerIdentityId, 'Peer deletion follow-up', 'Second change in the catch-up page.\n'.repeat(240));
    const closed = await createArtifact(executor, homeServerIdentityId, 'Peer deletion after closing Storage', 'This artifact changes once the observer leaves Storage.\n'.repeat(110));
    const control = await createArtifact(executor, homeServerIdentityId, 'Peer deletion control', 'Retained artifact and expected size.\n'.repeat(96));
    const batch = [first, second];
    const targets = [...batch, closed];
    const [actorAuth, observerAuth] = await Promise.all([
        createTestAccountRecoveryAuth(home.origin, account, 'ml-dsa-65', undefined, { requireExistingAccount: true }),
        createTestAccountRecoveryAuth(home.origin, account, 'ml-dsa-65', undefined, { requireExistingAccount: true }),
    ]);
    erasureCredential = actorAuth;
    browser = await chromium.connectOverCDP(cdpUrl);
    contexts.push(await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } }));
    contexts.push(await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 } }));
    const setup = { serverUrl: home.origin, serverIdentityId: homeServerIdentityId };
    const [actor, observer] = await Promise.all([
        mountStorage(contexts[0], 'actor', actorAuth, setup, targets),
        mountStorage(contexts[1], 'observer', observerAuth, setup, targets),
    ]);
    const controlBytes = findArtifact(observer.inventory, control)?.storedSizeBytes;
    assert.ok(controlBytes > 0, 'Initial signed inventory should measure the retained control');
    for (const fixture of [...targets, control]) {
        const bytes = findArtifact(observer.inventory, fixture)?.storedSizeBytes;
        assert.ok(bytes > 0, 'Initial signed inventory should measure each fixture');
        for (const view of [actor, observer]) {
            await assertMounted(view.row(fixture).getByText(fixture.title, { exact: true })).toBeVisible();
            await assertMounted(view.row(fixture)).toContainText(formatBytes(bytes));
        }
    }
    await assertMounted(observer.used).toContainText(formatBytes(observer.inventory.totalBytes));
    console.log(JSON.stringify({ step: 'mounted independent Storage views', home: home.origin, homeServerIdentityId,
        app: app.origin, batch: batch.map(item => item.id), closed: closed.id, controlId: control.id, controlBytes }));

    const observerNavigations = observer.trace.navigations;
    const observerResponseStart = observer.trace.responses.length;
    const observerInventoryStart = observer.trace.inventoryRequests.length;
    const barrier = await holdObserverFeed(observer.page);
    const batchFeed = waitForFeed(observer.page, batch);
    batchFeed.catch(() => {}); // The earlier UI assertion can fail before the feed response settles.
    try {
        await deleteFromStorage(actor, observerAuth, first);
        await assertMounted.poll(() => barrier.pending, { message: 'Observer must have a real pending catch-up request' })
            .toBeGreaterThan(0);
        await deleteFromStorage(actor, observerAuth, second);
    } finally {
        barrier.release();
    }
    const deliveredBatch = await batchFeed;
    console.log(JSON.stringify({ step: 'observer received both artifact changes in one Home feed page',
        status: deliveredBatch.status(), ids: batch.map(item => item.id) }));
    for (const item of batch) {
        await assertMounted(observer.row(item), 'Independent mounted Storage should remove each exact deleted row').toHaveCount(0);
    }
    await assertMounted(observer.row(control)).toContainText(control.title);
    await assertMounted(observer.row(control)).toContainText(formatBytes(controlBytes));
    assert.equal((await signedFetch(`/v1/artifacts/${control.id}`, observerAuth)).status, 200, 'Signed control should remain readable');

    const refreshedResponse = observer.trace.responses.slice(observerResponseStart)
        .findLast(({ response }) => isHomeGet(response.request(), usagePath))?.response;
    assert.equal(refreshedResponse?.status(), 200, 'Independent observer should refresh its signed inventory');
    const refreshed = StorageInventoryV1Schema.parse(await refreshedResponse.json());
    for (const item of batch) assert.equal(findArtifact(refreshed, item), undefined);
    assert.equal(findArtifact(refreshed, control)?.storedSizeBytes, controlBytes);
    assert.ok(refreshed.totalBytes < observer.inventory.totalBytes, 'Observer should receive the smaller signed Storage total');
    const displayedBefore = formatBytes(observer.inventory.totalBytes);
    const displayedAfter = formatBytes(refreshed.totalBytes);
    assert.notEqual(displayedBefore, displayedAfter, 'Fixture must expose a visible difference in measured Storage');
    await assertMounted(observer.used).toContainText(displayedAfter);
    assert.equal(observer.trace.navigations, observerNavigations, 'Observer must settle without main-frame navigation or reload');
    const batchInventoryGets = observer.trace.inventoryRequests.length - observerInventoryStart;
    assert.equal(batchInventoryGets, 1, 'One Home feed page should produce one observer inventory GET');
    console.log(JSON.stringify({ step: 'mounted peer batch settled', feedStatus: deliveredBatch.status(),
        inventoryGets: batchInventoryGets, totalBefore: observer.inventory.totalBytes,
        totalAfter: refreshed.totalBytes, observerNavigations: 0 }));

    // Use the phone's Settings Back control, retaining the same authenticated browser runtime.
    await observer.page.getByRole('button', { name: 'Back', exact: true }).click();
    const settingsHeader = observer.page.getByTestId('settings-page-header');
    await assertMounted(settingsHeader).toBeVisible();
    await assertMounted(observer.page.getByTestId('storage:view')).toBeHidden();
    const closedInventoryStart = observer.trace.inventoryRequests.length;
    assert.equal(closedInventoryStart - observerInventoryStart, 1, 'No additional observer inventory GET before leaving Storage');
    const closedFeed = waitForFeed(observer.page, [closed]);
    closedFeed.catch(() => {});
    await deleteFromStorage(actor, observerAuth, closed);
    const deliveredClosed = await closedFeed;
    await assertMounted(settingsHeader).toBeVisible();
    await assertMounted(observer.page.getByTestId('storage:view')).toBeHidden();
    const closedInventoryGets = observer.trace.inventoryRequests.length - closedInventoryStart;
    assert.equal(closedInventoryGets, 0, 'An authenticated observer outside Storage should issue no inventory GET');
    console.log(JSON.stringify({ step: 'closed Storage remained idle', feedStatus: deliveredClosed.status(), inventoryGets: closedInventoryGets }));

} finally {
    for (const trace of traces) {
        console.log(JSON.stringify({
            step: 'Storage transport', browser: trace.label, width: trace.width, assets: trace.assets,
            artifactDeletePushes: trace.pushes, mainFrameNavigations: trace.navigations, inventoryGets: trace.inventoryRequests,
            requests: trace.responses.map(({ response, route, at }) => ({
                route, at, method: response.request().method(), status: response.status(),
                ms: Math.round(response.request().timing().responseEnd),
            })),
        }));
    }
    for (const [label, cleanup] of [
        ['Browser contexts', async () => {
            const results = await Promise.allSettled(contexts.map(context => context.close()));
            assert.ok(results.every(result => result.status === 'fulfilled'));
        }],
        ['Browser disconnect', () => browser?.close()],
        ['Disposable Account erasure', async () => {
            if (!erasureCredential) return;
            const erased = await signedFetch(ACCOUNT_ERASURE_HTTP_PATH_V1, erasureCredential, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
            });
            if (erased.status !== 200) console.error(`Signed erasure returned HTTP ${erased.status}`);
            assert.equal(erased.status, 200, 'Signed erasure');
            const retired = await signedFetch('/v1/account/profile', erasureCredential);
            assert.equal(retired.status, 401, 'Erased fixture profile');
            console.log(JSON.stringify({ step: 'disposable Account erased', status: erased.status, formerProfileStatus: retired.status }));
        }],
    ]) {
        try {
            await cleanup();
        } catch (error) {
            process.exitCode = 1;
            console.error(`${label} cleanup failed (${error.code ?? error.name})`);
        }
    }
}
