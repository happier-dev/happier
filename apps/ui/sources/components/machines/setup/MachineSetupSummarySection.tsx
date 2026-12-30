import * as React from 'react';
import { machineSetupSourceOriginKeyV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { useUnistyles } from 'react-native-unistyles';

import { useMachineCliSignIns } from '@/agents/machineAgents/signIn/useAgentSignIn';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { machineSetupItemPresentation } from '@/components/settings/machines/managed/machineSetupItems';
import { useMachineSetupPresetChoices } from '@/components/settings/machines/managed/machineSetupPresetChoices';
import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SkeletonItem } from '@/components/ui/lists/SkeletonRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { machineSetupSourceName } from './machineSetupSourceName';
import { readAttachedMachineSetupSources } from './MachineSetupTab';
import { useRecordedMachinePresets } from './useRecordedMachinePresets';
import { readMachineSetupRecipes, readOpenedMachineSetupSources, useMachineSetup } from './useMachineSetup';

const NO_SOURCES = Object.freeze([]) as readonly never[];
const NO_PRESETS = Object.freeze([]) as readonly never[];

/**
 * Agents & tools › Setup (lab b4): what this machine is set up with, as one sheet: each attached preset, its recipes
 * and the tools' sign-ins, each row opening the Setup page, where changes are reviewed in place. Agents' own sign-ins
 * are said on their Agents rows, so they are not counted again here.
 */
export function MachineSetupSummarySection(props: Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  online: boolean | null;
  /** A host's search: rows whose title contains it. */
  query?: string;
  onOpenSetup: () => void;
  onCountChange?: (count: number | null) => void;
}>) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const presented = useLayoutPresentationActive();
  const canManage = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
  const setup = useMachineSetup({ serverId: props.serverId, machineId: props.machineId, active: presented,
    online: props.online, canCheck: canManage });
  const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
  const presets = useMachinePresets(serverIds, undefined, { demandContent: false });
  const presetCatalog = presets.presetsByServerId[props.serverId] ?? NO_PRESETS;
  const opened = React.useMemo(() => readOpenedMachineSetupSources(setup.sourcePresentations), [setup.sourcePresentations]);
  const recipes = React.useMemo(() => readMachineSetupRecipes(setup.plan, opened, setup.observation),
    [opened, setup.plan, setup.observation]);
  const attached = React.useMemo(() => readAttachedMachineSetupSources(setup.plan?.sources ?? NO_SOURCES, opened),
    [opened, setup.plan?.sources]);
  const scope = useServerCredentialAccountScopeBinding(props.serverId).binding?.scope ?? null;
  const recorded = useRecordedMachinePresets({ serverId: props.serverId, machineId: props.machineId, scope,
    presented: presented && (!canManage || setup.plan === null && props.online === false) });
  // Only a preset that came with a plugin needs the plugins' lists, for its name.
  const { choices: presetList } = useMachineSetupPresetChoices(scope, presetCatalog,
    presented && (attached.some(source => source.reference.kind === 'bundledPreset')
      || recorded.rows.some(row => row.source.kind === 'bundledPreset')));
  const { items: signInRows } = useMachineCliSignIns({ serverId: props.serverId, machineId: props.machineId,
    presented: presented && props.online !== false });
  const toolSignIns = signInRows.filter((row) => row.kind === 'systemTool');

  const needle = props.query?.trim().toLocaleLowerCase() ?? '';
  const matches = (text: string) => needle.length === 0 || text.toLocaleLowerCase().includes(needle);
  const recipeNames = recipes.map((recipe) => machineSetupItemPresentation(recipe.item, null).title);
  const rows = [
    ...recorded.rows.map((row) => {
      const name = row.source.kind === 'bundledPreset' ? machineSetupSourceName(row.source, presetList) : row.name;
      return {
        key: `preset:${machineSetupSourceOriginKeyV1(row.source)}`, title: name, icon: 'stack' as const,
        subtitle: row.itemCount > 0 ? t('machinePresets.setup.itemCount', { count: row.itemCount }) : undefined,
        attention: false, search: name,
      };
    }),
    ...attached.map((source) => {
      const name = source.opened?.presetName ?? machineSetupSourceName(source.reference, presetList, t('machinePresets.setup.tab.attachedPreset'));
      const reference = source.reference;
      const update = reference.kind === 'accountPresetOpaque'
        ? setup.presetUpdates.find((entry) => entry.presetId === reference.presetId) ?? null : null;
      return {
        key: `preset:${source.sourceKey}`, title: name, icon: 'stack' as const,
        subtitle: update?.kind === 'changed'
          ? t('machinePresets.setup.tab.newerRevision', { revision: update.presetRevision })
          : t('machinePresets.setup.itemCount', { count: source.opened?.source.setup.items?.length ?? 0 }),
        attention: update?.kind === 'changed',
        search: name,
      };
    }),
    ...(recipes.length > 0 ? [{
      key: 'recipes', title: t('machineDetailPage.toolsTab.recipes'), icon: 'wrench' as const,
      subtitle: `${t('machineDetailPage.toolsTab.recipesInPlace', { count: recipes.length })} · ${recipeNames.join(', ')}`,
      attention: false, search: [t('machineDetailPage.toolsTab.recipes'), ...recipeNames].join(' '),
    }] : []),
    ...(toolSignIns.length > 0 ? [{
      key: 'signIns', title: t('machineDetailPage.toolsTab.signIns'), icon: 'key' as const,
      subtitle: toolSignIns.map((row) => row.title).join(', '),
      attention: false, search: [t('machineDetailPage.toolsTab.signIns'), ...toolSignIns.map((row) => row.title)].join(' '),
    }] : []),
  ].filter((row) => matches(row.search));
  const loading = presented && recorded.coverage === 'loading' && !canManage
    || setup.plan === null && setup.failure === null && props.online !== false && canManage;
  const count = loading ? null : rows.length;
  const { onCountChange } = props;
  React.useEffect(() => { onCountChange?.(needle.length > 0 ? null : count); }, [count, needle.length, onCountChange]);
  if (!loading && rows.length === 0 && needle.length > 0) return null;
  return (
    <ItemGroup
      testID="machine-tools-setup"
      title={t('machineDetailPage.toolsTab.setup')}
      titleAccessory={count !== null && count > 0 ? <ManagedSectionCount count={count} /> : undefined}
      // The note beside the title is a wide layout's; a phone's title stands alone (lab b4).
      description={phone ? undefined : t('machineDetailPage.toolsTab.setupDescription')}
      descriptionPlacement="inline"
      actionLayout="trailing"
      action={canManage && props.online !== false ? (
        <SectionActionButton
          testID="machine-tools-setup.attach"
          icon="plus"
          title={t('machinePresets.setup.tab.attachPreset')}
          onPress={props.onOpenSetup}
        />
      ) : undefined}
    >
      {loading ? <SkeletonItem testID="machine-tools-setup.loading" /> : rows.length === 0 ? (
        <SurfaceStateCard
          size="line" kind="empty"
          testID="machine-tools-setup.none"
          title={t('machinePresets.setup.tab.noRecipes')}
          reason={t('machinePresets.setup.tab.noRecipesHelp')}
        />
      ) : rows.map((row) => (
        <Item
          key={row.key}
          testID={`machine-tools-setup.${row.key}`}
          icon={<Icon name={row.icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
          title={row.title}
          subtitle={row.subtitle}
          {...(row.attention ? { subtitleStyle: { color: theme.colors.state.warning.textForeground } } : {})}
          onPress={props.onOpenSetup}
        />
      ))}
    </ItemGroup>
  );
}
