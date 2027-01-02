/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import type { MetricCheckReading, MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());

const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ViewCheckSpecimen } = await import('@/components/dev/viewCheck/ViewCheckSpecimen');

// The App keeps its formatters in the zone it started in: this reader is not in UTC.
vi.stubEnv('TZ', 'America/New_York');
afterAll(() => { vi.unstubAllEnvs(); });

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The button stands in the header beside the menu; a phone has it in the menu only. */
function onAComputer() {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
}

function measureCharts() {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(480);
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly notify: ResizeObserverCallback) {}
        observe(target: Element) { queueMicrotask(() => this.notify([{ target, contentRect: { width: 480, height: 200 } } as ResizeObserverEntry], this)); }
        unobserve() {}
        disconnect() {}
    });
}

function openPage(scene: string) {
    return renderPage(<ViewCheckSpecimen scene={scene} name="Orders" />);
}

async function renderPage(content: React.ReactElement) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    // The phone's header loads its Account button on demand, and that one reads who is signed in.
    await act(async () => root.render(<InjectedAuthProvider credentials={null}>{content}</InjectedAuthProvider>));
    close = async () => { await act(async () => root.unmount()); container.remove(); };
    const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const shown = (id: string) => vi.waitFor(async () => { await act(async () => {}); expect(find(id), id).not.toBeNull(); }, { timeout: 15_000 });
    await shown('number-check.page');
    return { find, shown, text: (id: string) => find(id)?.textContent ?? null,
        press: async (id: string) => { await act(async () => find(id)!.click()); },
        type: async (id: string, value: string) => { await act(async () => {
            const field = find(id) as HTMLInputElement;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }); } };
}

it('says that a quiet check has nothing to tell, and when it looks again', async () => {
    const page = await openPage('page-quiet');
    expect(page.text('number-check.happened')).toMatch(/^21 days since .+, and nothing to tell you\. It looks again tomorrow at /u);
    expect(page.find('number-check.past')).toBeNull();
    expect(page.text('number-check.facts')).toContain('Not yet');
    expect(page.text('number-check.limit')).toContain('Falls below');
    expect(page.text('number-check.results')).toMatch(/Passing.*Today, /u);
});

it('keeps a corrected crossing visible when the two looks did not write an Inbox notice', async () => {
    measureCharts();
    const page = await openPage('page-skipped');
    expect(page.text('number-check.past')).toContain('38 on ');
    expect(page.text('number-check.facts')).toContain('38');
    expect(page.text('number-check.facts')).toContain('Not yet');
    await page.shown('number-check.chart.latest');
    expect(page.find('number-check.chart.told')).toBeNull();
    expect(page.text('view-check.message')).toContain('For example');
    expect(page.find('number-check.message.curve')).toBeNull();
});

it('counts and shows the notice actually written, even when the current limit differs', async () => {
    measureCharts();
    const page = await openPage('page-told');
    expect(page.text('number-check.past')).toContain('41 on ');
    expect(page.text('number-check.facts')).toContain('41');
    expect(page.text('number-check.facts')).toContain('Once');
    expect(page.text('view-check.message')).toContain('The daily order check');
    expect(page.text('view-check.message')).toContain('There were 41 orders when the limit was 55.');
    await page.shown('number-check.chart.told');
    await page.shown('number-check.message.curve.point');
    expect(page.find('number-check.happened')).toBeNull();
});

it('opens at an older crossing with what was read and sent that day, while the rest stays as it is now', async () => {
    measureCharts();
    const page = await openPage('page-crossing');
    expect(page.text('number-check.crossing')).toContain('There were 41 orders when the limit was 55.');
    expect(page.text('number-check.crossing')).toContain('Below 55');
    expect(page.text('number-check.crossing')).not.toContain('38');
    await page.shown('number-check.crossing.chart.told');
    expect(page.text('number-check.past')).toContain('38 on ');
    expect(page.text('number-check.then')).toContain('There were 38 orders when the limit was 50.');
});

it('opens the same from a result that told, and only from one of those', async () => {
    const page = await openPage('page-crossing-newest');
    expect(page.text('number-check.crossing')).toContain('There were 38 orders when the limit was 50.');
    // Said once: its message isn't repeated further down.
    expect(page.text('number-check.then')).not.toContain('There were 38 orders');
    expect(page.find('number-check.past')).toBeNull();
    const rows = [...page.find('number-check.results')!.querySelectorAll<HTMLElement>('[data-testid^="number-check.result."]')];
    const older = rows.find(row => row.textContent?.endsWith('41'))!;
    const quiet = rows.find(row => row.textContent?.endsWith('62'))!;
    await page.press(quiet.dataset.testid!);
    expect(page.text('number-check.crossing')).toContain('There were 38 orders');
    // Its row names the limit of that day, not today's.
    expect(older.textContent).toMatch(/Below\s55/u);
    await page.press(older.dataset.testid!);
    expect(page.text('number-check.past')).toContain('38 on ');
    expect(page.text('number-check.crossing')).toContain('There were 41 orders when the limit was 55.');
});

it('marks when an encrypted Account’s check told, without a number', async () => {
    const page = await openPage('page-crossing-sealed');
    expect(page.text('number-check.crossing')).toMatch(/^As on .+Your alert was reached$/u);
    expect(page.find('number-check.crossing.chart')).toBeNull();
});

it('says that it looks for an older crossing, and when that failed', async () => {
    const page = await openPage('page-crossing-loading');
    expect(page.find('number-check.crossing-loading')).not.toBeNull();
    expect(page.find('number-check.crossing')).toBeNull();
    await close?.();
    const failed = await openPage('page-crossing-failed');
    expect(failed.find('number-check.crossing-failed')).not.toBeNull();
    expect(failed.find('number-check.older-failed')).toBeNull();
});

it('says what the Agent makes of a crossing, and leads to its work', async () => {
    const page = await openPage('page-told-looking');
    expect(page.text('number-check.past')).toContain('Claude is looking into it');
    await close?.();
    const looked = await openPage('page-told-looked');
    expect(looked.text('number-check.past')).toContain('Claude looked into it');
    expect(looked.text('number-check.look')).toBe('See what it found');
    expect(looked.text('number-check.improve')).toBe('Try to improve it');
    expect(looked.find('number-check.ask')).toBeNull();
    expect(looked.text('number-check.follows')).toContain('what it found');
});

it('offers to send, not to start, where only the message to a further place waits for its computer', async () => {
    const page = await openPage('page-crossing-not-started-message');
    expect(page.text('number-check.crossing-refusal')).toContain('The message to your other places wasn\u2019t sent');
    expect(page.text('number-check.start-response')).toBe('Send');
    // Beside a button that sends now, the line can't say there is no computer.
    expect(page.text('number-check.crossing-refusal')).toContain('Studio Mac is back online.');
    expect(page.text('number-check.crossing-refusal')).not.toContain('No computer to run on');
    await close?.();
    const off = await openPage('page-crossing-not-started-message-off');
    expect(off.text('number-check.crossing-refusal')).toContain('You can send it when Studio Mac is on.');
    expect(off.find('number-check.start-response')).toBeNull();
});

it.each([
    ['page-told-improving', 'An Agent is trying to improve it'], ['page-told-improve-asks', 'needs your answer'],
    ['page-told-improved', 'An Agent tried to improve it'], ['page-told-improve-stopped', 'An Agent stopped before'],
])('follows the experiment a crossing started, and leads to it without offering another (%s)', async (scene, words) => {
    const page = await openPage(scene);
    expect(page.text('number-check.past')).toContain(words);
    expect(page.find('number-check.look')).not.toBeNull();
    expect(page.find('number-check.improve')).toBeNull();
    expect(page.text('number-check.follows')).toContain('what it made');
});

it('lets the person ask why where no Agent looks into it by itself', async () => {
    const page = await openPage('page-told');
    expect(page.text('number-check.ask')).toBe('Ask why');
    expect(page.find('number-check.look')).toBeNull();
    await close?.();
    const quiet = await openPage('page-quiet');
    expect(quiet.find('number-check.ask')).toBeNull();
});

it('joins the numbers it told about with straight lines', async () => {
    measureCharts();
    const page = await openPage('page-told');
    await page.shown('number-check.message.curve.point');
    const paths = [...page.find('number-check.message.curve')!.querySelectorAll('path')].map(path => path.getAttribute('d') ?? '');
    expect(paths.some(path => path.includes('L'))).toBe(true);
    expect(paths.filter(path => path.includes('C'))).toEqual([]);
});

it.each([false, true])('names the hours under the numbers of one day (phone: %s)', async (phone) => {
    measureCharts();
    const { CheckLooksChart, CheckToldChart, sayToldReading } = await import('@/components/workflows/checks/CheckToldChart');
    const { formatCheckPeriod } = await import('@/components/workflows/checks/checkFormat');
    const hour = 3_600_000;
    const start = Date.UTC(2027, 0, 1, 9);
    const points = [15, 20, 25, 77, 30, 10].map((value, index) => ({
        value, periodStart: start + index * hour, periodEnd: start + (index + 1) * hour,
    }));
    const curve = { points, pointIndex: 3, limit: { side: 'above' as const, value: 50 } };
    const page = await renderPage(<div data-testid="number-check.page"><CheckToldChart testID="hourly" name="Orders" curve={curve} phone={phone} onPress={() => {}} /></div>);
    await page.shown('hourly.told');
    for (const index of phone ? [0, 3, 5] : [0, 2, 3, 5]) {
        expect(page.text('hourly')).toContain(formatCheckPeriod(points[index]!.periodEnd, false, 'hourTick'));
    }
    // The point it told about has the same hour under it as in the card's sentence.
    expect(page.text('hourly')).not.toContain(formatCheckPeriod(start, false, 'hourTick'));
    expect(sayToldReading(curve)[0]).toContain(formatCheckPeriod(points[3]!.periodEnd, false, 'hourTick'));
    await close?.();
    const looks = await renderPage(<div data-testid="number-check.page"><CheckLooksChart testID="looks" name="Orders" curve={curve} told={[points[3]!.periodStart]} phone={phone} onPress={() => {}} /></div>);
    await looks.shown('looks.told');
    expect(looks.text('looks')).toContain(formatCheckPeriod(points[0]!.periodEnd, false, 'hourTick'));
    expect(looks.text('looks')).not.toContain(formatCheckPeriod(start, false, 'hourTick'));
});

it('writes the number before a fall above its peak, clear of the line, also right under the top of the plot', async () => {
    measureCharts();
    const { CheckToldChart } = await import('@/components/workflows/checks/CheckToldChart');
    const DAY = 86_400_000;
    const values = [31, 28, 34, 30, 37, 12];
    const curve = { pointIndex: 5, points: values.map((value, index) => ({ value, periodStart: index * DAY, periodEnd: (index + 1) * DAY })) };
    const page = await renderPage(<div data-testid="number-check.page"><CheckToldChart testID="peak" name="Signups" curve={curve} phone={false} onPress={() => {}} /></div>);
    await page.shown('peak.told');
    const dot = page.find('peak.told')!;
    // The highest point of the line as it is drawn.
    const drawn = [...page.find('peak')!.querySelectorAll('path[fill="none"]')].map(path => path.getAttribute('d') ?? '').join(' ');
    const peak = Math.min(...[...drawn.matchAll(/[ML]\s*-?[\d.]+[\s,]+(-?[\d.]+)/gu)].map(([, y]) => Number(y)));
    expect(peak).toBeLessThan(parseFloat(dot.style.top));
    const word = [...dot.parentElement!.children].find(child => child.textContent === '37') as HTMLElement;
    expect(parseFloat(word.style.top) + parseFloat(word.style.height)).toBeLessThanOrEqual(peak);
});

it('writes a low number it fell back to beneath its point, not on the line', async () => {
    measureCharts();
    const { CheckToldChart } = await import('@/components/workflows/checks/CheckToldChart');
    const DAY = 86_400_000;
    const values = [120, 90, 1180, 1240, 240];
    const curve = { pointIndex: 4, limit: { side: 'above' as const, value: 1000 }, points: values.map((value, index) => ({ value, periodStart: index * DAY, periodEnd: (index + 1) * DAY })) };
    const page = await renderPage(<div data-testid="number-check.page"><CheckToldChart testID="back" name="Paid back" curve={curve} phone onPress={() => {}} /></div>);
    await page.shown('back.told');
    const dot = page.find('back.told')!;
    const word = [...dot.parentElement!.children].find(child => child.textContent === '240') as HTMLElement;
    expect(parseFloat(word.style.top)).toBeGreaterThan(parseFloat(dot.style.top) + parseFloat(dot.style.height) / 2);
});

it('says last week only of the last whole week, and the date of an older one', async () => {
    const { metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
    const { NumberCheckDetail } = await import('@/components/workflows/checks/NumberCheckPage');
    const WEEK = 7 * 86_400_000;
    const monday = Date.UTC(2026, 3, 20);
    const metric: MetricCheckRow = {
        key: 'orders', automationId: 'orders-check', triggerId: 'weekly', name: 'Orders', projectId: null,
        sourceKind: 'workflow_metric', looker: 'home', destination: { kind: 'workflow_trigger' },
        lastValue: { kind: 'available', value: 41 }, unit: { kind: 'unavailable' }, limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] },
        lastReadingAt: null, state: { kind: 'crossed' }, canChange: true, setUpBy: null,
        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1 } },
    };
    const readings: readonly MetricCheckReading[] = [62, 41].map((value, index) => {
        const to = monday + index * WEEK;
        return { runId: `week-${index}`, at: to + 3_600_000, period: { from: to - WEEK, to }, value: { kind: 'available', value }, state: value < 50 ? 'crossed' : 'fine' };
    });
    const [row] = metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [metric], new Map([[metric.key, readings]]));
    const said = async (nowMs: number) => {
        const page = await renderPage(<NumberCheckDetail row={row!}
            looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={null} onOpenCrossing={() => {}}
            record={null} lifetime={null} change={null} sealed={false} viewTitle={null} looker={null}
            channelOptions={null} onOpenView={null} onOpenLook={() => {}} onOpenWorkflow={() => {}} nowMs={nowMs} />);
        const words = page.text('number-check.past');
        await close?.();
        close = null;
        return words;
    };
    const counted = monday + WEEK;
    expect(await said(counted + WEEK - 1)).toContain('41 last week');
    const older = await said(counted + WEEK);
    expect(older).toContain('41 in the week of April 20');
    expect(older).not.toContain('last week');
});

it('tells when no number comes once somebody wants that', async () => {
    const page = await openPage('page-quiet');
    expect(page.find('number-check.submit')).toBeNull();
    await page.shown('number-check.no-number.switch');
    await page.press('number-check.no-number.switch');
    expect(page.text('number-check.submit')).toBe('Approve and save');
});

it('opens one row at a time in place, and asks for the approval a new limit needs', async () => {
    const page = await openPage('page-quiet');
    expect(page.find('number-check.limit.field')).toBeNull();
    await page.press('number-check.again');
    await page.shown('view-check.worse.switch');
    await page.press('number-check.limit');
    await page.shown('number-check.limit.field');
    expect(page.find('number-check.limit')?.getAttribute('aria-expanded')).toBe('true');
    expect(page.find('number-check.again')?.getAttribute('aria-expanded')).toBe('false');
    expect(page.find('number-check.submit')).toBeNull();
    await page.type('number-check.limit.field', '45');
    expect(page.text('number-check.limit')).toContain('45');
    expect(page.text('number-check.asks')).toContain('Until then it’s 50');
    expect(page.text('number-check.submit')).toBe('Approve and save');
    await page.type('number-check.limit.field', '');
    expect(page.find('number-check.submit')?.getAttribute('aria-disabled')).toBe('true');
    // Cancel brings back what is saved.
    await page.press('number-check.cancel');
    expect(page.text('number-check.limit')).toContain('50');
    expect(page.find('number-check.submit')).toBeNull();
});

it('offers fresh approval of the unchanged rule when the Home stopped a check and kept its review', async () => {
    const page = await openPage('page-stopped-rearm');
    expect(page.text('number-check.limit')).toContain('50');
    expect(page.find('number-check.submit')).not.toBeNull();
    expect(page.find('number-check.submit')?.getAttribute('aria-disabled')).not.toBe('true');
    expect(page.find('number-check.check-now')).toBeNull();
    expect(page.find('number-check.paused-switch')).toBeNull();
});

it('says in the browser that this check is changed in the App, and saves nothing', async () => {
    const page = await openPage('page-browser');
    await page.press('number-check.limit');
    expect(page.text('number-check.status')).toContain('desktop or phone app');
    await page.type('number-check.limit.field', '45');
    expect(page.find('number-check.submit')?.getAttribute('aria-disabled')).toBe('true');
});

it('draws no chart and no results before the first look, and only what it knows of a check written elsewhere', async () => {
    const first = await openPage('page-first');
    expect(first.find('number-check.chart')).toBeNull();
    expect(first.find('number-check.results')).toBeNull();
    expect(first.find('number-check.how-long')).not.toBeNull();
    await close?.();
    const elsewhere = await openPage('page-elsewhere');
    expect(elsewhere.find('number-check.limit')).not.toBeNull();
    expect(elsewhere.find('number-check.how-long')).toBeNull();
    await elsewhere.press('number-check.limit');
    expect(elsewhere.find('number-check.limit.field')).toBeNull();
});

it('says until when it is paused, offers to go on, and no longer names a next look', async () => {
    const page = await openPage('page-paused');
    expect(page.text('number-check.paused')).toMatch(/^Paused until .+Go on now$/u);
    // The bars still end with what the last look found.
    expect(page.text('number-check.state')).toMatch(/^Passing.+checked /u);
    expect(page.text('number-check.happened')).toMatch(/^Paused until .+\. Last look: .+\.$/u);
});

it('says before the first look that there is none, instead of a number', async () => {
    const page = await openPage('page-first');
    expect(page.text('number-check.recent')).toContain('No check yet');
    expect(page.text('number-check.state')).toBe('Waiting for the first check');
    expect(page.text('number-check.happened')).toMatch(/^The first look is tomorrow at /u);
});

it('says of an encrypted Account’s check that its numbers stay unread here, never zero', async () => {
    const page = await openPage('page-sealed');
    expect(page.find('number-check.sealed')).not.toBeNull();
    expect(page.find('number-check.chart')).toBeNull();
    expect(page.text('number-check.facts')).toMatch(/Orders—Number not shown here/u);
    expect(page.text('number-check.limit')).toContain('Number not shown here');
    // Its looks still count, and so do the times it told.
    expect(page.text('number-check.happened')).toMatch(/^21 days since /u);
});

it('shows retained outcomes and times without revealing an authored limit in its summary', async () => {
    const { metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
    const { formatServiceCheckMoment } = await import('@/components/projects/deployments/formatServiceCheckMoment');
    const { NumberCheckDetail } = await import('@/components/workflows/checks/NumberCheckPage');
    const firstAt = new Date(2026, 11, 30, 12, 7).getTime();
    const latestAt = new Date(2026, 11, 30, 12, 12).getTime();
    const nowMs = new Date(2026, 11, 30, 12, 20).getTime();
    const unavailable = { kind: 'unavailable' } as const;
    const metric: MetricCheckRow = {
        key: 'orders', automationId: 'orders-check', triggerId: 'daily', name: 'Orders', projectId: null,
        sourceKind: 'workflow_metric', looker: 'computer', destination: { kind: 'workflow_trigger' },
        lastValue: unavailable, unit: unavailable, limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] },
        lastReadingAt: null, state: unavailable, canChange: true, setUpBy: null,
        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: firstAt } },
    };
    const readings: readonly MetricCheckReading[] = [
        { runId: 'first', at: firstAt, value: unavailable, state: 'fine' },
        { runId: 'latest', at: latestAt, value: unavailable, state: 'crossed' },
    ];
    const [row] = metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [metric], new Map([[metric.key, readings]]));
    const page = await renderPage(<NumberCheckDetail row={row!}
        looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={null} onOpenCrossing={() => {}}
        record={null} lifetime={null} change={null} sealed={false} viewTitle={null} looker={null}
        channelOptions={null} onOpenView={null} onOpenLook={() => {}} onOpenWorkflow={() => {}} nowMs={nowMs} />);

    const latest = page.text(`number-check.result.${latestAt}`);
    expect(latest).toContain('Past the limit');
    expect(latest).toContain(formatServiceCheckMoment(latestAt, nowMs));
    const first = page.text(`number-check.result.${firstAt}`);
    expect(first).toContain('Passing');
    expect(first).toContain(formatServiceCheckMoment(firstAt, nowMs));
    expect(page.text('number-check.state')).toMatch(/Past the limit.+checked /u);
    for (const section of ['past', 'header', 'facts', 'results']) {
        const summary = page.text(`number-check.${section}`);
        expect(summary).not.toBeNull();
        expect(summary).not.toMatch(/\b50\b/u);
    }
    expect(page.text('number-check.limit')).toContain('Number not shown here');
});

it('looks when it is asked, says so in the button’s place, and shows the new result where the last one stood', async () => {
    onAComputer();
    const page = await openPage('page-now');
    const button = page.find('number-check.check-now')!;
    expect(page.text('number-check.results')).not.toContain('64');
    await act(async () => button.click());
    expect(page.text('number-check.state')).toContain('Looking now');
    await vi.waitFor(async () => { await act(async () => {}); expect(page.text('number-check.results')).toContain('64'); }, { timeout: 5_000 });
    expect(page.text('number-check.state')).not.toContain('Looking now');
    expect(page.find('number-check.no-look')).toBeNull();
});

it.each([
    ['page-now-offline', /not connected/iu],
    ['page-now-paused', /paused/iu],
    ['page-now-unsupported', /\S/u],
])('says why nobody could look (%s)', async (scene, why) => {
    onAComputer();
    const page = await openPage(scene);
    await act(async () => page.find('number-check.check-now')!.click());
    await vi.waitFor(async () => { await act(async () => {}); expect(page.text('number-check.no-look')).toMatch(why); }, { timeout: 5_000 });
    expect(page.text('number-check.state')).not.toContain('Looking now');
});

it.each([['page-now-home-signer', true], ['page-now-home-no-signer', false]])(
    'offers Check now for a Home reading when this client can sign (%s)', async (scene, available) => {
        onAComputer();
        const page = await openPage(scene);
        expect(page.find('number-check.check-now') !== null).toBe(available);
    },
);

it('names the places a message goes to without offering a choice the page does not have', async () => {
    const page = await openPage('page-quiet-message');
    expect(page.text('number-check.page')).toContain('Send to');
    expect(page.text('number-check.page')).not.toContain('if you like');
});

it('offers no look of a stopped check', async () => {
    onAComputer();
    expect((await openPage('page-stopped')).find('number-check.check-now')).toBeNull();
});

it('starts what had no computer once that computer is on, and says why when the Home still can’t', async () => {
    const off = await openPage('page-crossing-not-started-off');
    expect(off.text('number-check.crossing-refusal')).toContain('You can start it when Studio Mac is on.');
    expect(off.find('number-check.start-response')).toBeNull();
    await close?.();

    const on = await openPage('page-crossing-not-started-refused');
    // The title says what it lacked then; beside Start the line says that it is back.
    expect(on.text('number-check.crossing-refusal')).toContain('Studio Mac is back online.');
    expect(on.text('number-check.start-response')).toContain('Start');
    await on.press('number-check.start-response');
    expect(on.text('number-check.crossing-refusal')).not.toContain('already running');
    // The notice whose button was pressed says it, not a line of its own between two notices.
    await vi.waitFor(async () => { await act(async () => {}); expect(on.text('number-check.crossing-refusal')).toContain('already running as many Workflows'); }, { timeout: 15_000 });
    // The computer is on by now, so the reason it wasn't started then isn't said beside the new one.
    expect(on.text('number-check.crossing-refusal')).not.toContain('No computer to run on');
    expect(on.find('number-check.start-response')).not.toBeNull();
    await close?.();

    // One that exists already is opened, never started again.
    const started = await openPage('page-crossing-started');
    expect(started.find('number-check.open-response')).not.toBeNull();
    expect(started.find('number-check.start-response')).toBeNull();
});

it('names the hour an hourly crossing was counted for, also when it was read the next day', async () => {
    const { metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
    const { NumberCheckDetail } = await import('@/components/workflows/checks/NumberCheckPage');
    const unavailable = { kind: 'unavailable' } as const;
    const hour = 3_600_000;
    const end = new Date(2027, 0, 1, 18).getTime();
    const metric: MetricCheckRow = {
        key: 'orders', automationId: 'orders-check', triggerId: 'hourly', name: 'Orders', projectId: null,
        sourceKind: 'workflow_metric', looker: 'home', destination: { kind: 'workflow_trigger' },
        lastValue: { kind: 'available', value: 41 }, unit: unavailable, limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] },
        lastReadingAt: end + 9 * hour, state: unavailable, canChange: true, setUpBy: null,
        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1 } },
    };
    const [row] = metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [metric], new Map([['orders', [
        { runId: 'run', at: end + 9 * hour, value: { kind: 'available', value: 41 }, state: 'crossed', period: { from: end - hour, to: end }, told: { title: 'Orders is below 50', body: '41 at 23:00 UTC. Also 44 at 22:00 UTC.',
            curve: { points: [44, 41].map((value, index) => ({ value, periodStart: end + (index - 2) * hour, periodEnd: end + (index - 1) * hour })), pointIndex: 1 } } },
    ]]]));
    const page = await renderPage(<NumberCheckDetail row={row!}
        looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={end} onOpenCrossing={() => {}}
        record={null} lifetime={null} change={null} sealed={false} viewTitle={null} looker={null}
        channelOptions={null} onOpenView={null} onOpenLook={() => {}} onOpenWorkflow={() => {}} />);
    expect(page.text('number-check.crossing')).toMatch(/As on January 1 at 6:00\sPM/u);
    // The message says the hour its chart has, not the one it was stored with.
    expect(page.text('number-check.crossing')).toMatch(/41 at 6:00\sPM\. Also 44 at 5:00\sPM\./u);
    await close?.();
    const [crossed] = metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [{ ...metric, state: { kind: 'crossed' } }], new Map([['orders', row!.readings]]));
    const now = await renderPage(<NumberCheckDetail row={crossed!}
        looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={null} onOpenCrossing={() => {}}
        record={null} lifetime={null} change={null} sealed={false} viewTitle={null} looker={null}
        channelOptions={null} onOpenView={null} onOpenLook={() => {}} onOpenWorkflow={() => {}} />);
    expect(now.text('number-check.past')).toMatch(/41 on Friday(?: at|,)? 6:00\sPM/u);
    expect(now.text('view-check.message')).toMatch(/41 at 6:00\sPM\. Also 44 at 5:00\sPM\./u);
});

it('opens the started Run once, and only for somebody still on that crossing', async () => {
    const { metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
    const { NumberCheckDetail } = await import('@/components/workflows/checks/NumberCheckPage');
    const unavailable = { kind: 'unavailable' } as const;
    const metric: MetricCheckRow = {
        key: 'orders', automationId: 'orders-check', triggerId: 'daily', name: 'Orders', projectId: null,
        sourceKind: 'workflow_metric', looker: 'home', destination: { kind: 'workflow_trigger' },
        lastValue: unavailable, unit: unavailable, limits: unavailable,
        lastReadingAt: null, state: unavailable, canChange: true, setUpBy: null,
        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1 } },
    };
    const [row] = metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [metric], new Map());
    const onOpenLook = vi.fn();
    type Answer = { kind: 'run'; route: '/workflows/runs/look' } | { kind: 'blocked'; reason: string };
    const answers: ((result: Answer) => void)[] = [];
    const startResponse = vi.fn(() => new Promise<Answer>(resolve => { answers.push(resolve); }));
    const detail = (crossing: number) => <NumberCheckDetail row={row!}
        looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={crossing} onOpenCrossing={() => {}}
        record={null} lifetime={null} change={null} sealed={false} viewTitle={null} looker={null}
        crossingRefusal={{ v: 1, id: `refused-${crossing}`, automationId: 'orders-look', triggerId: 'look', observedAt: 1, disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment', contentLocked: false }}
        startResponse={startResponse} responseComputer={{ name: 'Studio Mac', on: true }}
        channelOptions={null} onOpenView={null} onOpenLook={onOpenLook} onOpenWorkflow={() => {}} />;
    const move: { to?: (crossing: number) => void } = {};
    function Page() {
        const [crossing, setCrossing] = React.useState(1);
        move.to = setCrossing;
        return detail(crossing);
    }
    const page = await renderPage(<Page />);
    await page.press('number-check.start-response');
    await page.press('number-check.start-response');
    expect(startResponse).toHaveBeenCalledTimes(1);
    await act(async () => answers[0]!({ kind: 'run', route: '/workflows/runs/look' }));
    expect(onOpenLook.mock.calls).toEqual([['/workflows/runs/look']]);

    await page.press('number-check.start-response');
    await act(async () => move.to!(2));
    await act(async () => answers[1]!({ kind: 'run', route: '/workflows/runs/look' }));
    expect(onOpenLook).toHaveBeenCalledTimes(1);

    // Still no computer: the title says that already, so the line says when it can start.
    await page.press('number-check.start-response');
    await act(async () => answers[2]!({ kind: 'blocked', reason: 'noEnabledAssignment' }));
    expect(page.text('number-check.crossing-refusal')?.match(/No computer to run on/gu)).toHaveLength(1);
    expect(page.text('number-check.crossing-refusal')).toContain('You can start it when Studio Mac is on.');

    // The Home has nothing left to start it from: it says so, and offers no second press that can't work either.
    const { AutomationApiError } = await import('@/sync/api/automations/automationApiError');
    startResponse.mockRejectedValueOnce(new AutomationApiError({ code: 'automation_trigger_not_found', status: 404 }));
    await page.press('number-check.start-response');
    await vi.waitFor(() => expect(page.text('number-check.crossing-refusal')).toContain('This one can’t be started any more'));
    expect(page.find('number-check.start-response')).toBeNull();
});
