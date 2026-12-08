import * as React from 'react';
import { describe, expect, it, onTestFinished } from 'vitest';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { renderScreen } from '@/dev/testkit';
import {
  AppShellPluginUiProjectionValueProvider,
  type AppShellPluginUiProjectionValue,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
  EMPTY_PLUGIN_UI_PROJECTION,
  type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import type { DetailsTabState } from './detailsWorkspaceTypes';
import { useDetailsTabGlyphs } from './detailsTabGlyphs';

/**
 * Round-14 P2 #1: each Details group's glyph selector enumerated and sorted the destination placements and resolved
 * every plugin tab's glyph on any App Shell projection notification, though the shell already holds the sorted list by
 * `surfacePlacementsById` identity. An unrelated update must cost a group nothing; a changed declaration still shows.
 */
describe('Details tab glyphs', () => {
  const binding = normalizePluginUiDestinationBindingV1({
    pluginId: 'example.database',
    destinationId: 'statement',
    rendererId: 'statement',
    container: 'detailsTab',
    target: { kind: 'session' },
  });
  if (!binding) throw new Error('invalid details fixture');

  /** One declared Details destination, counting how often its glyph is resolved (each resolution reads its binding). */
  function projectionWithIcon(
    icon: string,
    counts: { enumerations: number; resolutions: number },
  ): PluginUiProjectionModel {
    const placement = Object.freeze({
      id: 'database-statement',
      pluginId: 'example.database',
      occurrenceId: 'statement',
      contributionKind: 'surfacePlacement' as const,
      descriptorId: 'statement',
      target: binding!.target,
      renderer: { kind: 'declarative' as const, contributionId: 'statement' },
      display: { icon },
      get binding() {
        counts.resolutions += 1;
        return binding!;
      },
    });
    // Every sort of the destination placements enumerates this map first.
    const surfacePlacementsById = new Proxy(
      { [placement.id]: placement },
      {
        ownKeys(target) {
          counts.enumerations += 1;
          return Reflect.ownKeys(target);
        },
      },
    );
    return {
      ...EMPTY_PLUGIN_UI_PROJECTION,
      surfacePlacementsById,
    } as unknown as PluginUiProjectionModel;
  }

  const pluginTab = (key: string): DetailsTabState => ({
    key,
    kind: 'pluginDetailsDestination',
    title: 'Statement',
    resource: {
      kind: 'pluginDetailsDestination',
      destination: { pluginId: 'example.database', localId: 'statement' },
    },
    isPinned: false,
    isPreview: false,
  });
  const groups = [0, 1, 2].map((index) =>
    Object.freeze([pluginTab(`statement-${index}`)]),
  );

  it('costs G groups no placement sort and no glyph resolution on an unrelated update, and shows a changed declaration', async () => {
    const counts = { enumerations: 0, resolutions: 0 };
    const seen = new Map<number, Readonly<Record<string, string>>>();
    const Group = React.memo(function Group(
      props: Readonly<{ index: number; tabs: readonly DetailsTabState[] }>,
    ) {
      seen.set(props.index, useDetailsTabGlyphs(props.tabs));
      return null;
    });
    const base: AppShellPluginUiProjectionValue = {
      pluginUiProjection: projectionWithIcon('database', counts),
      pluginBrowserProjection: null,
      phase: 'current',
      interactionEnabled: true,
      machineId: null,
      serverId: null,
      platform: 'web',
      accountLifetime: null,
      connectedAccountProjectionRevision: 1,
      reloadConnectedAccountProjection: () => {},
      clientExecutableActivation: { status: 'ready' },
      reloadClientExecutables: () => {},
    };
    const render = (value: AppShellPluginUiProjectionValue) => (
      <AppShellPluginUiProjectionValueProvider value={value}>
        {groups.map((tabs, index) => (
          <Group key={index} index={index} tabs={tabs} />
        ))}
      </AppShellPluginUiProjectionValueProvider>
    );
    const screen = await renderScreen(render(base));
    onTestFinished(() => screen.unmount());
    expect(
      groups.map((tabs, index) => seen.get(index)?.[tabs[0]!.key]),
    ).toEqual(['database', 'database', 'database']);

    // An executable-status change with the same placements: nothing to sort, nothing to resolve.
    counts.enumerations = 0;
    counts.resolutions = 0;
    await screen.update(
      render({
        ...base,
        connectedAccountProjectionRevision: 2,
        clientExecutableActivation: { status: 'establishing' },
      }),
    );
    expect(counts).toEqual({ enumerations: 0, resolutions: 0 });

    // A changed declaration reaches every group's tab glyph.
    await screen.update(
      render({
        ...base,
        connectedAccountProjectionRevision: 3,
        pluginUiProjection: projectionWithIcon('table', counts),
      }),
    );
    expect(
      groups.map((tabs, index) => seen.get(index)?.[tabs[0]!.key]),
    ).toEqual(['table', 'table', 'table']);
  });
});
