import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});
// Popover positioning is a window/DOM boundary; render popover content inline.
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
afterEach(() => standardCleanup());

const { buildRequesterDisclosureStatusBadge } = await import('./managedComposerBadges');

const stages = [
  { id: 'create', label: 'Create VM', state: 'done' as const },
  { id: 'install', label: 'Install Happier', state: 'running' as const },
  { id: 'join', label: 'Join Personal Home', state: 'upcoming' as const },
];

describe('managed composer badges', () => {
  it('preserves an observed creation failure that is not an installation failure', async () => {
    const { buildManagedProgressStatusBadge } = await import('./managedComposerBadges');
    const badge = buildManagedProgressStatusBadge({
      machineName: 'Guest', mark: null, launch: '', stages: [], failed: true,
      label: 'Failed', failureLabel: 'Failed', failureTitle: 'Failed',
      message: 'Native creation was refused',
    });
    expect(badge.label).toBe('Failed');
    const screen = await renderScreen(<>{badge.renderPopover?.({ open: true,
      anchorRef: React.createRef<unknown>(), onRequestClose: () => undefined })}</>);
    expect(screen.getTextContent()).toContain('Native creation was refused');
    expect(screen.getTextContent()).not.toContain('couldn’t install');
  });

  it('labels the badge with the latest observed stage and turns warning only on an observed failure', async () => {
    const { buildManagedProgressStatusBadge } =
      await import('./managedComposerBadges');
    const running = buildManagedProgressStatusBadge({
      machineName: 'mac-vm-2',
      mark: null,
      launch: 'Mac desktop · macOS Tahoe',
      stages,
      failed: false,
      label: 'Installing Happier on mac-vm-2',
      message: 'Your message waits here until mac-vm-2 joins.',
    });
    expect(running.label).toBe('Installing Happier on mac-vm-2');
    // Creation in progress needs nothing from the user: the quiet badge (lab `m-pick-Aprog`).
    expect(running.tone).toBe('neutral');
    const failed = buildManagedProgressStatusBadge({
      machineName: 'mac-vm-2',
      mark: null,
      launch: 'Mac desktop',
      stages: stages.map((stage) =>
        stage.id === 'install'
          ? { ...stage, state: 'failed' as const }
          : stage,
      ),
      failed: true,
      label: 'Installing Happier on mac-vm-2',
      message: 'Retrying uses this same machine.',
    });
    expect(failed.label).toBe('Install failed');
    expect(failed.tone).toBe('warning');
  });

  it('says whose machine a requester session runs on and how the sign-in lands', async () => {
    const badge = buildRequesterDisclosureStatusBadge({
      owner: 'Ben',
      machine: 'build-01',
      signIn: 'scoped',
    });
    expect(badge.label).toBe('Runs on Ben’s build-01');
  });

  it('says someone else\u2019s machine when its owner has no display name, never a null or generic name', async () => {
    const { t } = await import('@/text');
    const badge = buildRequesterDisclosureStatusBadge({ owner: null, machine: 'NLDW4-5-40-40', signIn: 'full' });
    expect(badge.label).toBe(t('machineRequester.runsOnSomeoneElses', { machine: 'NLDW4-5-40-40' }));
    expect(badge.accessibilityLabel).not.toContain('null');
  });

  it('shows actual full sign-in and machine-user visibility, never scoped access, for the ordinary requester route', async () => {
    const badge = buildRequesterDisclosureStatusBadge({ owner: 'Alice', machine: 'devbox', signIn: 'full' });
    const screen = await renderScreen(<>{badge.renderPopover?.({ open: true,
      anchorRef: React.createRef<unknown>(), onRequestClose: () => undefined })}</>);
    const text = screen.getTextContent();
    expect(text).toContain('Your Happier sign-in is stored on devbox');
    expect(text).toContain('Alice and anyone who can sign in to devbox');
    expect(text).not.toContain('works only for this session');
  });

  it.each(['scoped', 'full'] as const)('names selected sign-in purposes without revealing their account references (%s)', async signIn => {
    const badge = buildRequesterDisclosureStatusBadge({ owner: 'Alice', machine: 'devbox', signIn,
      signInPurposes: ['OpenAI', 'Anthropic (native sign-in)'] });
    const screen = await renderScreen(<>{badge.renderPopover?.({ open: true,
      anchorRef: React.createRef<unknown>(), onRequestClose: () => undefined })}</>);
    expect(screen.getTextContent()).toContain('OpenAI');
    expect(screen.getTextContent()).toContain('Anthropic (native sign-in)');
    expect(screen.getTextContent()).not.toContain('Linear');
  });
});
