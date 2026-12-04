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

const { DeploymentStepStrip, formatActiveStepElapsed, formatStepDuration, normalizeCancelledSteps } = await import('./DeploymentStepStrip');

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

  it('renders numbered circles (deploy-flow-final-1203 .ns.under) with numeral/!/check, durations when wide, and dimmed cancelled state', async () => {
    const steps: readonly DeploymentStepV1[] = [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4000 },
      { id: 'build', label: 'Build', state: 'running', durationMs: 52000 },
      { id: 'migrate', label: 'Migrate', state: 'failed' },
      { id: 'route', label: 'Route', state: 'cancelled' },
    ];
    const screen = await renderScreen(
      <DeploymentStepStrip variant="full" steps={steps} testID="strip" dimmed />,
    );
    try {
      expect(screen.findByTestId('strip.sync.badge')).not.toBeNull();
      const badgeTexts = (id: string) =>
        screen.findByTestId(`strip.${id}.badge`)!
          .findAll((node) => typeof node.props?.children === 'string')
          .map((node) => node.props.children as string);
      expect(badgeTexts('build')).toContain('2');
      expect(badgeTexts('migrate')).toContain('!');
      expect(badgeTexts('route')).toContain('4');
      // Wide renders durations; narrow omits them.
      const syncTexts = screen.findByTestId('strip.sync')!
        .findAll((node) => typeof node.props?.children === 'string')
        .map((node) => node.props.children as string);
      expect(syncTexts).toContain('4s');
      // Active running step renders m:ss ("0:52") under its label (Fix 4).
      const buildTexts = screen.findByTestId('strip.build')!
        .findAll((node) => typeof node.props?.children === 'string')
        .map((node) => node.props.children as string);
      expect(buildTexts).toContain('0:52');
    } finally {
      await screen.unmount();
    }
  });

  it('formats short completed step durations (< 10s) as "4s"/"6s" and active/terminal or >= 10s durations as m:ss (Fix 7)', async () => {
    expect(formatStepDuration(4_000)).toBe('4s');
    expect(formatStepDuration(6_000)).toBe('6s');
    expect(formatStepDuration(41_000)).toBe('0:41');
    expect(formatStepDuration(45_000)).toBe('0:45');
    expect(formatStepDuration(58_000)).toBe('0:58');
    expect(formatStepDuration(62_000)).toBe('1:02');
    expect(formatActiveStepElapsed(41_000)).toBe('0:41');
    const steps: readonly DeploymentStepV1[] = [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'failed', durationMs: 45_000 },
      { id: 'cancel', label: 'Cancel', state: 'cancelled', durationMs: 58_000 },
      { id: 'run', label: 'Run', state: 'running', durationMs: 41_000 },
    ];
    const screen = await renderScreen(
      <DeploymentStepStrip variant="full" steps={steps} testID="strip" />,
    );
    try {
      expect(screen.findByTestId('strip.sync.duration')?.props.children).toBe('4s');
      expect(screen.findByTestId('strip.build.duration')?.props.children).toBe('0:45');
      expect(screen.findByTestId('strip.cancel.duration')?.props.children).toBe('0:58');
      expect(screen.findByTestId('strip.run.duration')?.props.children).toBe('0:41');
      // Cancelled step label has no line-through decoration (Fix 7).
      const cancelLabel = screen.findByTestId('strip.cancel')!
        .findAll((node) => node.props?.children === 'Cancel')[0];
      const flatStyle = [cancelLabel?.props?.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(flatStyle.some((part) => part.textDecorationLine === 'line-through')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('normalizes steps after a cancelled step to pending and numbered without duration (Fix 10)', () => {
    const raw: readonly DeploymentStepV1[] = [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'cancelled', durationMs: 58_000 },
      { id: 'start', label: 'Start', state: 'succeeded', durationMs: 0 },
      { id: 'route', label: 'Route', state: 'succeeded', durationMs: 0 },
    ];
    expect(normalizeCancelledSteps(raw)).toEqual([
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'cancelled', durationMs: 58_000 },
      { id: 'start', label: 'Start', state: 'pending' },
      { id: 'route', label: 'Route', state: 'pending' },
    ]);
  });
});

describe('DeploymentStepStrip dots (a run surface on a phone, machine-pick-1204 t-running-390)', () => {
  const texts = (node: { findAll: (predicate: (n: { props?: { children?: unknown } }) => boolean) => Array<{ props: { children: unknown } }> }) =>
    node.findAll((n) => typeof n.props?.children === 'string').map((n) => n.props.children as string);

  it('draws one dot per step and names only the step being waited on, with its time', async () => {
    const steps: readonly DeploymentStepV1[] = [
      { id: 'create', label: 'Create machine', state: 'succeeded', durationMs: 6_000 },
      { id: 'install', label: 'Install Happier', state: 'running', durationMs: 9_000 },
      { id: 'setup', label: 'Set up', state: 'pending' },
      { id: 'ready', label: 'Ready', state: 'pending' },
    ];
    const screen = await renderScreen(<DeploymentStepStrip variant="dots" steps={steps} testID="strip" />);
    try {
      for (const step of steps) expect(screen.findByTestId(`strip.${step.id}.dot`)).not.toBeNull();
      const caption = texts(screen.findByTestId('strip.caption')!).join('');
      expect(caption).toBe('Install Happier · 0:09');
      // The other steps are dots only: no other name is drawn.
      expect(texts(screen.findByTestId('strip')!).filter((text) => steps.some((step) => step.label === text))).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('names a failed step with its time, so the failure reads on the strip and not only in the cause', async () => {
    const steps: readonly DeploymentStepV1[] = [
      { id: 'create', label: 'Create machine', state: 'failed', durationMs: 4_000 },
      { id: 'install', label: 'Install Happier', state: 'pending' },
    ];
    const screen = await renderScreen(<DeploymentStepStrip variant="dots" steps={steps} testID="strip" />);
    try {
      expect(texts(screen.findByTestId('strip.caption')!).join('')).toBe('Create machine · 0:04');
      expect(screen.findByTestId('strip.create.dot')?.props.accessibilityLabel).toContain('Create machine');
    } finally {
      await screen.unmount();
    }
  });
});
