import * as React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '@happier-dev/protocol/account/publicProfile';
import type { PublicProfileMetadataSelectionV1 } from '@happier-dev/protocol/account/publicProfileIntents';

import { renderScreen, waitForTestEvent } from '@/dev/testkit';
import { readProjectSourceAddressMachines } from '@/components/projects/sources/projectSourceAddressMachines';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { PublicProfileDetailsPanel } from './PublicProfileDetailsPanel';

function Harness(
  props: Readonly<{
    scope?: ServerAccountScope;
    onChange: (metadata: PublicProfileMetadataSelectionV1) => void;
  }>,
) {
  const [metadata, setMetadata] =
    React.useState<PublicProfileMetadataSelectionV1>({});
  return (
    <PublicProfileDetailsPanel
      scope={props.scope ?? { serverId: 'server', accountId: 'owner' }}
      policy={DEFAULT_PUBLIC_PROFILE_POLICY_V1}
      metadata={metadata}
      onMetadataChange={(next) => {
        setMetadata(next);
        props.onChange(next);
      }}
      period="90days"
      onPeriodChange={() => {}}
      theme="auto"
      themeUnavailableReason={null}
      onThemeChange={() => {}}
      hasAccountPhoto={false}
    />
  );
}

describe('PublicProfileDetailsPanel', () => {
  // The first address read loads the Action executor; on a fresh copy that alone takes longer than a wait allows.
  beforeAll(async () => { await import('@/sync/ops/actions/defaultActionExecutor'); });

  it('keeps the words and complete https links in the draft, and says when an item is not shared', async () => {
    const seen: PublicProfileMetadataSelectionV1[] = [];
    const screen = await renderScreen(
      <Harness onChange={(next) => seen.push(next)} />,
    );
    await act(async () => {
      screen
        .findByTestId('public-profile-details-bio')!
        .props.onChangeText('Building Happier.');
    });
    expect(seen.at(-1)).toEqual({ bio: 'Building Happier.' });
    await act(async () => {
      screen.findByTestId('public-profile-details-links.add')!.props.onPress();
    });
    await act(async () => {
      screen
        .findByTestId('public-profile-details-links.item.0')!
        .props.onChangeText('leeroy.dev');
    });
    // An address visitors could not open is never sent; the field says why.
    expect(seen.at(-1)).toEqual({ bio: 'Building Happier.' });
    expect(screen.getTextContent()).toContain(
      t('publicIdentity.details.linkInvalid'),
    );
    await act(async () => {
      screen
        .findByTestId('public-profile-details-links.item.0')!
        .props.onChangeText('https://leeroy.dev/');
    });
    expect(seen.at(-1)).toEqual({
      bio: 'Building Happier.',
      links: [{ label: 'leeroy.dev', url: 'https://leeroy.dev/' }],
    });
    // Bio and Links are off by default in Public data (Photo is on): one line says so, never one per row.
    const items = ['bio', 'links'].map((field) => t(`publicIdentity.publicData.fields.${field as 'bio'}`)).join(', ');
    expect(screen.getTextContent()).toContain(t('publicIdentity.details.notSharedMany', { items }));
    expect(screen.getTextContent()).not.toContain(t('publicIdentity.details.notShared', { item: t('publicIdentity.publicData.fields.bio') }));
  });

  it('adds a GitHub address resolved by the App without a Machine or visibility hint', async () => {
    const home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://profile-address.test', accountId: 'owner',
      accountMode: 'plain' }], route: (request) => {
        if (request.method === 'GET' && request.path === '/v1/machines') return Response.json([]);
      } });
    const { id: serverId, serverUrl } = home.homes.a!;
    try {
      publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 0 });
      const inventory = await waitForTestEvent(
        storage.subscribe,
        () => readProjectSourceAddressMachines(serverId),
        (value) => value.inventoryStatus === 'idle',
      );
      expect(inventory.machines).toEqual([]);
      const seen: PublicProfileMetadataSelectionV1[] = [];
      const screen = await renderScreen(<Harness scope={{ serverId, accountId: 'owner' }} onChange={next => seen.push(next)} />);
      await act(async () => {
        screen.findByTestId('public-profile-details-repository')!.props.onChangeText('https://github.com/happier-dev/happier');
      });
      await act(async () => { screen.findByTestId('public-profile-details-repository-add')!.props.onPress(); });
      await vi.waitFor(() => {
        const repository = seen.at(-1)?.projectSelections?.[0]?.repository;
        expect(repository, screen.findByTestId('public-profile-details-repository')!.props.error).toEqual({
          nameWithOwner: 'happier-dev/happier', webUrl: 'https://github.com/happier-dev/happier',
          cloneUrl: 'https://github.com/happier-dev/happier',
        });
      }, { timeout: 20_000 });
    } finally { await home.dispose(); }
  }, 30_000);

  it('names the computer that could not check a repository address', async () => {
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'reader', accountId: 'owner',
      machine: { active: true, activeAt: Date.now() } })], true, { sourceServerId: 'server' });
    storage.getState().markMachineListSettled('server');
    const screen = await renderScreen(<Harness onChange={() => {}} />);
    const field = () => screen.findByTestId('public-profile-details-repository')!;
    await act(async () => { field().props.onChangeText('https://git.example.test/acme/app'); });
    await act(async () => { screen.findByTestId('public-profile-details-repository-add')!.props.onPress(); });
    const machine = getMachineDisplayName(storage.getState().machineListByServerId.server![0]!);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sources.addressCheckFailed', { machine })));
  });
});
