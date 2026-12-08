import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { MachineAgentsSection } from '@/components/machines/agents/MachineAgentsSection';
import { MachineSetupSummarySection } from '@/components/machines/setup/MachineSetupSummarySection';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { type SelectionListFilter } from '@/components/ui/selectionList';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { MachineCapabilitiesSection } from './MachineCapabilitiesSection';
import { MachineInventoryBlock, type MachineInventoryBlockSection } from './MachineInventoryBlock';
import { useMachinePageState } from './machinePageContext';
import type { MachinePageTabBodyProps } from './machinePageTabQuery';
import { useMachineTabCompactLayout } from './useMachineTabCompactLayout';

type ToolsFilter = 'all' | 'agents' | 'skills' | 'mcp' | 'installed' | 'apps' | 'setup';
type ToolsCounts = Readonly<Record<Exclude<ToolsFilter, 'all'>, number | null>>;
const FILTERS: readonly Readonly<{ id: ToolsFilter; key: `machineDetailPage.toolsTab.${ToolsFilter}` }>[] = [
  { id: 'all', key: 'machineDetailPage.toolsTab.all' },
  { id: 'agents', key: 'machineDetailPage.toolsTab.agents' },
  { id: 'skills', key: 'machineDetailPage.toolsTab.skills' },
  { id: 'mcp', key: 'machineDetailPage.toolsTab.mcp' },
  { id: 'installed', key: 'machineDetailPage.toolsTab.installed' },
  { id: 'apps', key: 'machineDetailPage.toolsTab.apps' },
  { id: 'setup', key: 'machineDetailPage.toolsTab.setup' },
];
const NO_COUNTS: ToolsCounts = { agents: null, skills: null, mcp: null, installed: null, apps: null, setup: null };
const SKILLS_ONLY = ['skill'] as const;
const MCP_ONLY = ['mcp_server'] as const;
const INSTALLED_ONLY: readonly MachineInventoryBlockSection[] = ['installed'];
const APPS_ONLY: readonly MachineInventoryBlockSection[] = ['apps'];
const SETUP_PARAMS = Object.freeze({ id: 'setup' as const });

/**
 * Agents & tools (machine-surfaces-1204 b4): one collection of what sessions here can use and what Happier manages
 * here: Agents, Skills, MCP servers, Installed, Apps and plugins, then Setup, each a titled sheet with its count. The
 * filter chips narrow it to one section and "Find a tool" to the rows whose names match; each row says its own state
 * once (a sign-in an agent needs is on that agent's row), and the tab's count is what needs the person.
 */
export function MachineToolsTab(props: MachinePageTabBodyProps) {
  const { target, onInventoryAttentionCountChange } = useMachinePageState();
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  const scope = binding?.isCurrent() ? binding.scope : null;
  const layout = useMachineTabCompactLayout();
  const [filter, setFilter] = React.useState<ToolsFilter>('all');
  const [query, setQuery] = React.useState('');
  const [counts, setCounts] = React.useState<ToolsCounts>(NO_COUNTS);
  const setCount = React.useCallback((key: keyof ToolsCounts, value: number | null) => {
    setCounts((current) => (current[key] === value ? current : { ...current, [key]: value }));
  }, []);
  const onAgents = React.useCallback((count: number | null) => setCount('agents', count), [setCount]);
  const onScope = React.useCallback((totals: Readonly<{ skill: number | null; mcp_server: number | null }>) => {
    setCount('skills', totals.skill);
    setCount('mcp', totals.mcp_server);
  }, [setCount]);
  const onInventory = React.useCallback((value: Readonly<Record<MachineInventoryBlockSection, number>> | null) => {
    setCount('installed', value?.installed ?? null);
    setCount('apps', value?.apps ?? null);
  }, [setCount]);
  const onSetup = React.useCallback((count: number | null) => setCount('setup', count), [setCount]);
  const openSetup = React.useCallback(() => props.setParams(SETUP_PARAMS), [props]);

  const known = Object.values(counts);
  const total = known.every((value) => value !== null) ? known.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
  const filters = React.useMemo<SelectionListFilter[]>(() => FILTERS.map((entry) => {
    const count = entry.id === 'all' ? total : counts[entry.id];
    return {
      id: `machine-tools-filter-${entry.id}`,
      testID: `machine-tools.filter.${entry.id}`,
      label: t(entry.key),
      selected: filter === entry.id,
      onToggle: () => setFilter(entry.id),
      // A count not known yet holds its slot, so the chips do not move when it lands.
      ...(count === null ? { reserveCount: true } : { count: String(count) }),
    };
  }), [counts, filter, total]);
  const shows = (section: Exclude<ToolsFilter, 'all'>) => filter === 'all' || filter === section;
  const offline = props.online === false;

  const search = (
    <CompactSearchField
      testID="machine-tools.search"
      value={query}
      onChangeText={setQuery}
      placeholder={t('machineDetailPage.toolsTab.find')}
      placement="inline"
      style={layout.compact ? undefined : styles.search}
    />
  );
  return (
    <View testID="machine-tools" onLayout={layout.onLayout}>
      {/* In a bare section, so the filter row stands on the sheets' edge like the sections beneath it. */}
      <ItemGroup testID="machine-tools.toolbar" header="none" surface="none">
      <View style={[styles.toolbar, layout.compact ? styles.toolbarStacked : null]}>
        <View style={styles.chips}>
          <SelectionListFilterChips testID="machine-tools.filters" filters={filters}
            placement={layout.compact ? 'row' : 'inline'} edge="field" />
        </View>
        {search}
      </View>
      </ItemGroup>
      {shows('agents') ? (
        <MachineAgentsSection
          serverId={props.serverId}
          machineId={props.machineId}
          machineName={target.machineSentenceName}
          query={query}
          onInstalledCountChange={onAgents}
        />
      ) : null}
      {shows('skills') || shows('mcp') ? (
        <MachineCapabilitiesSection
          machineId={props.machineId}
          machineName={props.machineName}
          offline={offline}
          presentation="stacked"
          lists={filter === 'skills' ? SKILLS_ONLY : filter === 'mcp' ? MCP_ONLY : undefined}
          query={query}
          onTotalsChange={onScope}
        />
      ) : null}
      {shows('installed') || shows('apps') ? (
        <MachineInventoryBlock
          serverId={props.serverId}
          machineId={props.machineId}
          scope={scope}
          offline={offline}
          onAttentionCountChange={onInventoryAttentionCountChange}
          sections={filter === 'installed' ? INSTALLED_ONLY : filter === 'apps' ? APPS_ONLY : undefined}
          query={query}
          onCountsChange={onInventory}
        />
      ) : null}
      {shows('setup') ? (
        <MachineSetupSummarySection
          serverId={props.serverId}
          machineId={props.machineId}
          machineName={props.machineName}
          online={props.online}
          query={query}
          onOpenSetup={openSetup}
          onCountChange={onSetup}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  toolbarStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  // The chips keep their whole names; the search takes the rest of the row (lab b4).
  chips: {
    flexShrink: 0,
  },
  search: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
  },
}));
