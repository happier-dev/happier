import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { collectBrowserDiagnostics, appendBrowserDiagnostics } from '../../../../../../../../../packages/tests/src/testkit/uiE2e/browserDiagnostics';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script = '';
let origin = '';
const server = createWorkspaceBrowserServer(() => script);
beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/transcript/runtimeContract/transcriptRetentionBrowserApp.tsx', lazy: false,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Transcript browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);
afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    script = '';
});

describe('installed web transcript retention', () => {
    it.each(['short thread', 'late reading note'] as const)('presents the Home return with a %s', async scenario => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage({ viewport: { width: 900, height: 844 } });
        const diagnostics = collectBrowserDiagnostics({ page });
        try {
            await page.goto(origin + '/?return-regression');
            await page.addScriptTag({ url: origin + '/bundle.js' });
            const thread = page.getByTestId('thread');
            await thread.getByTestId('message-note-23').waitFor();
            await page.waitForTimeout(1200);
            const viewport = await thread.boundingBox();
            if (!viewport) throw new Error('Thread viewport missing');
            await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
            await page.mouse.wheel(0, -500);
            await expect.poll(() => thread.evaluate(container => {
                const row = container.querySelector('[data-testid="message-note-16"]')?.getBoundingClientRect();
                const host = container.getBoundingClientRect();
                return row && row.top < host.top && row.bottom > host.top && row.bottom < host.bottom;
            })).toBe(true);
            await page.getByTestId('home').click();
            await thread.waitFor({ state: 'detached' });
            const shortThread = scenario === 'short thread';
            await page.getByTestId(shortThread ? 'shorten-thread' : 'delete-reading-note').click();

            const observation = await page.evaluateHandle(() => {
                const mountResult = new Promise<{
                    host: Element;
                    scroll: HTMLElement;
                    focusedOnMount: boolean;
                    initiallyVisible: boolean;
                    firstVisible: Promise<{ elapsed: number; frameGap: number }>;
                    blinked: () => boolean;
                }>(resolve => {
                    const root = document.getElementById('root')!;
                    const mount = new MutationObserver(() => {
                        const host = root.querySelector('[data-testid="thread"]')?.firstElementChild;
                        const scroll = host?.querySelector<HTMLElement>('[style*="overflow"]');
                        if (!host || !scroll) return;
                        mount.disconnect();
                        scroll.tabIndex = -1;
                        scroll.focus({ preventScroll: true });
                        const visible = () => getComputedStyle(host).opacity === '1';
                        const initiallyVisible = visible();
                        const focusedOnMount = document.activeElement === scroll;
                        const mountedAt = performance.now();
                        let shown = initiallyVisible;
                        let blinked = false;
                        const presentation = new MutationObserver(() => {
                            if (visible()) shown = true;
                            else if (shown) blinked = true;
                        });
                        presentation.observe(host, { attributes: true, attributeFilter: ['style'] });
                        const firstVisible = new Promise<{ elapsed: number; frameGap: number }>(done => {
                            let previousFrame = mountedAt;
                            const sample = () => {
                                const now = performance.now();
                                if (visible()) done({ elapsed: now - mountedAt, frameGap: now - previousFrame });
                                else {
                                    previousFrame = now;
                                    requestAnimationFrame(sample);
                                }
                            };
                            requestAnimationFrame(sample);
                        });
                        resolve({ host, scroll, focusedOnMount, initiallyVisible, firstVisible, blinked: () => blinked });
                    });
                    mount.observe(root, { childList: true, subtree: true });
                });
                return { mountResult };
            });
            await page.getByTestId('back').click();
            const placed = await observation.evaluate(async ({ mountResult }) => {
                const result = await mountResult;
                const { elapsed, frameGap } = await result.firstVisible;
                return { elapsed, frameGap, initiallyVisible: result.initiallyVisible, focusedOnMount: result.focusedOnMount };
            });
            expect(placed.elapsed).toBeLessThanOrEqual(1500 + placed.frameGap);
            expect(placed.focusedOnMount).toBe(true);
            if (shortThread) {
                expect(await observation.evaluate(async ({ mountResult }) => {
                    const { scroll } = await mountResult;
                    return scroll.scrollHeight - scroll.clientHeight;
                })).toBe(0);
                await thread.getByTestId('message-note-16').waitFor({ state: 'visible' });
            } else {
                expect(placed.initiallyVisible).toBe(true);
                // The data, not a navigation gesture, brings back the reading note after placement expires.
                await page.waitForTimeout(1500);
                const restore = page.getByTestId('restore-reading-note');
                await restore.evaluate((button: HTMLButtonElement) => button.click());
                await restore.waitFor({ state: 'detached' });
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
            expect(await observation.evaluate(async ({ mountResult }) => {
                const { host, scroll, blinked } = await mountResult;
                return { visible: getComputedStyle(host).opacity === '1', blinked: blinked(), focused: document.activeElement === scroll };
            })).toEqual({ visible: true, blinked: false, focused: true });
            await observation.dispose();
        } catch (error) {
            throw appendBrowserDiagnostics(error, diagnostics());
        } finally {
            await browser.close();
        }
    });

    it('keeps a reader parked 96px from the tail through notice-driven viewport expansion', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const diagnostics = collectBrowserDiagnostics({ page });
        try {
            await page.goto(origin + '/?viewport');
            await page.addScriptTag({ url: origin + '/bundle.js' });
            const thread = page.getByTestId('thread');
            await page.getByTestId('viewport-ready').waitFor({ state: 'attached' });
            await thread.getByTestId('message-row-79').waitFor();
            const scrollTop = () => thread.evaluate(el => (el.firstElementChild!.firstElementChild as HTMLElement).scrollTop);
            await expect.poll(scrollTop).toBeGreaterThan(0);
            const beforeWheel = await scrollTop();
            const box = await thread.boundingBox();
            if (!box) throw new Error('Thread viewport missing');
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, -96);
            await expect.poll(scrollTop).toBe(beforeWheel - 96);
            const reading = await thread.evaluateHandle(el => {
                const viewport = el.getBoundingClientRect();
                const row = [...el.querySelectorAll<HTMLElement>('[data-testid^="message-"]')]
                    .find(row => row.getBoundingClientRect().top >= viewport.top && row.getBoundingClientRect().bottom <= viewport.bottom);
                if (!row) throw new Error('No reading row');
                const counts = (globalThis as typeof globalThis & { transcriptRowRenderCounts: Record<string, number> }).transcriptRowRenderCounts;
                // Observe installed Legend's measured-size publication; leave its real setter intact.
                type Fiber = { return?: Fiber; ref?: { current?: { getState?: () => { sizes?: Map<string, number> } } } };
                let fiber = Reflect.get(row, Object.keys(row).find(key => key.startsWith('__reactFiber$'))!) as Fiber | undefined;
                let sizes: Map<string, number> | undefined;
                for (; fiber; fiber = fiber.return) {
                    sizes ??= fiber.ref?.current?.getState?.().sizes;
                }
                if (!sizes?.size) throw new Error('Installed Legend has no measured rows');
                const measurements = { writes: 0 };
                const setSize = sizes.set;
                sizes.set = function(key, value) { measurements.writes++; return setSize.call(this, key, value); };
                const offset = row.getBoundingClientRect().top - viewport.top;
                const frames: number[] = [];
                const reading = { row, offset, renders: counts[row.dataset.testid!.replace('message-', '')], frames, measurements, stopped: false };
                function sample() {
                    if (reading.stopped) return;
                    frames.push(reading.row.getBoundingClientRect().top - el.getBoundingClientRect().top - offset);
                    requestAnimationFrame(sample);
                }
                requestAnimationFrame(sample);
                return reading;
            });
            await page.getByTestId('expand-viewport').click();
            await expect.poll(() => thread.evaluate(el => el.getBoundingClientRect().height)).toBe(452);
            await page.getByTestId('shrink-viewport').click();
            await expect.poll(() => thread.evaluate(el => el.getBoundingClientRect().height)).toBe(406);
            await page.getByTestId('expand-viewport').click();
            await expect.poll(() => thread.evaluate(el => el.getBoundingClientRect().height)).toBe(452);
            await page.evaluate(() => new Promise(requestAnimationFrame));
            const result = await reading.evaluate(reading => {
                reading.stopped = true;
                const { row, offset, renders, frames } = reading;
                return {
                    connected: row.isConnected,
                    delta: row.getBoundingClientRect().top - document.querySelector('[data-testid="thread"]')!.getBoundingClientRect().top - offset,
                    extraRenders: (globalThis as typeof globalThis & { transcriptRowRenderCounts: Record<string, number> }).transcriptRowRenderCounts[row.dataset.testid!.replace('message-', '')] - renders,
                    frameDeltas: [...new Set(frames)],
                    sizeWrites: reading.measurements.writes,
                };
            });
            expect(result).toEqual({ connected: true, delta: 0, extraRenders: 0, frameDeltas: [0], sizeWrites: 0 });
            // Toward-end input at the preserved clamp must reacquire the existing tail owner.
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, 6000);
            await expect.poll(() => thread.evaluate(el => {
                const scroll = el.firstElementChild!.firstElementChild as HTMLElement;
                return scroll.firstElementChild?.getAttribute('style')?.includes('min-height: 100%');
            })).toBe(true);
            await expect.poll(() => thread.getByTestId('message-row-79').evaluate(row =>
                row.getBoundingClientRect().bottom - document.querySelector('[data-testid="thread"]')!.getBoundingClientRect().bottom,
            )).toBe(0);
        } catch (error) {
            throw appendBrowserDiagnostics(error, diagnostics());
        } finally {
            await browser.close();
        }
    });

    it('fits the Thinking and tool rows by the first frame after a wide-to-phone resize', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const diagnostics = collectBrowserDiagnostics({ page });
        try {
            await page.goto(origin + '/?resize');
            await page.addScriptTag({ url: origin + '/bundle.js' });
            const list = page.getByTestId('transcript-chat-list');
            await list.getByTestId('resize-thinking').waitFor();
            await list.getByTestId('resize-tool').waitFor();
            const observation = await list.evaluateHandle(el => {
                const currentRows = () => [...el.querySelectorAll('[data-testid^="resize-"]')];
                const originalRows = currentRows();
                function measure() {
                    const viewport = el.getBoundingClientRect();
                    const rows = currentRows();
                    return {
                        width: viewport.width,
                        edges: rows.map(row => {
                            const box = row.getBoundingClientRect();
                            return { left: box.left - viewport.left, right: viewport.right - box.right };
                        }),
                        sameRows: rows.every((row, index) => row === originalRows[index]),
                    };
                }
                return {
                    before: measure(),
                    after: new Promise<ReturnType<typeof measure>>(resolve => {
                        window.addEventListener('resize', () => {
                            requestAnimationFrame(() => resolve(measure()));
                        }, { once: true });
                    }),
                };
            });
            expect(await observation.evaluate(value => value.before.width)).toBe(1440);

            await page.setViewportSize({ width: 390, height: 844 });

            const after = await observation.evaluate(value => value.after);
            expect(after.width).toBe(390);
            expect(after.edges).toHaveLength(2);
            for (const { left, right } of after.edges) {
                expect(left).toBeGreaterThanOrEqual(0);
                expect(right).toBeGreaterThanOrEqual(0);
            }
            expect(after.sameRows).toBe(true);
        } catch (error) {
            throw appendBrowserDiagnostics(error, diagnostics());
        } finally {
            await browser.close();
        }
    });

    it('fits a retained transcript after moving to a split pane and resizing its dock while hidden', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const diagnostics = collectBrowserDiagnostics({ page });
        try {
            await page.goto(origin + '/?cross-axis');
            await page.addScriptTag({ url: origin + '/bundle.js' });
            const pane = page.getByTestId('cross-axis-pane');
            const row = pane.getByTestId('cross-axis-row').first();
            await row.waitFor();
            const scroller = await pane.evaluateHandle(el => {
                const scroller = [...el.querySelectorAll<HTMLElement>('div')].find(node => getComputedStyle(node).overflowY === 'auto');
                if (!scroller) throw new Error('Missing transcript scroll container');
                return scroller;
            });
            const settleLayout = () => page.evaluate(() => new Promise(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
            }));
            const assertFits = async (width: number) => {
                const bounds = await scroller.evaluate(el => {
                    const row = el.querySelector('[data-testid="cross-axis-row"]')!.getBoundingClientRect();
                    const bubble = el.querySelector('[data-testid="cross-axis-bubble"]')!.getBoundingClientRect();
                    const bounds = el.getBoundingClientRect();
                    return { viewport: bounds.width, row: row.width, overflow: bubble.right - bounds.right };
                });
                expect(bounds).toEqual({ viewport: width, row: width, overflow: 0 });
            };
            await assertFits(420);
            await page.getByTestId('hide-transcript').click();
            await pane.waitFor({ state: 'hidden' });
            await page.getByTestId('move-transcript').click();
            await settleLayout();
            expect(await scroller.evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([0, 360]);

            // Recreate the observed order: the row gets the destination width before the
            // scroll host's next layout. Keep the real browser observer and row measurement.
            const setContentWidth = (width: string) => scroller.evaluate((el, width) => {
                const content = el.firstElementChild as HTMLElement;
                content.style.width = width;
            }, width);
            await setContentWidth('512px');
            await settleLayout();
            await page.getByTestId('open-split').click();
            await settleLayout();
            await setContentWidth('');
            await settleLayout();
            await assertFits(512);
            await page.getByTestId('hide-transcript').click();
            await pane.waitFor({ state: 'hidden' });
            await page.getByTestId('resize-dock').click();
            await page.getByTestId('return-transcript').click();
            await settleLayout();

            await assertFits(390);
            expect(await scroller.evaluate(el => el.isConnected)).toBe(true);
        } catch (error) {
            throw appendBrowserDiagnostics(error, diagnostics());
        } finally {
            await browser.close();
        }
    });

    it.each(['home', 'participants'] as const)('keeps the reading row through %s, notes and delayed image growth', async exit => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        const page = await browser.newPage({ viewport: { width: exit === 'home' ? 900 : 390, height: 844 } });
        const diagnostics = collectBrowserDiagnostics({ page });
        let releaseImage = () => {};
        const imageGate = new Promise<void>(resolve => { releaseImage = resolve; });
        await page.route('**/delayed-image.svg', async route => {
            await imageGate;
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="green"/></svg>' });
        });
        try {
            await page.goto(origin);
            await page.evaluate(() => localStorage.setItem('happier.debug.viewportWrites', '1'));
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            const thread = page.getByTestId('thread');
            await page.getByTestId('message-note-23').waitFor();
            if (exit === 'home') await page.waitForTimeout(1200);
            const box = await thread.boundingBox();
            if (!box) throw new Error('Thread viewport missing');
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            if (exit === 'home') await page.mouse.wheel(0, -500);
            else {
                // Read just below the tall note-16: with any font that is far from the first rows, which a list
                // that lost its place draws instead, and the row above is near enough to load its picture.
                const nextRowTop = () => thread.evaluate(el => el.querySelector('[data-testid="message-note-17"]')!.getBoundingClientRect().top - el.getBoundingClientRect().top);
                for (let step = 0; step < 40 && await nextRowTop() < 40; step += 1) {
                    await page.mouse.wheel(0, -40);
                    await page.waitForTimeout(100);
                }
            }
            await expect.poll(() => thread.evaluate(el => {
                const scroll = el.querySelector<HTMLElement>('[style*="overflow"]');
                return scroll ? scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop : 0;
            })).toBeGreaterThan(200);
            await page.waitForTimeout(1200);
            const anchor = await thread.evaluate(el => {
                const v = el.getBoundingClientRect();
                const rows = [...el.querySelectorAll<HTMLElement>('[data-testid^="message-"]')];
                return (rows.find(row => { const r = row.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; })
                    ?? rows.find(row => { const r = row.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom; }))?.dataset.testid;
            });
            if (!anchor) throw new Error('No visible reading message');
            await page.getByTestId('image-row').fill(`note-${Math.max(0, Number(anchor.replace('message-note-', '')) - 1)}`);
            const offset = () => page.getByTestId(anchor).evaluate(row => row.getBoundingClientRect().top - document.querySelector('[data-testid="thread"]')!.getBoundingClientRect().top);
            const before = await offset();
            const rowsInView = () => thread.evaluate(el => {
                const v = el.getBoundingClientRect();
                return [...el.querySelectorAll<HTMLElement>('[data-testid^="message-"]')].filter(row => {
                    const r = row.getBoundingClientRect(); return r.bottom > v.top + 1 && r.top < v.bottom - 1;
                }).map(row => row.dataset.testid).sort();
            });
            const rowsBefore = await rowsInView();
            await page.getByTestId(exit).click();
            await page.getByTestId('notes').click();
            // Participants is display:none in the live shell, not a route remount.
            // Let the real zero-size observation arrive before revealing it again.
            if (exit === 'participants') {
                await expect.poll(() => thread.evaluate(el => el.getBoundingClientRect().height)).toBe(0);
                await page.waitForTimeout(500);
            }
            const reveal = await page.evaluateHandle(({ anchor, before }) => {
                const state = { running: true, frames: [] as Array<{ at: number; top: number | null; rows: string[] }> };
                let previous = '';
                const sample = () => {
                    if (!state.running) return;
                    const thread = document.querySelector<HTMLElement>('[data-testid="thread"]');
                    const viewport = thread?.getBoundingClientRect();
                    if (thread && viewport?.height) {
                        const visible = [...thread.querySelectorAll<HTMLElement>('[data-testid^="message-"]')]
                            .filter(row => {
                                const rect = row.getBoundingClientRect();
                                if (rect.bottom <= viewport.top + 1 || rect.top >= viewport.bottom - 1) return false;
                                for (let parent: HTMLElement | null = row; parent && parent !== thread; parent = parent.parentElement) {
                                    const style = getComputedStyle(parent);
                                    if (style.opacity === '0' || style.visibility === 'hidden') return false;
                                }
                                return true;
                            });
                        const position = visible.find(row => row.dataset.testid === anchor);
                        const top = position ? position.getBoundingClientRect().top - viewport.top - before : null;
                        const rows = visible.map(row => row.dataset.testid!).sort();
                        const key = JSON.stringify([top, rows]);
                        if (rows.length && key !== previous) {
                            state.frames.push({ at: Math.round(performance.now()), top, rows });
                            previous = key;
                        }
                    }
                    requestAnimationFrame(sample);
                };
                requestAnimationFrame(sample);
                return state;
            }, { anchor, before });
            await page.getByTestId(exit === 'home' ? 'back' : 'chat').click();
            await thread.waitFor({ state: 'visible' });
            // The same rows are back at once, not only when the next message arrives. The reading row alone proves
            // little: it can be left over from before while the rows below it are missing.
            await expect.poll(() => reveal.evaluate(sample => sample.frames.at(-1)?.rows ?? []), { timeout: 5000 }).toEqual(rowsBefore);
            expect(await offset()).toBeCloseTo(before, 0);
            const frames = await reveal.evaluate(sample => {
                sample.running = false;
                return sample.frames;
            });
            expect(frames.length).toBeGreaterThan(0);
            for (const frame of frames) {
                expect(frame.rows).toEqual(rowsBefore);
                expect(frame.top).not.toBeNull();
                expect(frame.top).toBeCloseTo(0, 0);
            }
            const imageRequested = page.waitForRequest('**/delayed-image.svg');
            await page.getByTestId('grow').click();
            await imageRequested;
            await page.waitForTimeout(2000);
            releaseImage();
            // The real image load/ResizeObserver and note append must settle before assertion.
            await page.waitForFunction(() => [...document.images].every(image => image.complete));
            // R42 remained wrong after ten seconds. An eventual assertion alone can
            // pass on the correct first frame before a later bootstrap/MVCP rollback.
            await page.waitForTimeout(10000);
            await expect.poll(offset, { timeout: 15000 }).toBeCloseTo(before, 0);
            expect(await page.getByTestId('draft').inputValue()).toBe('Keep this unsent draft');
        } catch (error) {
            const ring = await page.evaluate(() => {
                const ring = (globalThis as typeof globalThis & { __happierViewportDiagnostics?: Record<string, unknown> }).__happierViewportDiagnostics;
                return Object.fromEntries(Object.entries(ring ?? {}).map(([key, value]) => [key, Array.isArray(value) ? value.slice(-12) : value]));
            });
            console.log('Transcript retention write trace', JSON.stringify(ring));
            throw appendBrowserDiagnostics(error, diagnostics());
        } finally {
            releaseImage();
            await browser.close();
        }
    });
});
