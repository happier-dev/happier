/**
 * Replay phone Installed → exact Skill → Back and read the same inventory through signed CLI.
 *
 * From an admitted source checkout, use a disposable Home and the observed App SHA:
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeInstalledBack.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_FULL_SHA
 * Add --check-config to validate the arguments without contacting either origin.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, CDPSession } from '@playwright/test';

import type { TestSigningAuth } from '../auth';

const profilePath = '/v1/account/profile';
const journey = 'store-installed-phone-back';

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
    const app = origin(values['bed-url']);
    const home = origin(values['home-url']);
    const homeId = values['home-id'] ?? '';
    const appSha = values['app-sha'] ?? '';
    assert.notEqual(app, home);
    assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    return { app, home, homeId, appSha, checkOnly: values['check-config'] === true };
}

async function replay({ app, home, homeId, appSha }: ReturnType<typeof configuration>) {
    const [{ chromium }, { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureResponseV1Schema },
        { formatRecoveryKey }, { SKILL_ACTION_OUTPUT_SCHEMAS_V1 }, { createTestAccountRecoveryAuth, createTestAuth }, { runCliJson }] =
        await Promise.all([
            import('@playwright/test'),
            import('@happier-dev/protocol/auth/accountErasure'),
            import('@happier-dev/protocol/auth/recoveryKey'),
            import('@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1'),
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
    const testDir = await mkdtemp(join(tmpdir(), 'happier-installed-back-'));
    const cliHomeDir = join(testDir, 'cli');
    const cliTimings: Array<{ label: string; elapsedMs: number }> = [];
    const cli = async (label: string, args: string[], stdin?: string) => {
        const start = performance.now();
        try {
            return await runCliJson({
                testDir, cliHomeDir, serverUrl: home, webappUrl: app, env: process.env, args, stdin,
                label, timeoutMs: null, launchOptions: { preferSourceEntrypoint: true },
            });
        } finally {
            cliTimings.push({ label, elapsedMs: Math.round(performance.now() - start) });
        }
    };
    let auth: TestSigningAuth | undefined;
    let accountId: string | undefined;
    let browser: Browser | undefined;
    let collectCensus: (() => Promise<void>) | undefined;
    let step = 'create the disposable Account';
    try {
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, homeId);
        auth = await createTestAuth(home, { allowPlain: true });
        const recoveryKey = formatRecoveryKey(auth.accountSigningSeed);
        await writeFile(join(testDir, 'recovery'), recoveryKey, { mode: 0o600 });
        auth = await createTestAccountRecoveryAuth(home, auth);
        const profile = await fetch(new URL(profilePath, home), {
            headers: { Authorization: `Bearer ${auth.token}` }, redirect: 'error',
        });
        assert.equal(profile.status, 200);
        const { id } = await profile.json();
        assert(typeof id === 'string' && id);
        accountId = id;

        step = 'recover that same Account in the Browser';
        browser = await chromium.launch();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const page = await context.newPage();
        page.setDefaultTimeout(180_000);
        const cdp = await context.newCDPSession(page);
        const trace = await createJourneyCensus({
            cdp, serverOrigin: home, publicOrigins: { app }, routeTemplates: [profilePath, '/v1/updates', '/v2/changes'],
        });
        await trace.start(journey);
        collectCensus = async () => {
            try {
                console.log(JSON.stringify({ transition: 'browser-request-profile', appSha, profile: await trace.stop(), cliTimings }));
            } finally {
                await cdp.detach();
            }
        };
        trace.setPhase('recover-account');
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'commit', timeout: 180_000 });
        };
        await open(`/?${new URLSearchParams({ server: home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        const manual = visible('restore-open-manual');
        const recovery = visible('restore-manual-secret-input');
        await manual.or(recovery).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        await recovery.fill(recoveryKey);
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await visible('restore-manual-submit').click();
        await signedProfile;
        await open('/settings/account');
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();

        const query = 'qa-phone-back';
        const selectedTitle = `${query}-1`;
        const details = new Map<string, string>();
        trace.setPhase('save-eight-skills');
        for (let index = 1; index <= 8; index++) {
            const name = `${query}-${index}`;
            step = `save fixture Skill ${index}`;
            await open('/settings/skills/new');
            await page.locator('.monaco-editor .view-line').filter({ visible: true }).first().click();
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(`---\nname: ${name}\ndescription: Disposable Skill for the Installed phone Back check.\n---\n\nRead the selected item name.\n`);
            await visible('skill.draft.instructions:lint').getByText('Name and description are set', { exact: true }).waitFor();
            await Promise.all([
                page.waitForURL(/\/settings\/skills\/(?!new(?:\?|$))[^/?]+/),
                visible('skill.draft.add').click(),
            ]);
            await visible('skill.detail.header').getByRole('heading', { name, exact: true }).waitFor();
            details.set(name, new URL(page.url()).pathname);
        }

        step = 'filter and expand phone Installed';
        trace.setPhase('filter-and-expand-installed');
        await page.setViewportSize({ width: 390, height: 844 });
        await open('/plugins?view=installed');
        const search = page.locator('input[data-testid="store.installed.search"], [data-testid="store.installed.search"] input')
            .filter({ visible: true }).first();
        const chosenRow = page.getByTestId(/^store\.installed\.section\.skill\.row\./)
            .filter({ has: page.getByText(selectedTitle, { exact: true }), visible: true }).first();
        const fewer = visible('store.installed.section.skill.fewer');
        await search.fill(query);
        await visible('store.installed.section.skill.all').click();
        await fewer.waitFor();
        await chosenRow.waitFor();
        await chosenRow.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await chosenRow.focus();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const geometry = () => chosenRow.evaluate(node => {
            let scroller = node.parentElement;
            while (scroller && scroller.scrollTop === 0) scroller = scroller.parentElement;
            return {
                top: scroller?.scrollTop ?? 0, focused: document.activeElement === node,
                row: node.getAttribute('data-testid'), y: node.getBoundingClientRect().y,
            };
        });
        const before = await geometry();
        assert(before.top > 0 && before.focused && before.row, 'The fixture must open from a scrolled and focused Skill row');

        step = 'open the exact Skill with the keyboard';
        trace.setPhase('open-exact-skill');
        const listUrl = page.url();
        const expected = details.get(selectedTitle);
        assert(expected);
        await page.keyboard.press('Enter');
        await page.waitForURL(url => url.pathname === expected);
        await visible('skill.detail.header').getByRole('heading', { name: selectedTitle, exact: true }).waitFor();

        step = 'return to the same expanded Installed query with Back';
        trace.setPhase('back-to-installed');
        await page.goBack({ waitUntil: 'commit' });
        await page.waitForURL(listUrl);
        await chosenRow.waitFor();
        await fewer.waitFor();
        assert.equal(await search.inputValue(), query, 'Back must restore the exact Installed query');
        step = 'restore the originally focused Skill row and scroll offset';
        await page.waitForFunction(({ row, top }) => {
            const active = document.activeElement;
            if (active?.getAttribute('data-testid') !== row) return false;
            let scroller = active.parentElement;
            while (scroller && scroller.scrollTop === 0) scroller = scroller.parentElement;
            return scroller?.scrollTop === top;
        }, before);
        const after = await geometry();
        assert.equal(after.top, before.top);
        assert.equal(after.row, before.row);
        assert(after.focused);
        console.log(JSON.stringify({ journey, transition: 'installed-back', appSha, before, after }));

        step = 'sign in the source CLI through Account recovery';
        trace.setPhase('signed-skill-readback');
        const login = await cli('login', ['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'],
            JSON.stringify({ v: 1, secrets: { recoveryKey } }));
        assert(login.ok, 'The signed CLI must recover the fixture Account');
        step = 'match the saved Skill inventory and exact browser selection through signed CLI';
        const result = await cli('skills', ['skills', 'list', '--query', query, '--json']);
        assert(result.ok, 'The signed CLI must return the filtered Skills');
        const { items } = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.list'].parse(result.data);
        assert.deepEqual(items.map(item => item.name).sort(), [...details.keys()].sort(), 'The CLI must return the eight saved Skills');
        const selected = items.find(item => item.name === selectedTitle);
        assert(selected && expected.endsWith(`/${encodeURIComponent(selected.skillId)}`), 'The CLI and browser must identify the same selected Skill');
        console.log(JSON.stringify({ journey, transition: 'signed-skill-readback', appSha, skillId: selected.skillId, savedSkills: items.length }));
    } catch (error) {
        console.error(JSON.stringify({
            journey, appSha, result: 'stopped', step, errorType: error instanceof Error ? error.name : 'unknown',
        }));
        process.exitCode = 1;
    } finally {
        const finishBrowser = async () => {
            try {
                await collectCensus?.();
            } catch {
                console.error('Browser request profile unavailable.');
                process.exitCode = 1;
            } finally {
                await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
            }
        };
        const finishAccount = async () => {
            try {
                if (auth) {
                    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                    const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), {
                        method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                    });
                    assert.equal(erased.status, 200);
                    const outcome = AccountErasureResponseV1Schema.parse(await erased.json());
                    const former = await fetch(new URL(profilePath, home), { headers, redirect: 'error' });
                    console.log(JSON.stringify({ transition: 'account-erasure', accountId, outcome: outcome.status,
                        formerCredentialStatus: former.status }));
                    assert.equal(outcome.status, 'deleted');
                    assert.equal(former.status, 401);
                }
                await rm(testDir, { recursive: true, force: true });
            } catch {
                console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
                process.exitCode = 1;
            }
        };
        await Promise.all([finishBrowser(), finishAccount()]);
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply separate QA bed and Home URLs, the Home ID, and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Store Installed Back configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
