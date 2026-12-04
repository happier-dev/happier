import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

import { setCurrentAuth } from '@/auth/context/currentAuth';
import type { AuthContextType } from '@/auth/context/AuthContext';
import { Modal } from '@/modal';
import { openAddHome } from './openAddHome';

function signIn(signedIn: boolean) {
  setCurrentAuth(
    signedIn ? ({ isAuthenticated: true } as unknown as AuthContextType) : null,
  );
}

function routerDouble() {
  return { push: vi.fn(), replace: vi.fn() };
}

afterEach(() => {
  setCurrentAuth(null);
  vi.clearAllMocks();
});

describe('openAddHome', () => {
  it('opens Add a Home as the flow sheet over the current page when signed in', () => {
    signIn(true);
    const router = routerDouble();
    openAddHome(router, { path: 'direct', address: 'https://next-home.test' });
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    const sheet = vi.mocked(Modal.show).mock.calls.at(-1)![0];
    expect(sheet.chrome).toMatchObject({
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
    });
    expect(sheet.webPlacement).toBe('top');
    expect(sheet.props).toMatchObject({
      initialPath: 'direct',
      initialAddress: 'https://next-home.test',
    });
  });

  it('lands a route that only forwards (a link, a legacy setup route) on Settings → Homes under the sheet', () => {
    signIn(true);
    const router = routerDouble();
    openAddHome(router, { replace: true, path: 'server_home' });
    expect(router.replace).toHaveBeenCalledWith('/settings/server');
    expect(vi.mocked(Modal.show).mock.calls.at(-1)![0].props).toMatchObject({
      initialPath: 'server_home',
    });
  });

  it('keeps the automatic connect of a named Home on its route', () => {
    signIn(true);
    const router = routerDouble();
    openAddHome(router, {
      address: 'https://next-home.test',
      auto: true,
      source: 'notification',
    });
    expect(router.push).toHaveBeenCalledWith(
      '/settings/server/add?address=https%3A%2F%2Fnext-home.test&auto=1&source=notification',
    );
    expect(Modal.show).not.toHaveBeenCalled();
  });

  it('sends a signed-out person to the welcome Home step', () => {
    signIn(false);
    const router = routerDouble();
    openAddHome(router, { address: 'https://next-home.test' });
    expect(router.push).toHaveBeenCalledWith(
      '/?step=home&server=https%3A%2F%2Fnext-home.test',
    );
    expect(Modal.show).not.toHaveBeenCalled();
  });
});
