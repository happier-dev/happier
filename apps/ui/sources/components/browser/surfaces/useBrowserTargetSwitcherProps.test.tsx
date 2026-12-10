import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen, pressTestInstance } from '@/dev/testkit';
import { selectBrowserTargetAdapter } from '@/sync/domains/browser/adapters/selection';

vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
    maxHeight: 480,
    maxWidth: 380,
    placement: 'bottom',
  }),
);

const { BrowserTargetSwitcher } = await import('./BrowserTargetSwitcher');
import { useBrowserTargetSwitcherProps } from './useBrowserTargetSwitcherProps';

function TestHarness(props: Parameters<typeof useBrowserTargetSwitcherProps>[0]) {
  const switcherProps = useBrowserTargetSwitcherProps(props);
  if (!switcherProps) {
    return React.createElement('Empty', { testID: 'switcher-empty' });
  }
  return <BrowserTargetSwitcher {...switcherProps} />;
}

describe('useBrowserTargetSwitcherProps (BR-C4 live targetSwitcher producer)', () => {
  it('makes zero idle browser.bridge.status calls when the browser surface is closed (enabled=false)', async () => {
    const executeAction = vi.fn();
    const screen = await renderScreen(
      <TestHarness
        enabled={false}
        machineId="machine-1"
        serverId="server-1"
        sessionId="sess-1"
        browserSessionId="session:sess-1:details"
        executeAction={executeAction}
      />,
    );

    expect(screen.findByTestId('switcher-empty')).not.toBeNull();
    expect(executeAction).not.toHaveBeenCalled();
  });

  it('fetches browser.bridge.status once when open, selects userBrowser when connected, switches targets, and dispatches Take control / Hand back', async () => {
    const executeAction = vi.fn(async (actionId: string) => {
      if (actionId === 'browser.bridge.status') {
        return {
          ok: true as const,
          result: {
            status: 'connected',
            browserName: 'Chrome',
            attachedTabCount: 1,
            groups: [{ groupId: 7, title: 'Happier', sessionId: 'sess-1', tabCount: 1 }],
          },
        };
      }
      return { ok: true as const, result: {} };
    });
    const sendDaemonCommand = vi.fn(async () => ({
      ok: true as const,
      result: { status: 'dispatched' as const, events: [] },
    }));
    const onSelectTarget = vi.fn();

    const screen = await renderScreen(
      <TestHarness
        enabled={true}
        machineId="machine-1"
        serverId="server-1"
        sessionId="sess-1"
        browserSessionId="session:sess-1:details"
        viewId="view-1"
        initialControlOwner="agent"
        onSelectTarget={onSelectTarget}
        executeAction={executeAction}
        sendDaemonCommand={sendDaemonCommand}
      />,
    );

    await vi.waitFor(() => {
      expect(executeAction).toHaveBeenCalledTimes(1);
    });
    expect(executeAction).toHaveBeenCalledWith(
      'browser.bridge.status',
      { machineId: 'machine-1' },
      expect.objectContaining({ surface: 'ui', authority: 'present_user' }),
    );
    expect(screen.getTextContent()).toContain('Your Chrome tab group (Signed in)');
    expect(screen.getTextContent()).toContain('Happier');

    // Open menu and switch to Managed browser
    const trigger = screen.findByTestId('browser-target-switcher-trigger');
    await act(async () => {
      await pressTestInstance(trigger!);
    });
    const managedOption = screen.findByTestId('browser-target-option-managed');
    await act(async () => {
      await pressTestInstance(managedOption!);
    });
    expect(onSelectTarget).toHaveBeenCalledWith('managed');
    expect(screen.getTextContent()).toContain('Managed browser (Clean profile)');

    // Take control -> dispatches takeControl command and flips to Hand back
    const takeControlBtn = screen.findByTestId('browser-target-take-control');
    await act(async () => {
      await pressTestInstance(takeControlBtn!);
    });
    expect(sendDaemonCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'takeControl',
        browserSessionId: 'session:sess-1:details',
        viewId: 'view-1',
      }),
    );

    const handBackBtn = screen.findByTestId('browser-target-hand-back');
    await act(async () => {
      await pressTestInstance(handBackBtn!);
    });
    expect(sendDaemonCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'handBack',
        browserSessionId: 'session:sess-1:details',
        viewId: 'view-1',
      }),
    );
  });

  it('exposes native host installation when disconnected/not_installed and re-reads status once after install', async () => {
    let installed = false;
    const executeAction = vi.fn(async (actionId: string) => {
      if (actionId === 'browser.bridge.status') {
        return {
          ok: true as const,
          result: {
            status: installed ? 'connected' : 'not_installed',
            attachedTabCount: 0,
          },
        };
      }
      if (actionId === 'browser.bridge.installHost') {
        installed = true;
        return {
          ok: true as const,
          result: { status: 'installed', writtenPaths: ['/tmp/com.happier.browser.json'] },
        };
      }
      return { ok: true as const, result: {} };
    });

    const screen = await renderScreen(
      <TestHarness
        enabled={true}
        machineId="machine-1"
        serverId="server-1"
        browserSessionId="session:sess-1:details"
        executeAction={executeAction}
      />,
    );

    await vi.waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        'browser.bridge.status',
        { machineId: 'machine-1' },
        expect.anything(),
      );
    });

    const trigger = screen.findByTestId('browser-target-switcher-trigger');
    await act(async () => {
      await pressTestInstance(trigger!);
    });

    const installBtn = screen.findByTestId('browser-target-install-host');
    expect(installBtn).not.toBeNull();
    await act(async () => {
      await pressTestInstance(installBtn!);
    });

    await vi.waitFor(() => {
      expect(executeAction).toHaveBeenCalledWith(
        'browser.bridge.installHost',
        { machineId: 'machine-1' },
        expect.objectContaining({ surface: 'ui', authority: 'present_user' }),
      );
    });
    // Status fetched once on mount + once after install = 2 status calls total
    expect(executeAction.mock.calls.filter(([id]) => id === 'browser.bridge.status')).toHaveLength(2);
  });

  it('supports engineOverride=userBrowser in selectBrowserTargetAdapter', () => {
    const target = {
      kind: 'externalUrl' as const,
      targetId: 'ext-1',
      url: 'https://github.com/happier-dev/happier',
    };
    expect(
      selectBrowserTargetAdapter({
        target,
        platform: 'web',
        engineOverride: 'userBrowser',
        userBrowserAvailable: true,
      }),
    ).toEqual({
      ok: true,
      outcome: 'managedBrowser',
      adapterKind: 'userBrowserExtension',
      url: 'https://github.com/happier-dev/happier',
    });

    expect(
      selectBrowserTargetAdapter({
        target,
        platform: 'web',
        engineOverride: 'userBrowser',
        userBrowserAvailable: false,
      }),
    ).toMatchObject({
      ok: false,
      adapterKind: 'userBrowserExtension',
      engineKind: 'unavailable',
    });
  });
});
