import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import {
  apiTokenReadWireFixture,
  createApiTokenSettingsControllerHarness,
  disposeApiTokenSettingsControllerHarnesses,
} from './apiTokenSettingsControllerTestHarness';
import { DEFAULT_EMBED_DRAFT } from '../embeds/embedDraft';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

vi.mock('react-native-gesture-handler', async () => {
  const { createGestureHandlerMock } =
    await import('@/dev/testkit/mocks/gestureHandler');
  return createGestureHandlerMock();
});

vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock();
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ confirmResult: true }).module;
});

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});


const IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const { ApiTokensSettingsScreen } = await import('./ApiTokensSettingsScreen');
const { ApiTokensCollectionRail } = await import('./collection/ApiTokensCollectionRail');
const { EmbedsListScreen } = await import('../embeds/EmbedsListScreen');
const { EmbedsCollectionRail } = await import('../embeds/EmbedsCollectionRail');
const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
const { Modal } = await import('@/modal');
const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');

afterEach(async () => {
  await disposeApiTokenSettingsControllerHarnesses();
  standardCleanup();
  vi.clearAllMocks();
});

for (const [surface, Component] of Object.entries({ tokensPage: ApiTokensSettingsScreen, tokensRail: ApiTokensCollectionRail,
  embedsPage: EmbedsListScreen, embedsRail: EmbedsCollectionRail })) {
  it(`${surface}: counts confirmation, keeps failed rows with their cause, and revokes successful rows`, async () => {
    const embeds = surface.startsWith('embeds');
    const prefix = embeds ? 'settings-embeds' : 'settings-api-tokens';
    const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: IDS.map((tokenId, i) => apiTokenReadWireFixture({
      tokenId, label: `Integration ${i + 1}`, displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-24T10:00:00.000Z',
      lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
      grant: embeds ? buildEmbedParentGrantV1(DEFAULT_EMBED_DRAFT.access, DEFAULT_EMBED_DRAFT.config) : API_TOKEN_FULL_GRANT_V1,
      parentTokenId: null, activeChildCount: 0, embedConfig: embeds ? DEFAULT_EMBED_DRAFT.config : null,
    })) });
    const screen = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><Component /></ApiTokenSettingsScope>);
    await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-row:${IDS[0]}`)).toBeTruthy());
    const key = (id: string, value: string, extras = {}) => {
      const event = { key: value, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extras };
      screen.findHostByTestId(`${prefix}-row:${id}`)!.props.onKeyDown(event);
    };
    await act(async () => { key(IDS[0]!, 'x'); });
    await act(async () => { key(IDS[0]!, 'ArrowDown', { shiftKey: true }); });
    expect(screen.findHostByTestId(`${prefix}-row:${IDS[1]}`)!.props['aria-checked']).toBe(true);
    await act(async () => { key(IDS[1]!, 'Escape'); });
    await act(async () => { screen.findHostByTestId(`${prefix}-row:${IDS[0]}`)!.props.onFocus(); });
    await act(async () => { key(IDS[0]!, ' ', {}); });
    expect(screen.findHostByTestId(`${prefix}-row:${IDS[0]}`)!.props['aria-checked']).toBe(true);
    await act(async () => { key(IDS[0]!, 'a', { ctrlKey: true, metaKey: true }); });
    expect(screen.findHostByTestId(`${prefix}-row:${IDS[1]}`)!.props['aria-checked']).toBe(true);
    expect(screen.findAllHostsByTestId(`${prefix}-selection`)).toHaveLength(1);
    vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
    await act(async () => { await screen.pressByTestIdAsync(`${prefix}-selection-revoke`); });
    expect(harness.requests.filter(request => request.path.endsWith('/revoke'))).toHaveLength(0);
    expect(vi.mocked(Modal.confirm).mock.calls.at(-1)?.[0]).toContain('2');
    harness.removeRow(IDS[0]!);
    vi.mocked(Modal.confirm).mockClear();
    await act(async () => { await screen.pressByTestIdAsync(`${prefix}-selection-revoke`); });
    await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-selection-failure:${IDS[0]}`)).toBeTruthy());
    expect(harness.requests.filter(request => request.path.endsWith('/revoke'))).toHaveLength(2);
    expect(Modal.confirm).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-row:${IDS[1]}`)).toBeNull());
    expect(screen.findHostByTestId(`${prefix}-row:${IDS[0]}`)!.props['aria-checked']).toBe(true);
    await act(async () => { await screen.pressByTestIdAsync(`${prefix}-selection-failure:${IDS[0]}-details-toggle`); });
    expect(screen.getTextContent()).toContain('not_revoked');
    await act(async () => { key(IDS[0]!, 'Escape'); });
    expect(screen.findHostByTestId(`${prefix}-row:${IDS[0]}`)!.props['aria-checked']).toBeUndefined();
  }, 180_000);
}
