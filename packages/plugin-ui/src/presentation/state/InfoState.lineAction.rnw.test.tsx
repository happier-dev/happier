import { Text } from 'react-native';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HAPPIER_STATE_LINE_METRICS, HappierStateLine } from './InfoState.js';

// At Android's 2.0 font size the Session list's "Retry" under "Some Homes are unavailable" was cut in half: the box
// around a line's recovery was pinned to one meta line (16 pt), so the larger label was clipped inside it and a person
// with large text could not reach the recovery. The box keeps one text line as its floor and grows with its words.
describe('a state line recovery at a large text size', () => {
  it('is never shorter than its label, after its sentence or on the line end', () => {
    const view = mountThroughReactNativeWeb(
      <>
        <HappierStateLine
          actionPlacement="after"
          action={<Text testID="after-label">Retry</Text>}
        >
          <Text>Some Homes are unavailable</Text>
        </HappierStateLine>
        <HappierStateLine action={<Text testID="trailing-label">Retry</Text>}>
          <Text>Couldn't load</Text>
        </HappierStateLine>
      </>,
    );
    onTestFinished(() => view.unmount());
    for (const testID of ['after-label', 'trailing-label']) {
      const box = view.container.querySelector<HTMLElement>(
        `[data-testid="${testID}"]`,
      )!.parentElement!;
      expect(box.style.height, testID).toBe('');
      expect(box.style.minHeight, testID).toBe(
        `${HAPPIER_STATE_LINE_METRICS.text.lineHeight}px`,
      );
    }
  });
});
