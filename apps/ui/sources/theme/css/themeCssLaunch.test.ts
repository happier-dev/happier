import { expect, it, vi } from 'vitest';

it('skips both CSS layers for an explicit recovery launch and retains them for ordinary launches', async () => {
    const { resolveThemeCssLaunch } = await import('./themeCssLaunch');
    const layers = { source: '[data-surface] { display: none; }', personal: 'body { display: none; }' };
    expect(resolveThemeCssLaunch('?server=example&noCustomCss=1').select(() => layers)).toBeNull();
    expect(resolveThemeCssLaunch('?noCustomCss=0').select(() => layers)).toEqual(layers);
    expect(resolveThemeCssLaunch('').select(() => layers)).toEqual(layers);
});

it('reloads a recovery launch at the same address without the recovery flag', async () => {
    const { resolveThemeCssLaunch } = await import('./themeCssLaunch');
    const replace = vi.fn();
    const location = { href: 'https://app.example/settings/appearance?server=a&noCustomCss=1#css', replace };
    resolveThemeCssLaunch('?server=a&noCustomCss=1', location).reloadWithCss();
    expect(replace).toHaveBeenCalledWith('https://app.example/settings/appearance?server=a#css');
});
