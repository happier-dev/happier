/**
 * Replay the Team-owned Usage file and portable audience Share Sheet on a QA App.
 * Use a disposable Team with an E2EE owner and named guest, plus an unrelated Account.
 *
 * --bed-url and --home-url are the App and Home origins. --app-sha is the
 * observed App revision. Pass the Team receipt via --team-file and private
 * fixture credentials via --owner-auth, --guest-auth, --unrelated-auth and
 * --owner-recovery. The Team receipt contains its teamId. Use the existing
 * managed browser when --cdp points to its loopback endpoint. To replay the
 * attached Project as well, pass --dashboard-file from the signed fixture setup.
 * A worker running
 * Chrome may use --chrome with its own --proxy-port for the App ingress.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { chromium, expect, type Response } from '@playwright/test';

import { TeamCredentialUsageQueryInputV1Schema, TeamCredentialUsageQueryResultV1Schema } from '../../../../protocol/src/teams/credentials/usageV1';
import { UsageFileResultSchema } from '../../../../protocol/src/usage/usageExport';
import { formatTokenCount } from '../../../../protocol/src/usage/usageFormatting';
import type { TestAuth } from '../auth';
import { buildAuthBootstrapStorageSnapshot } from '../uiE2e/buildAuthBootstrapStorageSnapshot';
import { runCliJson } from '../uiE2e/cliJson';
import { installAuthBootstrapStorageSnapshot } from '../uiE2e/readLegacyAuthSecretFromLocalStorage';

function config() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' },
        'team-file': { type: 'string' }, 'owner-auth': { type: 'string' }, 'guest-auth': { type: 'string' },
        'unrelated-auth': { type: 'string' }, 'owner-recovery': { type: 'string' }, cdp: { type: 'string' },
        chrome: { type: 'boolean' }, 'proxy-port': { type: 'string' }, 'dashboard-file': { type: 'string' },
    } });
    function required(key: keyof typeof values): string {
        const value = values[key];
        assert(typeof value === 'string' && value.length > 0, `Missing --${key}`);
        return value;
    }
    function origin(key: 'bed-url' | 'home-url'): string {
        const value = new URL(required(key));
        assert(['https:', 'http:'].includes(value.protocol) && value.href === `${value.origin}/`, `Invalid --${key}`);
        return value.origin;
    }
    const appSha = required('app-sha');
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    if (values.cdp) assert.match(values.cdp, /^http:\/\/127\.0\.0\.1:\d+$/);
    if (values['proxy-port']) assert.match(values['proxy-port'], /^\d{2,5}$/);
    return {
        app: origin('bed-url'), home: origin('home-url'), appSha, cdp: values.cdp,
        chrome: values.chrome ? 'chrome' : undefined, proxyPort: values['proxy-port'],
        dashboard: values['dashboard-file'],
        team: required('team-file'), owner: required('owner-auth'), guest: required('guest-auth'),
        unrelated: required('unrelated-auth'), recovery: required('owner-recovery'),
    };
}

async function jsonFile(path: string) {
    return JSON.parse(await readFile(path, 'utf8'));
}

function browserAuth(owner: TestAuth): TestAuth {
    return {
        token: owner.token,
        publicKeyBase64: owner.publicKeyBase64,
        accountSigningSeed: Uint8Array.from(Object.values(owner.accountSigningSeed)),
        accountMachineKey: Uint8Array.from(Object.values(owner.accountMachineKey)),
    };
}

async function replay(configuration: ReturnType<typeof config>) {
    const { app, home, appSha } = configuration;
    const { teamId } = await jsonFile(configuration.team);
    assert(typeof teamId === 'string' && teamId.length > 0);
    const auth = browserAuth(await jsonFile(configuration.owner));
    const guest = await jsonFile(configuration.guest) as TestAuth;
    const unrelated = await jsonFile(configuration.unrelated) as Pick<TestAuth, 'token'>;
    assert(new Set([auth.token, guest.token, unrelated.token]).size === 3);
    const features = await fetch(new URL('/v1/features', home));
    assert.equal(features.status, 200);
    const serverId = (await features.json()).capabilities.serverIdentity.serverIdentityId;
    assert.match(serverId, /^srv_/);

    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const temp = await mkdtemp(join(tmpdir(), 'happier-team-usage-'));
    const cliHomeDir = join(temp, 'cli');
    const cli = (label: string, args: string[], stdin?: string) => runCliJson({
        testDir: temp, cliHomeDir, serverUrl: home, webappUrl: app, env: process.env, label, args, stdin, timeoutMs: null,
        cliLaunchSpec: { command: process.execPath, cwd: root, args: [
            '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', 'apps/cli/src/index.ts',
        ] },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        const recoveryKey = (await readFile(configuration.recovery, 'utf8')).trim();
        const login = await cli('sign-in', ['auth', 'login', '--server-url', home, '--secrets-json-stdin', '--json'],
            JSON.stringify({ v: 1, secrets: { recoveryKey } }) + '\n');
        assert.equal(login.ok, true, 'CLI recovery');
        const cliServerId = (login.data as { serverId: string }).serverId;
        assert(typeof cliServerId === 'string' && cliServerId.length > 0);
        browser = configuration.cdp ? await chromium.connectOverCDP(configuration.cdp) : await chromium.launch({
            channel: configuration.chrome,
            args: configuration.proxyPort ? [
                `--proxy-server=socks5://127.0.0.1:${configuration.proxyPort}`, '--proxy-bypass-list=<-loopback>',
            ] : [],
        });
        const credentials = `/settings/teams/${encodeURIComponent(serverId)}/${encodeURIComponent(teamId)}/credentials`;
        const usageQuery = new URL('/v1/teams/credential-resources/usage/query', home);
        const snapshot = buildAuthBootstrapStorageSnapshot({
            serverUrl: home, serverIdentityId: serverId, auth, mode: 'dataKey', storageScope: 'team-usage-browser-cli',
        });

        for (const width of [390, 1440]) {
            const context = await browser.newContext({
                viewport: { width, height: width === 390 ? 844 : 940 }, timezoneId: 'UTC', locale: 'en-US',
            });
            try {
                const page = await context.newPage();
                await installAuthBootstrapStorageSnapshot(page, snapshot);
                const open = (path: string) => {
                    const address = new URL(path, app);
                    address.searchParams.set('server', home);
                    address.searchParams.set('happier_hmr', '0');
                    return page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
                };
                const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
                const add = visible('team-credential-create-audience-add');
                const picker = visible('team-credential-audience-picker');
                await open(`${credentials}/new`);
                for (const reopened of [false, true]) {
                    if (reopened) await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
                    await expect(add).toBeEnabled({ timeout: 60_000 });
                    await add.click();
                    await expect(picker).toBeVisible({ timeout: 45_000 });
                    await page.keyboard.press('Escape');
                    await expect(picker).toBeHidden();
                    await expect(add).toBeEnabled();
                    console.log(JSON.stringify({ appSha, width, reopened, teamAudiencePicker: true }));
                }
                if (width !== 1440) continue;

                const usageRead: { last?: Response } = {};
                page.on('response', response => {
                    if (response.url() === usageQuery.href && response.request().method() === 'POST' && response.ok()) {
                        usageRead.last = response;
                    }
                });
                let expectedQuery: ReturnType<typeof TeamCredentialUsageQueryInputV1Schema.parse> | undefined;
                let expectedCoverage: ReturnType<typeof TeamCredentialUsageQueryResultV1Schema.parse>['coverage'] | undefined;
                for (const reopened of [false, true]) {
                    delete usageRead.last;
                    if (reopened) await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
                    else await open(`${credentials}/usage`);
                    const exportButton = visible('team-credential-usage-export');
                    await expect(exportButton).toBeEnabled({ timeout: 60_000 });
                    const rendered = usageRead.last;
                    if (rendered) {
                        expectedQuery = TeamCredentialUsageQueryInputV1Schema.parse(rendered.request().postDataJSON());
                        expectedCoverage = TeamCredentialUsageQueryResultV1Schema.parse(await rendered.json()).coverage;
                    }
                    assert(expectedQuery && expectedCoverage, 'Initial Team Usage read must finish before export');
                    const query = expectedQuery;
                    assert.deepEqual(query.subject, { kind: 'team', teamId });
                    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
                    assert.match(download.suggestedFilename(), /^team-credential-usage-.*\.csv$/);
                    const cliReply = await cli(reopened ? 'export-reopen' : 'export-initial', ['actions', 'invoke',
                        'teams.credentials.usage.export', '--server-id', cliServerId, '--request-id', randomUUID(),
                        '--input-json', JSON.stringify({ query }), '--yes', '--json']);
                    assert.equal(cliReply.ok, true);
                    const cliData = cliReply.data as { result?: unknown };
                    const file = UsageFileResultSchema.parse(cliData.result ?? cliData);
                    assert.equal(file.mediaType, 'text/csv');
                    const downloaded = await readFile(await download.path());
                    assert(downloaded.equals(Buffer.from(file.base64, 'base64')), 'CLI and downloaded CSV bytes must match');
                    for (const outsider of [guest, unrelated]) {
                        const denied = await fetch(usageQuery, { method: 'POST', headers: {
                            authorization: `Bearer ${outsider.token}`, 'content-type': 'application/json',
                        }, body: JSON.stringify(query) });
                        assert.equal(denied.status, 404);
                        assert.equal((await denied.json()).error, 'not_found_or_not_visible');
                    }
                    console.log(JSON.stringify({ appSha, width, reopened, csvBytes: downloaded.length,
                        guestDenied: true, unrelatedDenied: true, admissions: expectedCoverage.requestAdmissionCount,
                        observations: expectedCoverage.agentObservationCount }));
                }
            } finally {
                await context.close();
            }
        }
        if (configuration.dashboard) {
            const fixture = await jsonFile(configuration.dashboard) as Readonly<{
                title: string; sourceId: string; artifactId: string; groupId: string;
                filtered: number; unfiltered: number; ownerControl: number;
            }>;
            assert(fixture.filtered > 0 && fixture.unfiltered > fixture.filtered && fixture.ownerControl !== fixture.unfiltered);
            const source = new URL(`/v1/projects/sources/${encodeURIComponent(fixture.sourceId)}`, home);
            source.searchParams.set('serverId', serverId);
            const artifact = new URL(`/v1/artifacts/${encodeURIComponent(fixture.artifactId)}`, home);
            for (const [credential, status] of [[guest, 200], [unrelated, 404]] as const) {
                for (const url of [source, artifact]) {
                    const projection = await fetch(url, { headers: { authorization: `Bearer ${credential.token}` } });
                    assert.equal(projection.status, status);
                }
            }
            const address = new URL('/projects/sources', app);
            address.search = new URLSearchParams({ source: fixture.sourceId, serverId, server: home, happier_hmr: '0' }).toString();
            const guestSnapshot = buildAuthBootstrapStorageSnapshot({
                serverUrl: home, serverIdentityId: serverId, auth: browserAuth(guest), mode: 'dataKey',
                storageScope: 'team-project-dashboard-browser',
            });
            for (const width of [390, 1440]) {
                const context = await browser.newContext({
                    viewport: { width, height: width === 390 ? 844 : 940 }, timezoneId: 'UTC', locale: 'en-US',
                });
                try {
                    const page = await context.newPage();
                    await installAuthBootstrapStorageSnapshot(page, guestSnapshot);
                    await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
                    const attached = page.getByTestId(`projects.sources.dashboard.${serverId}:${fixture.artifactId}`);
                    await expect(attached).toContainText(fixture.title, { timeout: 60_000 });
                    await attached.click();
                    await page.waitForURL(url => url.pathname.startsWith('/projects/') && url.pathname !== '/projects/sources');
                    for (const reopened of [false, true]) {
                        if (reopened) await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
                        const group = page.locator(`[data-testid*=".group.${fixture.groupId}"]`).filter({ visible: true }).first();
                        const values = group.locator('[data-testid$="body.hero-value"]');
                        await expect(values).toHaveCount(2, { timeout: 60_000 });
                        await expect(values.nth(0)).toHaveText(formatTokenCount(fixture.filtered, 'en-US'));
                        await expect(values.nth(1)).toHaveText(formatTokenCount(fixture.unfiltered, 'en-US'));
                        console.log(JSON.stringify({ appSha, width, reopened, guestDashboard: true,
                            filtered: fixture.filtered, unfiltered: fixture.unfiltered }));
                    }
                } finally {
                    await context.close();
                }
            }
        }
    } finally {
        try {
            await browser?.close();
        } finally {
            await rm(temp, { recursive: true, force: true });
        }
    }
}

try {
    await replay(config());
} catch (error) {
    console.error(`Team Usage browser/CLI replay failed (${error instanceof Error ? error.name : 'unknown error'})`);
    process.exitCode = 1;
}
