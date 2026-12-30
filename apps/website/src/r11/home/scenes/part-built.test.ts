// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { HTML } from '../../pages/html/home';
import { draw } from '../mount.js';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('asks about the one who isn’t on the box, and does what you answer', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await import('./built.js');
    document.body.innerHTML = HTML;
    const section = document.getElementById('built')!, says = () => section.querySelector('.bui__t > span')!.textContent;
    draw(section, html as unknown as (words: { id: string; more: string }) => string);
    mount(section);
    expect(says()).toContain('Somebody has moved in');
    const said = [...section.querySelectorAll<HTMLButtonElement>('.bui__k button')].map((b) => { b.click(); expect(b.getAttribute('aria-pressed')).toBe('true'); return says(); });
    expect(said).toEqual(['Repaired. It’s exactly the picture, and a little quieter.', 'Then she stays. Nobody will bring it up again.', 'Now she’s on the box, too. Both say the same again.'].map((s) => s.replace(/ (\S+)$/, '\u00a0$1')));
});
