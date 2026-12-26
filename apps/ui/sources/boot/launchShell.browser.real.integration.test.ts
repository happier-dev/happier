import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The real HTML shell (`public/index.html`) in a real Chromium, with the app's code served late, at once or never.
const appRoot = fileURLToPath(new URL('../..', import.meta.url));
const origin = 'https://app.example.test';
type Owners = Readonly<{ graceMs: number; fadeMs: number; easing: string }>;
type Launch = 'fast' | 'slow' | 'missing';

let browser: Browser;
let appCode: string;
let owners: Owners;
const posters = new Map<string, Buffer>();

/**
 * The curtain's decision as it mounts (`CurtainLayer` in AppLaunchState.tsx, through boot/launchPoster.ts): carry a
 * poster already showing into the curtain, or withdraw one still in its grace. The same module, bundled as the app's code.
 */
const curtainMount = `
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0';
    document.getElementById('root').appendChild(host);
    const showing = launch.readShowingLaunchPoster();
    const before = showing?.getBoundingClientRect().toJSON() ?? null;
    if (showing) launch.carryLaunchPoster(host); else launch.withdrawLaunchPoster();
    const poster = document.getElementById('launch-planet');
    window.__mounted = { carried: showing !== null, before, after: poster?.getBoundingClientRect().toJSON() ?? null,
        opacityAfter: poster ? Number(getComputedStyle(poster).opacity) : null, inCurtain: poster?.parentElement === host,
        origin: launch.launchMarkOrigin(innerWidth, innerHeight) };`;

beforeAll(async () => {
    const bundle = async (contents: string, globalName: string) => (await build({
        absWorkingDir: appRoot,
        stdin: { contents, resolveDir: appRoot },
        alias: { 'react-native': 'react-native-web' },
        conditions: ['happier-source'],
        bundle: true,
        write: false,
        format: 'iife',
        globalName,
        // The motion tokens' module reaches native-only drawing code; the owner values read here never use it.
        plugins: [{ name: 'native-only', setup: build => {
            build.onResolve({ filter: /^react-native-svg$/ }, () => ({ path: 'react-native-svg', namespace: 'native-only' }));
            build.onLoad({ filter: /.*/, namespace: 'native-only' }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
        } }],
    })).outputFiles[0]!.text;
    appCode = `${await bundle(`export * from './sources/boot/launchPoster';`, 'launch')}\n${curtainMount}`;
    const ownersCode = await bundle(`
        export { PLANET_MOMENT_TIMINGS } from '@happier-dev/brand/planet';
        export { motionTokens } from './sources/components/ui/motion/motionTokens';`, 'owners');
    for (const theme of ['light', 'dark']) {
        posters.set(`/launch-planet-${theme}.png`, await readFile(`${appRoot}/public/launch-planet-${theme}.png`));
    }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.addScriptTag({ content: ownersCode });
    owners = await page.evaluate(() => {
        const { PLANET_MOMENT_TIMINGS, motionTokens } = (window as unknown as { owners: {
            PLANET_MOMENT_TIMINGS: { L4: { GRACE: number } };
            motionTokens: { atmosphere: { readyFadeMs: number }; easingCss: { standard: string } } } }).owners;
        return { graceMs: PLANET_MOMENT_TIMINGS.L4.GRACE * 1000, fadeMs: motionTokens.atmosphere.readyFadeMs,
            easing: motionTokens.easingCss.standard };
    });
    await page.close();
}, 120_000);

afterAll(async () => { await browser?.close(); });

/**
 * Opens the shell the way Expo's export ships it: the page, then the app's code from a script at the end of the body.
 * `release` lets that code arrive when the test says so, and `arrive` a picture held back by `latePicture`.
 */
async function openShell(page: Page, launch: Launch, { latePicture = false, pathname = '/' } = {}) {
    const html = (await readFile(`${appRoot}/public/index.html`, 'utf8'))
        .replace('</body>', '<script src="/app.js" defer></script></body>');
    let release!: () => void;
    const arrived = new Promise<void>(resolve => { release = resolve; });
    if (launch === 'fast') release();
    let arrive!: () => void;
    const pictureArrived = new Promise<void>(resolve => { arrive = resolve; });
    if (!latePicture) arrive();
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === pathname) return route.fulfill({ contentType: 'text/html', body: html });
        if (posters.has(path)) {
            await pictureArrived;
            return route.fulfill({ contentType: 'image/png', body: posters.get(path)! });
        }
        if (path === '/app.js') {
            if (launch === 'missing') return route.abort('failed');
            await arrived;
            return route.fulfill({ contentType: 'text/javascript', body: appCode });
        }
        return route.fulfill({ status: 404, body: '' });
    });
    // Sample the poster on every frame, from the first one, so a flash between samples cannot hide; and note that the
    // page put it in at all, since a fast launch's code can take it out before any wait here sees it.
    await page.addInitScript(() => {
        const seen = { maxOpacity: 0, attached: false };
        (window as unknown as { __seen: typeof seen }).__seen = seen;
        new MutationObserver(records => {
            if (records.some(record => [...record.addedNodes].some(node => (node as Element).id === 'launch-planet'))) seen.attached = true;
        }).observe(document, { childList: true, subtree: true });
        const sample = () => {
            const poster = document.getElementById('launch-planet');
            if (poster) seen.maxOpacity = Math.max(seen.maxOpacity, Number(getComputedStyle(poster).opacity));
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    await page.goto(`${origin}${pathname}`, { waitUntil: 'commit' });
    if (launch === 'slow' && !latePicture && pathname === '/') await posterStarted(page);
    return { release, arrive };
}

/** The poster's picture is here: it is on its way in, or shown at once under reduced motion. */
const posterStarted = (page: Page) => page.waitForFunction(() => {
    const element = document.getElementById('launch-planet')!;
    return element.getAnimations().length > 0 || getComputedStyle(element).opacity === '1';
});

const poster = (page: Page) => page.evaluate(() => {
    const element = document.getElementById('launch-planet')!;
    const animation = element.getAnimations()[0];
    const timing = animation?.effect?.getTiming();
    const style = getComputedStyle(element);
    // A CSS animation's timing function eases each keyframe, so its effect's own easing stays linear; the style holds it.
    return { opacity: Number(style.opacity), rect: element.getBoundingClientRect().toJSON(),
        image: style.backgroundImage, animations: element.getAnimations().length,
        delay: timing?.delay, duration: timing?.duration, easing: animation ? style.animationTimingFunction : undefined };
});

/** The poster's opacity at `ms` into its fade-in timeline, held there. */
const opacityAt = (page: Page, ms: number) => page.evaluate(at => {
    const animation = document.getElementById('launch-planet')!.getAnimations()[0]!;
    animation.pause();
    animation.currentTime = at;
    return Number(getComputedStyle(document.getElementById('launch-planet')!).opacity);
}, ms);

describe('launch shell poster', () => {
    it('fades in after the Loading mark\'s grace, over a picture\'s arrival, on the timing its owners set', async () => {
        const page = await browser.newPage();
        try {
            await openShell(page, 'slow');
            const shown = await poster(page);
            expect({ delay: shown.delay, duration: shown.duration, easing: shown.easing })
                .toEqual({ delay: owners.graceMs, duration: owners.fadeMs, easing: owners.easing });
            expect(await opacityAt(page, owners.graceMs - 1)).toBe(0);
            expect(await opacityAt(page, owners.graceMs + 50)).toBeGreaterThan(0);
        } finally { await page.close(); }
    });

    it('waits for its picture: one arriving after the grace and the fade would have passed still fades in whole', async () => {
        const page = await browser.newPage();
        try {
            const { arrive } = await openShell(page, 'slow', { latePicture: true });
            await page.waitForSelector('#launch-planet', { state: 'attached' });
            await page.waitForTimeout(owners.graceMs + owners.fadeMs + 300);
            expect((await poster(page)).opacity).toBe(0);
            arrive();
            await posterStarted(page);
            expect(await opacityAt(page, owners.graceMs)).toBe(0);
            expect(await opacityAt(page, owners.graceMs + owners.fadeMs)).toBe(1);
        } finally { await page.close(); }
    });

    it('never shows on a fast start: the curtain withdraws it inside its grace', async () => {
        const page = await browser.newPage();
        const cdp = await page.context().newCDPSession(page);
        // Slow the page's animations tenfold, so "inside the grace" does not depend on the worker's speed.
        await cdp.send('Animation.enable');
        await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
        try {
            await openShell(page, 'fast');
            await page.waitForFunction(() => (window as unknown as { __mounted?: unknown }).__mounted);
            const mounted = await page.evaluate(() => (window as unknown as { __mounted: { carried: boolean } }).__mounted);
            expect(await page.evaluate(() => (window as unknown as { __seen: { attached: boolean } }).__seen.attached)).toBe(true);
            expect(mounted.carried).toBe(false);
            await page.waitForTimeout(owners.graceMs * 10 + 200);
            expect(await page.locator('#launch-planet').count()).toBe(0);
            expect(await page.evaluate(() => (window as unknown as { __seen: { maxOpacity: number } }).__seen.maxOpacity)).toBe(0);
        } finally { await page.close(); }
    });

    it('shows the poster while a browser popup loads', async () => {
        const page = await browser.newPage();
        try {
            await openShell(page, 'slow', { pathname: '/desktop/window' });
            await page.waitForSelector('#launch-planet', { state: 'visible', timeout: 5000 });
            await expect.poll(async () => (await poster(page)).opacity).toBeGreaterThan(0);
        } finally { await page.close(); }
    });

    it('offers recovery when the App entry fails in a browser popup', async () => {
        const page = await browser.newPage();
        try {
            await openShell(page, 'missing', { pathname: '/desktop/window' });
            const retry = page.getByRole('alert').getByRole('button');
            await retry.waitFor({ state: 'visible', timeout: 5000 });
            expect(await retry.isEnabled()).toBe(true);
        } finally { await page.close(); }
    });

    it.each([
        { pathname: '/desktop/window', host: 'tauri' },
        { pathname: '/desktop/window', host: 'electron' },
        { pathname: '/embed/presenter', host: 'browser' },
    ])('leaves the canvas to $host on $pathname', async ({ pathname, host }) => {
        const page = await browser.newPage(host === 'electron' ? { userAgent: 'Mozilla/5.0 Electron/43.4.0' } : {});
        try {
            if (host === 'tauri') {
                await page.addInitScript(() => {
                    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => {} } });
                });
            }
            await openShell(page, 'missing', { pathname });
            await page.waitForLoadState('load');
            expect((await poster(page)).rect.width).toBe(0);
            expect(await page.getByRole('alert').count()).toBe(0);
        } finally { await page.close(); }
    });

    it('shows at once, with no fade, under reduced motion', async () => {
        const page = await browser.newPage();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        try {
            await openShell(page, 'slow');
            const shown = await poster(page);
            expect(shown.animations).toBe(0);
            expect(shown.opacity).toBe(1);
        } finally { await page.close(); }
    });

    describe.each([
        { width: 1440, height: 900, colorScheme: 'light' as const },
        { width: 390, height: 844, colorScheme: 'dark' as const },
        { width: 1280, height: 721, colorScheme: 'dark' as const },
    ])('slow code at $width × $height, $colorScheme', ({ width, height, colorScheme }) => {
        it('is taken on by the curtain where it stands, on the live mark\'s glyph grid, with no step in opacity', async () => {
            const context = await browser.newContext({ viewport: { width, height }, colorScheme });
            const page = await context.newPage();
            try {
                const { release } = await openShell(page, 'slow');
                await page.evaluate(() => document.getElementById('launch-planet')!.getAnimations()[0]!.finished);
                const shown = await poster(page);
                expect(shown.image).toContain(`launch-planet-${colorScheme}.png`);
                release();
                await page.waitForFunction(() => (window as unknown as { __mounted?: unknown }).__mounted);
                const mounted = await page.evaluate(() => (window as unknown as { __mounted: {
                    carried: boolean; inCurtain: boolean; opacityAfter: number;
                    before: DOMRect; after: DOMRect; origin: { cx: number; cy: number } } }).__mounted);
                expect(mounted.carried).toBe(true);
                expect(mounted.inCurtain).toBe(true);
                expect(mounted.opacityAfter).toBe(1);
                expect(mounted.after).toEqual(mounted.before);
                // The poster's box is centred on the live mark's origin: the same cells, from the same frame.
                expect({ cx: mounted.after.x + 160, cy: mounted.after.y + 160 })
                    .toEqual({ cx: mounted.origin.cx, cy: mounted.origin.cy });
                expect((await poster(page)).image).toContain(`launch-planet-${colorScheme}.png`);
            } finally { await context.close(); }
        });
    });
});
