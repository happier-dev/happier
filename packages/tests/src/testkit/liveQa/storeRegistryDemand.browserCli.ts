import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import {
    AccountEncryptionModeResponseSchema,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodePlainMachineStoredContent,
    formatRecoveryKey,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth, type TestSigningAuth } from '../auth';
import { buildTestAccountCliAuthCredentials } from '../cliAuth';
import { createMachineInstallationIdentityFixture, fetchMachineIdentities, registerMachineIdentity } from '../machineIdentity';
import { encryptDataKeyBase64 } from '../rpcCrypto';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
    'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' },
} });
const app = new URL(values['bed-url'] ?? '').origin;
const home = new URL(values['home-url'] ?? '').origin;
const homeId = values['home-id'] ?? '';
const appSha = values['app-sha'] ?? '';
assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
assert.match(appSha, /^[a-f0-9]{40}$/i);

const sourceId = 'builtin:mcp-registry';
const itemId = 'io.github.microsoft/playwright-mcp';
const version = '0.0.86';
const title = 'QA Playwright Browse 00';
const changedTitle = 'QA Playwright Browse 01 (refreshed)';
const recordCount = 104;
const summaryCount = 32;
const records = Array.from({ length: summaryCount }, (_, index) => {
    const suffix = String(index).padStart(2, '0');
    return {
        server: { name: index === 0 ? itemId : `io.github.qa/playwright-browse-${suffix}`, title: `QA Playwright Browse ${suffix}`,
            version, description: 'QA controlled external catalog',
            remotes: [{ type: 'streamable-http', url: 'https://qa-remote-mcp.invalid/mcp' }] },
        _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
    };
});
const selectedBody = `/v0.1/servers/${itemId}/versions/${version}`;
const profilePath = '/v1/account/profile';

async function replay() {
    process.umask(0o077);
    const root = await mkdtemp(join(tmpdir(), 'qa-store-registry-demand-'));
    let auth: TestSigningAuth | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let accountId: string | undefined;
    let step = 'verify the App Home and create an isolated Account';
    const note = (facts: Record<string, unknown>) => console.log(JSON.stringify({ journey: 'store-registry-demand', appSha, step, ...facts }));
    const accountRead = (path: string, token: string) => fetch(new URL(path, home), { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
    try {
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, homeId);
        const provisioned = await createTestAuth(home, { allowPlain: true });
        auth = provisioned;
        const recovery = formatRecoveryKey(provisioned.accountSigningSeed);
        await writeFile(join(root, 'recovery'), recovery, { mode: 0o600 });
        const recovered = await createTestAccountRecoveryAuth(home, provisioned);
        auth = recovered;
        const profile = await accountRead(profilePath, recovered.token);
        assert.equal(profile.status, 200);
        const profileResult: { id?: string } = await profile.json();
        assert(profileResult.id);
        accountId = profileResult.id;
        note({ fixtureAccountId: accountId });

        step = 'record offline Machines through the Home registration owner';
        const modeResponse = await accountRead('/v1/account/encryption', recovered.token);
        assert.equal(modeResponse.status, 200);
        const { mode } = AccountEncryptionModeResponseSchema.parse(await modeResponse.json());
        const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const register = async (index: number) => {
            const host = `qa-store-recorded-${String(index).padStart(3, '0')}`;
            const metadata = { host, displayName: host, platform: 'linux', homeDir: '/home/qa',
                happyHomeDir: '/home/qa/.happier', happyCliVersion: '0.0.0-qa-bed-fixture' };
            let content: Pick<Parameters<typeof registerMachineIdentity>[0],
                'metadata' | 'dataEncryptionKey' | 'contentPublicKey' | 'contentPublicKeyFingerprint' | 'compatibilityHeaders'>;
            if (mode === 'plain') {
                content = { metadata: encodePlainMachineStoredContent(metadata), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, compatibilityHeaders };
            } else {
                assert('accountMachineKey' in recovered);
                const credentials = buildTestAccountCliAuthCredentials({ auth: recovered, mode: 'dataKey' });
                assert('encryption' in credentials);
                const key = randomBytes(32);
                content = { metadata: encryptDataKeyBase64(metadata, key), contentPublicKey: credentials.encryption.publicKey,
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(Buffer.from(credentials.encryption.publicKey, 'base64')),
                    dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                    suite: 'legacy', purpose: 'machine', dataKey: key, randomBytes,
                    recipientPublicKey: Buffer.from(credentials.encryption.publicKey, 'base64'),
                })).toString('base64') };
            }
            const terminal = await createTestTerminalAuth(home, provisioned).catch((error: unknown) => {
                const refusal = error instanceof Error ? /^Terminal (challenge|login) failed \((\d+)\)$/.exec(error.message) : null;
                note({ registration: index, signIn: refusal?.[1], status: refusal?.[2], errorType: error instanceof Error ? error.name : 'unknown' });
                throw error;
            });
            const registered = await registerMachineIdentity({ baseUrl: home, token: terminal.token,
                installation: createMachineInstallationIdentityFixture(), ...content });
            if (registered.status !== 200) {
                const refusal = registered.data as { error?: string; reason?: string } | null;
                const safe = (value: string | undefined) => value && /^[a-z][a-z0-9_-]*$/.test(value) ? value : undefined;
                note({ registration: index, status: registered.status, code: safe(refusal?.error), reason: safe(refusal?.reason) });
                throw new Error('Home refused the recorded Machine fixture');
            }
            return registered.machineId;
        };
        step = 'record offline Machines through the Home registration owner';
        // An exclusive QA Home still uses the normal auth route. Keep setup below
        // its 30 challenge requests per IP per minute and stop on any refusal.
        const expected = [];
        for (let index = 0; index < recordCount; index += 1) {
            if (index > 0) await delay(2_500);
            expected.push(await register(index));
        }
        const machines = await fetchMachineIdentities({ baseUrl: home, token: recovered.token });
        note({ registered: expected.length, listed: machines.length, active: machines.filter(row => row.active === true).length });
        assert.deepEqual(new Set(machines.map(row => row.id)), new Set(expected));
        assert(machines.every(row => row.active !== true));
        const login = await runCliJson({ args: ['auth', 'login', '--secrets-json-stdin', '--json'],
            stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: recovery } }), testDir: root, cliHomeDir: join(root, 'cli'),
            serverUrl: home, webappUrl: app, env: process.env, label: 'fleet-registry-signin', timeoutMs: null,
            launchOptions: { preferSourceEntrypoint: true } });
        assert(login.ok);
        const checkPin = await runCliJson({ args: ['registries', 'items', 'read', '--kind', 'mcpServer', '--source-id', sourceId,
            '--item-id', itemId, '--version', version, '--json'], testDir: root, cliHomeDir: join(root, 'cli'), serverUrl: home,
            webappUrl: app, env: process.env, label: 'fleet-registry-pin', timeoutMs: null, launchOptions: { preferSourceEntrypoint: true } });
        assert(checkPin.ok);
        note({ recordedMachines: machines.length, pinnedItem: itemId, version });

        step = 'recover that Account in the shared App';
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        type FixtureResponse = 'initial' | 'unavailable' | 'refreshed';
        let responseKind: FixtureResponse = 'initial';
        const registry: { path: string; kind: FixtureResponse }[] = [];
        const probes: string[] = [];
        await page.route(url => url.hostname === 'registry.modelcontextprotocol.io' && url.pathname.startsWith('/v0.1/servers'), route => {
            const path = decodeURIComponent(new URL(route.request().url()).pathname);
            registry.push({ path, kind: responseKind });
            const headers = { 'Access-Control-Allow-Origin': '*' };
            if (path === selectedBody) return route.fulfill({ json: records[0], headers });
            if (path !== '/v0.1/servers') return route.fulfill({ status: 404, headers });
            if (responseKind === 'unavailable') return route.fulfill({ status: 503, json: { error: 'unavailable' }, headers });
            const rows = responseKind === 'refreshed' ? records.map((entry, index) => index === 1
                ? { ...entry, server: { ...entry.server, title: changedTitle } } : entry) : records;
            return route.fulfill({ json: { servers: rows, metadata: { count: rows.length } }, headers });
        });
        page.on('request', request => {
            const { origin, pathname } = new URL(request.url());
            if (origin === home && /^\/v1\/actions\/(machines\.(services|setup|health)|mcp\.servers\.(test|check)|deployments\.(backups|environments\.get))/.test(pathname)) probes.push(pathname);
        });
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin === home && (url.pathname === profilePath || url.pathname === '/v1/features' || url.pathname.startsWith('/v1/auth/'))) {
                note({ homeRead: url.pathname, status: response.status() });
            }
        });
        step = 'mount Existing Home against the exclusive signed Home';
        await open(`/?${new URLSearchParams({ server: home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        step = 'mount the native manual recovery field';
        const manual = visible('restore-open-manual');
        const secret = visible('restore-manual-secret-input');
        await manual.or(secret).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        step = 'submit recovery and receive Profile from the exclusive Home';
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && url.pathname === profilePath && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await fillSecretField(secret, recovery, 'the recovery key');
        await visible('restore-manual-submit').click();
        await signedProfile;
        step = 'match the recovered Account in native Settings';
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();
        note({ recovered: true });

        step = 'browse published summaries without body or native probes';
        const browse = '/plugins?' + new URLSearchParams({ view: 'kind', kind: 'mcpServer', q: 'playwright' });
        const row = (name: string) => page.getByTestId(/^store\.kind\.mcpServer\.row\./).filter({ visible: true, hasText: name }).first();
        const bodyReads = () => registry.filter(({ path }) => path !== '/v0.1/servers');
        probes.length = 0;
        await open(browse);
        await row(title).waitFor();
        const firstKey = await row(title).getAttribute('data-testid');
        assert(firstKey);
        assert(registry.some(({ path, kind }) => path === '/v0.1/servers' && kind === 'initial'));
        assert.deepEqual(bodyReads(), []);
        assert.deepEqual(probes, []);
        note({ summaries: summaryCount, bodyReads: 0, nativeProbes: 0, firstKey });

        step = 'recover the same query through Retry after the controlled source outage';
        responseKind = 'unavailable';
        await open(browse);
        const retry = visible('store.kind.mcpServer.failure.retry');
        await retry.waitFor();
        responseKind = 'refreshed';
        await retry.click();
        await row(changedTitle).waitFor();
        await row(title).waitFor();
        assert.equal(await row(title).getAttribute('data-testid'), firstKey);
        assert.deepEqual(bodyReads(), []);
        assert.deepEqual(probes, []);
        note({ unchangedFirstKey: firstKey, changedTitle, bodyReads: 0, nativeProbes: 0 });

        step = 'select the exact pinned body and enter its direct listing';
        await row(title).click();
        const detail = visible('mcp.add.detail.header');
        await detail.getByText(title, { exact: true }).waitFor();
        assert.deepEqual(bodyReads().map(({ path }) => path), [selectedBody]);
        await page.getByRole('button', { name: 'Open as page', exact: true }).filter({ visible: true }).first().click();
        await page.waitForURL(url => url.pathname === '/plugins/listing');
        await detail.getByText(title, { exact: true }).waitFor();
        const href = page.url();
        step = 'cold reopen the exact link without listing or native discovery';
        const beforeCold = registry.length;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await detail.getByText(title, { exact: true }).waitFor();
        assert.equal(page.url(), href);
        assert.deepEqual(registry.slice(beforeCold).map(({ path }) => path), [selectedBody]);
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();
        await detail.waitFor({ state: 'hidden' });
        assert.deepEqual(probes, []);
        note({ result: 'passed', recordedMachines: machines.length, browseBodies: 0, browseNativeProbes: 0,
            changedTitle, exactColdBody: selectedBody, exactColdLists: 0, hidden: true });
    } catch (error) {
        note({ result: 'stopped', errorType: error instanceof Error ? error.name : 'unknown' });
        process.exitCode = 1;
    } finally {
        let cleaned = true;
        try { if (browser) { await browser.close(); note({ cleanup: 'Chromium closed' }); } } catch { cleaned = false; }
        if (auth) {
            try {
                const erase = (token: string) => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), {
                    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                let result = await erase(auth.token);
                if (result.status === 401 || result.status === 403) {
                    await result.body?.cancel();
                    auth = await createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65');
                    result = await erase(auth.token);
                }
                const reply: { status?: string; error?: string } | null = await result.json().catch(() => null);
                const formerCredential = (await accountRead(profilePath, auth.token)).status;
                const safeCode = (value: string | undefined) => value && /^[a-z][a-z0-9_-]*$/.test(value) ? value : undefined;
                note({ fixtureAccountId: accountId, erasureHttp: result.status, erasureStatus: safeCode(reply?.status),
                    erasureError: safeCode(reply?.error), formerCredential });
                assert.equal(result.status, 200);
                assert.equal(reply?.status, 'deleted');
                assert.equal(formerCredential, 401);
            } catch { cleaned = false; note({ fixtureAccountId: accountId, cleanup: 'Account erasure unconfirmed' }); }
        }
        if (cleaned) await rm(root, { recursive: true, force: true });
        else { note({ cleanup: 'fixture locator retained', root }); process.exitCode = 1; }
    }
}

if (values['check-config']) console.log(`Store registry demand config OK for App ${appSha}`);
else await replay();
