import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { isKnownIconName } from '@/components/ui/icons/iconNames';
import { t } from '@/text';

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
    billing: 'cloud',
    acquire: 'account',
    canSetUpHere: true,
    readiness: 'ready',
    status: { tone: 'ready', label: 'Ready' },
    action: { kind: 'choose', label: 'Choose', onPress: vi.fn() },
    ...over,
  };
}

const needsAccount = (id: string) =>
  card(id, {
    needsSetup: true,
    readiness: 'needsAccount',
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
  it('never files a kind whose billing is undeclared under "your account is billed"', async () => {
    const { screen } = await renderTiles([card('vercel'), card('undeclared', { billing: undefined })]);
    expect(screen.findByTestId(`${TID}.cloud.vercel`)).not.toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.undeclared`)).toBeNull();
    expect(screen.findByTestId(`${TID}.own.undeclared`)).not.toBeNull();
  });
  it('shows six cloud kinds, ready ones first, then a centred "+N more" control below the grid that opens the rest in place and folds them back (owner 2026-12-07)', async () => {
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
    // Six provider tiles fill the grid; the rest wait behind one control under it, never a seventh tile.
    expect(new Set(shown())).toEqual(new Set(['vercel', 'daytona', 'agent37', 'e2b', 'modal', 'fly']));
    const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
    const { TextLinkButton } = await import('@/components/ui/buttons/TextLinkButton');
    const cloudTiles = () => screen.tree.findAllByType(SelectionTiles).find((node) => node.props.testIdPrefix === `${TID}.cloud`)!;
    expect(new Set(cloudTiles().props.options.map((option: { id: string }) => option.id))).toEqual(new Set(shown()));
    const more = () => screen.findByTestId(`${TID}.cloud.more`);
    const moreIcon = () => screen.tree.findAllByType(TextLinkButton).find((node) => node.props.testID === `${TID}.cloud.more`)?.props.icon;
    expect(more()?.props.accessibilityLabel).toBe(t('managedOneOff.more', { count: 2 }));
    await screen.pressByTestIdAsync(`${TID}.cloud.more`);
    expect(shown()).toHaveLength(cloud.length);
    expect(cloudTiles().props.options).toHaveLength(cloud.length);
    expect(more()?.props.accessibilityLabel).toBe(t('managedOneOff.showFewer'));
    // A name without a glyph would leave an empty box beside the label.
    expect(isKnownIconName(moreIcon())).toBe(true);
    await screen.pressByTestIdAsync(`${TID}.cloud.more`);
    expect(shown()).toHaveLength(6);
  });

  it('leads with kinds you connected, then kinds this device can connect, then kinds that need the app, catalog order within each (REREVIEW-E-1208 #1)', async () => {
    const needsApp = (id: string) => card(id, {
      needsSetup: true,
      status: { tone: 'none', label: 'Needs the app' },
      action: { kind: 'handoff', label: 'Get the app', onPress: vi.fn() },
    });
    // Connected, with one more step its own (a Vercel project): still a kind the person has, so it leads.
    const connected = card('vercel', { needsSetup: true, readiness: 'needsSetup', status: { tone: 'attention', label: 'Needs setup' },
      action: { kind: 'choose', label: 'Choose', disabled: true, onPress: vi.fn() } });
    const checking = card('checking', { readiness: 'unverified', needsSetup: true, status: { tone: 'none', label: 'Checking' },
      action: { kind: 'choose', label: 'Choose', disabled: true, onPress: vi.fn() } });
    // A kind only one of your machines can run, with none there, can't go on from here either.
    const needsMachine = (id: string) => card(id, { needsSetup: true, requiresController: true, status: { tone: 'none', label: '' } });
    const cloud = [checking, needsApp('agent37'), needsApp('boat'), needsApp('crabbox'), needsMachine('cua'), needsAccount('daytona'),
      needsApp('digitalocean'), needsAccount('e2b'), needsMachine('modal'), needsAccount('upstash'), connected];
    const { screen } = await renderTiles(cloud);
    const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
    const order = () => screen.tree.findAllByType(SelectionTiles).find((node) => node.props.testIdPrefix === `${TID}.cloud`)!
      .props.options.map((option: { id: string }) => option.id);
    expect(order()).toEqual(['vercel', 'checking', 'daytona', 'e2b', 'upstash', 'agent37']);
  });

  it('holds the catalog order while any kind is still checking, then sorts once they have answered (REREVIEW-H P3-7)', async () => {
    const checking = card('boat', { checking: true, needsSetup: true, status: { tone: 'none', label: 'Checking' },
      action: { kind: 'choose', label: 'Choose', disabled: true, onPress: vi.fn() } });
    const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
    const order = (screen: Awaited<ReturnType<typeof renderTiles>>['screen']) => screen.tree.findAllByType(SelectionTiles)
      .find((node) => node.props.testIdPrefix === `${TID}.cloud`)!.props.options.map((option: { id: string }) => option.id);
    const pending = await renderTiles([checking, needsAccount('e2b'), card('vercel')]);
    expect(order(pending.screen)).toEqual(['boat', 'e2b', 'vercel']);
    const settled = await renderTiles([{ ...checking, checking: undefined, readiness: 'ready', status: { tone: 'ready', label: 'Ready' } }, needsAccount('e2b'), card('vercel')]);
    expect(order(settled.screen)).toEqual(['boat', 'vercel', 'e2b']);
  });

  it('never folds a connected kind behind "+N more"', async () => {
    const connected = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => card(id));
    const { screen } = await renderTiles([...connected, needsAccount('x'), needsAccount('y')]);
    for (const entry of connected) expect(screen.findByTestId(`${TID}.cloud.${entry.id}`)).not.toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.x`)).toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.more`)?.props.accessibilityLabel).toBe(t('managedOneOff.more', { count: 2 }));
  });

  it('keeps a chosen kind in view when the rest fold away', async () => {
    const cloud = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(needsAccount);
    const { screen } = await renderTiles(cloud, 'g');
    expect(screen.findByTestId(`${TID}.cloud.g`)).not.toBeNull();
    expect(screen.findByTestId(`${TID}.cloud.f`)).toBeNull();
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

  it.each(['install', 'connect'] as const)('shows a failed %s repair only on its tile', async (repair) => {
    const failure = { ok: false as const, code: 'repair_failed', reason: 'repair_failed' };
    const { screen } = await renderTiles([card('vercel'), card('native', {
      repairFailure: failure,
      action: { kind: 'repair', repair, label: 'Set up', onPress: vi.fn() },
    })], repair === 'connect' ? 'native' : null);

    expect(screen.tree.findAll(node => node.props.testID === `${TID}.cloud.native.repairFailure`
      && node.props.diagnosticCode === failure.reason).length).toBeGreaterThan(0);
    expect(screen.findByTestId(`${TID}.cloud.vercel.repairFailure`)).toBeNull();
  });

  it('says why a kind is unavailable and offers its Retry, and does not let it be chosen', async () => {
    const retry = vi.fn();
    const lima = card('lima', {
      location: 'local',
      acquire: 'daemon',
      needsSetup: true,
      hint: 'Lima isn’t running on maya-mbp',
      status: { tone: 'attention', label: 'Unavailable' },
      action: { kind: 'retry', label: 'Retry', onPress: retry },
    });
    const { screen, onSelect } = await renderTiles([card('vercel'), lima]);
    expect(screen.getTextContent()).toContain('Lima isn’t running on maya-mbp');
    await screen.pressByTestIdAsync(`${TID}.local.lima`);
    expect(onSelect).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`${TID}.lima.retry`);
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
