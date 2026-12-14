import * as React from 'react';
import { Dimensions } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { ReviewStartSubject, type ReviewStartSubjectValue } from './ReviewStartSubject';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

afterEach(() => { vi.restoreAllMocks(); });

function Harness(): React.ReactElement {
  const [value, setValue] = React.useState<ReviewStartSubjectValue>('uncommitted');
  return <ReviewStartSubject options={['committed', 'uncommitted', 'all']} branch={{ head: null }} value={value} onChange={setValue} />;
}

it.each([
  [390, true],
  [1440, false],
] as const)('at %s px the subject folds to its chosen row on a phone, and the choice opens the areas (lab start-* phone)', async (width, phone) => {
  vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
  const screen = await renderScreen(<Harness />);
  try {
    const areas = () => ['committed', 'uncommitted', 'all', 'branch']
      .filter(id => screen.findByTestId(`review-start-subject:${id}`) !== null);
    if (!phone) {
      expect(areas()).toEqual(['committed', 'uncommitted', 'all', 'branch']);
      return;
    }
    // Folded: one row says the chosen area, and no other area takes the phone's first screen.
    expect(areas()).toEqual([]);
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectPending'));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.start.subjectStaged'));
    await screen.pressByTestIdAsync('review-start-subject:chosen');
    expect(areas()).toEqual(['committed', 'uncommitted', 'all', 'branch']);
    // Choosing folds it again, now saying the new area.
    await screen.pressByTestIdAsync('review-start-subject:all');
    expect(areas()).toEqual([]);
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectAll'));
    // Keeping the area it already has folds it too: touch has no Back here.
    await screen.pressByTestIdAsync('review-start-subject:chosen');
    expect(areas()).toEqual(['committed', 'uncommitted', 'all', 'branch']);
    await screen.pressByTestIdAsync('review-start-subject:all');
    expect(areas()).toEqual([]);
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectAll'));
  } finally {
    await screen.unmount();
  }
});
