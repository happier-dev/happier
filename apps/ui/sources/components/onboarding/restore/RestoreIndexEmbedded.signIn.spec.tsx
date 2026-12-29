import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { RestoreIndexEmbedded } from './RestoreIndexEmbedded';

type ReactActEnvironmentGlobal = typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({
  current: { width: 1400, height: 900, scale: 1, fontScale: 1 },
}));
const DESKTOP = { width: 1400, height: 900, scale: 1, fontScale: 1 };
const PHONE = { width: 390, height: 844, scale: 1, fontScale: 1 };

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Platform: {
      OS: 'web',
      select: (spec: Record<string, unknown>) => spec.web ?? spec.default,
    },
    // The window is a platform boundary; each case sets the device it is on.
    useWindowDimensions: () => viewport.current,
  });
});

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('@/utils/platform/platform', () => ({
  isRunningOnMac: () => false,
}));

// The device camera is a platform boundary: each case says whether this computer has one.
const camera = vi.hoisted(() => ({ available: false }));
vi.mock('@/utils/platform/qrScannerSupport', () => ({
  isWebQrScannerSupported: () => camera.available,
  canUseCurrentDeviceQrScanner: () => camera.available,
}));

// The camera scanner and the QR display are their own owners, each with camera or pairing-transport
// boundaries beneath; this spec is about which ways the pairing-link step offers, so they render as markers.
vi.mock('@/components/account/restore/RestoreScanComputerQrView', () => ({
  RestoreScanComputerQrView: (props: { renderPairingLinkEntry?: (submit: (link: string) => Promise<boolean>) => React.ReactNode }) =>
    React.createElement('scan', null, props.renderPairingLinkEntry?.(async () => true)),
}));
vi.mock('@/components/account/restore/RestoreQrView', () => ({
  RestoreQrView: () => React.createElement('qr'),
}));

async function renderLogin(
  props: Partial<React.ComponentProps<typeof RestoreIndexEmbedded>> = {},
) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      // How the Welcome's "Login — I already use Happier" opens this step on a device that cannot scan.
      <RestoreIndexEmbedded
        entryIntent="enter_home"
        initialView="paste"
        onBack={vi.fn()}
        onOpenSecretKeyLogin={vi.fn()}
        {...props}
      />,
    );
  });
  return tree;
}

function pressable(tree: renderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(
    (node) =>
      node.props.testID === testID && typeof node.props.onPress === 'function',
  )[0];
}

describe('RestoreIndexEmbedded — the pairing-link step', () => {
  it('is one field and its primary, with the recovery key one way away on a computer', async () => {
    camera.available = false;
    viewport.current = DESKTOP;
    const openKey = vi.fn();
    const tree = await renderLogin({ onOpenSecretKeyLogin: openKey });
    try {
      const input = tree.root.findAllByProps({ testID: 'restore-pairing-link-input' });
      expect(input.length).toBeGreaterThan(0);
      expect(input.some((node) => node.props.autoFocus === true)).toBe(true);
      expect(pressable(tree, 'restore-pairing-link-submit')).toBeTruthy();
      // The key is its own step, reached from the ways row; no camera way on a computer without one.
      expect(pressable(tree, 'restore-sign-in-use-camera')).toBeUndefined();
      await act(async () => {
        pressable(tree, 'restore-open-manual')!.props.onPress();
      });
      expect(openKey).toHaveBeenCalledTimes(1);
    } finally {
      act(() => tree.unmount());
    }
  });

  it('offers the camera on a phone and focuses nothing, so the keyboard does not cover the ways', async () => {
    camera.available = true;
    viewport.current = PHONE;
    const tree = await renderLogin();
    try {
      expect(pressable(tree, 'restore-sign-in-use-camera')).toBeTruthy();
      expect(
        tree.root
          .findAllByProps({ testID: 'restore-pairing-link-input' })
          .some((node) => node.props.autoFocus === true),
      ).toBe(false);
    } finally {
      viewport.current = DESKTOP;
      act(() => tree.unmount());
    }
  });

  it('scans a QR code with the camera from the same step when there is one', async () => {
    camera.available = true;
    const tree = await renderLogin();
    try {
      await act(async () => {
        pressable(tree, 'restore-sign-in-use-camera')!.props.onPress();
      });
      expect(tree.root.findAllByType('scan' as never)).toHaveLength(1);
    } finally {
      act(() => tree.unmount());
    }
  });

  it('shows a QR code for a signed-in device to scan when this computer knows its Home', async () => {
    camera.available = false;
    const tree = await renderLogin({ reverseTargetProfileId: 'home-b' });
    try {
      await act(async () => {
        pressable(tree, 'restore-sign-in-show-qr')!.props.onPress();
      });
      expect(tree.root.findAllByType('qr' as never)).toHaveLength(1);
    } finally {
      act(() => tree.unmount());
    }
  });

  it.each([
    ['https://home.example.test', false],
    ['http://192.168.1.20:3005', true],
  ])('says why no QR code can be shown for a Home opened over HTTPS that names %s', async (canonicalServerUrl, differs) => {
    camera.available = false;
    viewport.current = DESKTOP;
    const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const { StepMotionLayer, FIRST_RUN_WORKFLOW_LAYER } = await import('@/components/ui/motion/stepMotion/StepMotionLayer');
    const { t } = await import('@/text');
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `restore-ways-${differs}`;
    setRuntimeFetch(async () => Response.json(createRootLayoutFeaturesResponse({
      capabilities: { serverIdentity: { serverIdentityId: 'srv_restore_ways' } },
      homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_restore_ways', canonicalServerUrl, revision: 1,
        endpoints: [{ kind: 'https', url: 'https://other.example.test' }] },
    })));
    const saved = await profiles.upsertServerProfile({ serverUrl: 'https://home.example.test', source: 'url' });
    await profiles.setActiveServerId(saved.id);
    let tree!: renderer.ReactTestRenderer;
    try {
      expect((await getServerFeaturesSnapshot({ serverId: saved.id, force: true })).status).toBe('ready');
      await act(async () => {
        tree = renderer.create(
          <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}>
            <RestoreIndexEmbedded entryIntent="enter_home" initialView="paste" onBack={vi.fn()} onOpenSecretKeyLogin={vi.fn()} />
          </StepMotionLayer>,
        );
      });
      const shown = JSON.stringify(tree.toJSON());
      expect(shown.includes(t('connect.requesterHomeAddressDiffersBody'))).toBe(differs);
      expect(shown.includes(t('connect.signInPairingLinkNeedsHttps'))).toBe(!differs);
    } finally {
      act(() => tree?.unmount());
      resetRuntimeFetch();
      resetServerFeaturesClientForTests();
      profiles.resetServerProfilesRuntimeForTests();
    }
  });

  it('names no Home when none is chosen yet', async () => {
    camera.available = false;
    viewport.current = DESKTOP;
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const { StepMotionLayer, FIRST_RUN_WORKFLOW_LAYER } = await import('@/components/ui/motion/stepMotion/StepMotionLayer');
    const { t } = await import('@/text');
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = 'restore-ways-no-home';
    // An alpha build names no Home of its own.
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', 'alpha');
    profiles.resetServerProfilesRuntimeForTests();
    expect(profiles.getActiveServerSnapshot().serverUrl).toBe('');
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => {
        tree = renderer.create(
          <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}>
            <RestoreIndexEmbedded entryIntent="enter_home" initialView="paste" onBack={vi.fn()} onOpenSecretKeyLogin={vi.fn()} />
          </StepMotionLayer>,
        );
      });
      const shown = JSON.stringify(tree.toJSON());
      expect(shown).toContain(t('connect.signInPairingLinkHelp'));
      expect(shown).not.toContain(t('connect.signInPairingLinkNeedsHttps'));
    } finally {
      act(() => tree?.unmount());
      vi.unstubAllEnvs();
      profiles.resetServerProfilesRuntimeForTests();
    }
  });

  it('keeps adding a Home free of an Account secret key', async () => {
    camera.available = false;
    const tree = await renderLogin({
      entryIntent: 'add_home',
      onOpenSecretKeyLogin: undefined,
    });
    try {
      expect(
        tree.root.findAllByProps({ testID: 'restore-pairing-link-input' })
          .length,
      ).toBeGreaterThan(0);
      expect(pressable(tree, 'restore-open-manual')).toBeUndefined();
    } finally {
      act(() => tree.unmount());
    }
  });
});
