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

const { ViewCheckSpecimen } = await import('@/components/dev/viewCheck/ViewCheckSpecimen');

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; });

async function openPage(scene: string) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<ViewCheckSpecimen scene={scene} name="Orders" />));
    close = async () => { await act(async () => root.unmount()); container.remove(); };
    const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await vi.waitFor(async () => { await act(async () => {}); expect(find('number-check.page')).not.toBeNull(); }, { timeout: 15_000 });
    return { find, text: (id: string) => find(id)?.textContent ?? null };
}

it('says that a quiet check has nothing to tell, and when it looks again', async () => {
    const page = await openPage('page-quiet');
    expect(page.text('number-check.happened')).toMatch(/^21 days since .+, and nothing to tell you\. It looks again tomorrow at /u);
    expect(page.find('number-check.past')).toBeNull();
    expect(page.text('number-check.facts')).toContain('Not yet');
    expect(page.text('number-check.limit')).toContain('Falls below');
});

it('leads with the day it went past its limit, and counts that as one telling', async () => {
    const page = await openPage('page-told');
    expect(page.text('number-check.past')).toContain('Below 50 on ');
    expect(page.text('number-check.facts')).toContain('41');
    expect(page.text('number-check.facts')).toContain('Once');
    expect(page.find('number-check.chart')).not.toBeNull();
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
