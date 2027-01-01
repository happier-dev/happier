import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

import { buildPlainMachineContentFixture } from '../../src/testkit/machineIdentity';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { startInterruptibleTcpProxy } from '../../src/testkit/network/interruptibleTcpProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { createPlainSession } from '../../src/testkit/sessions';
import { normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { createMachineBoundSessionScopedSocketCollector } from '../../src/testkit/sessionSocketBinding';
import { createPlainAccountToken, openAppWithPlainAccount, PLAIN_ACCOUNT_SERVER_ENV } from '../../src/testkit/uiE2e/plainAccountBrowser';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';

test.use({ ...secretBearingBrowserCapturePolicy, launchOptions: { chromiumSandbox: true } });

const run = createRunDirs({ runLabel: 'ui-e2e' });
const suiteDir = run.testDir('session-offline-messages');
const storageScope = `e2e-${run.runId}`;

let home: StartedServer;
let app: StartedUiWeb;
let link: Awaited<ReturnType<typeof startInterruptibleTcpProxy>>;
let serverId: string;
const publishers: Awaited<ReturnType<typeof createMachineBoundSessionScopedSocketCollector>>['socket'][] = [];

test.beforeAll(async () => {
    const env = {
        ...process.env,
        HAPPIER_E2E_UI_WEB_MODE: 'metro',
        HAPPIER_E2E_UI_WEB_NO_DEV: '0',
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(env));
    const homePort = await reserveAvailablePort();
    link = await startInterruptibleTcpProxy(`http://127.0.0.1:${homePort}`);
    home = await startServerLight({
        testDir: suiteDir,
        dbProvider: 'sqlite',
        port: homePort,
        // The advertised address must also go through the cut.
        extraEnv: { ...PLAIN_ACCOUNT_SERVER_ENV, HAPPIER_CANONICAL_SERVER_URL: link.baseUrl },
    });
    serverId = await resolveCanonicalServerIdForUi(link.baseUrl);
    app = await startUiWeb({ testDir: suiteDir, env: { ...env, EXPO_PUBLIC_HAPPY_SERVER_URL: link.baseUrl } });
});

test.afterAll(async () => {
    test.setTimeout(120_000);
    for (const publisher of publishers) publisher.close();
    const cleanup = await Promise.allSettled([app?.stop(), link?.close(), home?.stop()]);
    const errors = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'Offline message fixture teardown failed');
});

function isHome(url: string) {
    return new URL(url).host === new URL(link.baseUrl).host;
}

async function openSession(page: Page, name: string) {
    const token = await createPlainAccountToken(link.baseUrl);
    const machineId = randomUUID();
    const sessionId = await createPlainSession({
        baseUrl: home.baseUrl,
        token,
        tag: name,
        metadata: { name, path: '/work/offline', homeDir: '/work', flavor: 'claude', machineId, claudeSessionId: randomUUID() },
    });
    // The presence fixture reports the Session only. It never consumes the Home queue.
    const { socket } = await createMachineBoundSessionScopedSocketCollector({
        baseUrl: home.baseUrl, token, sessionId, machineId,
        machineContent: buildPlainMachineContentFixture(machineId),
    });
    publishers.push(socket);
    socket.connect();
    await expect.poll(() => socket.isConnected()).toBe(true);
    socket.emit('session-alive', { sid: sessionId, time: Date.now(), thinking: false });
    const cdp = await page.context().newCDPSession(page);
    const homeSockets = new Set<string>();
    const openSockets = new Set<string>();
    const observedPaths = new Set<string>();
    let firstOpenAfterCut: number | undefined;
    let trackingReconnect = false;
    cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
        observedPaths.add(new URL(url).pathname + (isHome(url) ? ' at test Home' : ' at other origin'));
        if (isHome(url)) homeSockets.add(requestId);
    });
    cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
        if (homeSockets.has(requestId) && response.status === 101) {
            openSockets.add(requestId);
            if (trackingReconnect) firstOpenAfterCut ??= Date.now();
        }
    });
    cdp.on('Network.webSocketClosed', ({ requestId }) => openSockets.delete(requestId));
    cdp.on('Page.frameNavigated', ({ frame }) => {
        if (frame.parentId) return;
        // CDP may drop the old document's socket-close events during navigation.
        homeSockets.clear();
        openSockets.clear();
    });
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    const uiBaseUrl = normalizeLoopbackBaseUrl(app.baseUrl);
    await openAppWithPlainAccount(page, { uiBaseUrl, serverBaseUrl: link.baseUrl, serverId, storageScope, token });
    const target = new URL(`/session/${sessionId}`, uiBaseUrl);
    target.searchParams.set('server', link.baseUrl);
    target.searchParams.set('happier_hmr', '0');
    // Keep the Home connection on the selected fixture when opening with a Session URL.
    await page.goto(target.href, { waitUntil: 'domcontentloaded' });
    const composer = page.getByTestId('session-composer-input');
    await expect(composer, 'signed-in Session composer').toBeEditable({ timeout: 90_000 });
    try {
        await expect.poll(() => openSockets.size, { timeout: 30_000 }).toBeGreaterThan(0);
    } catch (error) {
        throw new Error(`No open Home WebSocket. Observed: ${[...observedPaths].join(', ') || 'none'}`, { cause: error });
    }

    async function readHome() {
        // Only this test writes to the fresh Session, and the presence fixture never claims messages.
        const [queue, transcript] = await Promise.all([
            listPendingQueueV2({ baseUrl: home.baseUrl, token, sessionId, includeDiscarded: true }),
            fetchJson<{ messages: unknown[] }>(new URL(
                `/v1/sessions/${sessionId}/messages?afterSeq=0&role=user`, home.baseUrl).href, {
                headers: { Authorization: `Bearer ${token}` },
            }),
        ]);
        expect(queue.status).toBe(200);
        const pending = queue.data.pending;
        if (!Array.isArray(pending)) throw new Error('Home did not return a pending queue');
        expect(transcript.status).toBe(200);
        expect(Array.isArray(transcript.data.messages), 'Home returned the user transcript').toBe(true);
        return { count: pending.length + transcript.data.messages.length, pending };
    }

    return {
        composer,
        pendingPath: `/v2/sessions/${encodeURIComponent(sessionId)}/pending`,
        openSocketIds: () => [...openSockets],
        async waitForReconnect() {
            await expect.poll(() => firstOpenAfterCut, { timeout: 75_000, message: 'new Home WebSocket' }).toBeDefined();
            return firstOpenAfterCut!;
        },
        restore() {
            firstOpenAfterCut = undefined;
            trackingReconnect = true;
            const restoredAt = Date.now();
            link.resume();
            return restoredAt;
        },
        async proveCut(before: string[]) {
            expect(before.length, 'open Home WebSockets before the cut').toBeGreaterThan(0);
            await expect.poll(() => before.some(id => !openSockets.has(id)), {
                timeout: 15_000, message: 'Chromium closed the upgraded Home WebSocket',
            }).toBe(true);
            await expect(page.evaluate(url => fetch(url, { cache: 'no-store' }).then(() => true, () => false),
                `${link.baseUrl}/v1/features`), 'browser HTTP is cut as well').resolves.toBe(false);
        },
        readHome,
        async copiesAtHome() {
            return (await readHome()).count;
        },
    };
}

function messageRow(page: Page, message: string) {
    return page.locator('[data-testid^="pendingMessages.row:"]').filter({ hasText: message });
}

async function observeDeliveryLabels(page: Page, message: string) {
    return await page.evaluateHandle(text => {
        const labels = new Set<string>();
        const observer = new MutationObserver(() => {
            for (const row of document.querySelectorAll('[data-testid^="pendingMessages.row:"]')) {
                if (!row.textContent?.includes(text)) continue;
                const chip = row.querySelector('[data-testid^="pendingMessages.pendingAffordance:"]');
                const label = chip?.textContent?.trim() || chip?.getAttribute('aria-label');
                if (label) labels.add(label);
            }
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
        return { labels, observer };
    }, message);
}

async function pressQueue(page: Page) {
    // There is no Agent to accept live input. Choose the visible, durable Queue action.
    const submit = page.getByTestId('session-composer-send');
    await expect(submit).toBeEnabled();
    await submit.click({ button: 'right' });
    await page.getByTestId('agent-input-send-option-server_pending').click();
}

async function removePendingMessage(page: Page, row: Locator, caseId: string) {
    const remove = page.locator('[data-testid^="pendingMessages.remove:"], [data-testid^="pendingMessages.menu.remove:"]')
        .filter({ visible: true }).first();
    await row.hover();
    if (!await remove.isVisible()) await row.locator('[data-testid^="pendingMessages.message:"]').click({ button: 'right' });
    await expect(remove, 'Remove is available during the cut').toBeEnabled();
    await remove.click();
    const confirm = page.getByTestId('web-modal-confirm').filter({ hasText: /^Remove$/ });
    if (await confirm.isVisible()) await confirm.click();
    await expect(deliveryLabel(row), 'the removal is kept until Home answers').toHaveText('Removing…');
    await expect(page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ visible: true }),
        'a kept removal is no error').toHaveCount(0);
    await capture(page, `${caseId}-remove`);
}

// The old six retries wait 1 + 2 + 4 + 8 + 16 + 30 seconds, plus jitter.
const retryBudgetCutMs = 65_000;
const cancellationObservationMs = 60_000;

for (const scenario of [{ id: 'E1', cancel: false }, { id: 'E3', cancel: true }] as const) {
    test(`${scenario.id} ${scenario.cancel ? 'Remove during interrupted Queue keeps the message off the Home' : 'interrupted Queue delivers once after reconnect'}`,
        async ({ page }) => {
            test.setTimeout(420_000);
            const session = await openSession(page, scenario.id);
            expect(await session.copiesAtHome()).toBe(0);
            const message = `Offline message ${scenario.id}`;
            const row = messageRow(page, message);
            const labels = await observeDeliveryLabels(page, message);
            const matchPending = (url: URL) => isHome(url.href) && url.pathname === session.pendingPath;
            let cut: { at: number; sockets: string[] } | undefined;

            await page.route(matchPending, async route => {
                if (cut || route.request().method() !== 'POST') {
                    await route.continue();
                    return;
                }
                // Withhold the first real write from the Home and sever existing connections.
                cut = { at: Date.now(), sockets: session.openSocketIds() };
                link.interrupt();
                await route.abort('failed');
            });

            try {
                await session.composer.fill(message);
                await pressQueue(page);
                await expect.poll(() => cut, { timeout: 20_000, message: 'Queue started an online pending POST' }).toBeDefined();
                if (!cut) throw new Error('Pending POST was not intercepted');
                await session.proveCut(cut.sockets);
                expect(await session.copiesAtHome(), 'original POST stayed off the Home').toBe(0);
                await expect(row, 'the interrupted write stays in the Session').toBeVisible();
                if (scenario.cancel) {
                    await expect(homeNotice(page)).toBeVisible({ timeout: 75_000 });
                    await removePendingMessage(page, row, scenario.id);
                } else {
                    await delay(Math.max(0, retryBudgetCutMs - (Date.now() - cut.at)));
                    await expect(row.locator('[data-testid^="pendingMessages.send_unconfirmedIndicator:"]'),
                        'the row is still waiting after the former retry budget').toBeVisible();
                }
                const restoredAt = session.restore();
                let deliveredAt: number | undefined;
                if (scenario.cancel) {
                    await session.waitForReconnect();
                    await assertAbsentFor60Seconds(session, restoredAt);
                } else {
                    deliveredAt = await waitForHomeCopies(session, 1);
                }

                const observed = await labels.evaluate(({ labels, observer }) => {
                    observer.disconnect();
                    return [...labels];
                });
                expect(observed.filter(label => /failed|not sent|couldn.t send/i.test(label)),
                    'interruption never produces a failed send').toEqual([]);
                const reconnectTiming = scenario.cancel ? {} : {
                    socketMs: (await session.waitForReconnect()) - restoredAt,
                    deliveryMs: deliveredAt! - restoredAt,
                };
                await page.reload({ waitUntil: 'domcontentloaded' });
                await expect(session.composer, 'signed-in Session reopened').toBeEditable({ timeout: 90_000 });
                expect(await session.copiesAtHome(), 'Home count after reopening').toBe(scenario.cancel ? 0 : 1);
                console.log(`OFFLINE_RESULT ${scenario.id} ${JSON.stringify({ labels: observed, ...reconnectTiming, copies: scenario.cancel ? 0 : 1 })}`);
                if (scenario.cancel) await expect(row).toHaveCount(0);
            } finally {
                link.resume();
            }
        });
}

type OfflineSession = Awaited<ReturnType<typeof openSession>>;

async function assertAbsentFor60Seconds(session: OfflineSession, restoredAt: number) {
    await expect.poll(async () => {
        expect(await session.copiesAtHome(), 'removed input stays off the Home after reconnect').toBe(0);
        return Date.now() - restoredAt;
    }, {
        intervals: [1_000],
        timeout: cancellationObservationMs + 10_000,
        message: 'absence measured through 60 seconds after the link returned',
    }).toBeGreaterThanOrEqual(cancellationObservationMs);
}

function homeNotice(page: Page) {
    return page.getByTestId('agent-input-connection-status-text').filter({ hasText: /can['’]t reach/i });
}

async function startKnownAway(page: Page, session: OfflineSession) {
    const sockets = session.openSocketIds();
    link.interrupt();
    await session.proveCut(sockets);
    await expect(homeNotice(page), 'the App has classified the Home as unreachable').toBeVisible({ timeout: 75_000 });
    expect(await session.copiesAtHome()).toBe(0);
}

function deliveryLabel(row: Locator) {
    return row.locator('[data-testid^="pendingMessages.pendingAffordanceLabel:"]');
}

async function sendKnownAway(page: Page, session: OfflineSession, text: string) {
    const row = messageRow(page, text);
    await session.composer.fill(text);
    const send = page.getByTestId('session-composer-send');
    await expect(send).toBeEnabled();
    await send.click();
    await expect(session.composer, 'the saved row takes custody of the composer text').toHaveText('');
    await expect(row, 'the pending message appears in the transcript').toBeVisible();
    await expect(deliveryLabel(row)).toHaveText('Waiting for this Home');
    await expect(homeNotice(page), 'the unreachable line remains after Send').toBeVisible();
    expect(await session.copiesAtHome(), 'Home is still empty during the cut').toBe(0);
    return row;
}

async function reopenSession(page: Page, session: OfflineSession) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(session.composer, 'the signed-in Session reopens').toBeVisible({ timeout: 90_000 });
}

async function capture(page: Page, name: string) {
    if (process.env.HAPPIER_OFFLINE_JOURNEY_EVIDENCE !== '1') return;
    // The App is signed in to a disposable Plain Account and shows only synthetic Session data.
    const picture = await page.screenshot();
    await test.info().attach(name, { body: picture, contentType: 'image/png' });
}

async function runKnownAway(page: Page, name: string, exercise: (session: OfflineSession) => Promise<void>) {
    test.setTimeout(300_000);
    const diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
    try {
        const session = await openSession(page, name);
        await startKnownAway(page, session);
        await exercise(session);
    } catch (error) {
        await capture(page, `${name}-failure`).catch(() => undefined);
        throw appendBrowserDiagnostics(error, diagnostics());
    } finally {
        link.resume();
    }
}

async function waitForHomeCopies(session: OfflineSession, count: number) {
    await expect.poll(session.copiesAtHome, { timeout: 75_000, message: 'automatic delivery after restore' }).toBe(count);
    return Date.now();
}

test('E5 saves a known-away Send and delivers it once after reconnect', async ({ page }) => {
    await runKnownAway(page, 'E5', async session => {
        await page.setViewportSize({ width: 390, height: 844 });
        const row = await sendKnownAway(page, session, 'Offline message E5');
        const waiting = await deliveryLabel(row).innerText();
        const notice = await homeNotice(page).innerText();
        await capture(page, 'E5-cut');
        const restoredAt = session.restore();
        const [socketAt, deliveredAt] = await Promise.all([
            session.waitForReconnect(),
            waitForHomeCopies(session, 1),
        ]);
        await reopenSession(page, session);
        await expect(row).toBeVisible();
        expect(await session.copiesAtHome()).toBe(1);
        await capture(page, 'E5-restored');
        console.log(`OFFLINE_RESULT E5 ${JSON.stringify({ waiting, notice, restoredLabels: await deliveryLabel(row).allTextContents(),
            socketMs: socketAt - restoredAt, deliveryMs: deliveredAt - restoredAt, copies: 1 })}`);
    });
});

function unreachableScreen(page: Page) {
    return page.getByTestId('home-unreachable');
}

async function reloadWhileAway(page: Page, session: OfflineSession) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const recovery = unreachableScreen(page);
    await expect(session.composer.or(recovery).filter({ visible: true }).first(),
        'offline reload presents the Session or its recovery screen').toBeVisible({ timeout: 90_000 });
    return recovery;
}

test('E6+E7 keeps both saved sends through an offline reload and delivers them once in send order', async ({ page }) => {
    await runKnownAway(page, 'E6+E7', async session => {
        await page.setViewportSize({ width: 390, height: 844 });
        const messages = ['Offline message E6 first', 'Offline message E7 second'];
        const rows: Locator[] = [];
        for (const message of messages) rows.push(await sendKnownAway(page, session, message));
        const recovery = await reloadWhileAway(page, session);
        const recoveredRows = await Promise.all(rows.map(row => row.count()));
        const screen = await recovery.allTextContents();
        expect(await session.copiesAtHome()).toBe(0);
        await capture(page, 'E6-reload-390');
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(session.composer.or(recovery).filter({ visible: true }).first()).toBeVisible();
        await capture(page, 'E6-reload-1440');
        console.log(`OFFLINE_RESULT E6-reload ${JSON.stringify({ recoveredRows, screen })}`);
        const restoredAt = session.restore();
        const deliveredAt = await waitForHomeCopies(session, 2);
        const state = await session.readHome();
        const positions = state.pending.toSorted((a, b) => a.position - b.position);
        expect(positions, 'Home queue order matches the order of the two Send presses').toMatchObject(
            messages.map(text => ({ content: { t: 'plain', v: { content: { type: 'text', text } } } })),
        );
        console.log(`OFFLINE_RESULT E6E7 ${JSON.stringify({
            copies: state.count, ordered: true, deliveryMs: deliveredAt - restoredAt,
        })}`);
    });
});

test('E8 removes a known-away Send before and after reload without delivering it', async ({ page }) => {
    await runKnownAway(page, 'E8', async session => {
        const row = await sendKnownAway(page, session, 'Offline message E8');
        const waiting = await deliveryLabel(row).innerText();
        await removePendingMessage(page, row, 'E8');
        const recovery = await reloadWhileAway(page, session);
        const screen = await recovery.allTextContents();
        await capture(page, 'E8-after-offline-reload');
        expect(await session.copiesAtHome()).toBe(0);
        const restoredAt = session.restore();
        await assertAbsentFor60Seconds(session, restoredAt);
        console.log(`OFFLINE_RESULT E8 ${JSON.stringify({ waiting, screen, copies: 0, observedMs: Date.now() - restoredAt })}`);
        await reopenSession(page, session);
        await expect(row, 'the removed row stays gone when the Session is open again').toHaveCount(0);
        expect(await session.copiesAtHome()).toBe(0);
        console.log('OFFLINE_RESULT E8-reopened {"copies":0,"rows":0}');
    });
});
