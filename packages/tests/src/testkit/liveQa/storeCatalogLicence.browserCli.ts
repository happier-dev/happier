/**
 * Check the selected Coolify recipe and its upstream project in Store.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeCatalogLicence.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA
 *
 * Pass --frames=DIR to save the four parked-pointer width and theme variants.
 * Pass --catalog-coverage to verify the separate Coolify and Dokploy source licences.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

const selection = {
    type: 'registryItem',
    kind: 'app',
    sourceId: 'builtin:compose-catalog',
    itemId: 'uptime-kuma',
    version: 'c8fcfc5cb405fae365adeaa89f5955916aa64118',
} as const;
const profilePath = '/v1/account/profile';
const catalogLicence = 'Apache-2.0';
const projectLicence = 'MIT';
const catalogCoverage = [
    { sourceId: 'builtin:compose-catalog', itemId: 'dozzle', title: 'Dozzle', licence: 'Apache-2.0',
        version: selection.version },
    { sourceId: 'builtin:dokploy-templates', itemId: 'adminer', title: 'Adminer', licence: 'MIT' },
] as const;

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, frames: { type: 'string' }, 'check-config': { type: 'boolean' },
        'catalog-coverage': { type: 'boolean' },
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
        frames: values.frames, checkOnly: values['check-config'] === true, catalogCoverage: values['catalog-coverage'] === true };
}

async function replay(config: ReturnType<typeof configuration>) {
    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-store-catalog-licence-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'create a disposable Account';
    try {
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
        step = 'sign in the source CLI through Account recovery';
        const login = await cli(['auth', 'login', '--secrets-json-stdin', '--json'], 'registry-signin',
            JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }));
        assert(login.ok);
        const ownProfile = await fetch(new URL(profilePath, config.home), {
            headers: { Authorization: `Bearer ${recovered.token}` }, redirect: 'error',
        });
        assert.equal(ownProfile.status, 200);
        const { id: accountId } = await ownProfile.json();
        assert(typeof accountId === 'string' && accountId);

        const targets = config.catalogCoverage ? catalogCoverage : [
            { ...selection, title: 'Uptime Kuma', licence: catalogLicence, projectLicence },
        ];
        for (const target of targets) {
            step = `read the exact ${target.title} Registry item in the signed CLI`;
            const result = await cli(['registries', 'items', 'read', '--kind', 'app', '--source-id', target.sourceId,
                '--item-id', target.itemId, ...('version' in target ? ['--version', target.version] : []), '--json'], target.itemId);
            assert(result.ok);
            const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(result.data);
            assert.equal(item.summary.appMetadata?.catalogTemplateLicense, target.licence);
            if ('projectLicence' in target) assert.equal(item.summary.license, target.projectLicence);
            console.log(JSON.stringify({ transition: 'signed-catalog-pin', sourceId: target.sourceId, itemId: target.itemId,
                catalogLicence: target.licence, projectLicence: item.summary.license }));
        }

        step = 'mount the recovery door in the shared App';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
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

        step = 'read and capture both licence lines in the selected listing';
        if (config.frames) await mkdir(config.frames, { recursive: true });
        const source = visible('store.app.listing.source');
        if (config.catalogCoverage) {
            for (const target of catalogCoverage) {
                step = `verify the exact ${target.title} listing renders its signed catalog licence`;
                const { sourceId, itemId, title, licence } = target;
                await open('/plugins/listing?' + new URLSearchParams({ selection: JSON.stringify({
                    type: 'registryItem', kind: 'app', sourceId, itemId, ...('version' in target ? { version: target.version } : {}),
                }) }));
                await visible('store.app.listing.header').getByText(title, { exact: true }).waitFor();
                await source.getByText(`${licence} · The catalog it comes from`, { exact: true }).scrollIntoViewIfNeeded();
                if (config.frames) {
                    await page.mouse.move(0, 0);
                    await page.screenshot({ path: join(config.frames, `${itemId}-source-licence-1440.png`), animations: 'disabled' });
                }
                console.log(JSON.stringify({ journey: 'store-catalog-licence', appSha: config.appSha, sourceId, itemId, catalogLicence: licence }));
            }
            return;
        }
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            await page.setViewportSize({ width, height });
            await open('/plugins/listing?' + new URLSearchParams({ selection: JSON.stringify(selection) }));
            await visible('store.app.listing.header').getByText('Uptime Kuma', { exact: true }).waitFor();
            await source.getByText('Source and licence', { exact: true }).waitFor();
            await source.getByText('Service templates', { exact: true }).waitFor();
            const catalogLine = source.getByText(`${catalogLicence} · The catalog it comes from`, { exact: true });
            const projectLine = source.getByText(`${projectLicence} · Its own project`, { exact: true });
            await catalogLine.waitFor();
            await projectLine.waitFor();
            for (const theme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme: theme });
                await projectLine.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
                await page.mouse.move(0, 0);
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                assert.equal(await page.locator('[data-testid^="store.kind.app.row."]:hover').count(), 0);
                for (const licence of [catalogLine, projectLine]) {
                    const box = await licence.boundingBox();
                    assert(box && box.y >= 0 && box.y + box.height <= height);
                }
                if (width === 390) {
                    const clearance = await projectLine.evaluate(async (line) => {
                        let atScrollEnd = false;
                        for (let ancestor = line.parentElement; ancestor; ancestor = ancestor.parentElement) {
                            if (!['auto', 'scroll'].includes(getComputedStyle(ancestor).overflowY)) continue;
                            const end = ancestor.scrollHeight - ancestor.clientHeight;
                            if (end <= 0) continue;
                            ancestor.scrollTop = end;
                            atScrollEnd ||= Math.abs(ancestor.scrollTop - end) <= 1;
                        }
                        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                        const box = line.getBoundingClientRect();
                        const hit = document.elementFromPoint(Math.min(box.right - 1, box.left + 18), box.top + box.height / 2);
                        return { atScrollEnd, bottom: box.bottom, lineReceivesPointer: line === hit || line.contains(hit),
                            chromeTop: document.querySelector('[data-testid="mobile-bottom-chrome-bar"]')?.getBoundingClientRect().top };
                    });
                    assert(clearance.atScrollEnd);
                    assert(clearance.chromeTop !== undefined && clearance.bottom <= clearance.chromeTop);
                    assert(clearance.lineReceivesPointer);
                }
                if (config.frames) await page.screenshot({
                    path: join(config.frames, `uptime-kuma-licences-${width}-${theme}.png`), animations: 'disabled',
                });
                console.log(JSON.stringify({ journey: 'store-catalog-licence', appSha: config.appSha, selection, width, theme,
                    catalogLicence, projectLicence }));
            }
        }
    } catch (error) {
        console.error(`Store catalogue licence replay stopped at ${step} (${error instanceof Error ? error.name : 'unknown error'})`);
        process.exitCode = 1;
    } finally {
        await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
        try {
            if (auth) {
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                const response = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                assert.equal(response.status, 200);
                assert.equal((await fetch(new URL(profilePath, config.home), { headers, redirect: 'error' })).status, 401);
                console.log('Disposable Account erased and former credential refused.');
            }
            await rm(testDir, { recursive: true, force: true });
        } catch {
            console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
            process.exitCode = 1;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store catalogue licence configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
