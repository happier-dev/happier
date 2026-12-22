import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { CollectionSpaceForm } from './CollectionSpaceForm';

it('saves the shared icon a person chooses in the space form', async () => {
  const onSubmit = vi.fn();
  const screen = await renderScreen(
    <CollectionSpaceForm
      mode="create"
      initial={{ name: 'Team work', icon: { kind: 'icon', name: 'list' }, includeNeedsYouEverywhere: false }}
      suggestedIcons={[]}
      summary={[]}
      testIDPrefix="space"
      onSubmit={onSubmit}
      onCancel={() => {}}
    />,
  );
  await screen.pressByTestIdAsync('space-icon:icon:bug');
  expect(screen.findByTestId('space-icon:icon:bug')?.props.accessibilityState.checked).toBe(true);
  await screen.pressByTestIdAsync('space-submit');
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ icon: { kind: 'icon', name: 'bug' } }));
  await screen.unmount();
});
