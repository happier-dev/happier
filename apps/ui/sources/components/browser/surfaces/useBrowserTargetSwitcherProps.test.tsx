import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen, pressTestInstance } from '@/dev/testkit';
import { t } from '@/text';
import { TabGroupSwatch } from '../tabGroups/TabGroupSwatch';
import { createBrowserRuntimeActionExecutor } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { selectBrowserTargetAdapter } from '@/sync/domains/browser/adapters/selection';

vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
    maxHeight: 480,
    maxWidth: 380,
    placement: 'bottom',
  }),
);

// The Machine watch stays pending until the switcher unmounts.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>()),
  machineRpcWithServerScope: ({ signal }: { signal: AbortSignal }) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(null), { once: true });
  }),
}));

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
  it.each([
    { browserName: 'Firefox', supportsCdpAutomation: false },
    { browserName: 'Chromium', supportsCdpAutomation: false },
    { browserName: 'Firefox', supportsCdpAutomation: true },
  ])('explains capture-only availability from the capability for $browserName ($supportsCdpAutomation)', async ({ browserName, supportsCdpAutomation }) => {
    // The Machine Action transport is the boundary; status parsing, hook and switcher remain real.
    const executeAction = vi.fn(async () => ({ ok: true, result: {
      status: 'connected', browserName, attachedTabCount: 0,
      supportsCdpAutomation,
    } }));
    const onSelectTarget = vi.fn();
    const screen = await renderScreen(<TestHarness enabled machineId="machine-firefox" initialTarget="userBrowser"
      executeAction={executeAction} onSelectTarget={onSelectTarget} />);
    try {
      await vi.waitFor(() => { expect(executeAction).toHaveBeenCalledOnce(); });
      await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-switcher-trigger')!); });
      expect(screen.getTextContent()).toContain(browserName);
      expect(screen.findByTestId('browser-target-option-userBrowser')!.props.disabled).toBe(!supportsCdpAutomation);
      expect(screen.findByTestId('browser-target-capture-only') !== null).toBe(!supportsCdpAutomation);
      expect(screen.findByTestId('browser-target-install-host')).toBeNull();
      expect(onSelectTarget).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
  });

  it('shows the addressed Browser Session when two groups share a Happier Session', async () => {
    const alpha = { browserSessionId: 'browser-alpha', sessionId: 'same-session', groupId: 31, title: 'Alpha research', tabCount: 1, color: 'blue' };
    const beta = { browserSessionId: 'browser-beta', sessionId: 'same-session', groupId: 32, title: 'Beta verification', tabCount: 3, color: 'green' };
    const executeAction = async () => ({ ok: true, result: {
      status: 'connected', supportsCdpAutomation: true, attachedTabCount: 4, groups: [alpha, beta],
    } });
    const panel = (browserSessionId?: string) => <TestHarness enabled machineId="machine-1" sessionId="same-session"
      initialTarget="userBrowser" executeAction={executeAction} {...{ browserSessionId }} />;
    const screen = await renderScreen(panel(beta.browserSessionId));
    try {
      await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-switcher-trigger')!); });
      await vi.waitFor(() => expect(screen.getTextContent()).toMatch(/Alpha research|Beta verification/));
      expect(screen.getTextContent()).toContain(beta.title);
      expect(screen.getTextContent()).toContain(t('browserPresence.tabGroups.tabCount', { count: beta.tabCount }));
      expect(screen.findByType(TabGroupSwatch).props.color).toBe(beta.color);
      await screen.update(panel(alpha.browserSessionId));
      expect(screen.getTextContent()).toContain(alpha.title);
      expect(screen.findByType(TabGroupSwatch).props.color).toBe(alpha.color);
      await screen.update(panel());
      expect(screen.getTextContent()).not.toContain(alpha.title);
      expect(screen.getTextContent()).not.toContain(beta.title);
    } finally { await screen.unmount(); }
  });

  it('makes zero idle browser.bridge.status calls when the browser surface is closed (enabled=false)', async () => {
    const executeAction = vi.fn();
    const screen = await renderScreen(
      <TestHarness
        enabled={false}
        machineId="machine-1"
        serverId="server-1"
        sessionId="sess-1"
        executeAction={executeAction}
      />,
    );

    expect(screen.findByTestId('switcher-empty')).not.toBeNull();
    expect(executeAction).not.toHaveBeenCalled();
  });

  it('offers the connected browser while retaining the managed default until explicitly selected', async () => {
    const executeAction = vi.fn(async (actionId: string) => {
      if (actionId === 'browser.bridge.status') {
        return {
          ok: true as const,
          result: {
            status: 'connected',
            browserName: 'Chrome',
            supportsCdpAutomation: true,
            attachedTabCount: 2,
            groups: [
              { browserSessionId: 'sess-2', groupId: 8, title: 'Different Session group', sessionId: 'sess-2', tabCount: 1 },
              { browserSessionId: 'sess-1', groupId: 7, title: 'happier · Checkout', sessionId: 'sess-1', tabCount: 1 },
            ],
          },
        };
      }
      return { ok: true as const, result: {} };
    });
    const onSelectTarget = vi.fn();

    const screen = await renderScreen(
      <TestHarness
        enabled={true}
        machineId="machine-1"
        serverId="server-1"
        sessionId="sess-1"
        onSelectTarget={onSelectTarget}
        executeAction={executeAction}
      />,
    );

    await vi.waitFor(() => {
      expect(executeAction).toHaveBeenCalledTimes(1);
    });
    expect(executeAction).toHaveBeenCalledWith(
      'browser.bridge.status',
      { machineId: 'machine-1', browserSessionId: 'sess-1' },
      expect.objectContaining({ surface: 'ui', authority: 'present_user', serverId: 'server-1' }),
    );
    expect(screen.getTextContent()).toContain('Managed browser');

    // Open menu: the connected tab group is named on its option, not repeated in the trigger.
    const trigger = screen.findByTestId('browser-target-switcher-trigger');
    await act(async () => {
      await pressTestInstance(trigger!);
    });
    expect(screen.getTextContent()).toContain('happier · Checkout · 1 tab · Chrome');
    expect(screen.getTextContent()).not.toContain('Different Session group');

    const userOption = screen.findByTestId('browser-target-option-userBrowser');
    await act(async () => {
      await pressTestInstance(userOption!);
    });
    expect(onSelectTarget).toHaveBeenCalledWith('userBrowser');
    expect(screen.getTextContent()).toContain(t('browserSurface.targetSwitcher.userBrowserTitle'));

    // Who drives the page is the presence capsule's (BrowserShellPresence, from the daemon or in-app
    // controller). The switcher never defaults to, or optimistically flips, an "Agent driving" claim:
    // a connected bridge with no live controller says nothing about control.
    expect(screen.findByTestId('browser-target-take-control')).toBeNull();
    expect(screen.findByTestId('browser-target-hand-back')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Agent driving');
  });

  it('reaches the Machine through the Browser Action route, which names it by the Action target', async () => {
    // Only the Machine RPC is substituted: the route owner above it refuses a read that names no Machine target.
    const executeOnMachine = vi.fn(async () => ({ status: 'connected', browserName: 'Chrome', supportsCdpAutomation: true, attachedTabCount: 1,
      groups: [{ browserSessionId: 'sess-1', groupId: 7, title: 'happier · Checkout', sessionId: 'sess-1', tabCount: 1 }] }));
    const route = createBrowserRuntimeActionExecutor({ executeOnMachine });
    const screen = await renderScreen(
      <TestHarness
        enabled={true}
        machineId="machine-1"
        serverId="server-1"
        sessionId="sess-1"
        executeAction={async (actionId, input, context) => await route({ actionId, input, context } as Parameters<typeof route>[0])}
      />,
    );

    await vi.waitFor(() => expect(executeOnMachine).toHaveBeenCalledTimes(1));
    await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-switcher-trigger')!); });
    expect(screen.getTextContent()).toContain('happier · Checkout · 1 tab · Chrome');
  });

  it('connects the browser on request, then guides the person to their browser and keeps setting it up again in reach', async () => {
    let installed = false;
    const executeAction = vi.fn(async (actionId: string) => {
      if (actionId === 'browser.bridge.status') {
        return {
          ok: true as const,
          result: {
            status: installed ? 'disconnected' : 'not_installed',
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
        expect.objectContaining({ surface: 'ui', authority: 'present_user', serverId: 'server-1' }),
      );
    });
    await act(async () => { await pressTestInstance(trigger!); });
    expect(screen.getTextContent()).toContain(t('browserPresence.tabGroups.reconnect'));
    expect(screen.findByTestId('browser-target-install-host')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('browserSurface.targetSwitcher.installHostAgain'));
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
