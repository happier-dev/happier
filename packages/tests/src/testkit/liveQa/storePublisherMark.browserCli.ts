/**
 * Check the real Healthchecks publisher mark across Store Discover, the selected listing and Apps.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storePublisherMark.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA --frames=DIR
 *
 * Pass --remaining-phone to replay the light Apps row plus the dark shelf, listing and Apps row.
 * Pass --check-config to validate arguments without contacting the bed.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { CDPSession, Locator } from '@playwright/test';

import type { TestSigningAuth } from '../auth';
import { fillSecretField } from '../uiE2e/fillSecretField';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, frames: { type: 'string' }, 'census-module': { type: 'string' }, 'check-config': { type: 'boolean' },
        'remaining-phone': { type: 'boolean' },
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
    assert(values.frames);
    assert(!values['census-module'] || isAbsolute(values['census-module']));
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        frames: values.frames, censusModule: values['census-module'], checkOnly: values['check-config'] === true,
        remainingPhone: values['remaining-phone'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    const [{ chromium }, erasure, { formatRecoveryKey }, { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 },
        { createTestAccountRecoveryAuth, createTestAuth }, { readLoggedCommandProcessOutcome }, { runCliJson }] = await Promise.all([
        import('@playwright/test'), import('@happier-dev/protocol/auth/accountErasure'),
        import('@happier-dev/protocol/auth/recoveryKey'), import('@happier-dev/protocol/registries'),
        import('../auth'), import('../process/spawnProcess'), import('../uiE2e/cliJson'),
    ]);
    const { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureResponseV1Schema } = erasure;
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-real-mark-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let auth: TestSigningAuth | undefined;
    let disposableAccountId: string | undefined;
    let step = 'create a disposable Account';
    type JourneyProfile = { setPhase(phase: string): void; stop(): Promise<unknown> };
    let mountedProfile: JourneyProfile | undefined;
    let journeySettled = false;
    const signedSteps: Array<{ label: string; elapsedMs: number }> = [];
    try {
        const features = await fetch(new URL('/v1/features', config.home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, config.homeId);
        const provisioned = await createTestAuth(config.home, { allowPlain: true });
        auth = provisioned;
        const recovered = await createTestAccountRecoveryAuth(config.home, provisioned);
        auth = recovered;
        const recovery = formatRecoveryKey(recovered.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recovery, { mode: 0o600 });
        const cli = async (args: string[], label: string, stdin?: string) => {
            const start = performance.now();
            try {
                return await runCliJson({
                    testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
                    label, args, stdin, acceptedExitCodes: [1], timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
                });
            } finally { signedSteps.push({ label, elapsedMs: Math.round(performance.now() - start) }); }
        };
        const ownProfile = await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        const { id: accountId } = await ownProfile.json();
        assert(typeof accountId === 'string' && accountId);
        disposableAccountId = accountId;
        console.log(JSON.stringify({ transition: 'own-signed-account', accountId }));

        step = 'sign in the source CLI through Account recovery';
        const login = await cli(['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'], 'registry-signin',
            JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
        const diagnostic = login.error as { code?: string; phase?: string; status?: number; reason?: string } | undefined;
        console.log(JSON.stringify({ transition: 'signed-registry-login', ok: login.ok,
            errorCode: diagnostic?.code, phase: diagnostic?.phase, status: diagnostic?.status, reason: diagnostic?.reason }));
        assert(login.ok);

        step = 'read the real Healthchecks App from the signed Registry';
        const title = 'Healthchecks';
        const sourceId = 'builtin:compose-catalog';
        const itemId = 'healthchecks';
        const result = await cli(['registries', 'items', 'read', '--kind', 'app', '--source-id', sourceId,
            '--item-id', itemId, '--json'], 'real-healthchecks');
        assert(result.ok);
        const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(result.data);
        assert.equal(item.summary.sourceId, sourceId);
        assert.equal(item.summary.itemId, itemId);
        const icon = new URL(item.summary.iconUrl ?? '');
        assert.match(icon.pathname, /\/healthchecks\.(?:webp|svg|png)$/);
        const reference = { type: 'registryItem', kind: 'app', sourceId, itemId };
        console.log(JSON.stringify({ transition: 'signed-catalog-mark', sourceId, itemId,
            version: item.summary.version, iconHost: icon.hostname, iconFilename: icon.pathname.split('/').at(-1) }));

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(180_000);
        const catalogUrl = 'https://marketplace.happier.dev/catalog.json';
        await mkdir(config.frames, { recursive: true });
        const censusUrl = config.censusModule ? pathToFileURL(config.censusModule)
            : new URL('../../../../../apps/stack/scripts/perf/journey-census.mjs', import.meta.url);
        const { createJourneyCensus }: { createJourneyCensus: (options: {
            cdp: CDPSession;
            serverOrigin: string;
            publicOrigins: Record<string, string>;
            routeTemplates: readonly string[];
        }) => Promise<JourneyProfile & { start(flow: string): Promise<void> }> } =
            await import(censusUrl.href);
        const cdp = await page.context().newCDPSession(page);
        const census = await createJourneyCensus({
            cdp, serverOrigin: config.home,
            publicOrigins: { app: config.app, catalog: new URL(catalogUrl).origin, publisher: icon.origin },
            routeTemplates: ['/v1/features', '/v1/auth/ping', '/v1/auth/entry', '/v1/account/profile', '/v1/machines', '/v1/updates', '/v2/changes', '/catalog.json'],
        });
        await census.start('store-discover-listing-kind-publisher-mark');
        mountedProfile = census;
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'commit', timeout: 180_000 });
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 180_000 });
        step = 'mount the manual recovery field';
        const manual = visible('restore-open-manual');
        const input = visible('restore-manual-secret-input');
        await manual.or(input).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 180_000 });
        void signedProfile.catch(() => {});
        await fillSecretField(input, recovery, 'the recovery key');
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the signed Account in Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        const shelf = visible('store.discover.featured');
        const featured = shelf.getByRole('button', { name: title, exact: true })
            .or(shelf.getByText(title, { exact: true })).first();
        const listingHeader = visible('store.app.listing.header');
        const rowId = `store.kind.app.row.app|${sourceId}|${itemId}`;
        const expectedIcon = icon.pathname.split('/').at(-1)!;
        // Only Featured placement is controlled. Registry metadata and publisher image bytes stay live.
        await page.route(url => url.href === catalogUrl, route => route.fulfill({ json: {
            source: { id: 'marketplace:3347a9078f85', title: 'Happier catalog', kind: 'curated', sourceUrl: catalogUrl },
            freshness: { state: 'fresh', fetchedAtMs: null }, entries: [], diagnostics: [], picks: [],
            discovery: { items: [{ id: 'qa-healthchecks', title, reference }],
                featured: { item: 'qa-healthchecks', reason: 'One real App placed on the featured shelf for visual QA.' }, categories: [], jobs: [] },
        }, headers: { 'Access-Control-Allow-Origin': '*' } }));
        const capture = async (container: Locator, role: string, width: number, theme: 'light' | 'dark') => {
            step = `decode the ${role} publisher mark at ${width} ${theme}`;
            const image = container.locator(`img[src*="${expectedIcon}"]`).first();
            await image.waitFor({ timeout: 180_000 });
            const decoded = await image.evaluate(async element => {
                if (!(element instanceof HTMLImageElement)) return false;
                await element.decode();
                return element.naturalWidth > 0;
            });
            assert(decoded, `Expected the publisher's decoded icon in ${role}`);
            await container.scrollIntoViewIfNeeded();
            await page.mouse.move(0, 0);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const path = join(config.frames, `${itemId}-${role}-${width}-${theme}.png`);
            await page.screenshot({ path, animations: 'disabled' });
            console.log(JSON.stringify({ journey: 'store-real-mark', appSha: config.appSha, itemId,
                width, theme, role, decoded, path }));
        };
        for (const [width, height] of config.remainingPhone ? [[390, 844]] : [[1440, 900], [390, 844]]) {
            await page.setViewportSize({ width, height });
            for (const theme of ['light', 'dark'] as const) {
                mountedProfile?.setPhase(`store-mark-${width}-${theme}`);
                await page.emulateMedia({ colorScheme: theme });
                if (!config.remainingPhone || theme === 'dark') {
                    step = `mount the publisher mark on the featured shelf at ${width} ${theme}`;
                    await open('/plugins');
                    await featured.waitFor();
                    await capture(shelf, 'shelf', width, theme);
                    step = `open the exact shelf item at ${width} ${theme}`;
                    await featured.click();
                    await listingHeader.getByText(title, { exact: true }).waitFor();
                    await capture(listingHeader, 'detail', width, theme);
                }
                step = `navigate to the Apps directory at ${width} ${theme}`;
                await open('/plugins?view=kind&kind=app');
                step = `mount the always-open Apps search at ${width} ${theme}`;
                const search = page.locator('input[data-testid="store.kind.app.search"], [data-testid="store.kind.app.search"] input')
                    .filter({ visible: true }).first();
                await search.waitFor();
                step = `filter the Apps directory to the exact Healthchecks row at ${width} ${theme}`;
                await search.fill(title);
                const row = visible(rowId);
                await row.waitFor({ timeout: 180_000 });
                await capture(visible(`${rowId}:cell`).filter({ has: page.locator(`img[src*="${expectedIcon}"]`) }).or(row).first(), 'row', width, theme);
            }
        }
        journeySettled = true;
    } catch (error) {
        const outcome = readLoggedCommandProcessOutcome(error);
        console.error(JSON.stringify({ journey: 'store-real-mark', result: 'stopped', step,
            errorName: error instanceof Error ? error.name : 'unknown error', exitCode: outcome?.exitCode, signal: outcome?.signal,
            signedCliOperations: signedSteps }));
        process.exitCode = 1;
    } finally {
        if (mountedProfile) {
            try {
                const requests = await mountedProfile.stop();
                await writeFile(join(config.frames, 'request-profile.json'),
                    JSON.stringify({ appSha: config.appSha, journeySettled, endStep: step,
                        fixture: { app: 'mounted Store', catalog: 'real signed Healthchecks with controlled Featured pointer', platform: 'web' },
                        signedCliOperations: signedSteps, requests }, null, 2) + '\n', { mode: 0o600 });
            } catch (error) {
                console.error('Request census failed.', error instanceof Error ? error.name : 'unknown error');
                process.exitCode = 1;
            }
        }
        await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        try {
            if (auth) {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                const erase = () => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                let response = await erase();
                if (response.status === 401 || response.status === 403) {
                    await response.body?.cancel();
                    auth = await createTestAccountRecoveryAuth(config.home, auth, 'ml-dsa-65');
                    headers.Authorization = `Bearer ${auth.token}`;
                    response = await erase();
                }
                assert.equal(response.status, 200);
                const erased = AccountErasureResponseV1Schema.parse(await response.json());
                const formerCredential = (await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' })).status;
                console.log(JSON.stringify({ transition: 'account-retirement', status: erased.status, formerCredential }));
                assert.equal(erased.status, 'deleted');
                assert.equal(formerCredential, 401);
            }
            await rm(testDir, { recursive: true, force: true });
        } catch {
            console.error(`Fixture cleanup requires recovery for Account ${disposableAccountId ?? 'unidentified'} at ${testDir}.`);
            process.exitCode = 1;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA, plus a frame directory.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store mark configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
