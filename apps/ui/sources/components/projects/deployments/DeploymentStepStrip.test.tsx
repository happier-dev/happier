import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeploymentStepV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import type { ReactTestInstance } from 'react-test-renderer';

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

const { t } = await import('@/text');
const { DeploymentStepStrip, formatActiveStepElapsed, normalizeCancelledSteps } = await import('./DeploymentStepStrip');

const STEPS: readonly DeploymentStepV1[] = [
  { id: 'clone', label: 'Clone', state: 'succeeded', durationMs: 4000 },
  { id: 'build', label: 'Build', state: 'running' },
  { id: 'deploy', label: 'Deploy', state: 'pending' },
];

describe('DeploymentStepStrip in full', () => {
  it('names every step under its own glyph, so a done step never reads as the current one', async () => {
    const screen = await renderScreen(
      <DeploymentStepStrip
        variant="full"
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
      const syncTexts = screen.findByTestId('strip.sync')!
        .findAll((node) => typeof node.props?.children === 'string')
        .map((node) => node.props.children as string);
      expect(syncTexts).toContain('4s');
      // Running and settled steps share the same duration format.
      const buildTexts = screen.findByTestId('strip.build')!
        .findAll((node) => typeof node.props?.children === 'string')
        .map((node) => node.props.children as string);
      expect(buildTexts).toContain('52s');
    } finally {
      await screen.unmount();
    }
  });

  it('uses seconds below a minute and m:ss from one minute (UI SYSTEM ORCH 2026-12-05)', async () => {
    expect(formatActiveStepElapsed(4_000)).toBe('4s');
    expect(formatActiveStepElapsed(41_000)).toBe('41s');
    expect(formatActiveStepElapsed(59_999)).toBe('59s');
    expect(formatActiveStepElapsed(60_000)).toBe('1:00');
    expect(formatActiveStepElapsed(65_000)).toBe('1:05');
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
      expect(screen.findByTestId('strip.build.duration')?.props.children).toBe('45s');
      expect(screen.findByTestId('strip.cancel.duration')?.props.children).toBe('58s');
      expect(screen.findByTestId('strip.run.duration')?.props.children).toBe('41s');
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
  const texts = (node: ReactTestInstance) =>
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
      expect(caption).toBe('Install Happier · 9s');
      // The other steps are dots only: no other name is drawn.
      expect(texts(screen.findByTestId('strip')!).filter((text) => steps.some((step) => step.label === text))).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('names the step a canceled run stopped at, and a finished run\'s step that was skipped (R6-LIVE D-4, D-5)', async () => {
    const stopped = await renderScreen(<DeploymentStepStrip variant="dots" dimmed testID="strip" steps={[
      { id: 'pull', label: 'Acquire images', state: 'cancelled', durationMs: 26_000 },
      { id: 'start', label: 'Start containers', state: 'pending' },
    ]} />);
    expect(texts(stopped.findByTestId('strip.caption')!).join('')).toBe('Acquire images · 26s');
    await stopped.unmount();
    const steps: readonly DeploymentStepV1[] = [
      { id: 'start', label: 'Start containers', state: 'succeeded', durationMs: 2_000 },
      { id: 'health', label: 'Check health', state: 'skipped' },
    ];
    const skipped = t('projects.deployments.stateSkipped');
    const dots = await renderScreen(<DeploymentStepStrip variant="dots" testID="strip" steps={steps} />);
    expect(texts(dots.findByTestId('strip.caption')!).join('')).toBe(`Check health · ${skipped}`);
    await dots.unmount();
    const full = await renderScreen(<DeploymentStepStrip variant="full" testID="strip" steps={steps} />);
    // A step that did not apply is said, never numbered like one still to come.
    expect(texts(full.findByTestId('strip.health.badge')!)).toEqual([]);
    expect(full.findByTestId('strip.health.skipped')?.props.children).toBe(skipped);
    await full.unmount();
  });

  it('names a failed step with its time, so the failure reads on the strip and not only in the cause', async () => {
    const steps: readonly DeploymentStepV1[] = [
      { id: 'create', label: 'Create machine', state: 'failed', durationMs: 4_000 },
      { id: 'install', label: 'Install Happier', state: 'pending' },
    ];
    const screen = await renderScreen(<DeploymentStepStrip variant="dots" steps={steps} testID="strip" />);
    try {
      expect(texts(screen.findByTestId('strip.caption')!).join('')).toBe('Create machine · 4s');
      expect(screen.findByTestId('strip.create.dot')?.props.accessibilityLabel).toContain('Create machine');
    } finally {
      await screen.unmount();
    }
  });
});
