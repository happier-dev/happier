// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import telemetry from '../../data/telemetry.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { mount as mountBall } from './ball.js';
import { mount as mountGhost } from './ghost.js';
import { mount as mountHippos } from './hippos.js';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = renderEditorialHtml('telemetry', telemetry);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const press = (section: HTMLElement, name: string) => {
    const button = [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;
    button.click();
    return button;
};

it('has every chapter a jump link or a saved link points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(8);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'views', 'paths', 'telemetry-spotlights', 'agents-wire', 'local-capture', 'regressions', 'diagnose', 'privacy']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    for (const text of ['GET /invoices/:id', '24 trips to the database', 'at applyCoupon (src/checkout/coupons.ts:88:21)', '12,480 calls this week and cost $14.20', '35% slower', 'Both have arrived', '[REDACTED]']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says what a feature of the app cost when you press it', () => {
    const section = document.getElementById('usage')!;
    mountHippos(section);
    expect(press(section, '/api/classify').getAttribute('aria-pressed')).toBe('true');
    expect(section.querySelector('.tl-line > span')!.textContent).toContain('3,102 calls this week and cost $1.85');
});

it('masks a secret and leaves everything else readable', () => {
    const section = document.getElementById('privacy')!, says = () => section.querySelector('.tl-line > span')!.textContent;
    mountBall(section);
    press(section, 'TypeError');
    expect(says()).toContain('comes in as it is');
    press(section, 'Bearer');
    expect(says()).toContain('is kept as [REDACTED]');
});

it('starts nothing after a comparison without traffic', () => {
    const section = document.getElementById('regressions')!;
    mountGhost(section);
    press(section, 'A quiet night');
    expect(section.querySelector('.tl-gk__k--is b')!.textContent).toBe('3 requests');
});
