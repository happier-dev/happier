import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import type { MachinePresetEditContinuation, SavedMachinePresetReference } from '@/sync/domains/machines/presets/machinePresetEditDraft';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { describeMachineSetup } from '@/components/settings/machines/managed/MachineSetupSection';
import {
  ManagedPresetMark,
  MANAGED_PROVISIONER_MARK_SIZE,
} from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';

import {
  projectAddToPresetChoices,
  type StorePresetDoorItem,
} from './storePresetDoor';
import { useStorePresets } from './useStorePresets';
import { StorePresetsReadFailure } from './StorePresetsReadFailure';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { foldOfflineSoftwareTargets, SoftwareMachineMark, softwareMachineFacts, softwareMachineName, useSoftwareMachines } from '../StoreSoftwareTargets';

const LazyStorePresetEditorHandoff = retryableLazy(() =>
  import('./StorePresetEditorHandoff').then((m) => ({ default: m.StorePresetEditorHandoff })),
);

const NO_SERVERS: readonly string[] = [];
const NEW_PRESET = 'store.preset.new';
const LOAD_MORE = 'store.preset.more';
const RUN_ON_MACHINE = 'store.preset.runOn:';
const NO_CHOSEN_MACHINES: ReadonlySet<string> = new Set();
const NO_RECIPE_COMMANDS: readonly CurrentUiContextLocalCommand[] = [];

/** A preset's one line: what it sets up, in the receipt's own words (the Setup tab says it the same way). */
export function describeStorePreset(preset: Pick<OpenedManagedMachinePresetV1, 'setup'>): string {
  return describeMachineSetup(preset.setup)
    .map((fact) =>
      t('machinePresets.setup.fact', { label: fact.label, value: fact.value }),
    )
    .join(' · ');
}

/** A saved preset to add the item to, or `null` for a new preset that starts with it. */
export type StorePresetChoice = Readonly<{
  serverId: string;
  preset: OpenedManagedMachinePresetV1 | null;
  /** What the door adds, so the editor can say why the person is there. */
  itemName?: string;
}>;

/**
 * A listing's "Add to a preset…" (lab `p/toSoft`, `p/toApp`): a quiet second button whose menu lists the Account's
 * presets, saying which already set this item up, and a way to start a new one. The presets are read only once the
 * menu has been opened; choosing one hands the item to the one preset editor, which saves nothing until Save.
 */
export function StoreAddToPresetButton(
  props: Readonly<{
    serverId: string | null;
    item: StorePresetDoorItem | null;
    name: string;
    onChoose: (choice: StorePresetChoice) => void;
    testID: string;
    /**
     * The same item can also run now (a plugin's setup recipe, lab ideas-1118-platform "Use on a machine"): the one
     * control then offers the Account's Machines first, then the presets. Its words come from the caller.
     */
    /** A row's trailing control is small (a setup checklist row); a page's is normal. */
    size?: 'small' | 'normal';
    runNow?: Readonly<{
      commandScope: string;
      title: string;
      machinesTitle: string;
      presetsTitle: string;
      onRun: (machineId: string) => Promise<void>;
    }>;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  // Demand is sticky once opened, so reopening the menu shows the held list instead of a fresh wait.
  const [demanded, setDemanded] = React.useState(false);
  const serverIds = React.useMemo(
    () => (demanded && props.serverId ? [props.serverId] : NO_SERVERS),
    [demanded, props.serverId],
  );
  const presets = useStorePresets(serverIds, { paged: true });
  const { loadMore } = presets;
  const state = props.serverId
    ? presets.statesByServerId[props.serverId]
    : undefined;
  const hasMore = state?.nextCursor !== undefined;
  const loadingMore = hasMore && state?.loading === true;
  const choices = React.useMemo(
    () =>
      props.item ? projectAddToPresetChoices(presets.rows, props.item) : [],
    [presets.rows, props.item],
  );
  // Store state only (the reach owner, no daemon reads); offline Machines fold away, as on the listing.
  const softwareMachines = useSoftwareMachines();
  const runOn = props.runNow;
  const machineItems = React.useMemo(
    (): DropdownMenuItem[] => runOn
      ? foldOfflineSoftwareTargets(softwareMachines.targets, NO_CHOSEN_MACHINES).shown.map((entry) => ({
        id: `${RUN_ON_MACHINE}${entry.machine.machineId}`,
        testID: `${props.testID}.machine.${entry.machine.machineId}`,
        title: softwareMachineName(entry.machine),
        subtitle: softwareMachineFacts(entry.machine),
        icon: <SoftwareMachineMark entry={entry} />,
        category: 'machines',
      }))
      : [],
    [props.testID, runOn, softwareMachines.targets],
  );
  const items = React.useMemo(
    (): DropdownMenuItem[] => [
      ...machineItems,
      ...choices.map((choice) => ({
        id: choice.preset.id,
        testID: `${props.testID}.preset.${choice.preset.id}`,
        title: choice.title,
        subtitle: choice.unavailableReason ?? (choice.contains
          ? t('capabilities.store.softwarePage.alreadyInPreset')
          : describeStorePreset(choice.preset) || undefined),
        icon: (
          <ManagedPresetMark
            serverId={choice.serverId}
            preset={choice.preset}
            size={MANAGED_PROVISIONER_MARK_SIZE.row}
          />
        ),
        disabled: !choice.openedPreset || choice.contains,
        category: 'presets',
      })),
      ...(hasMore ? [{
        id: LOAD_MORE,
        testID: `${props.testID}.more`,
        title: t('common.loadMore'),
        disabled: loadingMore || !!state?.error,
        loading: loadingMore,
        keepMenuOpen: true,
        keepWhileSearching: true as const,
        category: 'presets',
      }] : []),
      {
        id: NEW_PRESET,
        testID: `${props.testID}.new`,
        title: t('capabilities.store.softwarePage.presetsNew'),
        icon: (
          <Icon
            name="plus"
            size={ICON_SIZE.md}
            color={theme.colors.text.secondary}
          />
        ),
        category: 'new',
      },
    ],
    [choices, hasMore, loadingMore, machineItems, props.testID, state?.error, theme.colors.text.secondary],
  );
  const categoryTitles = React.useMemo(
    () => runOn ? { machines: runOn.machinesTitle, presets: runOn.presetsTitle } : undefined,
    [runOn],
  );
  const waiting =
    demanded && (!state || (state.loading && state.value == null));
  const presetsUnavailable = waiting || (!!state?.error && !hasMore);
  const visibleItems = React.useMemo(() => presetsUnavailable
    ? items.filter((entry) => entry.id === NEW_PRESET || entry.category === 'machines')
    : items, [items, presetsUnavailable]);
  const disabled = !props.item || (!props.serverId && !runOn);
  const onOpenChange = React.useCallback((next: boolean) => {
    if (next) setDemanded(true);
    setOpen(next);
  }, []);
  const { name, onChoose, serverId } = props;
  const newPreset = React.useMemo<StorePresetChoice | null>(() => serverId
    ? { serverId, preset: null, itemName: name }
    : null, [name, serverId]);
  const nextPage = React.useCallback(() => { if (serverId) loadMore(serverId); }, [serverId, loadMore]);
  const onSelect = React.useCallback((id: string) => {
    if (id === LOAD_MORE) return nextPage();
    setOpen(false);
    if (runOn && id.startsWith(RUN_ON_MACHINE)) return runOn.onRun(id.slice(RUN_ON_MACHINE.length));
    if (id === NEW_PRESET) {
      if (newPreset) onChoose(newPreset);
      return;
    }
    const choice = choices.find((entry) => entry.preset.id === id);
    if (choice?.openedPreset && !choice.contains) onChoose({ serverId: choice.serverId, preset: choice.openedPreset, itemName: name });
  }, [choices, name, newPreset, nextPage, onChoose, runOn]);
  const recipeCommands = React.useMemo<readonly CurrentUiContextLocalCommand[]>(() => {
    if (!runOn || disabled) return NO_RECIPE_COMMANDS;
    const { commandScope } = runOn;
    const openCommand = {
      key: `plugin.setup.open:${commandScope}`,
      title: `${runOn.title}: ${name}`,
      invoke: () => onOpenChange(true),
    };
    if (!open) return [openCommand];
    return [openCommand, ...visibleItems.filter((entry) => !entry.disabled && (entry.id !== NEW_PRESET || newPreset)).map((entry) => {
      const invoke = () => onSelect(entry.id);
      if (entry.category === 'machines') return {
        key: `plugin.setup.run:${commandScope}:${entry.id.slice(RUN_ON_MACHINE.length)}`,
        title: `${runOn.machinesTitle}: ${entry.title}`,
        invoke,
      };
      if (entry.id === LOAD_MORE) return { key: `plugin.setup.morePresets:${commandScope}`, title: entry.title, invoke };
      if (entry.id === NEW_PRESET) return { key: `plugin.setup.newPreset:${commandScope}`, title: entry.title, invoke };
      return {
        key: `plugin.setup.addToPreset:${commandScope}:${entry.id}`,
        title: `${runOn.presetsTitle}: ${entry.title}`,
        invoke,
      };
    })];
  }, [disabled, name, newPreset, onOpenChange, onSelect, open, runOn, visibleItems]);
  useCurrentUiContextLocalCommands(recipeCommands, { contextKey: runOn?.commandScope });
  return (
    <DropdownMenu
      testID={`${props.testID}.menu`}
      open={open}
      onOpenChange={onOpenChange}
      items={visibleItems}
      {...(categoryTitles ? { categoryTitles } : {})}
      emptyLabel={null}
      // While presets load, the menu says so: "New preset" alone would read as having none (and invite a duplicate).
      header={state?.error ? <StorePresetsReadFailure testID={`${props.testID}.state`} error={state.error} onRetry={hasMore ? nextPage : presets.refresh} />
        : waiting ? <SurfaceStateCard testID={`${props.testID}.loading`} size="line" kind="loading" title={t('machinePresets.loading')} />
          : undefined}
      separateCategories
      matchTriggerWidth={false}
      onSelect={onSelect}
      trigger={({ toggle }) => (
        <RoundButton
          testID={props.testID}
          size={props.size ?? 'normal'}
          display="secondary"
          title={runOn?.title ?? t('capabilities.store.softwarePage.addToPreset')}
          accessibilityHint={t(
            'capabilities.store.softwarePage.addToPresetTitle',
            { name: props.name },
          )}
          disabled={disabled}
          onPress={toggle}
        />
      )}
    />
  );
}

export function StorePresetSavedAction({ testID, preset }: Readonly<{ testID: string; preset: SavedMachinePresetReference }>) {
  const router = useRouter();
  return (
    <SurfaceStateCard
      testID={`${testID}.saved`}
      size="line"
      kind="success"
      title={t('capabilities.store.softwarePage.addedToPreset', { name: preset.name })}
      action={{
        testID: `${testID}.open`,
        label: t('machinePresets.openPreset'),
        onPress: () => router.push(machinePresetCollectionHref({ serverId: preset.serverId, presetId: preset.id })),
      }}
    />
  );
}

/**
 * The hand-off into the one preset editor (P20): the chosen preset's saved draft plus this item. Entering or
 * cancelling writes nothing; the editor's own Save stores it and returns here. Loaded on demand so
 * ManagedMachineConfigurationView and MachineProvisionerPicker stay off cold Plugin Detail & Store Listing routes.
 */
export function StorePresetEditorHandoff(
  props: Readonly<{
    choice: StorePresetChoice;
    item: StorePresetDoorItem;
    onReturn: MachinePresetEditContinuation['onReturn'];
  }>,
) {
  return (
    <React.Suspense fallback={<PaneLoadingFallback />}>
      <LazyStorePresetEditorHandoff {...props} />
    </React.Suspense>
  );
}
