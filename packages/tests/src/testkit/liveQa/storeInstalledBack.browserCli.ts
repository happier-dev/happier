/**
 * Replay phone Installed → exact Skill → Back and read the same inventory through signed CLI.
 *
 * From an admitted source checkout, use a disposable Home and the observed App SHA:
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/storeInstalledBack.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_FULL_SHA
 * Add --reconnect to follow the same Installed view across one Home reconnect.
 * Use --check-config to validate the arguments without contacting either origin.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, CDPSession } from '@playwright/test';

import type { TestSigningAuth } from '../auth';
import { fillSecretField } from '../uiE2e/fillSecretField';

const profilePath = '/v1/account/profile';
const updatesPath = '/v1/updates';
const catchUpPaths = ['/v2/cursor', '/v2/changes'];
const browserTimeoutMs = 180_000;
type Verdict = 'not-run' | 'fail' | 'pass';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'check-config': { type: 'boolean' }, 'reconnect': { type: 'boolean' },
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
    return { app, home, homeId, appSha, reconnect: values.reconnect === true, checkOnly: values['check-config'] === true };
}

async function replay({ app, home, homeId, appSha, reconnect }: ReturnType<typeof configuration>) {
    const journey = reconnect ? 'store-installed-back-reconnect' : 'store-installed-phone-back';
    const verdicts: Record<'browserReadiness' | 'phoneBack' | 'signedReadback' | 'homeReconnect'
        | 'naturalCatchUp' | 'reconnectContinuity' | 'requestCensus' | 'fixtureCleanup', Verdict> = {
        browserReadiness: 'not-run', phoneBack: 'not-run', signedReadback: 'not-run', homeReconnect: 'not-run',
        naturalCatchUp: 'not-run', reconnectContinuity: 'not-run', requestCensus: 'not-run', fixtureCleanup: 'not-run',
    };
    const [{ chromium, expect }, { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureResponseV1Schema },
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
        stop(): Promise<{ coverage: { uiNetwork: string }; requestDetails?: readonly unknown[] }>;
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
        if (reconnect) console.log(JSON.stringify({ transition: 'own-signed-account', homeId, accountId, status: profile.status }));

        step = 'recover that same Account in the Browser';
        verdicts.browserReadiness = 'fail';
        browser = await chromium.launch();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const page = await context.newPage();
        page.setDefaultTimeout(browserTimeoutMs);
        const cdp = await context.newCDPSession(page);
        const homeSockets = new Map<string, { ordinal: number; upgraded: boolean; connected: boolean; closed: boolean }>();
        const socketEvents: Array<{ socket: number; event: string; elapsedMs: number }> = [];
        if (reconnect) {
            const startedAt = performance.now();
            const observe = (socket: number, event: string) => {
                socketEvents.push({ socket, event, elapsedMs: Math.round(performance.now() - startedAt) });
            };
            cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
                const endpoint = new URL(url);
                if (endpoint.origin.replace(/^ws/u, 'http') !== home
                    || (endpoint.pathname !== updatesPath && endpoint.pathname !== updatesPath + '/')) return;
                const ordinal = homeSockets.size + 1;
                homeSockets.set(requestId, { ordinal, upgraded: false, connected: false, closed: false });
                observe(ordinal, 'created');
            });
            cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
                const socket = homeSockets.get(requestId);
                if (socket && response.status === 101) {
                    socket.upgraded = true;
                    observe(socket.ordinal, 'http-101');
                }
            });
            cdp.on('Network.webSocketFrameReceived', ({ requestId, response }) => {
                const socket = homeSockets.get(requestId);
                if (socket?.upgraded && !socket.connected && response.opcode === 1 && /^40(?:\{|$)/u.test(response.payloadData)) {
                    socket.connected = true;
                    observe(socket.ordinal, 'socket-io-connected');
                }
            });
            cdp.on('Network.webSocketFrameSent', ({ requestId, response }) => {
                const socket = homeSockets.get(requestId);
                // A polling-first session confirms its Engine.IO transport upgrade with packet 5.
                if (socket?.upgraded && !socket.connected && response.opcode === 1 && response.payloadData === '5') {
                    socket.connected = true;
                    observe(socket.ordinal, 'engine-io-polling-upgrade');
                }
            });
            cdp.on('Network.webSocketClosed', ({ requestId }) => {
                const socket = homeSockets.get(requestId);
                if (socket) {
                    socket.closed = true;
                    observe(socket.ordinal, 'closed');
                }
            });
        }
        const activeSocket = (after: number) => [...homeSockets.values()]
            .findLast(socket => socket.ordinal > after && socket.connected && !socket.closed);
        const trace = await createJourneyCensus({
            cdp, serverOrigin: home, publicOrigins: { app }, routeTemplates: [profilePath, updatesPath, updatesPath + '/', ...catchUpPaths],
        });
        await trace.start(journey);
        collectCensus = async () => {
            try {
                const profile = await trace.stop();
                console.log(JSON.stringify({ transition: 'browser-request-profile', appSha, profile, cliTimings,
                    ...(reconnect ? { socketEvents } : {}) }));
                if (reconnect) {
                    assert.equal(profile.coverage.uiNetwork, 'observed');
                    assert(profile.requestDetails?.length);
                }
            } finally {
                await cdp.detach();
            }
        };
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'commit', timeout: browserTimeoutMs });
        };
        trace.setPhase('browser-wake');
        const restoreStatus = (await open(`/restore/manual?${new URLSearchParams({ server: home, serverId: homeId })}`))?.status();
        assert.equal(restoreStatus, 200);
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-restore-route-committed', homeId, status: restoreStatus }));
        step = 'fill the mounted manual restore form';
        trace.setPhase('browser-restore');
        const recovery = visible('restore-manual-wizard').locator('input').filter({ visible: true }).first();
        await recovery.waitFor();
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-restore-form-visible', homeId }));
        await fillSecretField(recovery, recoveryKey, 'the recovery key');
        const signedProfile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && url.pathname === profilePath
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedProfile.catch(() => {});
        await visible('restore-manual-submit').click();
        step = 'verify the signed Browser Profile before navigating';
        const mountedProfile = await signedProfile;
        const { id: browserAccountId } = await mountedProfile.json();
        assert.equal(browserAccountId, accountId);
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-signed-account', homeId, accountId: browserAccountId,
            expectedAccountId: accountId, status: mountedProfile.status() }));
        step = 'wait for App navigation after signed restore';
        trace.setPhase('browser-app-navigation');
        const navigation = visible('navigation-sidebar').or(visible('main-app-tabbar')).first();
        const skip = visible('onboarding-showcase-story-skip');
        await navigation.or(skip).first().waitFor();
        const onboardingShown = await skip.isVisible();
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-post-restore-landing', homeId, onboardingShown }));
        if (onboardingShown) await skip.click();
        await navigation.waitFor();
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-app-navigation-visible', homeId }));
        step = 'confirm the mounted Account Settings identifier';
        trace.setPhase('browser-mounted-account');
        assert.equal((await open('/settings/account'))?.status(), 200);
        await visible('settings-account-id').getByText(accountId, { exact: true }).waitFor();
        if (reconnect) console.log(JSON.stringify({ transition: 'browser-mounted-account', homeId, accountId }));
        verdicts.browserReadiness = 'pass';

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

        const expected = details.get(selectedTitle);
        assert(expected);
        const readSignedSkills = async () => {
            step = 'sign in the source CLI through Account recovery';
            verdicts.signedReadback = 'fail';
            trace.setPhase('signed-skill-readback');
            const login = await cli('login', ['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'],
                JSON.stringify({ v: 1, secrets: { recoveryKey } }));
            if (reconnect) console.log(JSON.stringify({ transition: 'signed-skill-login', ok: login.ok }));
            assert(login.ok, 'The signed CLI must recover the fixture Account');
            step = 'match the saved Skill inventory and exact browser selection through signed CLI';
            const result = await cli('skills', ['skills', 'list', '--query', query, '--json']);
            assert(result.ok, 'The signed CLI must return the filtered Skills');
            const { items } = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.list'].parse(result.data);
            assert.deepEqual(items.map(item => item.name).sort(), [...details.keys()].sort(), 'The CLI must return the eight saved Skills');
            const selected = items.find(item => item.name === selectedTitle);
            assert(selected && expected.endsWith(`/${encodeURIComponent(selected.skillId)}`), 'The CLI and browser must identify the same selected Skill');
            console.log(JSON.stringify({ journey, transition: reconnect ? 'signed-skill-list' : 'signed-skill-readback',
                appSha, skillId: selected.skillId, savedSkills: items.length }));
            verdicts.signedReadback = 'pass';
        };
        if (reconnect) await readSignedSkills();

        step = 'filter and expand phone Installed';
        trace.setPhase('filter-and-expand-installed');
        await page.setViewportSize({ width: 390, height: 844 });
        const socketsBeforeInstalled = homeSockets.size;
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
        verdicts.phoneBack = 'fail';
        trace.setPhase('open-exact-skill');
        const listUrl = page.url();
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
        verdicts.phoneBack = 'pass';
        if (!reconnect) {
            await readSignedSkills();
            return;
        }
        console.log(JSON.stringify({ transition: 'installed-back-settled', expectedQuery: query, query: await search.inputValue(), ...after }));

        const snapshot = async (transition: string) => {
            const state = {
                url: page.url(), query: await search.isVisible() ? await search.inputValue() : null,
                geometry: await chosenRow.isVisible() ? await geometry() : null,
                expanded: await fewer.isVisible(), online: await page.evaluate(() => navigator.onLine),
                socket: activeSocket(socketsBeforeInstalled)?.ordinal ?? null,
            };
            console.log(JSON.stringify({ transition, ...state }));
            return state;
        };
        const assertContinuity = (state: Awaited<ReturnType<typeof snapshot>>, stage: string) => {
            assert.equal(state.url, listUrl, `${stage} Installed URL`);
            assert.equal(state.query, query, `${stage} Installed search`);
            assert(state.expanded, `${stage} expanded Skills`);
            assert.equal(state.geometry?.row, before.row, `${stage} exact Skill row`);
            assert.equal(state.geometry?.top, before.top, `${stage} retained scroll offset`);
            assert.equal(state.geometry?.focused, true, `${stage} keyboard focus`);
        };

        verdicts.homeReconnect = 'fail';
        step = 'confirm the signed Installed view has a live Home socket';
        trace.setPhase('before-home-disconnect');
        await expect.poll(() => activeSocket(socketsBeforeInstalled)?.ordinal, {
            timeout: browserTimeoutMs, message: 'initial socket on the signed Installed view',
        }).toBeDefined();
        const previous = activeSocket(socketsBeforeInstalled);
        assert(previous?.closed === false);
        assertContinuity(await snapshot('before-home-disconnect'), 'Before reconnect');

        step = 'take the Browser offline and witness that exact Home socket close';
        trace.setPhase('home-offline');
        await context.setOffline(true);
        assert.equal(await page.evaluate(() => navigator.onLine), false);
        await expect.poll(() => previous.closed, { timeout: browserTimeoutMs, message: 'original Home socket closes while offline' }).toBe(true);
        console.log(JSON.stringify({ transition: 'home-socket-disconnected', homeId, socket: previous.ordinal }));
        await snapshot('while-home-disconnected');

        step = 'bring the Browser online and witness a replacement Home socket';
        trace.setPhase('home-reconnect');
        const catchUp = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && catchUpPaths.includes(url.pathname)
                && response.request().method() === 'GET' && response.status() === 200;
        }, { timeout: browserTimeoutMs });
        void catchUp.catch(() => {});
        await context.setOffline(false);
        assert.equal(await page.evaluate(() => navigator.onLine), true);
        await expect.poll(() => activeSocket(previous.ordinal)?.ordinal, {
            timeout: browserTimeoutMs, message: 'replacement socket on the exact Home',
        }).toBeDefined();
        const resumed = activeSocket(previous.ordinal);
        assert(resumed?.closed === false);
        console.log(JSON.stringify({ transition: 'home-socket-reconnected', homeId,
            previous: previous.ordinal, replacement: resumed.ordinal }));
        verdicts.homeReconnect = 'pass';
        await snapshot('after-home-socket-connect');

        step = 'observe the completed native signed Account catch-up response';
        verdicts.naturalCatchUp = 'fail';
        try {
            const reply = await catchUp;
            assert.equal(await reply.finished(), null);
            console.log(JSON.stringify({ transition: 'native-home-catch-up', homeId, accountId,
                endpoint: new URL(reply.url()).pathname, status: reply.status() }));
            verdicts.naturalCatchUp = 'pass';
        } catch (error) {
            console.error(JSON.stringify({ transition: 'native-home-catch-up-unobserved', homeId,
                errorType: error instanceof Error ? error.name : 'unknown' }));
        }

        step = 'check Installed search, exact row, scroll and focus after Home catch-up';
        trace.setPhase('home-reconnect-settled');
        verdicts.reconnectContinuity = 'fail';
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const reconnected = await snapshot('after-home-catch-up');
        assert.equal(reconnected.socket, resumed.ordinal, 'The replacement Home socket must remain connected');
        assertContinuity(reconnected, 'After reconnect');
        verdicts.reconnectContinuity = 'pass';
    } catch (error) {
        console.error(JSON.stringify({
            journey, appSha, result: 'stopped', step, errorType: error instanceof Error ? error.name : 'unknown',
        }));
        process.exitCode = 1;
    } finally {
        const finishBrowser = async () => {
            try {
                if (collectCensus) {
                    verdicts.requestCensus = 'fail';
                    await collectCensus();
                    verdicts.requestCensus = 'pass';
                }
            } catch {
                console.error('Browser request profile unavailable.');
                process.exitCode = 1;
            } finally {
                await browser?.close().catch(() => { console.error('Browser close failed.'); process.exitCode = 1; });
            }
        };
        const finishAccount = async () => {
            verdicts.fixtureCleanup = 'fail';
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
                verdicts.fixtureCleanup = 'pass';
            } catch {
                console.error(`Fixture cleanup failed. Private material retained at ${testDir}.`);
                process.exitCode = 1;
            }
        };
        await Promise.all([finishBrowser(), finishAccount()]);
        if (reconnect) {
            console.log(JSON.stringify({ transition: 'terminal', journey, appSha, homeId, accountId, ...verdicts }));
            if (Object.values(verdicts).some(verdict => verdict !== 'pass')) process.exitCode = 1;
        }
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply separate QA bed and Home URLs, the Home ID, and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) {
    console.log(`Store Installed ${config.reconnect ? 'Back and reconnect' : 'Back'} configuration valid. No live operations ran.`);
}
if (config && !config.checkOnly) await replay(config);
