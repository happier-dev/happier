import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { inventoryMachineKey, partitionIncludedRows } from '@/components/store/inventory/inventoryRows';
import {
  MANAGED_INVENTORY_PREVIEW_ROWS,
  ManagedInventoryDirectory,
  type ManagedInventoryKindSection,
} from '@/components/store/inventory/ManagedInventoryDirectory';
import type { ManagedInventoryKind } from '@/components/store/inventory/useManagedInventory';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { MachineManagedInventorySection } from './MachineManagedInventorySection';

const NO_OPEN = () => {};
const OVERVIEW_INVENTORY_KINDS = [
  'app', 'browserExtension', 'mcpServer', 'skill', 'agent', 'provider', 'plugin',
  'software', 'watchedService', 'setup', 'configuredBackup',
] as const satisfies readonly ManagedInventoryKind[];

/** Which of the block's sections a host shows (Agents & tools' filter). */
export type MachineInventoryBlockSection = 'installed' | 'apps';
const INSTALLED_KINDS = ['software', 'watchedService', 'provider', 'configuredBackup'] as const satisfies readonly ManagedInventoryKind[];
const APP_KINDS = ['app', 'plugin', 'browserExtension'] as const satisfies readonly ManagedInventoryKind[];
const ALL_SECTIONS: readonly MachineInventoryBlockSection[] = ['installed', 'apps'];

/**
 * What Happier manages on this Machine, as two sections of Agents & tools (lab b4): Installed (tools, watched services,
 * providers, backups) and Apps and plugins, the same inventory rows as Store → Installed scoped to the routed Machine,
 * each row saying its own state. Agents, skills and MCP servers have their own sections on the tab, so they are not
 * repeated here; the inventory still reads them so the tab counts what needs the person. The Machine page owns the
 * offline cause; these sections only show what the owners hold for this Machine.
 */
export function MachineInventoryBlock(
  props: Readonly<{
    serverId: string;
    machineId: string;
    scope: ServerAccountScope | null;
    /** The page already says this Machine is offline; the section adds no outage line of its own. */
    offline?: boolean;
    onAttentionCountChange?: (count: number) => void;
    /** The sections to show (default both). */
    sections?: readonly MachineInventoryBlockSection[];
    /** A host's search: only rows whose name contains it. */
    query?: string;
    /** Rows per section once every family has answered (the host's filter chip counts); null until then. */
    onCountsChange?: (counts: Readonly<Record<MachineInventoryBlockSection, number>> | null) => void;
  }>,
) {
  const focused = useOptionalScreenIsFocused() !== false;
  const layoutPresented = useLayoutPresentationActive();
  const router = useRouter();
  const serverIdentityId =
    getServerProfileById(props.serverId)?.serverIdentityId ?? null;
  const machine = React.useMemo(
    () =>
      serverIdentityId
        ? { serverIdentityId, machineId: props.machineId }
        : null,
    [serverIdentityId, props.machineId],
  );
  const query = React.useMemo(
    () =>
      machine
        ? {
            scope: props.scope,
            machine,
            projectKey: null,
            kinds: OVERVIEW_INVENTORY_KINDS,
            presented: focused && layoutPresented,
          }
        : null,
    [machine, props.scope, focused, layoutPresented],
  );
  const openInInstalled = React.useCallback(() => {
    if (!props.scope || !machine) return;
    const href = buildPluginsHomeRoute('app', {
      view: 'installed',
      filters: {
        machine: {
          include: [inventoryMachineKey(props.scope, machine)],
          exclude: [],
        },
      },
    });
    const result = runGuardedNavigation(() => router.push(href as never));
    if (result !== true)
      fireAndForget(result, { tag: 'MachineInventoryBlock.openInInstalled' });
  }, [machine, props.scope, router]);
  const shown = props.sections ?? ALL_SECTIONS;
  const kindSections = React.useMemo<readonly ManagedInventoryKindSection[]>(() => [
    ...(shown.includes('installed') ? [{
      key: 'installed',
      title: t('machineDetailPage.toolsTab.installed'),
      description: t('machineDetailPage.toolsTab.installedDescription'),
      descriptionPlacement: 'inline' as const,
      kinds: INSTALLED_KINDS,
      action: (
        <SectionActionButton
          testID="machine.inventory.openInInstalled"
          title={t('storeInstalled.openInInstalled')}
          destination
          onPress={openInInstalled}
        />
      ),
    }] : []),
    ...(shown.includes('apps') ? [{ key: 'apps', title: t('machineDetailPage.toolsTab.apps'), kinds: APP_KINDS }] : []),
  ], [openInInstalled, shown]);
  if (!query || !props.scope) return null;
  return (
    <MachineManagedInventorySection
      query={query}
      onAttentionCountChange={props.onAttentionCountChange}
      groupBy="kind"
      openKey={null}
      onOpenChange={NO_OPEN}
    >
      {(state) => (
        <>
          <InventoryCounts state={state} onCountsChange={props.onCountsChange} />
          <ManagedInventoryDirectory
            state={state}
            input={query}
            groupBy="kind"
            columns={1}
            preview={MANAGED_INVENTORY_PREVIEW_ROWS}
            kindSections={kindSections}
            {...(props.query === undefined ? {} : { query: props.query })}
            offlineStatedAbove={props.offline === true}
            testIDPrefix="machine.inventory"
          />
        </>
      )}
    </MachineManagedInventorySection>
  );
}

/** Reports each section's row count once every family it reads has answered. */
function InventoryCounts(props: Readonly<{
  state: Parameters<typeof ManagedInventoryDirectory>[0]['state'];
  onCountsChange?: (counts: Readonly<Record<MachineInventoryBlockSection, number>> | null) => void;
}>) {
  const { state, onCountsChange } = props;
  const settled = state.families.every((family) => family.result.coverage !== 'loading');
  // What ships with Happier is not listed here (its own Plugins page lists it), so it is not counted either.
  const added = React.useMemo(() => partitionIncludedRows(state.rows, state.presentations).added, [state.rows, state.presentations]);
  const installed = settled ? added.filter((row) => (INSTALLED_KINDS as readonly string[]).includes(row.kind)).length : -1;
  const apps = settled ? added.filter((row) => (APP_KINDS as readonly string[]).includes(row.kind)).length : -1;
  React.useEffect(() => {
    onCountsChange?.(installed < 0 || apps < 0 ? null : { installed, apps });
  }, [apps, installed, onCountsChange]);
  return null;
}
