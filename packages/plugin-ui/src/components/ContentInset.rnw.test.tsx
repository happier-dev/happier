import { Text, View } from 'react-native';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { HappierColumnEdgeContext } from '../presentation/layout/columnEdge.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { ContentInset } from './index.public.js';

describe('ContentInset text anatomy', () => {
  it.each([0, HAPPIER_PAGE_METRICS.sheetInsetPx, HAPPIER_PAGE_METRICS.pageTextInsetPx])(
    'places prose on the text edge while preserving the %s px fill edge and nested content',
    (columnEdgePx) => {
      const mount = mountThroughReactNativeWeb(
        <View testID="column" style={{ paddingHorizontal: columnEdgePx }}>
          <HappierColumnEdgeContext.Provider value={columnEdgePx}>
            <View testID="fill" />
            <ContentInset>
              <Text testID="prose">Statement statistics explain the cost of each query.</Text>
              <ContentInset><Text testID="nested">Open the Console to investigate.</Text></ContentInset>
            </ContentInset>
          </HappierColumnEdgeContext.Provider>
        </View>,
      );
      onTestFinished(() => mount.unmount());
      const inset = (testID: string) => {
        let total = 0;
        for (let node = mount.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
          node && node !== mount.container; node = node.parentElement) {
          total += Number.parseFloat(getComputedStyle(node).paddingLeft) || 0;
        }
        return total;
      };
      expect(inset('fill')).toBe(columnEdgePx);
      expect(inset('prose')).toBe(HAPPIER_PAGE_METRICS.pageTextInsetPx);
      expect(inset('nested')).toBe(inset('prose'));
    },
  );
});
