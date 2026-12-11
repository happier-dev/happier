/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_RIGHT_PREFERRED_PX } from '@/components/ui/panels/paneBreakpoints';

vi.mock('react-native', async () => {
  const rnw =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return {
    ...rnw,
    useWindowDimensions: () => ({
      width: 1440,
      height: 900,
      scale: 1,
      fontScale: 1,
    }),
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
vi.mock('./SideChatDraft', () => ({
  SideChatDraft: () =>
    React.createElement(
      'div',
      { 'data-testid': 'mock-side-chat-draft' },
      'Draft',
    ),
}));
vi.mock('@/sync/store/hooks', () => {
  const lifetime = {
    scope: { serverId: 'home', accountId: 'acct-1' },
    isCurrent: () => true,
  };
  return {
    useActiveServerAccountScopeLifetime: () => lifetime,
    useSessionDisplayNameSource: () => null,
    useSessionSelector: () => undefined,
  };
});
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', () => ({
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('./sideChatDeviceState', () => ({
  readSideChatDeviceState: () => ({
    recents: [],
    placement: 'docked',
    rects: {},
  }),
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
import { SideChatTitleStripLauncherSlot } from './sideChatLauncherReserve';

/**
 * The width an element pins for itself in a flex row, or null when its parent or content decides it. A set
 * flex-basis wins over width (CSS precedence); a zero basis that cannot grow pins the element at 0.
 */
function pinnedWidthPx(node: HTMLElement): number | null {
  const style = getComputedStyle(node);
  const basis = style.flexBasis;
  if (basis && basis !== 'auto' && basis !== 'content') {
    const grows = (Number.parseFloat(style.flexGrow) || 0) > 0;
    if (basis.endsWith('%')) return grows || Number.parseFloat(basis) !== 0 ? null : 0;
    return Number.parseFloat(basis);
  }
  return style.width.endsWith('px') ? Number.parseFloat(style.width) : null;
}

/** Every width the draft's column chain pins, from the draft up to the page row. */
function pinnedWidthsUpTo(node: HTMLElement, row: HTMLElement): number[] {
  const widths: number[] = [];
  for (let current: HTMLElement | null = node; current && current !== row; current = current.parentElement) {
    const width = pinnedWidthPx(current);
    if (width !== null) widths.push(width);
  }
  return widths;
}

function isPositionedOutOfFlow(node: HTMLElement, until: HTMLElement): boolean {
  for (
    let current: HTMLElement | null = node;
    current && current !== until;
    current = current.parentElement
  ) {
    if (getComputedStyle(current).position === 'absolute') return true;
  }
  return false;
}

async function renderDesktopHost(children: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<SideChatHost enabled>{children}</SideChatHost>);
  });
  return {
    container,
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe('SideChatHost on a desktop window', () => {
  it('stands the launcher in the title strip slot, in flow, rather than floating over the trailing controls', async () => {
    const host = await renderDesktopHost(
      <div data-testid="title-strip-trailing">
        <SideChatTitleStripLauncherSlot />
        <button data-testid="voice-top-bar-rest">Voice</button>
      </div>,
    );
    try {
      const slot = host.container.querySelector<HTMLElement>(
        '[data-testid="side-chat-launcher-slot"]',
      );
      const launcher = host.container.querySelector<HTMLElement>(
        '[data-testid="side-chat-launcher"]',
      );
      expect(slot).not.toBeNull();
      expect(launcher).not.toBeNull();
      expect(slot!.contains(launcher)).toBe(true);
      expect(isPositionedOutOfFlow(launcher!, slot!)).toBe(false);
      // Left of Voice in document (and row) order.
      const voice = host.container.querySelector(
        '[data-testid="voice-top-bar-rest"]',
      )!;
      expect(
        launcher!.compareDocumentPosition(voice) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      await host.dispose();
    }
  });

  it('opens New Side Chat as a visible docked column beside the page', async () => {
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() {
      context = React.useContext(SideChatContext);
      return null;
    }
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      expect(context).not.toBeNull();
      await act(async () => {
        expect(
          context!.openDraft(
            { serverId: 'home', accountId: 'acct-1' },
            { params: { draftId: 'draft-1' } },
          ),
        ).toBe(true);
      });
      await vi.waitFor(() =>
        expect(
          host.container.querySelector('[data-testid="mock-side-chat-draft"]'),
        ).not.toBeNull(),
      );
      const page = host.container.querySelector<HTMLElement>(
        '[data-testid="side-chat-page"]',
      )!;
      const draft = host.container.querySelector<HTMLElement>(
        '[data-testid="mock-side-chat-draft"]',
      )!;
      // Beside the page, not inside it, and no ancestor pins it narrower than a readable chat column.
      expect(page.contains(draft)).toBe(false);
      const widths = pinnedWidthsUpTo(draft, page.parentElement!);
      expect(widths.length).toBeGreaterThan(0);
      expect(Math.min(...widths)).toBeGreaterThanOrEqual(320);
      // Until the person drags it, the dock takes the companion column's width, as a details pane would (lab
      // side-chats-anywhere: the Studio's companion column), not a dialog's.
      expect(widths).toContain(DEFAULT_RIGHT_PREFERRED_PX);
    } finally {
      await host.dispose();
    }
  });
});
