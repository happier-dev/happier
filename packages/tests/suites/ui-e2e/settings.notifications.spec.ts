import { test, expect, type Page, type WebSocket } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { postEncryptedUiTextMessage } from '../../src/testkit/uiMessages';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function confirmPrompt(page: Page, value: string): Promise<void> {
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveCount(1, { timeout: 60_000 });
    await dialog.getByTestId('web-prompt-input').fill(value);
    await dialog.getByTestId('web-prompt-confirm').click();
}

test.describe('ui e2e: settings notifications', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('settings-notifications-suite');

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;

    test.beforeAll(async () => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        await mkdir(suiteDir, { recursive: true });

        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...process.env,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-settings-notifications-${run.runId}`,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
        test.setTimeout(60_000);
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    test('renders the notifications settings route and adds a webhook channel', { tag: "@smoke" }, async ({ page }) => {
        test.setTimeout(180_000);
        if (!uiBaseUrl) throw new Error('missing ui base url');

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript(() => {
            // Exercise the shared prompt at the largest supported in-app text size.
            window.localStorage.setItem('mmkv.default\\local-settings', JSON.stringify({ uiFontScale: 2.5 }));
        });
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
        await waitForInitialAppUi({ page, timeoutMs: 180_000 });
        await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/notifications?happier_hmr=0`, 180_000);

        await expect(page.getByTestId('settings-notifications-screen')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-badges-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-local-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-push-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-add-webhook')).toHaveCount(1, { timeout: 60_000 });

        const webhookRows = page.locator('[data-testid^="settings-notifications-webhook-"]:not([data-testid^="settings-notifications-webhook-topic:"])');
        await expect(webhookRows).toHaveCount(0, { timeout: 60_000 });

        await page.getByTestId('settings-notifications-add-webhook').click();
        const input = page.getByTestId('web-prompt-input');
        await expect(input).toBeVisible();
        await input.fill('lorem ipsum dolor sit amet');
        await expect.poll(() => input.evaluate((element) => {
            const style = getComputedStyle(element);
            const fontSize = Number.parseFloat(style.fontSize);
            const availableHeight = element.clientHeight
                - Number.parseFloat(style.paddingTop)
                - Number.parseFloat(style.paddingBottom);
            const context = document.createElement('canvas').getContext('2d');
            if (!context) throw new Error('missing font measurement context');
            context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const metrics = context.measureText('lorem ipsum dolor sit amet');
            return {
                scaled: fontSize > 30,
                fits: availableHeight >= metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
                fontSize,
                availableHeight,
                fontHeight: metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
            };
        })).toMatchObject({ scaled: true, fits: true });
        await confirmPrompt(page, 'https://hooks.example.test/notify');

        await expect(webhookRows).toHaveCount(1, { timeout: 60_000 });
    });

    test('delivers live Ready in the open session and while the browser is hidden', { tag: '@smoke' }, async ({ context, page, request }) => {
        test.setTimeout(180_000);
        if (!server || !uiBaseUrl) throw new Error('Missing notification test stack');

        await context.grantPermissions(['notifications'], { origin: uiBaseUrl });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript(() => {
            if (typeof window.Notification !== 'function') return;
            const observed = { hidden: false, tags: [] as Array<string | null> };
            Object.assign(window, { notificationObservation: observed });
            // Headless Chromium can deny Notification.permission despite granting the
            // Permissions API state. Capture delivery at the system notification boundary.
            Object.defineProperty(document, 'visibilityState', {
                get: () => observed.hidden ? 'hidden' : 'visible',
            });
            window.Notification = new Proxy(window.Notification, {
                get(target, key, receiver) {
                    if (key === 'permission') return 'granted';
                    return Reflect.get(target, key, receiver);
                },
                construct(_target, args: [string, NotificationOptions?]) {
                    observed.tags.push(args[1]?.tag ?? null);
                    return Object.assign(new EventTarget(), { close() {}, onclick: null });
                },
            });
        });

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`);
        await waitForInitialAppUi({ page, timeoutMs: 180_000 });
        await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });
        // Use only the account created by this browser test.
        const credentials = await page.evaluate(() => {
            const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('auth_credentials'));
            if (!key) return null;
            const candidate = JSON.parse(localStorage.getItem(key) ?? '{}') as { token?: unknown; secret?: unknown };
            if (typeof candidate.token !== 'string' || typeof candidate.secret !== 'string') return null;
            return { token: candidate.token, secret: candidate.secret };
        });
        if (!credentials) throw new Error('Missing test account credentials');
        const serverUrl = server.baseUrl;
        const secret = Buffer.from(credentials.secret, 'base64url');
        const { sessionId } = await createSessionWithCiphertexts({
            baseUrl: serverUrl,
            token: credentials.token,
            metadataCiphertextBase64: encryptLegacyBase64({ path: '/tmp/browser-notifications', host: 'notification-test' }, secret),
        });
        const postReady = async () => {
            const localId = randomUUID();
            const response = await request.post(`${serverUrl}/v2/sessions/${sessionId}/messages`, {
                headers: { Authorization: `Bearer ${credentials.token}` },
                data: {
                    localId, messageRole: 'event', sessionEventType: 'ready',
                    ciphertext: encryptLegacyBase64({
                        role: 'agent', content: { type: 'event', id: localId, data: { type: 'ready' } },
                    }, secret),
                },
            });
            expect(response.status()).toBe(200);
            const receipt = await response.json() as { didWrite: boolean; message: { seq: number } };
            expect(receipt).toMatchObject({ didWrite: true, message: { seq: expect.any(Number) } });
            return receipt.message.seq;
        };
        await page.goto('about:blank');
        const marker = 'Transcript present before this browser opened';
        await postEncryptedUiTextMessage({ baseUrl: serverUrl, token: credentials.token, secret, sessionId, text: marker });
        await postReady();

        const sockets: WebSocket[] = [];
        page.on('websocket', (socket) => {
            if (new URL(socket.url()).pathname === '/v1/updates/') sockets.push(socket);
        });
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionId}?happier_hmr=0`);
        await expect(page.getByText(marker, { exact: true })).toBeVisible({ timeout: 60_000 });
        await expect.poll(() => sockets.some((socket) => !socket.isClosed())).toBe(true);
        expect(await page.evaluate(() => Notification.permission)).toBe('granted');

        // Confirm this loaded transcript receives live traffic before exercising Ready.
        const liveMarker = 'Transcript updated after this browser opened';
        await postEncryptedUiTextMessage({ baseUrl: serverUrl, token: credentials.token, secret, sessionId, text: liveMarker });
        await expect(page.getByText(liveMarker, { exact: true })).toBeVisible();

        const readReadyOccurrences = async () => {
            const tags = await page.evaluate(() => {
                return (window as Window & { notificationObservation?: { tags: Array<string | null> } }).notificationObservation?.tags;
            });
            return tags?.map((tag) => tag === null ? null : (JSON.parse(tag) as unknown[]).slice(-3));
        };
        expect(await readReadyOccurrences()).toEqual([]);
        const openSessionReadySeq = await postReady();
        await expect.poll(readReadyOccurrences).toEqual([[sessionId, 'ready', openSessionReadySeq]]);

        await page.evaluate(() => {
            const observation = (window as Window & { notificationObservation?: { hidden: boolean } }).notificationObservation;
            if (!observation) throw new Error('Missing visibility control');
            observation.hidden = true;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        const hiddenReadySeq = await postReady();
        await expect.poll(readReadyOccurrences).toEqual([
            [sessionId, 'ready', openSessionReadySeq],
            [sessionId, 'ready', hiddenReadySeq],
        ]);

        const peer = await context.newPage();
        try {
            await gotoDomContentLoadedWithRetries(peer, `${uiBaseUrl}/settings/notifications?happier_hmr=0`);
            const enabled = peer.getByTestId('settings-notifications-local-enabled').getByRole('switch');
            await expect(enabled).toHaveAttribute('aria-checked', 'true');
            const beforeOptOut = [...sockets].reverse().find((candidate) => !candidate.isClosed());
            if (!beforeOptOut) throw new Error('Missing live socket before the other tab opts out');

            await enabled.click();
            await expect(enabled).toHaveAttribute('aria-checked', 'false');
            await expect.poll(() => beforeOptOut.isClosed()).toBe(true);

            await enabled.click();
            await expect(enabled).toHaveAttribute('aria-checked', 'true');
            await expect.poll(() => sockets.some((candidate) => candidate !== beforeOptOut && !candidate.isClosed())).toBe(true);
        } finally {
            await peer.close();
        }

        const socket = [...sockets].reverse().find((candidate) => !candidate.isClosed());
        if (!socket) throw new Error('Missing live socket before document freeze');
        await page.evaluate(() => { document.dispatchEvent(new Event('freeze')); });
        await expect.poll(() => socket.isClosed()).toBe(true);
    });
});
