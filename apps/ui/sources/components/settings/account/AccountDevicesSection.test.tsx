import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import {
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    {},
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(() => standardCleanup());

const { AccountDevicesSectionView } = await import('./AccountDevicesSection');
const { Item } = await import('@/components/ui/lists/Item');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { Icon } = await import('@/components/ui/icons/Icon');
const { t } = await import('@/text');

const now = Date.now();
const signIns: readonly AccountSignIn[] = [
  {
    id: 'here',
    kind: 'account',
    method: 'key_challenge',
    label: 'Safari',
    createdAt: now - 3_600_000,
    lastSeenAt: now - 5 * 60_000,
    machineId: null,
    current: true,
  },
  {
    id: 'unnamed',
    kind: 'account',
    method: 'key_challenge',
    label: null,
    createdAt: now - 3_600_000,
    lastSeenAt: null,
    machineId: null,
    current: false,
  },
];

describe('Account → Devices', () => {
  it('reads like its sibling sections: plain title, one verb, a named row and ages rather than dates', async () => {
    const screen = await renderScreen(
      <AccountDevicesSectionView
        signIns={signIns}
        legacySignIns="none"
        onSignOutLegacy={vi.fn(async () => {})}
        onLogout={vi.fn()}
        onSignOut={vi.fn(async () => {})}
      />,
    );
    const group = screen.findAllByType(ItemGroup as never)[0]!;
    expect(group.props.title).toBe(t('settingsAccount.devices'));
    // Every row's action is the same verb, this device's included.
    const actions = screen.findAllByType(RoundButton as never)
      .map((node) => node.props.title);
    expect(actions).toEqual([
      t('settingsAccount.deviceSignIns.signOut'),
      t('settingsAccount.deviceSignIns.signOut'),
    ]);
    // A sign-in without a name is titled by what it is; how it signed in is detail, never part of its name.
    const unnamed = findTestInstanceByTypeWithProps(screen, Item, {
      testID: 'settings-account-device:unnamed',
    });
    expect(unnamed?.props.title).toBe(
      t('settingsAccount.deviceSignIns.kinds.app'),
    );
    expect(unnamed?.props.subtitle).toContain(
      t('settingsAccount.deviceSignIns.methods.recoveryKey'),
    );
    const here = findTestInstanceByTypeWithProps(screen, Item, {
      testID: 'settings-account-device:here',
    });
    expect(here?.props.subtitle).toContain(
      t('settingsAccount.deviceSignIns.lastSeen', {
        date: t('time.minutesAgo', { count: 5 }),
      }),
    );
    // This device on the web is a browser, not a phone.
    const hereIcon = here?.props.icon as React.ReactElement<{ name: string }>;
    expect(hereIcon.type).toBe(Icon);
    expect(hereIcon.props.name).toBe('browsers');
  });
  it('gives a CLI on a Machine one control and the older sign-ins a history glyph', async () => {
    const cli: AccountSignIn = {
      id: 'cli', kind: 'terminal', method: 'terminal_pairing', label: 'devbox', createdAt: now - 3_600_000,
      lastSeenAt: now - 60_000, machineId: 'machine-1', current: false,
    };
    const screen = await renderScreen(
      <AccountDevicesSectionView
        signIns={[cli]}
        legacySignIns="possible"
        machineNames={{ 'machine-1': 'devbox' }}
        onSignOutLegacy={vi.fn(async () => {})}
        onLogout={vi.fn()}
        onSignOut={vi.fn(async () => {})}
      />,
    );
    // One row, one control: the row is not also a way to the Machine.
    const row = findTestInstanceByTypeWithProps(screen, Item, { testID: 'settings-account-device:cli' });
    expect(row?.props.onPress).toBeUndefined();
    expect(row?.props.showChevron).toBe(false);
    const legacy = findTestInstanceByTypeWithProps(screen, Item, { testID: 'settings-account-legacy-sign-ins' });
    expect((legacy?.props.icon as React.ReactElement<{ name: string }>).props.name).toBe('clock-counter-clockwise');
  });
  it('says how many devices are signed in beside the title, and an age once when signed in and last seen agree', async () => {
    const sameSpan: AccountSignIn = { id: 'phone', kind: 'account', method: 'qr', label: 'iPhone',
      createdAt: now - 6 * 3_600_000 - 20 * 60_000, lastSeenAt: now - 6 * 3_600_000 - 19 * 60_000, machineId: null, current: false };
    const screen = await renderScreen(
      <AccountDevicesSectionView
        signIns={[...signIns, sameSpan]}
        legacySignIns="none"
        onSignOutLegacy={vi.fn(async () => {})}
        onLogout={vi.fn()}
        onSignOut={vi.fn(async () => {})}
      />,
    );
    const group = screen.findAllByType(ItemGroup as never)[0]!;
    // The quiet count beside the title says how many devices hold a sign-in.
    expect((group.props.titleAccessory as React.ReactElement<{ count: number }>).props.count).toBe(3);
    const phone = findTestInstanceByTypeWithProps(screen, Item, { testID: 'settings-account-device:phone' });
    const age = t('time.hoursAgo', { count: 6 });
    expect(phone?.props.subtitle).toContain(t('settingsAccount.deviceSignIns.lastSeen', { date: age }));
    expect(phone?.props.subtitle).not.toContain(t('settingsAccount.deviceSignIns.signedInAt', { date: age }));
    // A device seen after it signed in keeps both facts.
    const here = findTestInstanceByTypeWithProps(screen, Item, { testID: 'settings-account-device:here' });
    expect(here?.props.subtitle).toContain(t('settingsAccount.deviceSignIns.signedInAt', { date: t('time.hoursAgo', { count: 1 }) }));
  });
});
