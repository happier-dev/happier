/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const renderCounts = new Map<string, number>();

vi.mock('react-native', async () => {
    const { createReactNativeWebLayoutMock } = await import('@/dev/testkit/render/measureWebLayout');
    return {
        ...(await createReactNativeWebLayoutMock()),
        useWindowDimensions: () => ({ width: 1400, height: 900, scale: 1, fontScale: 1 }),
    };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);
vi.mock('@/components/sessions/panes/SessionInPane', () => ({
  SessionInPane: ({ sessionId }: { sessionId: string }) => {
    renderCounts.set(sessionId, (renderCounts.get(sessionId) ?? 0) + 1);
    return React.createElement('div', { 'data-testid': `pane-${sessionId}` }, sessionId);
  },
}));
vi.mock('./SideChatFloatingFrame', async () =>
  vi.importActual('./SideChatFloatingFrame.web'),
);
vi.mock('@/sync/store/hooks', async importOriginal => {
  const lifetime = {
    scope: { serverId: 'home', accountId: 'acct-1' },
    isCurrent: () => true,
  };
  return {
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useActiveServerAccountScopeLifetime: () => lifetime,
    useSessionDisplayNameSource: () => null,
    useSessionSelector: () => undefined,
  };
});
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', () => ({
  useSideChatBodyTakenOver: () => false,
}));
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry')>(),
  useSessionCockpitPageBottomClearance: () => 0,
}));
vi.mock('@/components/sessions/keyboardAvoidance', () => ({
  useComposerKeyboardLayout: () => ({ keyboardHeightLive: { value: 0 } }),
}));
vi.mock('./sideChatDeviceState', () => ({
  readSideChatDeviceState: () => ({ recents: [], placement: 'floating', rects: {} }),
  saveSideChatDeviceState: vi.fn(),
}));
vi.mock('./sideChatActionOwner', () => ({
  registerSideChatActionOwner: () => () => {},
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({
  useSideChatSwitcherShortcut: () => {},
}));

import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';
import type { SideChatPresentation } from './sideChatPresentation';

describe('SideChatHost floating window render isolation', () => {
  it('does not re-render sibling floating windows on geometry or unrelated focus changes', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let presentation: SideChatPresentation | null = null;

    function CapturePresentation() {
      const ctx = React.useContext(SideChatContext);
      presentation = ctx?.presentation ?? null;
      return null;
    }

    try {
      await act(async () => {
        root.render(
          <SideChatHost enabled>
            <CapturePresentation />
          </SideChatHost>,
        );
      });
      expect(presentation).not.toBeNull();
      const pres = presentation!;

      // Open 3 floating windows: C, A, B (stack order: C=0, A=1, B=2 front).
      await act(async () => {
        pres.open({ serverId: 'home', sessionId: 'session-c' });
        pres.open({ serverId: 'home', sessionId: 'session-a' });
        pres.open({ serverId: 'home', sessionId: 'session-b' });
      });
      // Wait for retryableLazy SessionInPane to settle.
      await vi.waitFor(async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[data-testid="pane-session-c"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="pane-session-a"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="pane-session-b"]')).not.toBeNull();
      });

      // 1. Geometry change on B must NOT re-render C, A, or B's SessionInPane body.
      renderCounts.clear();
      await act(async () => {
        pres.commitGeometry('session-b', { x: 240, y: 180, width: 460, height: 500 });
      });
      expect(renderCounts.get('session-c') ?? 0).toBe(0);
      expect(renderCounts.get('session-a') ?? 0).toBe(0);
      expect(renderCounts.get('session-b') ?? 0).toBe(0);

      // 2. Focusing A (stack [C, A, B] -> [C, B, A]) must NOT re-render unrelated sibling C.
      renderCounts.clear();
      await act(async () => {
        pres.focus('session-a');
      });
      expect(renderCounts.get('session-c') ?? 0).toBe(0);
      expect(renderCounts.get('session-a') ?? 0).toBe(1);
      expect(renderCounts.get('session-b') ?? 0).toBe(1);

      // 3. Focusing bottom window C ([C, B, A] -> [B, A, C]) must NOT re-render unrelated sibling B.
      renderCounts.clear();
      await act(async () => {
        pres.focus('session-c');
      });
      expect(renderCounts.get('session-b') ?? 0).toBe(0);
      expect(renderCounts.get('session-a') ?? 0).toBe(1);
      expect(renderCounts.get('session-c') ?? 0).toBe(1);

      // 4. Closing bottom window B ([B, A, C] -> [A, C]) must emit 0 renders on A and C.
      renderCounts.clear();
      await act(async () => {
        pres.close('session-b');
      });
      expect(renderCounts.get('session-a') ?? 0).toBe(0);
      expect(renderCounts.get('session-c') ?? 0).toBe(0);

      // 5. Zero-delta geometry commit on C must emit 0 renders anywhere.
      renderCounts.clear();
      await act(async () => {
        pres.commitGeometry('session-c', { x: 240, y: 180, width: 460, height: 500 });
        pres.commitGeometry('session-c', { x: 240, y: 180, width: 460, height: 500 });
      });
      expect(renderCounts.get('session-a') ?? 0).toBe(0);
      expect(renderCounts.get('session-c') ?? 0).toBe(0);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
