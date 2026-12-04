import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import type { ManagedProvisionerCard } from './managedMachineDisplay';
import { MachineProvisionerFlowTiles } from './MachineProvisionerSections';

afterEach(standardCleanup);

const TID = 'flow';

function card(
  id: string,
  over: Partial<ManagedProvisionerCard> = {},
): ManagedProvisionerCard {
  return {
    id,
    title: id,
    description: `${id} description`,
    mark: () => null,
    location: 'cloud',
    acquire: 'account',
    canSetUpHere: true,
    status: { tone: 'ready', label: 'Ready' },
    action: { kind: 'choose', label: 'Choose', onPress: vi.fn() },
    ...over,
  };
}

const needsAccount = (id: string) =>
  card(id, {
    needsSetup: true,
    status: { tone: 'none', label: 'No account yet' },
    action: {
      kind: 'repair',
      repair: 'connect',
      label: 'Connect',
      onPress: vi.fn(),
    },
  });

async function renderTiles(
  cards: readonly ManagedProvisionerCard[],
  selectedId: string | null = null,
) {
  const onSelect = vi.fn();
  const screen = await renderScreen(
    <MachineProvisionerFlowTiles
      cards={cards}
      controllerName="maya-mbp"
      selectedId={selectedId}
      onSelect={onSelect}
      compact={false}
      testID={TID}
    />,
  );
  return { screen, onSelect };
}

describe('the one-off flow’s where step (lab machine-pick-1204 o-1)', () => {
  it('groups only kinds your account is billed for under "In the cloud"; your own servers get their own group', async () => {
    const { screen } = await renderTiles([card('vercel', { billing: 'cloud' }), card('coder', { billing: 'unknown', acquire: 'daemon' })]);
    expect(screen.findByTestId(`${TID}.cloud.vercel`)).not.toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.coder`)).toBeNull();
    expect(screen.findByTestId(`${TID}.own.coder`)).not.toBeNull();
  });
  it('shows five cloud kinds, ready ones first, then one more tile that opens the rest in place and folds them back', async () => {
    const cloud = [
      needsAccount('e2b'),
      card('vercel'),
      needsAccount('modal'),
      card('daytona'),
      needsAccount('fly'),
      needsAccount('railway'),
      card('agent37'),
      needsAccount('hetzner'),
    ];
    const { screen } = await renderTiles(cloud);
    const shown = () =>
      cloud
        .map((entry) => entry.id)
        .filter((id) => screen.findByTestId(`${TID}.cloud.${id}`));
    expect(new Set(shown())).toEqual(new Set(['vercel', 'daytona', 'agent37', 'e2b', 'modal']));
    expect(screen.findByTestId(`${TID}.cloud.more`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${TID}.cloud.more`);
    expect(shown()).toHaveLength(cloud.length);
    await screen.pressByTestIdAsync(`${TID}.cloud.more`);
    expect(shown()).toHaveLength(5);
  });

  it('keeps a chosen kind in view when the rest fold away', async () => {
    const cloud = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => card(id));
    const { screen } = await renderTiles(cloud, 'g');
    expect(screen.findByTestId(`${TID}.cloud.g`)).not.toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.e`)).toBeNull();
  });

  it('chooses a tile without taking its step, and leaves a kind that must be installed first unchosen with its guide', async () => {
    const vercel = card('vercel');
    const guide = vi.fn();
    const cua = card('cua', {
      location: 'local',
      acquire: 'daemon',
      needsSetup: true,
      status: { tone: 'none', label: 'Not installed' },
      action: {
        kind: 'repair',
        repair: 'install',
        label: 'Get the app',
        onPress: guide,
      },
    });
    const { screen, onSelect } = await renderTiles([
      vercel,
      card('docker', { location: 'local', acquire: 'daemon' }),
      cua,
    ]);
    await screen.pressByTestIdAsync(`${TID}.cloud.vercel`);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('vercel');
    expect(vercel.action.onPress).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`${TID}.local.cua`);
    expect(onSelect).toHaveBeenCalledTimes(1);
    await screen.pressByTestIdAsync(`${TID}.cua.guide`);
    expect(guide).toHaveBeenCalledTimes(1);
  });
});
