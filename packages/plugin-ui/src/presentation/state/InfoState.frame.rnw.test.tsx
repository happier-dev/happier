import { Text, View } from 'react-native';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierColumnEdgeContext } from '../layout/columnEdge.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierInfoState, HappierInfoTile, HappierSurfaceStateFrame, type HappierStateSize } from './InfoState.js';

describe('HappierSurfaceStateFrame', () => {
  it.each<HappierStateSize | undefined>(['pane', 'details', 'page', 'phone', undefined])('keeps %s state copy and actions on one text edge inside a padded column', (size) => {
    const columnEdgePx = HAPPIER_PAGE_METRICS.sheetInsetPx;
    const view = mountThroughReactNativeWeb(
      <View testID="column" style={{ paddingHorizontal: columnEdgePx }}>
        <HappierColumnEdgeContext.Provider value={columnEdgePx}>
          <HappierSurfaceStateFrame testID="state" size={size} placement="start">
            <HappierInfoState size={size} action={<View testID="action" />}>
              <HappierInfoTile size={size} description={<Text testID="copy">Enable statistics to see the database's queries.</Text>} />
            </HappierInfoState>
          </HappierSurfaceStateFrame>
        </HappierColumnEdgeContext.Provider>
      </View>,
    );
    onTestFinished(() => view.unmount());
    const column = view.container.querySelector<HTMLElement>('[data-testid="column"]')!;
    const inset = (testID: string) => {
      let total = 0;
      let element = view.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
      while (element !== column.parentElement) {
        total += Number.parseFloat(getComputedStyle(element).paddingLeft) || 0;
        element = element.parentElement!;
      }
      return total;
    };
    expect(inset('copy')).toBe(HAPPIER_PAGE_METRICS.pageTextInsetPx);
    expect(inset('action')).toBe(HAPPIER_PAGE_METRICS.pageTextInsetPx);
  });

  it('gives an unsized card a definite width (its frame, up to the measure), so its words wrap inside the screen (L4)', () => {
    // A centred card with no width shrink-wrapped its words: on iOS a long description laid out at its natural
    // width (up to 560) and spilled past both screen edges (Companion empty state, the sign-in continuation card;
    // PHONE-GEOMETRY-1110 L4).
    const view = mountThroughReactNativeWeb(
      <HappierSurfaceStateFrame testID="state">
        <Text>
          Pair a companion to see what it is doing, from any device you sign in
          on.
        </Text>
      </HappierSurfaceStateFrame>,
    );
    onTestFinished(() => view.unmount());
    const card = view.container.querySelector<HTMLElement>(
      '[data-testid="state-card"]',
    )!;
    expect(card.style.width).toBe('100%');
    expect(card.style.maxWidth).toBe('560px');
  });
});
