import * as React from 'react';
import { JSDOM } from 'jsdom';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { storage } from '@/sync/domains/state/storage';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import {
  KeyboardShortcutProvider,
  useKeyboardShortcutHandlers,
} from './KeyboardShortcutProvider';
import { useKeyboardShortcutLabel } from './shortcutLabels';
import { MODIFIER_HOLD_HINT_DELAY_MS } from './modifierHoldHints';

const boundary = vi.hoisted(() => ({ platformOS: 'web' }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Platform: {
      get OS() {
        return boundary.platformOS;
      },
      select: (options: Record<string, unknown>) =>
        options[boundary.platformOS] ?? options.native ?? options.default,
    },
  });
});
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

const initialSettings = storage.getState().settings;
// jsdom's repository declaration is untyped; narrow the external browser fixture.
let dom: { window: Window & typeof globalThis & { close(): void } };

let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests>;
beforeEach(() => {
  portalBoundary = installReactDomPortalBoundaryForTests();
  dom = new JSDOM('<!doctype html><body></body>', {
    url: 'http://hold-hints.test',
  }) as unknown as typeof dom;
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('navigator', { platform: 'Linux' });
});
afterEach(() => {
  standardCleanup();
  portalBoundary.restore();
  storage.setState({ settings: initialSettings });
  dom.window.close();
  vi.unstubAllGlobals();
});

const renders = { bystander: 0 };
function Bystander() {
  // A label consumer that draws no held hint: showing hints must not reach it.
  useKeyboardShortcutLabel('commandPalette.open');
  renders.bystander += 1;
  return null;
}
function Commands() {
  useKeyboardShortcutHandlers({
    'commandPalette.open': () => {},
    'shell.column.toggle': () => {},
  });
  return null;
}
const page = (
  <KeyboardShortcutProvider handlers={{}}>
    <Commands />
    <Bystander />
    <Tooltip
      testID="palette"
      label="Search"
      shortcutCommandId="commandPalette.open"
    >
      <Bystander />
    </Tooltip>
    <IconButton
      testID="sidebar"
      accessibilityLabel="Sidebar"
      tooltip="Sidebar"
      shortcutCommandId="shell.column.toggle"
      icon={null}
      onPress={() => {}}
    />
    <RoundButton testID="create" title="New workflow" shortcutCommandId="commandPalette.open" onPress={() => {}} />
    {/* A command nothing handles here has no key, so it shows nothing. */}
    <Tooltip testID="voice" label="Voice" shortcutCommandId="voice.toggle">
      <Bystander />
    </Tooltip>
    <Tooltip testID="plain" label="No command">
      <Bystander />
    </Tooltip>
  </KeyboardShortcutProvider>
);

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const hintLabels = (screen: Screen) =>
  ['palette', 'sidebar', 'create', 'voice', 'plain'].filter(
    (id) => screen.tree.findAllHostsByTestId(`${id}-key-hint`).length > 0,
  );
const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit) =>
  act(async () => {
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
const hold = () =>
  act(async () => {
    await new Promise((resolve) =>
      dom.window.setTimeout(resolve, MODIFIER_HOLD_HINT_DELAY_MS + 30),
    );
  });

describe('held-modifier key hints', () => {
  it('shows every bound control key after a held Ctrl and hides it on release, another key, blur and hiding the page', async () => {
    const screen = await renderScreen(page);
    try {
      await key('keydown', { key: 'Control', ctrlKey: true });
      expect(hintLabels(screen)).toEqual([]);
      await hold();
      expect(hintLabels(screen)).toEqual(['palette', 'sidebar', 'create']);
      await key('keyup', { key: 'Control' });
      expect(hintLabels(screen)).toEqual([]);

      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      await key('keydown', { key: 'k', ctrlKey: true });
      expect(hintLabels(screen)).toEqual([]);

      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('blur'));
      });
      expect(hintLabels(screen)).toEqual([]);

      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      await act(async () => {
        dom.window.document.dispatchEvent(
          new dom.window.Event('visibilitychange'),
        );
      });
      expect(hintLabels(screen)).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('never flashes during a chord or a held Shift+Ctrl, and keeps the hold through the modifier auto-repeat', async () => {
    const screen = await renderScreen(page);
    try {
      await key('keydown', { key: 'Control', ctrlKey: true });
      await key('keydown', { key: 'k', ctrlKey: true });
      await hold();
      expect(hintLabels(screen)).toEqual([]);
      await key('keyup', { key: 'Control' });

      await key('keydown', { key: 'Shift', shiftKey: true });
      await key('keydown', { key: 'Control', ctrlKey: true, shiftKey: true });
      await hold();
      expect(hintLabels(screen)).toEqual([]);
      await key('keyup', { key: 'Control', shiftKey: true });
      await key('keyup', { key: 'Shift' });

      await key('keydown', { key: 'Control', ctrlKey: true });
      await key('keydown', { key: 'Control', ctrlKey: true, repeat: true });
      await hold();
      expect(hintLabels(screen)).toEqual(['palette', 'sidebar', 'create']);
    } finally {
      await screen.unmount();
    }
  });

  it('shows the rebound key the person chose', async () => {
    storage.setState({
      settings: {
        ...initialSettings,
        keyboardShortcutOverridesV1: {
          'commandPalette.open': [{ binding: 'Mod+Shift+P' }],
        },
      },
    });
    const screen = await renderScreen(page);
    try {
      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      const badge = screen.tree.findAllHostsByTestId('palette-key-hint')[0]!;
      const faces = badge
        .findAll(
          (node) =>
            typeof node.type === 'string' &&
            typeof node.props.children === 'string',
        )
        .map((node) => node.props.children as string);
      expect(faces).toEqual(['⌃⇧P']);
    } finally {
      await screen.unmount();
    }
  });

  it('holds Command on a Mac, where Control is a chord key and never the hold', async () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    const screen = await renderScreen(page);
    try {
      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      expect(hintLabels(screen)).toEqual([]);
      await key('keyup', { key: 'Control' });
      await key('keydown', { key: 'Meta', metaKey: true });
      await hold();
      const badge = screen.tree.findAllHostsByTestId('palette-key-hint')[0]!;
      const faces = badge
        .findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
        .map((node) => node.props.children as string);
      expect(faces).toEqual(['⌘K']);
      await key('keyup', { key: 'Meta' });
      expect(hintLabels(screen)).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('re-renders only the hints on show and hide, and nothing while typing', async () => {
    const screen = await renderScreen(page);
    try {
      const before = renders.bystander;
      for (const letter of 'hello') await key('keydown', { key: letter });
      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      await key('keyup', { key: 'Control' });
      expect(renders.bystander).toBe(before);
    } finally {
      await screen.unmount();
    }
  });

  it('does not listen on phones', async () => {
    boundary.platformOS = 'ios';
    const screen = await renderScreen(page);
    try {
      await key('keydown', { key: 'Control', ctrlKey: true });
      await hold();
      expect(hintLabels(screen)).toEqual([]);
    } finally {
      await screen.unmount();
      boundary.platformOS = 'web';
    }
  });
});
