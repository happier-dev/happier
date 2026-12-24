import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';

import { ApprovalProfilePageHeader } from './ApprovalProfilePageHeader';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
const stackOptions = vi.hoisted(() => ({ read: (): Record<string, unknown> | null => null }));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock, createStackOptionsCapture } = await import('@/dev/testkit/mocks/router');
  const stackOptionsCapture = createStackOptionsCapture();
  stackOptions.read = () => stackOptionsCapture.getResolved() as Record<string, unknown> | null;
  return createExpoRouterMock({
    stackOptionsCapture,
    router: {
      push: vi.fn(),
      back: vi.fn(),
      replace: vi.fn(),
      setParams: vi.fn(),
    },
  }).module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key: string) => key,
    translateLoose: (key: string) => key,
  });
});
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

afterEach(() => {
  storage.setState({ profileScope: null });
  standardCleanup();
});

const row = (
  access: ReadableApprovalProfileV1['access'],
): ReadableApprovalProfileV1 => ({
  id: 'artifact-careful',
  profile: { id: 'artifact-careful', name: 'Careful agent', actions: {} },
  access,
  ...(access === 'owner'
    ? {}
    : { ownerAccountId: 'account-leeroy', ownerDisplayName: 'Leeroy' }),
  revision: { headerVersion: 1, bodyVersion: 1 },
});

async function renderHeader(access: ReadableApprovalProfileV1['access']) {
  storage.setState({ profileScope: { serverId: 'home', accountId: 'account' } });
  return renderScreen(
    <ApprovalProfilePageHeader
      profileRow={row(access)}
      write={vi.fn()}
      machineChip={null}
    />,
  );
}

describe('ApprovalProfilePageHeader before its profile is known', () => {
  const renderUnread = (load: 'loading' | 'unavailable' | 'missing', onRetry = vi.fn()) => renderScreen(
    <ApprovalProfilePageHeader profileRow={null} load={load} onRetry={onRetry} write={vi.fn()} machineChip={null} />,
  );

  it('says a profile is gone only once the profiles were read without it', async () => {
    const loading = await renderUnread('loading');
    expect(loading.getTextContent()).not.toContain('workflows.triggers.guided.profile.notFound');
    expect(loading.findByTestId('settings-actions:approval-profile-page:load')).not.toBeNull();
    await loading.unmount();
    const missing = await renderUnread('missing');
    expect(missing.getTextContent()).toContain('workflows.triggers.guided.profile.notFoundDescription');
    expect(missing.findByTestId('settings-actions:approval-profile-page:load')).toBeNull();
    await missing.unmount();
  });

  it('offers to read again when the profiles could not be read', async () => {
    const retry = vi.fn();
    const screen = await renderUnread('unavailable', retry);
    expect(screen.getTextContent()).not.toContain('workflows.triggers.guided.profile.notFound');
    await screen.pressByTestIdAsync('settings-actions:approval-profile-page:load:retry');
    expect(retry).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

// Plan 03 S7 / 05 S7: the owner shares the profile; a person it was shared with to use sees who shared it and
// duplicates it to change it, and is never offered Rename or Delete of someone else's profile.
describe('ApprovalProfilePageHeader access', () => {
  // On a phone the settings bar names the parent and the page names itself; a title here showed the name twice.
  it('names the profile in the page and leaves the phone bar to the settings route', async () => {
    const screen = await renderHeader('owner');
    expect(screen.getTextContent()).toContain('Careful agent');
    expect(stackOptions.read()?.headerTitle).toBeUndefined();
  });

  it('offers Share, Rename and Delete to the owner', async () => {
    const screen = await renderHeader('owner');
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:share'),
    ).not.toBeNull();
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:duplicate'),
    ).toBeNull();
    const menu = screen.tree.root.find(
      (node) =>
        node.props?.testID === 'settings-actions:approval-profile-page:menu' &&
        Array.isArray(node.props?.actions),
    );
    const itemIds = (menu.props.actions as ReadonlyArray<{ id: string }>).map(
      (item) => item.id,
    );
    expect(itemIds).toEqual(['copyTo', 'rename', 'delete']);
    expect(screen.getTextContent()).not.toContain(
      'workflows.triggers.guided.profile.sharedBy',
    );
    await screen.unmount();
  });

  it('offers Share and Rename to an admin, but gates Delete to the owner', async () => {
    const screen = await renderHeader('admin');
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:share'),
    ).not.toBeNull();
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:duplicate'),
    ).toBeNull();
    const menu = screen.tree.root.find(
      (node) =>
        node.props?.testID === 'settings-actions:approval-profile-page:menu' &&
        Array.isArray(node.props?.actions),
    );
    const itemIds = (menu.props.actions as ReadonlyArray<{ id: string }>).map(
      (item) => item.id,
    );
    expect(itemIds).toEqual(['copyTo', 'rename']);
    await screen.unmount();
  });

  it('shows who shared a view-only profile and offers Copy to without edit actions', async () => {
    const screen = await renderHeader('view');
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:share'),
    ).toBeNull();
    const menu = screen.tree.findAllByType(PageHeaderMenu)
      .find(node => node.props.testID === 'settings-actions:approval-profile-page:menu');
    expect(menu?.props.actions.map((action: { id: string }) => action.id)).toEqual(['copyTo']);
    expect(screen.getTextContent()).toContain(
      'workflows.triggers.guided.profile.sharedBy',
    );
    expect(screen.getTextContent()).toContain(
      'workflows.triggers.guided.profile.sharedWithYouToUse',
    );
    await screen.unmount();
  });

  it('lets an editor rename but not share or delete', async () => {
    const screen = await renderHeader('edit');
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:share'),
    ).toBeNull();
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:duplicate'),
    ).toBeNull();
    expect(
      screen.findByTestId('settings-actions:approval-profile-page:menu'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'workflows.triggers.guided.profile.sharedWithYouToChange',
    );
    await screen.unmount();
  });
});
