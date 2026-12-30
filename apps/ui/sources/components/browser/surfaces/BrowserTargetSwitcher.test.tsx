import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen, pressTestInstance } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
    maxHeight: 480,
    maxWidth: 380,
    placement: 'bottom',
  }),
);

const device = vi.hoisted(() => ({ type: 'desktop' as 'desktop' | 'phone' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => device.type,
}));
const navigation = vi.hoisted(() => ({ navigateToSession: vi.fn(async () => undefined) }));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => navigation.navigateToSession }));
afterEach(() => { device.type = 'desktop'; navigation.navigateToSession.mockClear(); });

const { presentBrowserBridgeStatus } = await import('../tabGroups/useBrowserBridgeStatus');
const { BrowserTargetSwitcher } = await import('./BrowserTargetSwitcher');

const group = { title: 'happier · Auth refactor', tabCount: 3, color: 'blue' as const };

async function open(props: Partial<React.ComponentProps<typeof BrowserTargetSwitcher>>) {
  const screen = await renderScreen(<BrowserTargetSwitcher selectedTarget="userBrowser" extensionConnected extensionAutomationAvailable onSelectTarget={vi.fn()} {...props} />);
  const trigger = screen.getTextContent();
  await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-switcher-trigger')!); });
  return { screen, trigger };
}

describe('BrowserTargetSwitcher', () => {
  it('names the browser and whose sign-ins it has, then says in the menu where each choice goes', async () => {
    const onSelectTarget = vi.fn();
    const { screen, trigger } = await open({ group, machineName: 'MacBook Pro', browserName: 'Chromium', onSelectTarget });
    expect(trigger).toContain('Your Chrome tab group');
    expect(trigger).toContain('Signed in');
    expect(trigger).not.toContain('Auth refactor');
    expect(screen.getTextContent()).toContain('happier · Auth refactor · 3 tabs · Chromium · MacBook Pro');
    expect(screen.getTextContent()).toContain('Clean profile · MacBook Pro');
    expect(screen.findByTestId('browser-target-option-userBrowser-check')).not.toBeNull();
    expect(screen.findByTestId('browser-target-option-managed-check')).toBeNull();
    expect(screen.findByTestId('browser-target-all-groups')).toBeNull();
    await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-option-managed')!); });
    expect(onSelectTarget).toHaveBeenCalledWith('managed');
  });

  it('names the saved profile the managed browser is using, beside its name and in the menu', async () => {
    const { screen, trigger } = await open({ selectedTarget: 'managed', machineName: 'MacBook Pro',
      managedProfile: { profileId: 'saved-work', storageMode: 'user', owner: { kind: 'user', id: 'account' },
        displayName: 'Work', cleanupOnSessionClose: false } });
    expect(trigger).toContain('Work');
    expect(trigger).not.toContain('Clean profile');
    expect(screen.getTextContent()).toContain('Work · MacBook Pro');
  });

  it('offers Connect Chrome instead of a browser it cannot reach', async () => {
    const onInstallHost = vi.fn();
    const { screen, trigger } = await open({ extensionConnected: false, extensionAutomationAvailable: false, bridgePresentation: presentBrowserBridgeStatus('not_installed', null, onInstallHost) });
    expect(trigger).toContain(t('browserPresence.tabGroups.offlineTitle'));
    expect(screen.getTextContent()).toContain(t('browserSurface.targetSwitcher.installHostTitle'));
    expect(screen.findByTestId('browser-target-option-userBrowser')!.props.disabled).toBe(true);
    await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-install-host')!); });
    expect(onInstallHost).toHaveBeenCalledOnce();
  });

  it('keeps the connected capture-only target unavailable and suggests Chromium only on Firefox', async () => {
    const chromium = await open({ browserName: 'Chromium', extensionAutomationAvailable: false });
    expect(chromium.screen.getTextContent()).toContain(t('browserSurface.targetSwitcher.captureOnlyUnavailable'));
    expect(chromium.screen.findByTestId('browser-target-option-userBrowser')!.props.disabled).toBe(true);

    const firefox = await open({ browserName: 'Firefox', extensionAutomationAvailable: false });
    expect(firefox.screen.getTextContent()).toContain(t('browserSurface.targetSwitcher.captureOnly'));
    expect(firefox.trigger).toContain('Firefox');
    expect(firefox.screen.getTextContent()).not.toContain('Your Chrome tab group');
    expect(firefox.screen.getTextContent()).not.toContain(t('browserSurface.targetSwitcher.noGroupYet'));
    expect(firefox.screen.findByTestId('browser-target-option-userBrowser')!.props.disabled).toBe(true);
  });

  it('leads a phone to every tab group of the Machine, since it has no extension popup', async () => {
    device.type = 'phone';
    const { screen } = await open({ group, session: { id: 'session_1', serverId: 'home_1' } });
    await act(async () => { await pressTestInstance(screen.findByTestId('browser-target-all-groups')!); });
    expect(navigation.navigateToSession).toHaveBeenCalledWith('session_1', { serverId: 'home_1', suffix: '/tab-groups' });
  });
});
