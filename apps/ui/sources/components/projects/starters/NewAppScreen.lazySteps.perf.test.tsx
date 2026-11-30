import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

const loaded = vi.hoisted(() => ({
  deploySteps: 0,
  autoStep: 0,
  autoAdjust: 0,
  makingSteps: 0,
  storeAppChooseModal: 0,
}));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

vi.mock('./NewAppDeploySteps', () => {
  loaded.deploySteps += 1;
  return {
    NewAppDeploySteps: () => React.createElement('View', { testID: 'lazy.NewAppDeploySteps' }),
    NewAppDeploySummary: () => React.createElement('View', { testID: 'lazy.NewAppDeploySummary' }),
  };
});
vi.mock('./auto/NewAppAutoStep', () => {
  loaded.autoStep += 1;
  return {
    NewAppAutoStep: () => React.createElement('View', { testID: 'lazy.NewAppAutoStep' }),
  };
});
vi.mock('./auto/NewAppAutoAdjust', () => {
  loaded.autoAdjust += 1;
  return {
    NewAppAutoAdjust: () => React.createElement('View', { testID: 'lazy.NewAppAutoAdjust' }),
  };
});
vi.mock('./NewAppMakingSteps', () => {
  loaded.makingSteps += 1;
  return {
    NewAppMakingSteps: () => React.createElement('View', { testID: 'lazy.NewAppMakingSteps' }),
  };
});
vi.mock('@/components/store/StoreAppChooseModal', () => {
  loaded.storeAppChooseModal += 1;
  return {
    openStoreAppChooseModal: vi.fn(),
  };
});

const { NewAppScreen } = await import('./NewAppScreen');

describe('NewAppScreen lazy step splitting (F2)', () => {
  afterEach(async () => {
    await standardCleanup();
  });

  it('does not eagerly load closed steps or the catalog chooser modal on the start step', async () => {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);

    expect(loaded.deploySteps, 'NewAppDeploySteps must stay lazy on start step').toBe(0);
    expect(loaded.autoStep, 'NewAppAutoStep must stay lazy on start step').toBe(0);
    expect(loaded.autoAdjust, 'NewAppAutoAdjust must stay lazy on start step').toBe(0);
    expect(loaded.makingSteps, 'NewAppMakingSteps must stay lazy on start step').toBe(0);
    expect(loaded.storeAppChooseModal, 'StoreAppChooseModal must stay lazy until Browse catalog is pressed').toBe(0);

    await screen.unmount();
  });

  it('loads NewAppAutoStep on demand when opening the describe step while keeping other closed steps unloaded', async () => {
    const screen = await renderScreen(<NewAppScreen startOn="describe" onClose={() => {}} />);

    await vi.waitFor(() => {
      expect(screen.findByTestId('lazy.NewAppAutoStep')).not.toBeNull();
    });

    expect(loaded.autoStep).toBe(1);
    expect(loaded.deploySteps).toBe(0);
    expect(loaded.autoAdjust).toBe(0);
    expect(loaded.makingSteps).toBe(0);
    expect(loaded.storeAppChooseModal).toBe(0);

    await screen.unmount();
  });
});
