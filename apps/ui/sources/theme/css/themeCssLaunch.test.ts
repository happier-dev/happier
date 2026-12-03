import { expect, it } from 'vitest';

it('skips both CSS layers for an explicit recovery launch and retains them for ordinary launches', async () => {
    const { resolveThemeCssLaunch } = await import('./themeCssLaunch');
    const layers = { source: '[data-surface] { display: none; }', personal: 'body { display: none; }' };
    expect(resolveThemeCssLaunch('?server=example&noCustomCss=1').select(() => layers)).toBeNull();
    expect(resolveThemeCssLaunch('?noCustomCss=0').select(() => layers)).toEqual(layers);
    expect(resolveThemeCssLaunch('').select(() => layers)).toEqual(layers);
});
