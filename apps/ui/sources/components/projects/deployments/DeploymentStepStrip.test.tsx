import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeploymentStepV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

afterEach(() => {
  standardCleanup();
});

const { DeploymentStepStrip } = await import('./DeploymentStepStrip');

const STEPS: readonly DeploymentStepV1[] = [
  { id: 'clone', label: 'Clone', state: 'succeeded', durationMs: 4000 },
  { id: 'build', label: 'Build', state: 'running' },
  { id: 'deploy', label: 'Deploy', state: 'pending' },
];

describe('DeploymentStepStrip on a phone (R8 D3)', () => {
  it('names every step under its own glyph, so a done step never reads as the current one', async () => {
    const screen = await renderScreen(
      <DeploymentStepStrip
        variant="full"
        narrow
        steps={STEPS}
        testID="strip"
      />,
    );
    try {
      for (const step of STEPS) {
        const track = screen.findByTestId(`strip.${step.id}`);
        expect(track).not.toBeNull();
        const texts = track!
          .findAll((node) => typeof node.props?.children === 'string')
          .map((node) => node.props.children as string);
        // Each track carries its own name, and only its own.
        const names = new Set(texts.filter((text) => STEPS.some((other) => other.label === text)));
        expect([...names]).toEqual([step.label]);
      }
    } finally {
      await screen.unmount();
    }
  });
});
