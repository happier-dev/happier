/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installModalComponentCommonModuleMocks } from './components/modalComponentTestHelpers';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({
  reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } =
      getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>(
        'node:module',
      );
    return await vi.importActual(
      createRequire(import.meta.url).resolve('react-native-web'),
    );
  },
  text: async () => await vi.importActual('@/text'),
});
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } =
    await import('@/dev/testkit/mocks/radixCjs');
  return await createRadixCjsRealModule();
});
vi.mock('react-native-keyboard-controller', async () => {
  const { View } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return { KeyboardAvoidingView: View };
});
vi.mock('expo-router', () => createExpoRouterMock({ pathname: () => '/' }).module);

const auth = vi.hoisted(() => ({ isAuthenticated: true, credentials: { token: 'token', secret: 'secret' } }));
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => auth }));

// The download of each story's chunk: held until the test lets it arrive.
const download = vi.hoisted(() => {
  const hold = () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => { arrive = resolve; });
    return { arrived, arrive: () => arrive() };
  };
  return { tour: hold(), releaseNotes: hold() };
});
vi.mock('@/components/onboarding/showcase/OnboardingShowcaseStorySurface', async () => {
  await download.tour.arrived;
  return { OnboardingShowcaseStorySurface: () => <div data-testid="story">Tour</div> };
});
vi.mock('@/components/changelog/releaseNotes/ReleaseNotesStorySurface', async () => {
  await download.releaseNotes.arrived;
  return { ReleaseNotesStorySurface: () => <div data-testid="story">Release</div> };
});
vi.mock('@/changelog/releaseNotes/remoteManifest', () => ({ revalidateRemoteManifest: async () => undefined }));
vi.mock('@/changelog/releaseNotes/launchPolicy', () => ({
  resolveReleaseNotesLaunchOutcome: () => ({ kind: 'open-story', release: { releaseId: 'v-test', cards: [] } }),
}));
vi.mock('@/changelog/releaseNotes/featureGate', () => ({
  isReleaseNotesStoryCardsEnabled: () => true,
  isReleaseNotesFeatureEnabled: () => true,
}));

const { ModalProvider } = await import('./ModalProvider');
const { presentReadyHome } = await import('@/components/hub/homeArrival');
const { clearShowcaseSeenVersion, markShowcaseAwaitingSignIn, setShowcaseSeenVersion } = await import('@/onboarding/showcase/storage');
const { ONBOARDING_SHOWCASE_MANIFEST } = await import('@/onboarding/showcase/manifest');
const { OnboardingShowcaseAutoShowMount } = await import('@/onboarding/showcase/OnboardingShowcaseAutoShowMount');
const { ReleaseNotesAutoShowMount } = await import('@/changelog/releaseNotes/ReleaseNotesAutoShowMount');

let withdrawHome: () => void;
beforeEach(() => { withdrawHome = presentReadyHome(); });
afterEach(() => withdrawHome());

/**
 * These two dialogs open by themselves over a page the person is already using. While the story's code
 * downloads, the dialog must not exist: its empty full-window layer swallowed the press on the retention
 * notice under it (OF-QA-LIVE 2026-12-12, fresh phone Account).
 */
it.each([
  ['the first-run tour', OnboardingShowcaseAutoShowMount, download.tour, () => {
    clearShowcaseSeenVersion();
    markShowcaseAwaitingSignIn();
  }],
  ['the release notes', ReleaseNotesAutoShowMount, download.releaseNotes, () => {
    setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
  }],
])('leaves the page free to press until %s has something to show', async (_name, Opener, chunk, prepare) => {
  prepare();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  try {
    // As in the app, the opener mounts into a page whose dialog host is already there.
    await act(async () => root.render(<ModalProvider>{null}</ModalProvider>));
    await act(async () => root.render(<ModalProvider><Opener /></ModalProvider>));
    // The dialog host's own code is ready, so only the story is still on its way.
    await act(async () => { await import('./components/CustomModal'); });
    // Past the release notes' own wait for a settled route.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    chunk.arrive();
    await vi.waitFor(async () => {
      await settle();
      expect(document.querySelector('[role="dialog"] [data-testid="story"]')).not.toBeNull();
    }, { timeout: 5000 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
