import { expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';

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
