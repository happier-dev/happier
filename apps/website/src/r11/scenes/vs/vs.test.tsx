// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import { CODEX_COMPARISON_ROWS, CODEX_SECTION } from '../../../data/codexRemote';
import { COMPARISON_ROWS, RC_SECTION, RC_STRENGTHS } from '../../../data/comparison';
import { LocaleProvider } from '../../../i18n';
import { R11CodexRemotePage } from '../../../pages/R11CodexRemotePage';
import { R11VsRemoteControlPage } from '../../../pages/R11VsRemoteControlPage';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const show = (path: string, page: ReactElement) => { document.body.innerHTML = renderToStaticMarkup(<LocaleProvider locale="en" path={path}>{page}</LocaleProvider>); return document.body.textContent!; };
const claude = () => show('/vs/claude-code-remote-control', <R11VsRemoteControlPage />), codex = () => show('/vs/codex-remote', <R11CodexRemotePage />);
const plain = (text: string) => text.replaceAll('`', '');
/** Somebody who asked for less motion: the scene shows its settled moment, and its controls work. */
const still = () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
};
const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.startsWith(name))!.click();

it('says every sourced sentence about Remote Control as it is written in the data', () => {
    const said = claude();
    for (const text of [RC_SECTION.concession, RC_SECTION.turn, ...COMPARISON_ROWS.map((r) => r.rc), ...RC_STRENGTHS.map((s) => s.body), ...RC_SECTION.cases.filter((c) => c.id !== 'otherAgents').map((c) => c.rc)]) expect(said).toContain(plain(text));
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says every sourced sentence about Codex Remote as it is written in the data', () => {
    const said = codex();
    for (const text of [CODEX_SECTION.concession, CODEX_SECTION.turn, ...CODEX_COMPARISON_ROWS.map((r) => r.codex), ...CODEX_SECTION.strengths.map((s) => s.body), ...CODEX_SECTION.conditions.map((c) => c.codex)]) expect(said).toContain(plain(text));
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('leaves Claude Code with its own grown-up when it is all you work with, and offers the rope for several', async () => {
    still();
    const { mount } = await import('./gate.js');
    claude();
    const scene = document.querySelector('[data-scene="vs-gate"]')!;
    mount(scene);
    expect(scene.querySelector('.vs-w')!.textContent).toContain('Remote Control already covers it');
    press('I work with several agents');
    expect(scene.querySelector('.vs-w')!.textContent).toContain('all of them on one rope');
});

it('lights one flat at a time, one for each documented situation', async () => {
    still();
    const { mount } = await import('./corridor.js');
    claude();
    const scene = document.querySelector('[data-scene="vs-corridor"]')!, flats = [...scene.querySelectorAll<HTMLElement>('.co__f')];
    mount(scene);
    expect(flats).toHaveLength(RC_SECTION.cases.filter((c) => c.id !== 'otherAgents').length);
    flats[2]!.click();
    expect(flats.map((f) => f.hasAttribute('data-lit'))).toEqual([false, false, true, false, false]);
    expect(scene.querySelector('.vs-w')!.textContent).toContain('you set a custom profile up yourself');
});

it('admits that a sleeping computer answers nobody', async () => {
    still();
    const { mount } = await import('./landline.js');
    codex();
    const scene = document.querySelector('[data-scene="vs-landline"]')!;
    mount(scene);
    press('And at night?');
    expect(scene.querySelector('.vs-w')!.textContent).toContain('with either of them');
});

it('finds the request only in the jacket that buzzes, and at once when there is one jacket', async () => {
    still();
    const { mount } = await import('./jacket.js');
    codex();
    const scene = document.querySelector('[data-scene="vs-jacket"]')!, stage = scene.querySelector('.jk')!;
    mount(scene);
    press('A terminal');
    expect(stage.hasAttribute('data-found')).toBe(false);
    press('Claude app');
    expect(stage.hasAttribute('data-found')).toBe(true);
    press('One jacket');
    expect(scene.querySelector('.vs-w')!.textContent).toContain('in one inbox');
});
