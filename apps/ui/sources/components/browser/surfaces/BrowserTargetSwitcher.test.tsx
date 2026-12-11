import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen, pressTestInstance } from '@/dev/testkit';

vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
    maxHeight: 480,
    maxWidth: 380,
    placement: 'bottom',
  }),
);

const { BrowserTargetSwitcher } = await import('./BrowserTargetSwitcher');

describe('BrowserTargetSwitcher', () => {
  it('renders Your Chrome tab group (Signed in) and Managed browser (Clean profile) with consequence lines and zero-host-permission footer', async () => {
    const onSelectTarget = vi.fn();
    const screen = await renderScreen(
      <BrowserTargetSwitcher
        selectedTarget="userBrowser"
        extensionConnected={true}
        onSelectTarget={onSelectTarget}
      />,
    );

    // Open target switcher menu
    const trigger = screen.findByTestId('browser-target-switcher-trigger');
    expect(trigger).toBeTruthy();
    await act(async () => {
      await pressTestInstance(trigger!);
    });

    const text = screen.getTextContent();
    expect(text).toContain('Where the agent browses');
    expect(text).toContain('Your Chrome tab group (Signed in)');
    expect(text).toContain('Managed browser (Clean profile)');
    expect(text).toMatch(/zero host permissions/i);
    expect(screen.findByTestId('browser-target-option-userBrowser-check')).not.toBeNull();
    expect(screen.findByTestId('browser-target-option-managed-check')).toBeNull();

    const managedOption = screen.findByTestId('browser-target-option-managed');
    expect(managedOption).toBeTruthy();
    await act(async () => {
      await pressTestInstance(managedOption!);
    });
    expect(onSelectTarget).toHaveBeenCalledWith('managed');
  });

  it('names the target once in the trigger and keeps the tab group name for the open menu', async () => {
    const screen = await renderScreen(
      <BrowserTargetSwitcher
        selectedTarget="userBrowser"
        extensionConnected={true}
        groupLabel="Happier · Fix checkout"
        onSelectTarget={vi.fn()}
      />,
    );

    const trigger = screen.findByTestId('browser-target-switcher-trigger');
    expect(screen.getTextContent()).toContain('Your Chrome tab group (Signed in)');
    expect(screen.getTextContent()).not.toContain('Happier · Fix checkout');

    await act(async () => {
      await pressTestInstance(trigger!);
    });
    expect(screen.getTextContent()).toContain('Happier · Fix checkout');
  });
});
