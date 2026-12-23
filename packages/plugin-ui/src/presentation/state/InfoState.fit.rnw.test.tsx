import { Text, View } from 'react-native';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierSectionContentContext } from '../layout/sectionContent.js';
import {
  HAPPIER_STATE_SIZE_METRICS,
  HappierSurfaceStateFit,
  HappierSurfaceStateFrame,
} from './InfoState.js';

describe('HappierSurfaceStateFrame placement', () => {
  it('lifts a sized state in a pane, and drops the lift in a container that shrink-wraps it (a popover)', () => {
    const frame = (
      <HappierSurfaceStateFrame testID="state" size="details">
        <Text>No machines yet</Text>
      </HappierSurfaceStateFrame>
    );
    const view = mountThroughReactNativeWeb(
      <>
        <View testID="pane">{frame}</View>
        <HappierSurfaceStateFit.Provider value="content">
          <HappierSurfaceStateFrame testID="hug" size="details">
            <Text>No machines yet</Text>
          </HappierSurfaceStateFrame>
        </HappierSurfaceStateFit.Provider>
        <HappierSurfaceStateFit.Provider value="compact">
          <HappierSurfaceStateFrame testID="compact" size="details">
            <Text>No usage in this period</Text>
          </HappierSurfaceStateFrame>
        </HappierSurfaceStateFit.Provider>
        <HappierSectionContentContext.Provider value>
          <HappierSurfaceStateFrame testID="section" size="details">
            <Text>Nothing needs a look</Text>
          </HappierSurfaceStateFrame>
        </HappierSectionContentContext.Provider>
      </>,
    );
    onTestFinished(() => view.unmount());
    const padding = (testID: string) =>
      view.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!
        .style.paddingBottom;
    expect(padding('state')).toBe(
      `${24 + HAPPIER_STATE_SIZE_METRICS.details.liftPx}px`,
    );
    // The popover's room is the state's own: its space below matches the space above.
    expect(padding('hug')).toBe('24px');
    // A card's one-row room is all content: the card's own inset is its padding.
    expect(padding('compact')).toBe('0px');
    // A page section's sheet is as tall as the state in it, so it has no spare room to lift into either.
    expect(padding('section')).toBe('24px');
  });
});
