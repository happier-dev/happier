import { act, Profiler } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from './ChartDatum.js';
import { SeriesHistoryDatum } from './SeriesHistoryDatum.js';

it('repaints history only when pointer movement selects another bucket', () => {
  const commits = vi.fn();
  const buckets = [
    { id: 'a', x: 'A', label: 'A', values: [] },
    { id: 'b', x: 'B', label: 'B', values: [] },
  ];
  const mount = mountThroughReactNativeWeb(<Profiler id="history" onRender={commits}>
    <ChartInteractionProvider renderDatum={(datum, visual, testID, renderTrigger) =>
      <span data-testid={testID} title={`${datum.label}: ${datum.value}`}>{renderTrigger ? renderTrigger({
        onHoverChange() {}, onFocusChange() {}, onPress() {},
      }) : visual}</span>}>
      <SeriesHistoryDatum enabled buckets={buckets} selectedIndex={0} indexAt={x => x < 500 ? 0 : 1}
        datumOf={bucket => ({ label: bucket.label, value: bucket.id })} width={100} height={24} testID="history-datum"
        renderControl={() => <View testID="history-control" />} />
    </ChartInteractionProvider>
  </Profiler>);
  try {
    const control = mount.container.querySelector<HTMLElement>('[data-testid="history-control"]')!;
    act(() => control.dispatchEvent(new MouseEvent('pointermove', { clientX: 1_000, bubbles: true })));
    expect(mount.container.querySelector('[data-testid="history-datum"]')?.getAttribute('title')).toBe('B: b');
    commits.mockClear();
    for (const clientX of [1_001, 1_002, 1_003]) {
      act(() => control.dispatchEvent(new MouseEvent('pointermove', { clientX, bubbles: true })));
    }
    expect(commits).not.toHaveBeenCalled();
    act(() => control.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, bubbles: true })));
    expect(commits).toHaveBeenCalledTimes(1);
    expect(mount.container.querySelector('[data-testid="history-datum"]')?.getAttribute('title')).toBe('A: a');
  } finally { mount.unmount(); }
});
