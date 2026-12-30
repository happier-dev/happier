/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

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

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; vi.restoreAllMocks(); });

/** The button stands in the header beside the menu; a phone has it in the menu only. */
function onAComputer() {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
}

async function openPage(scene: string) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    // The phone's header loads its Account button on demand, and that one reads who is signed in.
    await act(async () => root.render(<InjectedAuthProvider credentials={null}><ViewCheckSpecimen scene={scene} name="Orders" /></InjectedAuthProvider>));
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

it('leads with the day it went past its limit, and counts that as one telling', async () => {
    const page = await openPage('page-told');
    expect(page.text('number-check.past')).toContain('Below 50 on ');
    expect(page.text('number-check.facts')).toContain('41');
    expect(page.text('number-check.facts')).toContain('Once');
    expect(page.find('number-check.chart')).not.toBeNull();
    // The notice has said it: no second line repeats it over the chart.
    expect(page.find('number-check.happened')).toBeNull();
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

it('offers no look of a stopped check', async () => {
    onAComputer();
    expect((await openPage('page-stopped')).find('number-check.check-now')).toBeNull();
});
