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

it('says an unreachable Home under its address in the corner, with its retry', async () => {
  const onPress = vi.fn();
  const onStatusAction = vi.fn();
  const screen = await renderScreen(
    <WorkflowPanel variant="desktop" isWelcomeStep transitionKey="welcome">
      <HomeDoor
        door={{
          testID: 'welcome-self-hosting',
          label: 'home.example.test',
          onPress,
          onStatusAction,
          status: {
            testID: 'welcome-auth-blocked',
            kind: 'unavailable',
            title: 'Can’t reach Home',
            action: { testID: 'welcome-auth-blocked-retry', label: 'Retry' },
          },
        }}
      />
    </WorkflowPanel>,
  );
  const corner = screen.findByTestId('unauth-shell-corner');
  expect(
    corner?.findAll((node) => node.props.testID === 'welcome-auth-blocked')
      .length,
  ).toBeGreaterThan(0);

  await screen.pressByTestIdAsync('welcome-auth-blocked-retry');
  expect(onStatusAction).toHaveBeenCalledWith('welcome-auth-blocked-retry');
  await screen.pressByTestIdAsync('welcome-self-hosting');
  expect(onPress).toHaveBeenCalledTimes(1);
});
