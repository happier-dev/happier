import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SelectionList } from '../SelectionList';
import type { SelectionListOptionPresentation, SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

// The composer Section picker: a "No section" row, the titled Sections, then the untitled "New section…" action.
const rootStep: SelectionListStep = {
  id: 'root',
  sections: [
    { kind: 'static', id: 'none', options: [{ id: 'none', label: 'No section' }] },
    { kind: 'static', id: 'sections', title: 'Sections', options: [{ id: 'a', label: 'Release' }, { id: 'b', label: 'Reviews' }] },
    { kind: 'static', id: 'actions', options: [{ id: 'new', label: 'New section…' }] },
  ],
};

async function separatorSections(optionPresentation: SelectionListOptionPresentation) {
  const screen = await renderScreen(
    <SelectionList
      rootStep={rootStep}
      onSelect={vi.fn()}
      onRequestClose={vi.fn()}
      disableTransitions
      testID="sl"
      optionPresentation={optionPresentation}
    />,
  );
  return screen
    .findAll((node) => typeof node.type === 'string' && String(node.props.testID ?? '').endsWith(':group-separator'))
    .map((node) => String(node.props.testID));
}

describe('SelectionList menu group separator', () => {
  it('parts an untitled group that follows another with the menu hairline, and nothing else in a menu', async () => {
    expect(await separatorSections('menu')).toEqual(['sl:section:actions:header:group-separator']);
  });

  it('leaves other presentations as they were', async () => {
    expect(await separatorSections('row')).toEqual([]);
  });
});
