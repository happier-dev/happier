// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import monitoring from '../../data/monitoring.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { mount as mountBuffet } from './buffet.js';
import { mount as mountClocks } from './clocks.js';
import { mount as mountShelf } from './shelf.js';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('monitoring', monitoring);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'incident-loop', 'spotlights', 'uptime-checks', 'otlp-collector', 'regressions-llm', 'vantage-trace', 'privacy-boundary']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('monitoring', monitoring);
    for (const text of ['Checkout is slow. Here’s why', 'Does it answer, the way it should?', 'heard it once', '1,790 ms', 'Go back to v1.4.1', '35% slower, and your limit is 25%', 'Idle browsers']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows how a check fails, and what it asks, when you press it', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = renderEditorialHtml('monitoring', monitoring);
    const section = document.getElementById('checks')!, [, , port] = section.querySelectorAll('button');
    mountShelf(section); port.click();
    expect(port.getAttribute('aria-pressed')).toBe('true');
    expect(port.textContent).toContain('Refuses to connect');
    expect(section.querySelector('.sf__c [data-on]')!.textContent).toContain('Can anything get through?');
});

it('wakes exactly the places you leave on, and nobody when all are off', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = renderEditorialHtml('monitoring', monitoring);
    const section = document.getElementById('alerts')!, says = () => section.querySelector('.ac__s > span')!.textContent;
    mountClocks(section);
    const place = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!;
    place('Slack').click();
    expect(place('Slack').getAttribute('aria-pressed')).toBe('false');
    expect(says()).toContain('Your phone and Email heard it once');
    place('Your phone').click();
    place('Email').click();
    expect(says()).toContain('nobody was woken');
});

it('lists both kinds of check together, what needs you first, and each kind alone', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = renderEditorialHtml('monitoring', monitoring);
    const section = document.getElementById('numbers-and-lists')!, rows = () => [...section.querySelectorAll<HTMLElement>('.nl li:not([hidden]) > span > b')].map((b) => b.textContent);
    mountBuffet(section);
    expect(section.querySelector('.nl h4')!.textContent).toBe('Needs you');
    expect(rows()).toHaveLength(14);
    [...section.querySelectorAll('button')].find((b) => b.textContent === 'Numbers and lists')!.click();
    expect(rows()).toEqual(['Orders', '15', 'Customers waiting', '2', 'Time to open the shop', '1.4 s', 'Rye loaves in stock', '23']);
});
