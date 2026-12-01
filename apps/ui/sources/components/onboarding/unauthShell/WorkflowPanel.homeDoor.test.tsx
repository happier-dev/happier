import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { useShellCornerDoor, type ShellCornerDoor } from './shellCorner';
import { WorkflowPanel } from './WorkflowPanel';

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key: string) => key });
});

afterEach(() => standardCleanup());

function HomeDoor(props: { door: ShellCornerDoor }) {
  useShellCornerDoor(props.door);
  return null;
}

it('draws the Home door in the corner as its address alone, opening the Home choice', async () => {
  const onPress = vi.fn();
  const screen = await renderScreen(
    <WorkflowPanel variant="desktop" isWelcomeStep transitionKey="welcome">
      <HomeDoor door={{ testID: 'welcome-self-hosting', label: 'home.example.test', onPress }} />
    </WorkflowPanel>,
  );
  const corner = screen.findByTestId('unauth-shell-corner');
  expect(corner?.findAll((node) => node.props.testID === 'welcome-self-hosting').length).toBeGreaterThan(0);
  await screen.pressByTestIdAsync('welcome-self-hosting');
  expect(onPress).toHaveBeenCalledTimes(1);
});
