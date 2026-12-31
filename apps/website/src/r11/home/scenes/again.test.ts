// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

it('stops at the chair, says at which step, and goes on when it is taken away', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    // `*.js` is typed as one shape for every module here (modules.d.ts); a scene's `html` is a function.
    const { html, mount } = (await import('./again.js')) as unknown as { html(o: { id: string; more: string }): string; mount(el: HTMLElement): void };
    document.body.innerHTML = `<section>${html({ id: 'again', more: '' })}</section>`;
    mount(document.querySelector('section')!);
    const put = [...document.querySelectorAll('button')].at(-1)!, quote = document.querySelector('.shu__q')!, line = document.querySelector('.shu__do p')!;
    expect(line.textContent).toContain('Nobody in them');
    put.click();
    expect(quote.classList.contains('is-on')).toBe(true);
    expect(line.textContent).toContain('at which step');
    put.click();
    expect(quote.classList.contains('is-on')).toBe(false);
    expect(line.textContent).toContain('Nobody in them');
});
