/**
 * The Roles detail of the engine popover says which role and model are in use as "Uses {role} · {model}",
 * never "Effective:" (07 §2.3 item 18).
 */
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { RolesRailDetailView } = await import('./RolesRailDetail');

describe('RolesRailDetailView', () => {
  it('selects a live Role with an unavailable default Agent and keeps a missing Role disabled', async () => {
    const onChoose = vi.fn();
    const onManageRoles = vi.fn();
    const screen = await renderScreen(
      <RolesRailDetailView
        value={null}
        sessionId="active-session"
        onChange={onChoose}
        onManageRoles={onManageRoles}
        roles={[
          { roleId: 'reviewer', name: 'Reviewer', purpose: '', unavailable: 'engine' },
          { roleId: 'missing', name: 'Missing Role', purpose: '', unavailable: 'role' },
        ]}
      />,
    );

    await screen.pressByTestIdAsync('roles-rail-option:reviewer');
    expect(onChoose).toHaveBeenCalledWith('reviewer');
    expect(onManageRoles).not.toHaveBeenCalled();
    expect(screen.findByTestId('roles-rail-option:missing')?.props.accessibilityState).toMatchObject({ disabled: true });
    await screen.unmount();
  });

  it('opens Manage roles for an unavailable Agent when choosing a Role for launch', async () => {
    const onChoose = vi.fn();
    const onManageRoles = vi.fn();
    const screen = await renderScreen(
      <RolesRailDetailView
        value={null}
        onChange={onChoose}
        onManageRoles={onManageRoles}
        roles={[{ roleId: 'reviewer', name: 'Reviewer', purpose: '', unavailable: 'engine' }]}
      />,
    );

    await screen.pressByTestIdAsync('roles-rail-option:reviewer');
    expect(onManageRoles).toHaveBeenCalledOnce();
    expect(onChoose).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('says the chosen role and its model as "Uses", not "Effective:"', async () => {
    const screen = await renderScreen(
      <RolesRailDetailView
        value="builder"
        onChange={() => {}}
        roles={[
          {
            roleId: 'builder',
            name: 'Builder',
            purpose: 'Makes the change',
            engineLabel: 'Opus 5.5 · High',
          },
          { roleId: 'reviewer', name: 'Reviewer', purpose: 'Reviews a change' },
        ]}
      />,
    );
    const texts = screen
      .findAll((node) => typeof node.children?.[0] === 'string')
      .map((node) => String(node.children[0]));
    expect(texts).toContain(
      t('roles.rail.uses', { label: 'Builder ·\u00A0Opus 5.5 · High' }),
    );
    expect(texts.some((text) => text.startsWith('Effective'))).toBe(false);
    await screen.unmount();
  });
});
