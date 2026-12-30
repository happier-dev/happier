import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
  getAppliedActiveServerSnapshot,
  publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});

const routerMock = vi.hoisted(() => ({
  pathname: '/',
  params: {} as Record<string, string>,
  value: null as null | ReturnType<
    typeof import('@/dev/testkit/mocks/router').createExpoRouterMock
  >,
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  const mock = createExpoRouterMock({
    pathname: () => routerMock.pathname,
    params: () => routerMock.params,
  });
  routerMock.value = mock;
  return mock.module;
});

const openUrl = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());
vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  const native = await createReactNativeNativeMock({ platformOS: 'ios' });
  return { ...native, Linking: { ...native.Linking, openURL: openUrl } };
});

const admissionUrl = 'https://preview.example.test/admission';
// The Home's admission endpoint is the network boundary; the landing's own mapping of its refusal stays real.
const fetchBoundary = vi.hoisted(() => ({ reasonCode: 'expired' as string, signInTeamId: undefined as string | undefined }));
vi.mock('@/sync/http/client', () => ({
  serverFetch: vi.fn(async () => {
    if (fetchBoundary.reasonCode === 'admitted') {
      return Response.json({ protocolVersion: 1, admissionUrl, expiresAt: 1 });
    }
    return Response.json({
      error: fetchBoundary.reasonCode === 'public_preview_disabled'
        ? 'public_preview_denied'
        : 'public_preview_admission_denied',
      reasonCode: fetchBoundary.reasonCode,
      signInTeamId: fetchBoundary.signInTeamId,
    }, { status: 403 });
  }),
}));

const credentials = {
  token: 'token',
  secret: 'secret',
} as unknown as AuthCredentials;

async function renderLanding(reasonCode: string) {
  fetchBoundary.reasonCode = reasonCode;
  publishAppliedActiveServerSnapshot(getAppliedActiveServerSnapshot());
  const { LocalServicePreviewLanding } =
    await import('./LocalServicePreviewLanding');
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={credentials}>
      <LocalServicePreviewLanding exposureId="exp-1" />
    </InjectedAuthProvider>,
  );
  await vi.waitFor(() =>
    expect(screen.getTextContent()).not.toContain(
      'localServices.publicPreview.landing.opening',
    ),
  );
  return screen;
}

describe('LocalServicePreviewLanding', () => {
  it('settles after opening the native preview', async () => {
    openUrl.mockResolvedValueOnce(undefined);
    const screen = await renderLanding('admitted');
    expect(openUrl).toHaveBeenLastCalledWith(admissionUrl);
    routerMock.value?.spies.replace.mockClear();
    await screen.pressByTestIdAsync('local-service-preview-landing-opened-open-happier');
    expect(routerMock.value?.spies.replace).toHaveBeenCalledWith('/');
  });

  it('offers Retry when the native browser cannot open the admitted preview', async () => {
    const refusal = Promise.reject(new Error('Browser unavailable'));
    void refusal.catch(() => {});
    openUrl.mockReturnValueOnce(refusal);
    const screen = await renderLanding('admitted');
    expect(openUrl).toHaveBeenLastCalledWith(admissionUrl);
    expect(screen.getTextContent()).toContain('common.retry');
  });

  it.each([
    ['expired', 'ended'],
    ['not_in_audience', 'no-access'],
  ])(
    'offers a way into Happier when the link (%s) leads nowhere',
    async (reasonCode, state) => {
      const screen = await renderLanding(reasonCode);
      expect(screen.getTextContent()).toContain(
        'localServices.publicPreview.landing.openHappier',
      );
      routerMock.value?.spies.replace.mockClear();
      await screen.pressByTestIdAsync(
        `local-service-preview-landing-${state}-open-happier`,
      );
      expect(routerMock.value?.spies.replace).toHaveBeenCalledWith('/');
    },
  );

  it('says a Home that no longer shares previews publicly is the reason, not an expired link', async () => {
    const screen = await renderLanding('public_preview_disabled');
    const text = screen.getTextContent();
    expect(text).toContain('localServices.publicPreview.landing.publicSharingOff');
    expect(text).not.toContain('localServices.publicPreview.landing.ended');
    expect(text).toContain('localServices.publicPreview.landing.openHappier');
    // The page could not show its preview: it draws the failed scene, never the crossed-out cloud that reads as offline.
    expect(screen.findAllHostsByTestId('scene-planet').length).toBeGreaterThan(0);
  });

  it('comes back to this preview after signing in', async () => {
    const { LocalServicePreviewLanding } = await import('./LocalServicePreviewLanding');
    const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={null}>
        <LocalServicePreviewLanding exposureId="exp-1" />
      </InjectedAuthProvider>,
    );
    routerMock.value?.spies.replace.mockClear();
    await screen.pressByTestIdAsync('local-service-preview-landing-sign-in-cta');
    const route = String(routerMock.value?.spies.replace.mock.calls.at(-1)?.[0]);
    expect(JSON.parse(new URL(route, 'https://app.test').searchParams.get('onboardingDestination')!))
      .toEqual(['/preview-link/exp-1', getActiveServerId() || null, false, null]);
  });

  it('asks for the sign-in of the Team it is shared with instead of saying there is no access', async () => {
    fetchBoundary.signInTeamId = 'design-team';
    try {
      const screen = await renderLanding('not_in_audience');
      expect(screen.getTextContent()).toContain('teams.entry.signInToTeam');
      expect(screen.getTextContent()).not.toContain('localServices.publicPreview.landing.noAccess');
    } finally { fetchBoundary.signInTeamId = undefined; }
  });

  it('carries the native preview address through the Team sign-in action', async () => {
    routerMock.pathname = '/preview-link/exp-1';
    routerMock.params = { serverId: 'home-one', right: 'detail', exposureId: 'exp-1', ignored: 'unrelated' };
    fetchBoundary.signInTeamId = 'design-team';
    try {
      const screen = await renderLanding('not_in_audience');
      routerMock.value?.spies.push.mockClear();
      await screen.pressByTestIdAsync('local-service-preview-landing-team-sign-in-action');
      const signInRoute = new URL(String(routerMock.value?.spies.push.mock.calls.at(-1)?.[0]), 'https://app.test');
      const { resolveTeamSignInDestination } = await import('@/components/teams/entry/teamSignInHome');
      expect(resolveTeamSignInDestination({
        serverId: 'home-one',
        teamId: 'design-team',
        returnTo: signInRoute.searchParams.get('returnTo'),
      })).toBe('/preview-link/exp-1?serverId=home-one&right=detail');
    } finally {
      routerMock.pathname = '/';
      routerMock.params = {};
      fetchBoundary.signInTeamId = undefined;
    }
  });

  it('retries an unreachable preview with the shared Retry', async () => {
    const screen = await renderLanding('preview_unreachable');
    expect(screen.getTextContent()).toContain('common.retry');
    expect(screen.findAllHostsByTestId('scene-planet').length).toBeGreaterThan(0);
  });
});
