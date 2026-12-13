import { act, Profiler } from 'react';
import { expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';

it('reads each event in two lines with its date and figure, and tells assistive technology all of it', async () => {
  const { TwoLineTimelineList, TwoLineTimelineRow } =
    await import('./TwoLineTimeline.js');
  const theme = createSurfaceContextFixture().theme;
  const mount = mountThroughReactNativeWeb(
    <TwoLineTimelineList testID="ledger">
      <TwoLineTimelineRow
        theme={theme}
        testID="order"
        date="17 Nov"
        title="Order paid"
        detail="Pro · Polar"
        amount="$19.00"
        amountSub="net $17.84"
      />
      <TwoLineTimelineRow
        theme={theme}
        testID="grant"
        date="2 Nov"
        title="Plan granted"
        detail="Plus until 31 Dec"
      />
    </TwoLineTimelineList>,
  );
  const q = (id: string) =>
    mount.container.querySelector(`[data-testid="${id}"]`)!;
  try {
    expect(q('order').textContent).toBe(
      '17 NovOrder paidPro · Polar$19.00net $17.84',
    );
    expect(q('order').getAttribute('aria-label')).toBe(
      'Order paid, Pro · Polar, 17 Nov, $19.00, net $17.84',
    );
    // A row without a figure keeps its two lines and no empty end column.
    expect(q('grant').textContent).toBe('2 NovPlan grantedPlus until 31 Dec');
  } finally {
    mount.unmount();
  }
});

it('commits ledger layout only when the row crosses the stacking breakpoint', async () => {
  const { TwoLineTimelineList, TwoLineTimelineRow } = await import('./TwoLineTimeline.js');
  const theme = createSurfaceContextFixture().theme;
  let commits = 0;
  const mount = mountThroughReactNativeWeb(<Profiler id="timeline" onRender={() => { commits++; }}>
    <TwoLineTimelineList testID="responsive-ledger">
      <TwoLineTimelineRow theme={theme} testID="responsive-order" title="Order paid" date="17 Nov" amount="$19.00" />
    </TwoLineTimelineList>
  </Profiler>);
  try {
    const ledger = mount.container.querySelector('[data-testid="responsive-ledger"]') as HTMLElement & {
      __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
    };
    const width = HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
    const measure = (width: number) => act(() =>
      ledger.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } }));
    const initial = commits;
    measure(width + 2);
    measure(width + 1);
    measure(width);
    expect.soft(commits).toBe(initial);
    const wide = commits;
    measure(width - 1);
    expect(commits).toBe(wide + 1);
    expect(ledger.querySelector('[data-testid="responsive-order"]')?.getAttribute('aria-label')).toBe('Order paid, 17 Nov, $19.00');
  } finally { mount.unmount(); }
});
