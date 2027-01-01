import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { buildXtermWebViewHtml } from './xtermWebViewHtml';

const XTERM_WEBVIEW_BUNDLE_JS = readFileSync(
    fileURLToPath(new URL('./xtermWebViewAssets.generated.bundle', import.meta.url)),
    'utf8',
);

type GuestMessage = { type: string; payload: { data?: string; text?: string; url?: string } };
type HostWindow = Window & { ReactNativeWebView: { postMessage: (value: string) => void }; guestMessages: GuestMessage[] };

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ executablePath: resolveChromiumExecutable() }); });
afterAll(async () => { await browser?.close(); });

async function withGuest(output: string, run: (page: Page) => Promise<void>) {
    const page = await browser.newPage({ viewport: { width: 390, height: 600 }, hasTouch: true, isMobile: true });
    try {
        await page.route('http://terminal.test/', route => route.fulfill({
            contentType: 'text/html',
            body: buildXtermWebViewHtml({
                theme: { backgroundColor: '#000', textColor: '#fff', cursorColor: '#fff', selectionBackgroundColor: '#222', isDark: true },
                fontSizePx: 14, lineHeightPx: 18, maxChunkBytes: 64_000, allowCdnFallback: false,
                embeddedBundle: XTERM_WEBVIEW_BUNDLE_JS,
            }),
        }));
        await page.addInitScript(() => {
            const host = window as unknown as HostWindow;
            host.guestMessages = [];
            host.ReactNativeWebView = { postMessage: raw => host.guestMessages.push(JSON.parse(raw)) };
        });
        await page.goto('http://terminal.test/');
        await expect.poll(() => messages(page, 'ready')).toHaveLength(1);
        await page.evaluate(data => window.postMessage(JSON.stringify({
            v: 1, type: 'writeBytes', payload: {
                dataBase64: btoa(data), terminalId: 'fixture', seq: 1, byteOffset: 0, byteLength: data.length, writeGeneration: 1,
            },
        }), '*'), output);
        await expect.poll(() => messages(page, 'writeComplete')).toHaveLength(1);
        await run(page);
    } finally { await page.close(); }
}

function messages(page: Page, type: string) {
    return page.evaluate(kind => (window as unknown as HostWindow).guestMessages.filter(message => message.type === kind).map(message => message.payload), type);
}

async function screenPoint(page: Page) {
    const box = await page.locator('.xterm-screen').boundingBox();
    if (!box) throw new Error('xterm screen did not render');
    return { x: box.x + 30, y: box.y + 8 };
}

it('opens a printed URL from a touch tap', async () => {
    await withGuest('https://example.com', async page => {
        const { x, y } = await screenPoint(page);
        await page.touchscreen.tap(x, y);
        await expect.poll(() => messages(page, 'link')).toContainEqual({ url: 'https://example.com' });
    });
});

it('scrolls back through output on a vertical touch drag', async () => {
    await withGuest(Array.from({ length: 150 }, (_, line) => `line ${line}`).join('\r\n'), async page => {
        const row = page.getByRole('listitem').first();
        await expect.poll(() => row.textContent()).toMatch(/line 1\d\d/);
        const before = Number((await row.textContent())?.match(/\d+/)?.[0]);
        const devtools = await page.context().newCDPSession(page);
        await devtools.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 180 }] });
        for (const y of [210, 250, 290, 330, 350]) {
            await devtools.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 100, y }] });
        }
        await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(async () => Number((await row.textContent())?.match(/\d+/)?.[0])).toBeLessThan(before);
    });
});

it('focuses terminal input on touch', async () => {
    await withGuest('terminal', async page => {
        const { x, y } = await screenPoint(page);
        await page.touchscreen.tap(x, y);
        await expect.poll(() => page.locator('.xterm-helper-textarea').evaluate(element => element === document.activeElement)).toBe(true);
    });
});

it('reports a touch tap to a program using SGR mouse mode', async () => {
    await withGuest('\x1b[?1000h\x1b[?1006hterminal', async page => {
        const { x, y } = await screenPoint(page);
        await page.touchscreen.tap(x, y);
        await expect.poll(async () => (await messages(page, 'input')).map(payload => payload.data).join('')).toMatch(/\x1b\[<0;\d+;1M\x1b\[<0;\d+;1m/);
    });
});

it('sends selected text on a touch long press', async () => {
    await withGuest('terminal selection', async page => {
        await expect.poll(() => page.getByRole('listitem').first().textContent()).toContain('terminal selection');
        const { x, y } = await screenPoint(page);
        const devtools = await page.context().newCDPSession(page);
        await devtools.send('Input.synthesizeTapGesture', { x, y, duration: 800, gestureSourceType: 'touch' });
        await expect.poll(() => messages(page, 'selection')).toContainEqual({ text: 'terminal' });
    });
});

it('still selects when the resting finger trembles', async () => {
    await withGuest('terminal selection', async page => {
        await expect.poll(() => page.getByRole('listitem').first().textContent()).toContain('terminal selection');
        const { x, y } = await screenPoint(page);
        const devtools = await page.context().newCDPSession(page);
        // Coarse input reports every small movement; Chromium's own slop does not hide it here.
        await page.evaluate(({ x, y }) => {
            const target = document.elementFromPoint(x, y)!;
            const touch = new Touch({ identifier: 9, target, clientX: x + 2, clientY: y + 1 });
            document.addEventListener('touchstart', () => setTimeout(() => target.dispatchEvent(new TouchEvent('touchmove', { touches: [touch], changedTouches: [touch], bubbles: true, cancelable: true })), 200), { once: true, capture: true });
        }, { x, y });
        await devtools.send('Input.synthesizeTapGesture', { x, y, duration: 800, gestureSourceType: 'touch' });
        await expect.poll(() => messages(page, 'selection')).toContainEqual({ text: 'terminal' });
    });
});

it('sends pad arrows like hardware arrows in normal and application cursor mode', async () => {
    await withGuest('terminal', async page => {
        await page.locator('.xterm-helper-textarea').focus();
        for (const [mode, arrow, seq] of [['h', '\x1bOA', 2], ['l', '\x1b[A', 3]] as const) {
            await page.evaluate(({ mode, seq }) => window.postMessage(JSON.stringify({
                v: 1, type: 'writeBytes', payload: {
                    dataBase64: btoa(`\x1b[?1${mode}`), terminalId: 'fixture', seq,
                    byteOffset: 8 + (seq - 2) * 5, byteLength: 5, writeGeneration: 1,
                },
            }), '*'), { mode, seq });
            await expect.poll(() => messages(page, 'writeComplete')).toHaveLength(seq);
            await page.keyboard.press('ArrowUp');
            await page.evaluate(() => window.postMessage(JSON.stringify({
                v: 1, type: 'arrow', payload: { normal: '\x1b[A', application: '\x1bOA' },
            }), '*'));
            await expect.poll(async () => (await messages(page, 'input')).slice(-2).map(payload => payload.data))
                .toEqual([arrow, arrow]);
        }
    });
});
