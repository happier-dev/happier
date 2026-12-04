import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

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

  it('mounts f-c1 with the primary Where radio target list and f-d1 without crashing on lifetime.onRetire', async () => {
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
    const whereText = where.getTextContent();
    expect(whereText).toContain('A machine you have');
    expect(whereText).toContain('Last used');
    expect(whereText).toContain('vps-1');
    expect(whereText).toContain('Online');
    expect(whereText).toContain('A new server');
    expect(whereText).toContain('Your own server');
    expect(whereText).toContain('Vercel');
    expect(whereText).toContain('Cloudflare Workers');
    expect(whereText).toContain('Railway');
    expect(whereText).toContain('Compare plans');
    expect(whereText).toContain('More platforms');
    await where.unmount();

    setChrome.mockClear();
    const setup = await renderScreen(
      <DeployFlowSceneModal scene="f-d1" onClose={vi.fn()} setChrome={setChrome} />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-d1',
    }));
    const lastChrome = setChrome.mock.calls.at(-1)?.[0];
    const footerChildren = React.Children.toArray(lastChrome?.footer?.props?.children);
    const primaryButton = footerChildren[0] as React.ReactElement<{ title?: string; disabled?: boolean }> | undefined;
    expect(primaryButton?.props?.title).toBe('Deploy');
    expect(primaryButton?.props?.disabled).toBe(false);
    const setupText = setup.getTextContent();
    expect(setupText).not.toContain('Needs an online Machine to continue');
    expect(setupText).not.toContain('fathom/storefront');
    expect(setupText).toContain('Railpack');
    expect(setupText).toContain('Railpack found Next.js 15');
    expect(setupText).toContain('More build settings');
    expect(setup.findByTestId('project-deployments.draft.pair.build')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.railpack')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.railpack.moreSettings')).not.toBeNull();
    await setup.unmount();
  });

  it('mounts f-e12 framed in ModalCardFrame without duplicate header or footer and with all three error lines tinted', async () => {
    const setChrome = vi.fn();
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
    expect(partial.findByTestId('deploy-scene.partial.title')).toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.footer')).toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.log.error.1')).not.toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.log.error.2')).not.toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.log.error.3')).not.toBeNull();
    expect(partial.getTextContent()).toContain('Created on Vercel');
    expect(partial.getTextContent()).toContain('Saved in Happier');
    expect(partial.getTextContent()).toContain('Stays until');
    await partial.unmount();
  });

  it('mounts f-e1, f-e3, f-e6, f-e7, f-e9 without duplicate inner header and with real log lines', async () => {
    const cases: ReadonlyArray<Readonly<{ scene: 'f-e1' | 'f-e3' | 'f-e6' | 'f-e7' | 'f-e9'; expectedLog: string }>> = [
      { scene: 'f-e1', expectedLog: 'Compiled successfully in 16.9s' },
      { scene: 'f-e3', expectedLog: 'Cancel requested by you' },
      { scene: 'f-e6', expectedLog: 'connection to vps-ams lost' },
      { scene: 'f-e7', expectedLog: 'Running "vercel build"' },
      { scene: 'f-e9', expectedLog: 'Health: database unreachable' },
    ];
    for (const entry of cases) {
      const setChrome = vi.fn();
      const screen = await renderScreen(
        <DeployFlowSceneModal scene={entry.scene} onClose={vi.fn()} setChrome={setChrome} />,
      );
      await act(async () => {
        await vi.waitFor(() => {
          expect(screen.getTextContent()).toContain(entry.expectedLog);
        }, { timeout: 10_000 });
      });
      expect(screen.findByTestId('project-deployments.environment.run.title')).toBeNull();
      expect(screen.getTextContent()).not.toContain('Waiting for more output');
      expect(screen.getTextContent()).not.toContain('Nothing changed.');
      await screen.unmount();
    }
  });

  it('mounts f-e14, f-e15, f-e16 with populated live URL / DNS pending and Version, Commit, Deployed facts', async () => {
    const live = await renderScreen(
      <DeployFlowSceneModal scene="f-e14" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(live.getTextContent()).toContain('storefront-fathom.vercel.app');
      }, { timeout: 10_000 });
    });
    const liveText = live.getTextContent();
    expect(liveText).toContain('b81e0d4');
    expect(liveText).toContain('fix(api): retry the Stripe webhook once');
    expect(liveText).toContain('took 2 min');
    expect(liveText).not.toContain('Serving now');
    await live.unmount();

    const noAddress = await renderScreen(
      <DeployFlowSceneModal scene="f-e15" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(noAddress.getTextContent()).toContain('b81e0d4');
      }, { timeout: 10_000 });
    });
    const noAddressText = noAddress.getTextContent();
    expect(noAddressText).toContain('vps-ams');
    expect(noAddressText).toContain('Add an address');
    expect(noAddressText).toContain('fix(api): retry the Stripe webhook once');
    expect(noAddressText).toContain('took 3 min');
    await noAddress.unmount();

    const dnsPending = await renderScreen(
      <DeployFlowSceneModal scene="f-e16" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(dnsPending.getTextContent()).toContain('shop.fathom.dev');
      }, { timeout: 10_000 });
    });
    const dnsText = dnsPending.getTextContent();
    expect(dnsText).toContain('storefront-fathom.vercel.app');
    expect(dnsText).toContain('DNS pending');
    expect(dnsText).toContain('Check again');
    expect(dnsText).toContain('b81e0d4');
    expect(dnsText).toContain('fix(api): retry the Stripe webhook once');
    await dnsPending.unmount();
  });
});
