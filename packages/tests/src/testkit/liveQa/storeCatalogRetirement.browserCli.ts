/**
 * Replay a Store exact read that settles after the same disposable Account is deleted in another tab.
 *
 * Run from an admitted source checkout against a disposable Optional Home and the observed App cut:
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeCatalogRetirement.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_FULL_SHA
 * Add --check-config to validate the arguments without contacting the bed.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, CDPSession, Page } from '@playwright/test';
import type { AccountErasureResponseV1 } from '@happier-dev/protocol/auth/accountErasure';

import type { TestSigningAuth } from '../auth';
import { fillSecretField } from '../uiE2e/fillSecretField';

const profilePath = '/v1/account/profile';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' },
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
    return { app: origin(values['bed-url']), home: origin(values['home-url']), homeId, appSha,
        checkOnly: values['check-config'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    const [{ chromium }, { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureResponseV1Schema },
        { formatRecoveryKey }, { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 }, { createTestAccountRecoveryAuth, createTestAuth }, { runCliJson }] =
        await Promise.all([
            import('@playwright/test'),
            import('@happier-dev/protocol/auth/accountErasure'),
            import('@happier-dev/protocol/auth/recoveryKey'),
            import('@happier-dev/protocol/mcp/servers/serverRowsV1'),
            import('../auth'),
            import('../uiE2e/cliJson'),
        ]);
    // Stack's JavaScript recorder owns redaction and request attribution.
    const { createJourneyCensus }: { createJourneyCensus: (options: {
        cdp: CDPSession;
        serverOrigin: string;
        publicOrigins: Record<string, string>;
        routeTemplates: readonly string[];
    }) => Promise<{
        start(flow: string): Promise<void>;
        setPhase(phase: string): void;
        stop(): Promise<unknown>;
    }> } = await import(new URL('../../../../../apps/stack/scripts/perf/journey-census.mjs', import.meta.url).href);

    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'qa-store-retirement-'));
    const cliHome = join(testDir, 'cli');
    let browser: Browser | undefined;
    let erasureAccepted = false;
    let erasureStatus: AccountErasureResponseV1['status'] | undefined;
    let releasePin: (() => void) | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'create a disposable Account';
    const traces: { finish: () => Promise<unknown> }[] = [];
    let signInDurationMs: number | undefined;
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
        const cli = (args: string[], label: string, stdin?: string) => runCliJson({
            testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
            label, args, stdin, timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
        });
        const ownProfile = await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        const { id: accountId } = await ownProfile.json();
        assert(typeof accountId === 'string' && accountId);
        console.log(JSON.stringify({ journey: 'store-pending-catalog-retirement', transition: 'own-signed-account', accountId }));
        step = 'sign in the source CLI through Account recovery';
        const signInStarted = performance.now();
        const login = await cli(['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'], 'registry-signin',
            JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
        signInDurationMs = performance.now() - signInStarted;
        console.log(JSON.stringify({ transition: 'signed-registry-login', ok: login.ok }));
        assert(login.ok);

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const attachTrace = async (target: Page, flow: string) => {
            const cdp = await context.newCDPSession(target);
            const trace = await createJourneyCensus({ cdp, serverOrigin: config.home, publicOrigins: {
                ...(config.app === config.home ? {} : { app: config.app }),
                catalog: 'https://marketplace.happier.dev',
                registry: 'https://registry.modelcontextprotocol.io',
            }, routeTemplates: [profilePath, ACCOUNT_ERASURE_HTTP_PATH_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1] });
            await trace.start(flow);
            traces.push({ finish: async () => {
                try { return await trace.stop(); }
                finally { await cdp.detach(); }
            } });
            return trace;
        };
        const page = await context.newPage();
        const currentTrace = await attachTrace(page, 'store-pending-catalog');
        currentTrace.setPhase('recover-account');
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'commit', timeout: 180_000 });
        };
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        step = 'mount the manual recovery field';
        const manual = visible('restore-open-manual');
        const input = visible('restore-manual-secret-input');
        await manual.or(input).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await fillSecretField(input, recovery, 'the recovery key');
        step = 'submit recovery and receive the signed Profile in the Browser';
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the signed Account in Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        const catalogUrl = 'https://marketplace.happier.dev/catalog.json';
        const itemId = 'io.github.microsoft/playwright-mcp';
        const version = '0.0.86';
        const title = 'QA retirement witness';
        const marker = 'QA selected public catalogue response';
        const matchesPin = (url: URL) => url.hostname === 'registry.modelcontextprotocol.io'
            && decodeURIComponent(url.pathname).endsWith(`/servers/${itemId}/versions/${version}`);
        const held = new Promise<void>(resolve => { releasePin = resolve; });
        let observePin: () => void;
        const pinStarted = new Promise<void>(resolve => { observePin = resolve; });
        let mcpCatalogWrites = 0;
        let pinStarts = 0;
        context.on('request', request => {
            const url = new URL(request.url());
            if (url.origin === config.home && url.pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1
                && request.method() === 'POST') mcpCatalogWrites++;
        });
        await page.route(url => url.href === catalogUrl, route => route.fulfill({ json: {
            source: { id: 'marketplace:3347a9078f85', title: 'Happier catalog', kind: 'curated', sourceUrl: catalogUrl },
            freshness: { state: 'fresh', fetchedAtMs: null }, entries: [], diagnostics: [], picks: [],
            discovery: {
                items: [{ id: 'qa-retirement', title, reference: {
                    type: 'registryItem', kind: 'mcpServer', sourceId: 'builtin:mcp-registry', itemId, version,
                } }],
                featured: { item: 'qa-retirement', reason: 'Controlled selected-read fixture.' }, categories: [], jobs: [],
            },
        }, headers: { 'Access-Control-Allow-Origin': '*' } }));
        await page.route(matchesPin, async route => {
            pinStarts++;
            observePin();
            await held;
            await route.fulfill({ json: { server: { name: itemId, title, description: marker, version,
                packages: [{ registryType: 'npm', identifier: '@playwright/mcp', version, transport: { type: 'stdio' } }],
            } }, headers: { 'Access-Control-Allow-Origin': '*' } }).catch(() => undefined);
        });
        currentTrace.setPhase('selected-listing');
        step = 'open the exact selected public listing in the signed Account';
        await open('/plugins');
        const feature = visible('store.discover.featured').getByRole('button', { name: title, exact: true })
            .or(visible('store.discover.featured').getByText(title, { exact: true })).first();
        const matchesRequest = (request: { url(): string }) => matchesPin(new URL(request.url()));
        const transport = Promise.race([
            page.waitForEvent('requestfinished', { predicate: matchesRequest, timeout: 180_000 }).then(() => 'finished'),
            page.waitForEvent('requestfailed', { predicate: matchesRequest, timeout: 180_000 }).then(() => 'failed'),
        ]);
        void transport.catch(() => {});
        await Promise.all([page.waitForRequest(matchesRequest), pinStarted, feature.click()]);
        assert.equal(pinStarts, 1);

        step = 'commit navigation to Account Settings in the second tab';
        const peer = await context.newPage();
        const peerTrace = await attachTrace(peer, 'store-peer-account-erasure');
        peerTrace.setPhase('same-account-settings');
        const settings = new URL('/settings/account', config.app);
        settings.searchParams.set('happier_hmr', '0');
        await peer.goto(settings.href, { waitUntil: 'commit', timeout: 90_000 });
        const peerVisible = (id: string) => peer.getByTestId(id).filter({ visible: true }).first();
        step = 'match the same signed Account in second-tab Settings';
        await peerVisible('settings-account-id').getByText(accountId, { exact: true }).waitFor();
        step = 'open Account deletion review';
        await peerVisible('settings-account-delete').click();
        const approve = peerVisible('actions.confirmation-review.decision-approve');
        const challenge = 'actions.confirmation-review.typed-confirmation';
        const field = peer.locator(`input[data-testid="${challenge}"], textarea[data-testid="${challenge}"], [data-testid="${challenge}"] input, [data-testid="${challenge}"] textarea`)
            .filter({ visible: true }).first();
        step = 'enter the displayed deletion challenge';
        assert.equal(await field.getAttribute('aria-label'), ACCOUNT_ERASURE_CONFIRMATION_V1);
        await field.fill(ACCOUNT_ERASURE_CONFIRMATION_V1);
        assert(await approve.isEnabled());
        currentTrace.setPhase('wait-for-account-retirement');
        peerTrace.setPhase('confirm-account-erasure');
        step = 'settle the explicit Account erasure';
        const [erase] = await Promise.all([peer.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === ACCOUNT_ERASURE_HTTP_PATH_V1
                && response.request().method() === 'POST';
        }, { timeout: 90_000 }), approve.click()]);
        assert.equal(erase.status(), 200);
        erasureAccepted = true;
        erasureStatus = AccountErasureResponseV1Schema.parse(await erase.json()).status;
        console.log(JSON.stringify({ transition: 'same-Account-erasure', httpStatus: erase.status(), erasureStatus, pinStarts }));
        assert.equal(erasureStatus, 'deleted');
        step = 'observe the confirmed deletion in second-tab Settings';
        await peer.getByText('Account deleted', { exact: true }).filter({ visible: true }).first().waitFor();
        step = 'verify former-credential refusal';
        assert.equal((await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        })).status, 401);

        currentTrace.setPhase('settle-pending-read');
        step = 'observe the pending read settle and the retired tab recover';
        releasePin?.();
        const lateTransport = await transport;
        const catalogBody = page.getByText(marker, { exact: true }).filter({ visible: true }).first();
        const recoveryDoor = visible('welcome-scan-existing-home').or(
            page.getByText('Account deleted', { exact: true }).filter({ visible: true })).first();
        await catalogBody.or(recoveryDoor).first().waitFor();
        console.log(JSON.stringify({ journey: 'store-pending-catalog-retirement', appSha: config.appSha,
            pinStarts, lateTransport, recoveryDoor: await recoveryDoor.isVisible(), lateBodyVisible: await catalogBody.isVisible(),
            mcpCatalogWrites }));
        assert(await recoveryDoor.isVisible(), 'The retired tab must expose Account recovery');
        assert.equal(await catalogBody.isVisible(), false, 'The retired tab must withhold the pending catalog body');
        assert.equal(mcpCatalogWrites, 0, 'Neither tab may write to the MCP catalog during retirement');
    } catch (error) {
        const code = error instanceof Error
            ? /\b(?:ERR_ABORTED|ERR_CONNECTION_REFUSED|ERR_FAILED|ERR_NAME_NOT_RESOLVED|strict mode violation|Target page, context or browser has been closed)\b/.exec(error.message)?.[0]
            : undefined;
        console.error(JSON.stringify({ journey: 'store-pending-catalog-retirement', appSha: config.appSha,
            result: 'stopped', step, errorType: error instanceof Error ? error.name : 'unknown', code }));
        process.exitCode = 1;
    } finally {
        releasePin?.();
        const browserCleanup = (async () => {
            const census = await Promise.allSettled(traces.map(trace => trace.finish()));
            for (const result of census) {
                if (result.status === 'fulfilled') console.log(JSON.stringify({ transition: 'browser-request-profile',
                    appSha: config.appSha, profile: result.value, signInDurationMs }));
                else { console.error('Browser request profile unavailable.'); process.exitCode = 1; }
            }
            await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        })();
        try {
            if (auth) {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                if (!erasureAccepted) {
                    const response = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                        method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                    });
                    assert.equal(response.status, 200);
                    erasureStatus = AccountErasureResponseV1Schema.parse(await response.json()).status;
                }
                const former = await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' });
                console.log(JSON.stringify({ cleanup: 'Account retirement', status: erasureStatus, formerCredential: former.status }));
                assert.equal(former.status, 401);
                assert.equal(erasureStatus, 'deleted', 'Terminal Account erasure still owed');
            }
            await rm(testDir, { recursive: true, force: true });
        } catch {
            console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
            process.exitCode = 1;
        }
        await browserCleanup;
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store Account retirement configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
