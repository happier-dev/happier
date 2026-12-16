import { expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { AlignedStatementList, AlignedStatementRow } from './AlignedStatement.js';

it('reads a statement down one amount column: shares, estimates, a placeholder while read, and the total', () => {
  const theme = createSurfaceContextFixture().theme;
  const mount = mountThroughReactNativeWeb(
    <AlignedStatementList
      theme={theme}
      aux="Of revenue"
      head={{ label: 'June 2027', amount: 'Amount' }}
      testID="statement"
    >
      <AlignedStatementRow
        theme={theme}
        testID="revenue"
        label="Revenue"
        sub="Before payment fees"
        amount="$9,264.60"
        aux="100%"
        weight="subtotal"
      />
      <AlignedStatementRow
        theme={theme}
        testID="fees"
        label="Payment fees"
        amount="−$921.40"
        aux="9.9%"
        estimated
        amountSub="Estimate"
        indent
      />
      <AlignedStatementRow
        theme={theme}
        testID="voice"
        label="Voice"
        amount={null}
        indent
      />
      <AlignedStatementRow
        theme={theme}
        testID="profit"
        label="Operating profit"
        amount="−$12.00"
        aux="−0.1%"
        weight="total"
        tone="negative"
      />
    </AlignedStatementList>,
  );
  const q = (id: string) =>
    mount.container.querySelector(`[data-testid="${id}"]`)!;
  try {
    expect(q('statement').textContent).toContain('June 2027');
    expect(q('revenue').textContent).toBe(
      'RevenueBefore payment fees100%$9,264.60',
    );
    expect(q('fees').getAttribute('aria-label')).toBe(
      'Payment fees, −$921.40, Estimate, 9.9%',
    );
    // A row still being read names itself only, holds its place, and shows no figure in either column.
    expect(q('voice').textContent).toBe('Voice');
    expect(q('voice').getAttribute('aria-label')).toBe('Voice');
    expect(q('profit').textContent).toContain('−$12.00');
    // Every row keeps the aux column, so a row without a share still lines its amount up with the rest.
    expect(q('voice').children).toHaveLength(q('revenue').children.length);
    // A subtotal or total weighs its amount, never its share: the share stays the quiet column (lab aeEcon-O).
    for (const id of ['revenue', 'profit']) {
      const [, share, amount] = Array.from(q(id).children) as HTMLElement[];
      const amountText = amount!.querySelector('div,span') as HTMLElement;
      expect(parseFloat(getComputedStyle(share!).fontSize)).toBeLessThan(
        parseFloat(getComputedStyle(amountText).fontSize),
      );
    }
    // A row's divider runs across the text column only, so it never overhangs the head and section lines.
    expect(getComputedStyle(q('fees')).borderTopWidth).not.toBe('0px');
    expect(getComputedStyle(q('fees')).paddingLeft).toBe('0px');
    expect(getComputedStyle(q('fees')).paddingRight).toBe('0px');
  } finally {
    mount.unmount();
  }
});
