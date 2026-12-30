// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import insights from '../../data/insights.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const section = (id: string) => insights.sections.find((s: { id: string }) => s.id === id);

it('keeps the places other pages link to and reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('insights', insights);
    for (const id of ['live', 'breakdowns', 'funnel', 'deploy-impact', 'investigate', 'agent-data', 'storage', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const text of ['142 people are on your website', 'A visitor is a hash that changes every day.', '77.6% fall in here', '4.6% get all the way', 'Found it.', 'SQLite, on your collector machine.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows the drop of every step for the window you choose', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = renderEditorialHtml('insights', insights);
    const host = document.getElementById('funnel')!;
    section('funnel').mount(host);
    [...host.querySelectorAll('button')].find((b) => b.textContent === '24 hours')!.click();
    expect([...host.querySelectorAll('.po ol b')].map((b) => b.textContent)).toEqual(['941', '203', '39']);
    expect([...host.querySelectorAll('.po__l b')].map((b) => b.textContent)).toEqual(['78.4%', '80.8%']);
    expect(host.querySelector('.po__s span')!.textContent).toContain('4.1% get all the way, in 4m 55s');
});
