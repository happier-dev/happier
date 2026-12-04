import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { DeployFlowSceneModal, parseDeployFlowScene } = await import('./DeployFlowSceneSpecimen');

afterEach(async () => {
  await standardCleanup();
});

describe('DeployFlowSceneSpecimen', () => {
  it('parses all supported deploy flow scenes and defaults unknown values to f-c1', () => {
    expect(parseDeployFlowScene(undefined)).toBe('f-c1');
    expect(parseDeployFlowScene('unknown')).toBe('f-c1');
    for (const scene of ['f-c1', 'f-d1', 'f-e1', 'f-e3', 'f-e6', 'f-e7', 'f-e9', 'f-e12', 'f-e14', 'f-e15', 'f-e16'] as const) {
      expect(parseDeployFlowScene(scene)).toBe(scene);
    }
  });

  it('mounts f-c1 and f-e12 inside ModalCardFrame chrome with question header and footer', async () => {
    const setChrome = vi.fn();
    const where = await renderScreen(
      <DeployFlowSceneModal scene="f-c1" onClose={vi.fn()} setChrome={setChrome} />,
    );
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-c1',
      title: 'Where should storefront run?',
    }));
    await where.unmount();

    setChrome.mockClear();
    const partial = await renderScreen(
      <DeployFlowSceneModal scene="f-e12" onClose={vi.fn()} setChrome={setChrome} />,
    );
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-e12',
      title: 'Couldn’t deploy storefront',
    }));
    expect(partial.findByTestId('deploy-scene.partial')).not.toBeNull();
    expect(partial.getTextContent()).toContain('Vercel');
    expect(partial.getTextContent()).toContain('storefront');
  });

  it('mounts f-e1, f-e3, f-e6, f-e7, f-e9, f-e14, f-e15, f-e16 with real DeploymentFirstDeployCardView inside ModalCardFrame chrome', async () => {
    for (const scene of ['f-e1', 'f-e3', 'f-e6', 'f-e7', 'f-e9', 'f-e14', 'f-e15', 'f-e16'] as const) {
      const setChrome = vi.fn();
      const screen = await renderScreen(
        <DeployFlowSceneModal scene={scene} onClose={vi.fn()} setChrome={setChrome} />,
      );
      expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'card',
        header: 'question',
        screenKey: scene,
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
      }));
      await screen.unmount();
    }
  });
});
