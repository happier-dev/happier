// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

/** The script in index.html's head, the one place that decides whether Home's opening plays. */
const html = readFileSync(path.join(import.meta.dirname, '../../../index.html'), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('happier-intro-seen'))!;

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); delete document.documentElement.dataset.intro; });
function visit(url: string, { seen = false, reduced = false, blocked = false } = {}) {
    history.replaceState(null, '', url);
    if (seen) localStorage.setItem('happier-intro-seen', '1');
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduced-motion') }));
    if (blocked) vi.stubGlobal('localStorage', { getItem() { throw new DOMException('blocked', 'SecurityError'); }, clear() {} });
    window.eval(script);
    return document.documentElement.dataset.intro === 'pending';
}

it.each([
    ['a first visit', '/', {}, true],
    ['a return in a new tab', '/', { seen: true }, false],
    ['a forced opening', '/?intro=1', { seen: true }, true],
    ['reduced motion', '/', { reduced: true }, false],
    ['blocked storage', '/', { blocked: true }, true],
    ['coming back from Discord', '/?alpha=joined', {}, false],
    ['a link to a part of the page', '/#faq', {}, false],
    ['another page', '/plans', {}, false],
])('decides once, before anything is drawn: %s', (_, url, options, plays) => {
    expect(visit(url, options)).toBe(plays);
});
