import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';

installUiListsCommonModuleMocks();
vi.mock('@/utils/web/reactDomCjs', () => ({
  // ReactTestRenderer cannot mount DOM portals; keep the real popover/menu beneath this boundary.
  requireReactDOM: () => ({
    createPortal: (children: React.ReactNode) => children,
  }),
}));

const { ProjectPhoneCheckoutRowView, ProjectPhoneHeadView, orderProjectHeaderMenuActions } = await import('./ProjectShellHeaderHost');
const { ProjectCheckoutChip } = await import('./ProjectShellHeader');
const { Icon } = await import('@/components/ui/icons/Icon');
const { LookPopover } = await import('@/components/atmosphere/look/LookChip');
const { DropdownMenu } =
  await import('@/components/ui/forms/dropdown/DropdownMenu');
const { t } = await import('@/text');
const { actionOperationStore } =
  await import('@/sync/domains/actionOperations/actionOperationStore');

const checkout = {
  machineName: 'NLDW3-5-36-33 · 58f6',
  machineNameParts: { name: 'NLDW3-5-36-33', hint: '58f6' },
  machineIcon: 'desktop' as const,
  branch: null,
  choices: [],
  onSelect: () => {},
};

describe('Project phone head (owner P1 11-15)', () => {
  afterEach(() => {
    standardCleanup();
    actionOperationStore.reset();
  });

  it("carries the launchers and ⋯ on the bar without cramping the checkout chip, and the ⋯ opens the Project's Look", async () => {
    const screen = await renderScreen(
      <ProjectPhoneHeadView
        checkout={checkout}
        project={{ serverId: 'home', projectKey: 'project' }}
        launchers={{
          testIdPrefix: 'project-header',
          showWorktreesButton: true,
          onOpenWorktrees: () => {},
        }}
      />,
    );
    try {
      expect(screen.findHostByTestId('project-phone-checkout')).toBeNull();
      expect(
        screen.findAllHostsByTestId('project-header-open-worktrees'),
      ).toHaveLength(1);
      expect(screen.root.findAllByType(LookPopover)).toHaveLength(0);
      const menu = screen.root
        .findAllByType(DropdownMenu)
        .find((candidate) =>
          candidate.props.items.some(
            (item: { title: string }) =>
              item.title === t('settingsAppearance.glassControls.look'),
          ),
        );
      expect(menu).toBeDefined();
      const look = menu!.props.items.find(
        (item: { title: string }) =>
          item.title === t('settingsAppearance.glassControls.look'),
      );
      assert(look);
      await React.act(async () => {
        await menu!.props.onSelect(look.id);
      });
      expect(screen.root.findAllByType(LookPopover)).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('renders the phone checkout chip on its own dedicated row with full remote workspace identity', async () => {
    const remoteCheckout = {
      machineName: 'qa-rws-workspace',
      machineNameParts: { name: 'qa-rws-workspace', hint: 'via NLDW3-5-36-33' },
      machineIcon: 'terminal' as const,
      isRemoteWorkspace: true,
      branch: 'master',
      choices: [],
      onSelect: () => {},
    };
    const screen = await renderScreen(
      <ProjectPhoneCheckoutRowView checkout={remoteCheckout} />,
    );
    try {
      expect(screen.findHostByTestId('project-phone-checkout-row')).not.toBeNull();
      expect(screen.findHostByTestId('project-phone-checkout')).not.toBeNull();
      const menuWrapper = screen.findHostByTestId('project-phone-checkout.menu');
      expect(menuWrapper).not.toBeNull();
      expect(StyleSheet.flatten(menuWrapper!.props.style)).toMatchObject({
        maxWidth: '100%',
        minWidth: 0,
        flexShrink: 1,
      });
      const text = screen.getTextContent();
      expect(text).toContain('qa-rws-workspace');
      expect(text).toContain('via NLDW3-5-36-33');
      expect(text).toContain('master');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps provider mark, workspace name, via controller, and branch visible on compact desktop headers for remote workspaces', async () => {
    const remoteCheckout = {
      machineName: 'qa-rws-workspace',
      machineNameParts: { name: 'qa-rws-workspace', hint: 'via NLDW3-5-36-33' },
      machineIcon: 'hard-drives' as const,
      isRemoteWorkspace: true,
      branch: 'master',
      choices: [],
      onSelect: () => {},
    };
    const screen = await renderScreen(
      <ProjectCheckoutChip checkout={remoteCheckout} compact testID="desktop-checkout" />,
    );
    try {
      const text = screen.getTextContent();
      expect(text).toContain('qa-rws-workspace');
      expect(text).toContain('via NLDW3-5-36-33');
      expect(text).toContain('master');
      const iconNames = screen.root.findAllByType(Icon).map((node) => node.props.name);
      expect(iconNames).toContain('hard-drives');
      expect(iconNames).toContain('git-branch');
      const desktopWrapper = screen.findHostByTestId('desktop-checkout.menu');
      expect(desktopWrapper).not.toBeNull();
      expect(StyleSheet.flatten(desktopWrapper!.props.style)?.maxWidth).toBeUndefined();
    } finally {
      await screen.unmount();
    }
  });

  it('orders Forget last below Customize with a visual category boundary in the header overflow menu', () => {
    const ordered = orderProjectHeaderMenuActions(
      [
        { id: 'availableOn', title: 'Available on', category: 'project', onSelect: () => {} },
        { id: 'terminal', title: 'Terminal', category: 'project', onSelect: () => {} },
        { id: 'forgetWorkspace', title: 'Forget api-dev…', category: 'retire', onSelect: () => {} },
      ],
      { id: 'customize-project-tabs', title: 'Customize…', category: 'customize', onSelect: () => {} },
    );
    expect(ordered.map((action) => action.id)).toEqual([
      'availableOn',
      'terminal',
      'customize-project-tabs',
      'forgetWorkspace',
    ]);
    expect(new Set(ordered.map((action) => action.category)).size).toBe(3);
  });

  it('carries New session on the bar, so a phone can open the Project-launched composer', async () => {
    const onNewSession = vi.fn();
    const screen = await renderScreen(
      <ProjectPhoneHeadView
        checkout={checkout}
        project={{ serverId: 'home', projectKey: 'project' }}
        launchers={{ testIdPrefix: 'project-header', showWorktreesButton: false }}
        onNewSession={onNewSession}
      />,
    );
    try {
      const add = screen.findHostByTestId('project-header-new-session');
      expect(add?.props.accessibilityLabel).toBe(t('projects.open.newSession'));
      await React.act(async () => {
        add!.props.onPress();
      });
      expect(onNewSession).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });

  // UI refinements decision 1 (LABPARITY-ACCEPT-G4-1118): Activity stands in destination heads only (the phone main tab
  // line: Projects, Store, Home). A pushed detail head draws none, so its Machine chip keeps its name.
  it('draws no Activity on the pushed Project head, even while background work runs', async () => {
    actionOperationStore.mergeSnapshots({
      serverId: 'server-1',
      snapshots: [{
        version: 1,
        operationId: 'operation-1',
        revision: 1,
        actionId: 'session.fork',
        state: 'running',
        scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'session-1' },
        title: 'Fork session',
        createdAt: 100,
        startedAt: 110,
        cancellation: 'unsupported',
      }],
    });
    const screen = await renderScreen(
      <ProjectPhoneHeadView
        checkout={checkout}
        project={{ serverId: 'home', projectKey: 'project' }}
        launchers={{ testIdPrefix: 'project-header', showWorktreesButton: false }}
      />,
    );
    try {
      expect(screen.findHostByTestId('project-phone-head.activity')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});
