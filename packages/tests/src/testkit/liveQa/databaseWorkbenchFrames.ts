import assert from 'node:assert/strict';
import { expect, type Locator, type Page } from '@playwright/test';

export const FRAME_SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;
export type FrameVariant = Readonly<{ size: keyof typeof FRAME_SIZES; theme: 'light' | 'dark' }>;
/** What a scene put on screen: the content the frame is about, and the facts it proved. */
export type FrameScene = Readonly<{ anchor: Locator; observed?: object }>;

/** The revisions a frame was taken against, as the harness attested them before the run. */
export function databaseWorkbenchFrameBasis(
    config: { app: string; home: string; values: Record<string, unknown> },
    capture: { identity: string; sourceCapture: { revision: string } },
) {
    const { values } = config;
    return {
        app: config.app, appRevision: values['loaded-sha'], appAsset: values['app-asset'], appAssetSri: values['app-asset-sri'],
        home: config.home, homeRevision: values['home-loaded-sha'] ?? values['loaded-sha'],
        daemonRevision: capture.sourceCapture.revision, daemonRuntime: capture.identity,
    };
}

/**
 * Take the acceptance frames of the mounted Workbench. A frame is taken only when its content is on screen, still, and
 * nothing in the viewport is loading. The PNG goes to the run's own log, so a routed worker has no file to hand over:
 * one `dbw-frame` line, `DBW_FRAME_PNG` base64 lines, then `DBW_FRAME_PNG_END`.
 */
export function databaseWorkbenchFrames(basis: ReturnType<typeof databaseWorkbenchFrameBasis>) {
    const missed: string[] = [];
    let taken = 0;

    async function frame(page: Page, scene: string, { size, theme }: FrameVariant, { anchor, observed }: FrameScene) {
        const viewport = FRAME_SIZES[size];
        assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, matchMedia('(prefers-color-scheme: dark)').matches]),
            [viewport.width, viewport.height, theme === 'dark']);
        await expect(anchor).toBeVisible();
        await expect(anchor).toBeInViewport();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const loading = () => page.evaluate(() => [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow])')]
            .filter(element => {
                const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
                return element.checkVisibility() && width > 0 && height > 0 && bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
            })
            .map(element => element.getAttribute('aria-label') || element.getAttribute('data-testid') || element.tagName));
        await expect.poll(loading, { message: `${scene} is still loading`, timeout: 30_000 }).toEqual([]);
        await expect(page.getByText('Something went wrong', { exact: true }).filter({ visible: true })).toHaveCount(0);
        await anchor.evaluate(element => new Promise<void>((resolve, reject) => {
            const started = performance.now();
            let previous = '';
            let still = 0;
            const step = () => {
                const { x, y, width, height } = element.getBoundingClientRect();
                const box = [x, y, width, height].map(Math.round).join();
                still = box === previous ? still + 1 : 0;
                previous = box;
                if (still >= 6) return resolve();
                if (performance.now() - started > 10_000) return reject(new Error('The scene content is still moving'));
                requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        }));
        const image = await page.screenshot({ scale: 'css', animations: 'disabled' });
        assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [viewport.width, viewport.height]);
        const encoded = image.toString('base64');
        const ink = await page.evaluate(async base64 => {
            const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            const canvas = new OffscreenCanvas(16, 16).getContext('2d')!;
            canvas.drawImage(bitmap, 0, 0, 16, 16);
            const { data } = canvas.getImageData(0, 0, 16, 16);
            const levels = Array.from({ length: 256 }, (_, index) =>
                data[index * 4]! * 0.2126 + data[index * 4 + 1]! * 0.7152 + data[index * 4 + 2]! * 0.0722);
            return Math.round(levels.sort((a, b) => a - b)[128]!);
        }, encoded);
        assert.equal(ink < 128, theme === 'dark', `${scene} is painted in the other theme (median ${ink})`);
        const { pathname } = new URL(page.url());
        console.log(JSON.stringify({ step: 'dbw-frame', filename: `${scene}-${size}-${theme}.png`, scene, size, theme,
            shape: [viewport.width, viewport.height], path: pathname, ...basis, observed }));
        for (let offset = 0; offset < encoded.length; offset += 4096) {
            console.log('DBW_FRAME_PNG ' + encoded.slice(offset, offset + 4096));
        }
        console.log('DBW_FRAME_PNG_END');
        taken++;
    }

    /**
     * One scene at each size in both themes. A theme change keeps the page, so its menus and drafts stay; the scene is
     * prepared again only if they went. A miss names the scene, says what the page showed, and lets the others run.
     */
    async function scene(page: Page, name: string, prepare: (phone: boolean) => Promise<FrameScene>,
        { sizes = ['desktop', 'phone'], after }: { sizes?: readonly FrameVariant['size'][]; after?: () => Promise<unknown> } = {}) {
        for (const size of sizes) {
            let prepared: FrameScene | undefined;
            for (const theme of ['light', 'dark'] as const) {
                try {
                    if (theme === 'light') await page.setViewportSize(FRAME_SIZES[size]);
                    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
                    if (!prepared || !await prepared.anchor.isVisible()) prepared = await prepare(size === 'phone');
                    await frame(page, name, { size, theme }, prepared);
                } catch (error) {
                    missed.push(`${name}-${size}-${theme}`);
                    const shown = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => 'page unavailable');
                    console.log(JSON.stringify({ step: 'dbw-frame-missed', scene: name, size, theme, path: new URL(page.url()).pathname,
                        error: String(error instanceof Error ? error.message : error).slice(0, 700), shown: shown.slice(0, 1500) }));
                    // The same steps would fail the same way in the other theme.
                    if (!prepared) {
                        if (theme === 'light') missed.push(`${name}-${size}-dark`);
                        break;
                    }
                }
            }
            if (prepared) await after?.().catch(error =>
                console.log(JSON.stringify({ step: 'dbw-frame-cleanup-failed', scene: name, size, error: String(error).slice(0, 300) })));
        }
    }

    /** A journey that takes its own frames: a failure is a miss, and the journeys after it still run. */
    async function attempt(name: string, journey: () => Promise<unknown>) {
        try {
            await journey();
        } catch (error) {
            missed.push(name);
            console.log(JSON.stringify({ step: 'dbw-frame-missed', scene: name, error: String(error instanceof Error ? error.message : error).slice(0, 700) }));
        }
    }

    function finish() {
        console.log(JSON.stringify({ step: 'dbw-frames', taken, missed }));
        assert.deepEqual(missed, [], 'Some acceptance frames were not taken');
    }

    return { frame, scene, attempt, finish };
}

export type DatabaseWorkbenchFrames = ReturnType<typeof databaseWorkbenchFrames>;
