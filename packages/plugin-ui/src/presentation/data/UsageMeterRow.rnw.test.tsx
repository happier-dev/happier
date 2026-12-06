import { expect, it } from 'vitest';
import { UsageMeterSurface } from '../../../fixtures/external-authoring/src/usageMeterSurface.js';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '../../environment/index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';

it('lets a public author render percent, unknown, zero and uncapped units with reset/accessibility facts', () => {
  const mount = mountThroughReactNativeWeb(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}><UsageMeterSurface /></HappierUiEnvironmentProvider>);
  const row = (name: string) => mount.container.querySelector(`[data-testid="meter-${name}"]`)!;
  try {
    expect(row('Weekly').textContent).toContain('~42% left');
    expect(row('Weekly').textContent).toContain('in 2h');
    expect(row('Weekly').getAttribute('aria-label')).toContain('approximately 42% left');
    expect(row('Unknown').textContent).toContain('Unavailable');
    expect(row('Unknown').getAttribute('aria-label')).toContain('resets in 1h');
    expect(row('Unknown cost').textContent).toContain('Unavailable');
    expect(row('Unknown cost').querySelector('[data-testid="meter-Unknown cost:bar"]')).toBeNull();
    expect(row('Unknown cost').getAttribute('aria-label')).toContain('unavailable');
    expect(row('Exhausted').textContent).toContain('0% left');
    expect(row('Exhausted').querySelector('[data-testid="meter-Exhausted:bar"]')).not.toBeNull();
    for (const [name, amount] of [['Cost', '$1.25'], ['Requests', '320 requests'], ['Zero cost', '$0.00']]) {
      expect(row(name).textContent).toContain(amount);
      expect(row(name).querySelector(`[data-testid="meter-${name}:bar"]`)).toBeNull();
      expect(row(name).getAttribute('aria-label')).toContain(amount);
    }
  } finally { mount.unmount(); }
});

it('draws a limit cell: the count over its plan limit, the sub line with its tinted mark, and the plan-limit tick', async () => {
  const { UsageMeterRow, UsageMeterGrid } = await import('./UsageMeterRow.js');
  const theme = createSurfaceContextFixture().theme;
  const cell = (testID: string, extra: object) => <UsageMeterRow theme={theme} layout="stacked" label="Inbound events" testID={testID}
    remainingPct={56} value="27,900" valueTail=" of 25,000" valueKnown accessibilityLabel="Inbound events, 27,900 of 25,000"
    sub="Webhooks, channels and email" {...extra} />;
  const mount = mountThroughReactNativeWeb(<UsageMeterGrid theme={theme}>
    {cell('boost', { sub: { before: 'Reset applied: ', mark: '+25,000', after: ' until 31 Dec' }, marker: 0.5 })}
    {cell('plain', { note: 'All in use' })}
    {cell('third', {})}
    {cell('fourth', {})}
  </UsageMeterGrid>);
  const q = (id: string) => mount.container.querySelector(`[data-testid="${id}"]`);
  try {
    expect(q('boost')!.textContent).toContain('27,900 of 25,000');
    expect(q('boost:sub')!.textContent).toBe('Reset applied: +25,000 until 31 Dec');
    expect(q('boost:mark')!.textContent).toBe('+25,000');
    expect((q('boost:bar:marker') as HTMLElement).style.left).toBe('50%');
    expect(q('plain:bar:marker')).toBeNull();
    expect(q('plain')!.textContent).toContain('All in use');
    // Four cells in three columns: a second row whose empty cells keep the hairlines running.
    const rows = q('fourth')!.parentElement!.parentElement!.parentElement!.children;
    expect(rows).toHaveLength(2);
    expect(rows[1]!.children).toHaveLength(3);
  } finally { mount.unmount(); }
});
