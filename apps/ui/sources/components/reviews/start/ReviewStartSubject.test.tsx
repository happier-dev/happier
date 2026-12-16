import * as React from 'react';
import { Dimensions } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { ReviewStartSubject, type ReviewStartSubjectValue } from './ReviewStartSubject';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

afterEach(() => { vi.restoreAllMocks(); });

const CHANGES = {
  committed: { files: 3, added: 41, removed: 6 },
  uncommitted: { files: 9, added: 118, removed: 21 },
  all: { files: 12, added: 159, removed: 27 },
} as const;

function Harness(): React.ReactElement {
  const [value, setValue] = React.useState<ReviewStartSubjectValue>('uncommitted');
  return <ReviewStartSubject options={['committed', 'uncommitted', 'all']} branch={{ head: null }} value={value}
    changes={CHANGES} onChange={setValue} />;
}

/** The field's menu: its rows are the menu owner's to draw; the subject decides what they say. */
function subjectMenu(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'review-start-subject-field.menu')!;
}

it.each([390, 1440])('at %s px one field says what is reviewed and how much, and opens the areas (lab r16 review-subj)', async (width) => {
  vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
  const screen = await renderScreen(<Harness />);
  try {
    // At rest only the chosen area stands on the sheet, with its size; no other area takes room.
    expect(['committed', 'uncommitted', 'all', 'branch']
      .filter(id => screen.findByTestId(`review-start-subject:${id}`) !== null)).toEqual([]);
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectPending'));
    expect(screen.getTextContent()).toContain('+118 \u221221');
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.start.subjectStaged'));
    // Its press opens the areas, each with its own size, the chosen one checked.
    await screen.pressByTestIdAsync('review-start-subject-field.trigger');
    // The menu owner opens on the next frame, after the press settles.
    await vi.waitFor(() => expect(subjectMenu(screen).props.open).toBe(true));
    const menu = subjectMenu(screen);
    const items = menu.props.items as ReadonlyArray<{ id: string; checked?: boolean; rightElement?: React.ReactElement<{ children: string }> }>;
    expect(items.map(item => item.id)).toEqual(['committed', 'uncommitted', 'all', 'branch']);
    expect(items.filter(item => item.checked).map(item => item.id)).toEqual(['uncommitted']);
    expect(items.map(item => item.rightElement?.props.children ?? null)).toEqual([
      expect.stringContaining('+41 \u22126'), expect.stringContaining('+118 \u221221'), expect.stringContaining('+159 \u221227'), null]);
    // A choice closes the areas, and the field says the new one and its size.
    await act(async () => menu.props.onSelect('all'));
    expect(subjectMenu(screen).props.open).toBe(false);
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectAll'));
    expect(screen.getTextContent()).toContain('+159 \u221227');
  } finally {
    await screen.unmount();
  }
});
