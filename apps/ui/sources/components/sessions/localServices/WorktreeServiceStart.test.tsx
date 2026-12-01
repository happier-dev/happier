import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import type { IModal } from '@/modal/types';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';

const modalSpies = vi.hoisted(() => ({
  confirm: vi.fn<IModal['confirm']>(async () => true),
  alert: vi.fn<IModal['alert']>(),
}));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({
    spies: { confirm: modalSpies.confirm, alert: modalSpies.alert },
  }).module;
});

import { PluginUiHostPresentationScope } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { WorktreeServiceStartControl } from './WorktreeServiceStart';

/** The database page mounts this control inside a plugin surface, which carries the Happier UI environment. */
function InPluginPage(props: Readonly<{ children: React.ReactNode }>) {
    return (
        <PluginUiHostPresentationScope
            environment={projectHappierUiEnvironment(createSurfaceContextFixture())}
            presentationHost={{ renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null }}>
            {props.children}
        </PluginUiHostPresentationScope>
    );
}

function stoppedCapture(
  overrides: Partial<LocalServiceLaunchTarget> = {},
): LocalServiceLaunchTarget {
  return {
    id: 'project-service:capture',
    source: 'managed_service',
    machineId: 'machine-a',
    title: 'capture',
    confidence: 'high',
    state: 'unavailable',
    unavailableReason: 'launch_unavailable',
    serviceState: 'stopped',
    actions: ['start'],
    sourceClass: {
      kind: 'managed_service',
      managedServiceId: 'project-service:capture',
    },
    ...overrides,
  } as LocalServiceLaunchTarget;
}

const running = stoppedCapture({
  state: 'available',
  serviceState: 'running',
  unavailableReason: undefined,
  actions: ['manage'],
});

describe('WorktreeServiceStartControl', () => {
  it('keeps a Start whose acknowledgement was lost on the page, and settles it when the dev server is seen running', async () => {
    const start = vi.fn(async () => ({
      ok: false,
      errorCode: 'action_outcome_unknown',
      error: 'action_outcome_unknown',
    }));
    const screen = await renderScreen(
      <InPluginPage>
        <WorktreeServiceStartControl service={stoppedCapture()} start={start} />
      </InPluginPage>,
    );
    await pressTestInstanceAsync(
      screen.findByTestId('database-service-start'),
      'database-service-start',
    );
    // The Services row's own contract: no dialog over the page, the outcome read in place, Start withheld.
    expect(modalSpies.alert).not.toHaveBeenCalled();
    expect(
      screen.findByTestId('database-service-start-failure'),
    ).not.toBeNull();
    expect(screen.findByTestId('database-service-start')).toBeNull();
    await screen.update(
      <InPluginPage>
        <WorktreeServiceStartControl service={running} start={start} />
      </InPluginPage>,
    );
    expect(screen.findByTestId('database-service-start-failure')).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps Start in place and busy while the dev server starts, and withdraws it once it runs', async () => {
    const start = vi.fn(async () => ({ ok: true }));
    // The launcher feed reports the start in progress: Start is no longer offered, the service is starting.
    const starting = stoppedCapture({ state: 'starting', serviceState: 'starting', unavailableReason: undefined, actions: [] });
    const screen = await renderScreen(
      <InPluginPage>
        <WorktreeServiceStartControl service={starting} start={start} />
      </InPluginPage>,
    );
    expect(screen.findByTestId('database-service-start')).not.toBeNull();
    expect(screen.findByTestId('database-service-start-spinner')).not.toBeNull();
    await screen.update(
      <InPluginPage>
        <WorktreeServiceStartControl service={running} start={start} />
      </InPluginPage>,
    );
    expect(screen.findByTestId('database-service-start')).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });
});
