// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import { AGENTS } from '../../../data/agents';
import { LocaleProvider } from '../../../i18n';
import { R11AgentDetailPage } from '../../../pages/R11AgentDetailPage';
import { R11AgentsIndexPage } from '../../../pages/R11AgentsIndexPage';
import { AGENT_ROSTER, NAMED_AGENTS, REVIEW_ENGINES } from '../../agentRoster';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const show = (path: string, page: ReactElement) => { document.body.innerHTML = renderToStaticMarkup(<LocaleProvider locale="en" path={path}>{page}</LocaleProvider>); };
const index = () => show('/agents', <R11AgentsIndexPage />);
/** The browser of somebody who asked for less motion: every scene shows its settled moment, and its controls work. */
const still = () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
};
const press = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).startsWith(name))!.click();

it('has every coding agent on the rope, every card with its address, and says who the 24 are', () => {
    index();
    expect([...document.querySelectorAll<HTMLElement>('.wr__k')].map((k) => k.dataset.id).sort()).toEqual(AGENT_ROSTER.map((a) => a.id).sort());
    for (const agent of [...AGENT_ROSTER, ...REVIEW_ENGINES]) expect(document.querySelectorAll(`#agent-${agent.id}`), agent.id).toHaveLength(1);
    expect(document.querySelector('#directory .ed-lede')!.textContent).toContain(`${NAMED_AGENTS.length} coding agents`);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names the child you press and leads to its guide', async () => {
    still();
    const { mount } = await import('./line.js');
    index();
    mount(document.querySelector('[data-scene="line"]')!);
    press('Kimi');
    expect(document.querySelector('.wr__w b')!.textContent).toBe('Kimi');
    expect(document.querySelector('.wr__w a')!.getAttribute('href')).toBe('/agents/kimi');
    press('Muse');
    expect(document.querySelector('.wr__w a')!.getAttribute('href')).toBe('/agents#agent-muse');
});

it('lets exactly the agents of a filter step forward', async () => {
    still();
    const { mount } = await import('./forward.js');
    index();
    mount(document.querySelector('[data-scene="forward"]')!);
    press('Terminal TUI handoff');
    const cards = document.querySelectorAll('[data-agent-card][data-agent-tags~="tui"]').length;
    expect(cards).toBeGreaterThan(0);
    expect(document.querySelectorAll('.fw li[data-fwd]')).toHaveLength(cards);
});

it.each(AGENTS.map((a) => [a.slug, a] as const))('gives %s a pocket of its own, with two questions and their answers', async (slug, agent) => {
    still();
    const { mount } = await import('./pocket.js');
    show(`/agents/${slug}`, <R11AgentDetailPage agent={agent} />);
    mount(document.querySelector('[data-scene="pocket"]')!);
    const said = () => [...document.querySelectorAll('.pk__a > :not([aria-hidden])')].map((n) => n.textContent), asks = [...document.querySelectorAll<HTMLButtonElement>('.pk__q')], first = said();
    expect(asks).toHaveLength(2);
    asks.forEach((b) => b.click());
    expect(said()).toHaveLength(1);
    expect(said()).not.toEqual(first);
    for (const id of ['main', 'details', 'agent-lead-h', 'faq', 'agent-faq-h']) expect(document.getElementById(id), id).not.toBeNull();
});
