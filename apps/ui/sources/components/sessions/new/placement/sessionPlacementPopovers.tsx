import * as React from 'react';
import { Platform, type View } from 'react-native';

import { startMachinePickerOpenTelemetry } from './machinePickerOpenTelemetry';
import { useConfiguredSandboxMachineChoices, type ConfiguredSandboxMachineChoice } from './configuredSandboxMachineChoices';

import type { AgentInputContentPopoverConfig } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { useMachineOwnIsolationStatus } from '@/hooks/machine/useMachineOwnIsolationStatus';
import { hasUnresolvedRequesterDirectories, resolveMachineHomeDirectory } from '@/utils/sessions/machineDefaultDirectory';
import { NewSessionPathSelectionContent } from '@/components/sessions/new/components/NewSessionPathSelectionContent';
import { CloudCodeSelectionContent, type CloudCodePickerProps } from '@/components/sessions/new/components/CloudCodeSelectionContent';
import {
  NewSessionMachineSelectionContent,
  type MachineSelectionDefaultOption,
  type NewSessionMachineSelectionContentProps,
} from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import type { ServerScopedMachineGroup } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import type { ServerScopedMachinePoolGroup } from '@/components/sessions/new/components/machineSelection/useMachineSelectionListModel';
import { useMachinePoolSelection, type ResolvedMachinePoolTarget } from '@/components/sessions/new/hooks/machines/useMachinePoolSelection';
import type { MachinePoolPressPurposeV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { TemporaryComputerAvailability } from '@/components/sessions/new/hooks/useTemporaryComputerAvailability';
import type { TemporaryComputerLaunchBlock } from '@/components/sessions/new/hooks/temporaryComputerLaunchReadiness';
import {
  describeTemporaryComputerLaunchBlock,
  describeTemporaryComputerUnavailability,
} from '@/components/sessions/new/hooks/temporaryComputerCopy';
import { buildTemporaryComputerSelectionRows } from '@/components/sessions/new/components/machineSelection/buildTemporaryComputerSelectionRows';
import {
  managedMachineSelectionOptionId,
  type ManagedMachineSelectionDraft,
  type ManagedMachineSelectionOffer,
  type ManagedMachineUse,
  type ManagedPresetChoice,
} from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { createNewSessionPlacementCandidatesSection, createSavedProjectPlacementSection } from '@/components/sessions/new/newSessionPlacementSelectionStep';
import type { SessionPlacementCandidateRow } from '@/components/sessions/new/serverStartDraftCandidateSelection';
import { useNewSessionPlacementSessions } from '@/components/sessions/new/hooks/screenModel/useNewSessionPlacementSessions';
import {
  useNewSessionMachinePickerInventory,
  type NewSessionMachinePickerInventory,
} from '@/components/sessions/new/hooks/screenModel/useNewSessionMachinePickerInventory';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { SELECTION_LIST_LARGE_POPOVER_SIZE } from '@/components/ui/selectionList/_constants';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { WorkProject } from '@/hooks/projects/useWorkProjectTeam';
import { t } from '@/text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiSessionPlacementCandidateV1, PluginUiSessionPlacementProjectQueryV1 } from '@happier-dev/protocol/plugins/ui';
import type { SessionAuthoringExecutionTargetV2 } from '@happier-dev/protocol/sessions/authoring/fieldCatalog';
import type { RunnerArtifactTarget } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import type { ManagedSessionPlacementV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { MachineIsolationWorkKind } from '@/components/machines/security/isolation/machineIsolationChoices';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

/**
 * Where a Session runs, as New Session asks it: the Machine popover and the folder popover. They are
 * the one Machine and folder choice every host reuses (owner 2026-11-12: two chips everywhere), so
 * New Session-only rows (Pools, managed and temporary computers, saved projects) are optional inputs
 * and a host that has none still opens the same pickers.
 */

type MachineSelectionContentProps =
  NewSessionMachineSelectionContentProps<Machine>;

function NewSessionPopoverMachineInventoryContent(
  params: MachineSelectionContentProps &
    Readonly<{
      inventory: NewSessionMachinePickerInventory;
    }>,
) {
  const { inventory, ...content } = params;
  const { groups, poolGroups, recentMachines, favoriteMachineItems } =
    useNewSessionMachinePickerInventory(inventory);
  return (
    <NewSessionMachineSelectionContent
      {...content}
      groups={groups}
      poolGroups={poolGroups}
      recentMachines={recentMachines}
      favoriteMachines={favoriteMachineItems}
    />
  );
}

function NewSessionPopoverMachineSelectionContent(
  params: MachineSelectionContentProps &
    Readonly<{
      inventory?: NewSessionMachinePickerInventory;
    }>,
) {
  const { inventory, ...content } = params;
  return inventory ? (
    <NewSessionPopoverMachineInventoryContent
      {...content}
      inventory={inventory}
    />
  ) : (
    <NewSessionMachineSelectionContent {...content} />
  );
}

function NewSessionPopoverPathSelectionContent(
  params: React.ComponentProps<typeof NewSessionPathSelectionContent> &
    Readonly<{
      readRecentPaths?: () => ReadonlyArray<string>;
      machine: Machine | null;
    }>,
) {
  const { readRecentPaths, machine, ...content } = params;
  useNewSessionPlacementSessions(Boolean(readRecentPaths));
  const recentPaths = readRecentPaths?.() ?? content.recentPaths;
  if (machine && !content.requesterIsolation && (machine.isShared || hasUnresolvedRequesterDirectories({ machine }))) {
    return <RequesterPathSelectionContent {...content} machine={machine} recentPaths={recentPaths} />;
  }
  return <NewSessionPathSelectionContent {...content} recentPaths={recentPaths} />;
}

function RequesterPathSelectionContent(
  params: React.ComponentProps<typeof NewSessionPathSelectionContent> & Readonly<{ machine: Machine }>,
) {
  const { machine, ...content } = params;
  const requesterIsolation = useMachineOwnIsolationStatus({
    machineId: machine.id, machine, serverId: content.machineBrowse?.serverId, enabled: true,
  });
  const machineHomeDir = resolveMachineHomeDirectory({ machine, ownStatus: requesterIsolation.status });
  return (
    <NewSessionPathSelectionContent
      {...content}
      requesterIsolation={requesterIsolation}
      machineHomeDir={machineHomeDir || content.machineHomeDir}
    />
  );
}

export const LARGE_PICKER_LAYOUT: Pick<
  AgentInputContentPopoverConfig,
  | 'maxHeightCap'
  | 'maxWidthCap'
  | 'keyboardShouldPersistTaps'
  | 'edgeFades'
  | 'edgeIndicators'
  | 'initialVisibility'
> = {
  ...SELECTION_LIST_LARGE_POPOVER_SIZE,
  keyboardShouldPersistTaps: 'handled',
  edgeFades: { top: true, bottom: true, size: 28 },
  edgeIndicators: true,
  initialVisibility: { top: true, bottom: true },
};

const NO_MACHINES: ReadonlyArray<Machine> = [];
const NO_MACHINE_GROUPS: ReadonlyArray<ServerScopedMachineGroup> = [];
const NO_POOL_GROUPS: ReadonlyArray<ServerScopedMachinePoolGroup> = [];
const NO_STRINGS: ReadonlyArray<string> = [];
const IGNORE_POOL_TARGET = (): void => {};
// A host whose work waits for an away Machine (a deploy, a backup) keeps it choosable; its row still says it is away.
const AWAY_MACHINE_CHOOSABLE = (): Readonly<{ selectable: true }> => ({ selectable: true });

export type SessionMachineChoiceParams = Readonly<{
  selectedMachine: Machine | null;
  selectedServerId: string | null;
  targetServerId: string | null;
  selectMachineTarget: (machine: Machine, serverId: string | null) => void | Promise<void | false>;
  /**
   * New Session's one resolved Home-group set (Pools and Machines from the same Homes). A host without
   * it passes `machineInventory`, which the open popover resolves itself.
   */
  machineGroups?: ReadonlyArray<ServerScopedMachineGroup>;
  /** Closed simple composers carry intent; full inventory mounts inside the open popover. */
  machineInventory?: NewSessionMachinePickerInventory;
  recentMachines?: ReadonlyArray<Machine>;
  favoriteMachineItems?: ReadonlyArray<Machine>;
  toggleFavoriteMachine?: (machine: Machine) => void;
  useMachinePickerSearch?: boolean;
  executionTarget?: SessionAuthoringExecutionTargetV2 | null;
  repository?: ScmHostingRepositoryIdentityV1 | null;
  /** Existing canonical Machine refresh, used when the Home Machine projection failed. */
  onRefreshMachines?: (serverId: string) => void;
  machinePoolGroups?: ReadonlyArray<ServerScopedMachinePoolGroup>;
  machinePoolRequestKey?: string;
  machinePoolPurpose?: MachinePoolPressPurposeV1;
  selectMachinePoolTarget?: (target: ResolvedMachinePoolTarget) => void | false | Promise<void | false>;
  onMachinePoolSelected?: () => void;
  /** Instead of resolving the Pool to a Machine now, for a host that keeps the Pool itself. `selectedMachinePool` marks its row. */
  onChooseMachinePool?: (pool: Readonly<{ serverId: string; poolId: string }>) => void;
  selectedMachinePool?: Readonly<{ serverId: string; poolId: string }> | null;
  /** Existing canonical Pool refresh, offered beside a failed or unavailable Pool row. */
  onRefreshMachinePools?: (serverId: string) => void;
  /** Existing Machine Pool settings route, offered when the activated Pool has no enabled member. */
  onOpenMachinePoolSettings?: (
    target: Readonly<{ serverId: string; poolId: string }>,
  ) => void;
  managedMachines?: readonly ManagedMachineSelectionOffer[];
  selectedManagedMachine?: ManagedMachineSelectionDraft | null;
  managedPlacementPreset?: Extract<
    ManagedSessionPlacementV1,
    { kind: 'preset' }
  > | null;
  /** Which default placed that preset ("Team default"); shown on its picker row, never on the chip. */
  managedPlacementSourceLabel?: string | null;
  onSelectManagedMachine?: ManagedMachineUse;
  /** Instead of `onSelectManagedMachine`, for a host that keeps only which saved preset to start. */
  onSelectManagedPreset?: ManagedPresetChoice;
  /** Whether the composer holds a drafted prompt; a getter, so typing never re-renders the picker. */
  managedMachineStartsSession?: () => boolean;
  /** The Project the work belongs to: its Team's cloud computer stands first. */
  project?: WorkProject | null;
  /** Absent where a Temporary computer is not a destination (only New Session offers one). */
  temporaryComputers?: Readonly<{
    availability: TemporaryComputerAvailability;
    /** Exact launch-readiness block for the current authoring selection, or null. */
    launchBlock: TemporaryComputerLaunchBlock | null;
    select: (
      artifactTarget: RunnerArtifactTarget,
      workspace: Extract<
        SessionAuthoringExecutionTargetV2,
        { kind: 'temporary_computer' }
      >['workspace'],
      packageExpiresAt?: number,
    ) => void;
  }>;
  /** Places that are not one of your Machines (an Agent's own cloud), listed after the Machines. */
  destinations?: NewSessionMachineSelectionContentProps['destinations'];
  bodyHeader?: MachineSelectionContentProps['bodyHeader'];
  /** Existing Machines presets route, the managed group's trailing destination. */
  onOpenMachinePresets?: () => void;
  /** Existing Add a machine route, the machine list's last row. */
  onOpenAddMachine?: () => void;
  testIdPrefix?: string;
  /** Exposes the Machine list to an agent's UI commands under this scope. */
  currentUiContextCommandScope?: string;
  /** A Machine away right now stays choosable (work that waits for it); absent: away Machines are not offered, as for a Session. */
  awayMachinesChoosable?: boolean;
  /** The host's own decision for a Machine (a workflow's); `undefined` leaves it to the list. */
  resolveMachineAvailability?: MachineSelectionContentProps['resolveMachineAvailability'];
  /** The host's choice that is no particular Machine, listed first ("Your usual Machine"). */
  defaultChoice?: Omit<MachineSelectionDefaultOption, 'onSelect'> & Readonly<{ onChoose: () => void }>;
  leadingOptions?: MachineSelectionContentProps['leadingOptions'];
  configuredSandboxChoice?: ConfiguredSandboxMachineChoice;
  /** The work a Session started here is; each reachable Machine row then says what it does there. */
  isolationWorkKind?: MachineIsolationWorkKind;
  /** Fired once when the machine picker popover content mounts (used to lazily warm candidate capabilities). */
  onOpen?: () => void;
  measureWebPickerReady?: boolean;
}>;

type MachinePopoverRenderParams = Readonly<{
  machineInventory: SessionMachineChoiceParams['machineInventory'];
  favoriteMachineItems: ReadonlyArray<Machine>;
  selectMachineTarget: SessionMachineChoiceParams['selectMachineTarget'];
  toggleFavoriteMachine: SessionMachineChoiceParams['toggleFavoriteMachine'];
  machinePopoverGroups: ReadonlyArray<ServerScopedMachineGroup>;
  machinePoolGroups: ReadonlyArray<ServerScopedMachinePoolGroup>;
  machinePoolSelection: ReturnType<typeof useMachinePoolSelection>;
  takesMachinePools: boolean;
  onMachinePoolSelected: SessionMachineChoiceParams['onMachinePoolSelected'];
  onChooseMachinePool: SessionMachineChoiceParams['onChooseMachinePool'];
  selectedMachinePool: SessionMachineChoiceParams['selectedMachinePool'];
  onRefreshMachines: SessionMachineChoiceParams['onRefreshMachines'];
  onRefreshMachinePools: SessionMachineChoiceParams['onRefreshMachinePools'];
  onOpenMachinePoolSettings: SessionMachineChoiceParams['onOpenMachinePoolSettings'];
  onOpenMachinePresets: SessionMachineChoiceParams['onOpenMachinePresets'];
  onOpenAddMachine: SessionMachineChoiceParams['onOpenAddMachine'];
  recentMachines: ReadonlyArray<Machine>;
  selectedMachine: Machine | null;
  selectedServerId: string | null;
  useMachinePickerSearch: boolean;
  executionTarget: SessionAuthoringExecutionTargetV2 | null;
  temporaryComputers: SessionMachineChoiceParams['temporaryComputers'];
  destinations: SessionMachineChoiceParams['destinations'];
  bodyHeader: SessionMachineChoiceParams['bodyHeader'];
  managedMachines: SessionMachineChoiceParams['managedMachines'];
  selectedManagedMachine: SessionMachineChoiceParams['selectedManagedMachine'];
  managedPlacementPreset: SessionMachineChoiceParams['managedPlacementPreset'];
  managedPlacementSourceLabel: SessionMachineChoiceParams['managedPlacementSourceLabel'];
  onSelectManagedMachine: SessionMachineChoiceParams['onSelectManagedMachine'];
  onSelectManagedPreset: SessionMachineChoiceParams['onSelectManagedPreset'];
  managedMachineStartsSession: SessionMachineChoiceParams['managedMachineStartsSession'];
  project: SessionMachineChoiceParams['project'];
  testIdPrefix: string;
  currentUiContextCommandScope: SessionMachineChoiceParams['currentUiContextCommandScope'];
  awayMachinesChoosable: boolean;
  resolveMachineAvailability: SessionMachineChoiceParams['resolveMachineAvailability'];
  defaultChoice: SessionMachineChoiceParams['defaultChoice'];
  leadingOptions: SessionMachineChoiceParams['leadingOptions'];
  configuredSandboxChoice: SessionMachineChoiceParams['configuredSandboxChoice'];
  isolationWorkKind: SessionMachineChoiceParams['isolationWorkKind'];
  onOpen: SessionMachineChoiceParams['onOpen'];
  measureWebPickerReady: boolean;
}>;

type MachinePopoverStore = {
  current: MachinePopoverRenderParams;
  listeners: Set<() => void>;
  journey?: ReturnType<typeof startMachinePickerOpenTelemetry>;
};

function SubscribedMachineSelectionContent(props: Readonly<{
  store: MachinePopoverStore;
  maxHeight: number;
  requestClose: () => void;
  inline?: boolean;
}>) {
  const { store, maxHeight, requestClose, inline } = props;
  const subscribe = React.useCallback((listener: () => void) => {
    store.listeners.add(listener);
    return () => {
      store.listeners.delete(listener);
    };
  }, [store]);
  const getSnapshot = React.useCallback(() => store.current, [store]);
  const renderParams = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const listRef = React.useRef<View>(null);
  const observeOpen = inline ? undefined : store.journey?.observe;
  React.useLayoutEffect(() => {
    const root = listRef.current as unknown as HTMLElement | null;
    if (observeOpen && root) return observeOpen(root);
  }, [observeOpen]);
  React.useEffect(() => {
    store.current.onOpen?.();
  }, [store]);

  const sandboxChoices = useConfiguredSandboxMachineChoices({
    choice: renderParams.configuredSandboxChoice,
    machine: renderParams.selectedMachine,
    serverId: renderParams.selectedServerId,
    hasManagedPlacement: Boolean(renderParams.managedPlacementPreset),
    testIdPrefix: renderParams.testIdPrefix,
  });
  const leadingOptions = sandboxChoices ?? renderParams.leadingOptions;
  const temporary = renderParams.temporaryComputers;
  const selectMachineAndClose = async (machine: Machine, serverId: string | null) => {
    renderParams.machinePoolSelection.cancelPendingSelection();
    const selection = renderParams.selectMachineTarget(machine, serverId);
    if (selection && await selection === false) return;
    requestClose();
  };
  // One shared row owner with the full-screen picker: the composer
  // popover and the picker route must never disagree about whether
  // Temporary computer is offerable, or why it is not.
  const temporaryComputers = temporary
    ? buildTemporaryComputerSelectionRows({
        serverId: renderParams.selectedServerId,
        availability: temporary.availability,
        selectedTarget:
          renderParams.executionTarget?.kind === 'temporary_computer'
            ? renderParams.executionTarget
            : null,
        launchBlockText: temporary.launchBlock
          ? describeTemporaryComputerLaunchBlock(temporary.launchBlock)
          : null,
        unavailableText:
          describeTemporaryComputerUnavailability(
            temporary.availability,
          ) ??
          t('newSession.temporaryComputer.unavailable.platformRetired'),
        onSelect: (artifactTarget, workspace, packageExpiresAt) => {
          temporary.select(artifactTarget, workspace, packageExpiresAt);
          requestClose();
        },
      })
    : undefined;
  return (
    <NewSessionPopoverMachineSelectionContent
      rootRef={observeOpen ? listRef : undefined}
      inventory={renderParams.machineInventory}
      groups={renderParams.machinePopoverGroups}
      poolGroups={renderParams.machinePoolGroups}
      poolSelectionStatus={renderParams.machinePoolSelection.status}
      selectedPool={renderParams.selectedMachinePool}
      selectedMachine={renderParams.selectedMachine}
      selectedServerId={renderParams.selectedServerId}
      temporaryComputers={temporaryComputers}
      destinations={renderParams.destinations}
      bodyHeader={renderParams.bodyHeader}
      managedMachines={renderParams.managedMachines}
      selectedManagedMachine={renderParams.selectedManagedMachine}
      managedPlacementPreset={renderParams.managedPlacementPreset}
      managedPlacementSourceLabel={renderParams.managedPlacementSourceLabel}
      managedMachineStartsSession={
        renderParams.managedMachineStartsSession
      }
      project={renderParams.project}
      // Managed (one-off) Machines are offered only by a host that can start one (New Session).
      onSelectManagedMachine={renderParams.onSelectManagedMachine ? (draft, options, serverId) => {
        renderParams.machinePoolSelection.cancelPendingSelection();
        renderParams.onSelectManagedMachine?.(draft, options, serverId);
        requestClose();
      } : undefined}
      onSelectManagedPreset={renderParams.onSelectManagedPreset}
      onOpenManagedPresets={
        renderParams.onOpenMachinePresets
          ? () => {
              renderParams.machinePoolSelection.cancelPendingSelection();
              requestClose();
              renderParams.onOpenMachinePresets?.();
            }
          : undefined
      }
      // The configurator is its own modal: the picker closes as it opens (lab m-pick).
      onConfigureManagedMachine={renderParams.onSelectManagedMachine || renderParams.onSelectManagedPreset ? () => {
        renderParams.machinePoolSelection.cancelPendingSelection();
        requestClose();
      } : undefined}
      onConnectMachine={
        renderParams.onOpenAddMachine
          ? () => {
              renderParams.machinePoolSelection.cancelPendingSelection();
              requestClose();
              renderParams.onOpenAddMachine?.();
            }
          : undefined
      }
      recentMachines={renderParams.recentMachines}
      favoriteMachines={renderParams.favoriteMachineItems}
      serverId={renderParams.selectedServerId}
      isolationWorkKind={renderParams.isolationWorkKind}
      onSelectMachine={(machine) => selectMachineAndClose(machine, renderParams.selectedServerId)}
      onSelectScopedMachine={(machine) => selectMachineAndClose(machine, machine.serverId)}
      // Pools are listed only for a host that can start on one.
      onSelectPool={renderParams.takesMachinePools ? async (selection) => {
        if (renderParams.onChooseMachinePool) {
          renderParams.onChooseMachinePool({ serverId: selection.serverId, poolId: selection.pool.pool.id });
          requestClose();
          return;
        }
        if (await renderParams.machinePoolSelection.selectPool(selection)) {
          renderParams.onMachinePoolSelected?.();
          requestClose();
        }
      } : undefined}
      onRefreshMachines={renderParams.onRefreshMachines}
      onRefreshPools={renderParams.onRefreshMachinePools}
      onOpenPoolSettings={
        renderParams.onOpenMachinePoolSettings
          ? (target) => {
              renderParams.machinePoolSelection.cancelPendingSelection();
              requestClose();
              renderParams.onOpenMachinePoolSettings?.(target);
            }
          : undefined
      }
      onDismissPoolSelection={
        renderParams.machinePoolSelection.cancelPendingSelection
      }
      onToggleFavorite={renderParams.toggleFavoriteMachine}
      showSearch={renderParams.useMachinePickerSearch}
      searchPlacement="header"
      testIdPrefix={renderParams.testIdPrefix}
      currentUiContextCommandScope={renderParams.currentUiContextCommandScope}
      currentUiContextForegroundOverlay={renderParams.currentUiContextCommandScope !== undefined}
      maxHeight={maxHeight}
      presentation={inline ? 'inline' : undefined}
      disableOfflineMachines={renderParams.awayMachinesChoosable ? false : undefined}
      resolveMachineAvailability={renderParams.resolveMachineAvailability
        ?? (renderParams.awayMachinesChoosable ? AWAY_MACHINE_CHOOSABLE : undefined)}
      leadingOptions={leadingOptions && {
        selectedId: leadingOptions.selectedId,
        options: leadingOptions.options.map(option => ({
          ...option,
          onSelect: () => {
            renderParams.machinePoolSelection.cancelPendingSelection();
            option.onSelect();
            requestClose();
          },
        })),
      }}
      {...(renderParams.defaultChoice
        ? {
            defaultOption: {
              title: renderParams.defaultChoice.title,
              ...(renderParams.defaultChoice.subtitle === undefined ? {} : { subtitle: renderParams.defaultChoice.subtitle }),
              selected: renderParams.defaultChoice.selected,
              onSelect: () => {
                renderParams.defaultChoice?.onChoose();
                requestClose();
              },
            },
          }
        : {})}
    />
  );
}

/** The Machine popover New Session's Machine chip opens; any host's Machine chip opens the same. */
export function useSessionMachineChoicePopover(
  params: SessionMachineChoiceParams,
): AgentInputContentPopoverConfig {
  const machinePopoverGroups = params.machineGroups ?? NO_MACHINE_GROUPS;
  const machinePoolGroups = params.machinePoolGroups ?? NO_POOL_GROUPS;
  const recentMachines = params.recentMachines ?? NO_MACHINES;
  const favoriteMachineItems = params.favoriteMachineItems ?? NO_MACHINES;
  const executionTarget = params.executionTarget ?? null;
  const executionTargetScopeKey = params.selectedManagedMachine
    ? managedMachineSelectionOptionId(params.selectedManagedMachine.selection)
    : params.managedPlacementPreset
      ? [
          'preset',
          params.managedPlacementPreset.homeId,
          params.managedPlacementPreset.presetId,
        ].join('\u0000')
      : executionTarget?.kind === 'machine'
        ? [
            'machine',
            executionTarget.target.serverId,
            executionTarget.target.machineId,
            executionTarget.selectionOrigin?.poolId ?? '',
          ].join('\u0000')
        : executionTarget?.kind === 'temporary_computer'
          ? [
              'temporary_computer',
              executionTarget.serverId,
              executionTarget.artifactTarget,
            ].join('\u0000')
          : 'unselected';
  const machinePoolSelection = useMachinePoolSelection({
    requestKey: params.machinePoolRequestKey ?? '',
    requestKeyAlreadyConsumed:
      executionTarget?.kind === 'machine' &&
      executionTarget.selectionOrigin?.kind === 'machine_pool',
    scopeKey: `${params.targetServerId ?? ''}\u0000${executionTargetScopeKey}`,
    onResolved: params.selectMachinePoolTarget ?? IGNORE_POOL_TARGET,
    purpose: params.machinePoolPurpose,
    repository: params.repository,
  });
  const selectedMachineTarget = executionTarget?.kind === 'machine' ? executionTarget : null;
  const selectedPoolOrigin = selectedMachineTarget?.selectionOrigin?.kind === 'machine_pool' ? selectedMachineTarget.selectionOrigin : null;
  const selectedPoolGroup = selectedPoolOrigin ? machinePoolGroups.find(group => group.serverId === selectedMachineTarget?.target.serverId
    && group.accountId && group.pools.some(pool => pool.pool.id === selectedPoolOrigin.poolId)) : undefined;
  const selectedPool = selectedPoolGroup?.pools.find(pool => pool.pool.id === selectedPoolOrigin?.poolId);
  const repositoryRequestKey = params.repository && selectedPoolOrigin
    ? JSON.stringify([params.machinePoolRequestKey, selectedPoolOrigin.poolId, params.repository]) : null;
  const lastRepositoryRequestRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!repositoryRequestKey) { lastRepositoryRequestRef.current = null; return; }
    if (!selectedPoolGroup?.accountId || !selectedPool) return;
    if (lastRepositoryRequestRef.current === repositoryRequestKey) return;
    lastRepositoryRequestRef.current = repositoryRequestKey;
    void machinePoolSelection.selectPool({ serverId: selectedPoolGroup.serverId,
      accountId: selectedPoolGroup.accountId, pool: selectedPool }, { automatic: true });
  }, [repositoryRequestKey, selectedPoolGroup?.serverId, selectedPoolGroup?.accountId, selectedPool,
    machinePoolSelection.selectPool]);
  const nextRenderParams: MachinePopoverRenderParams = {
    machineInventory: params.machineInventory,
    favoriteMachineItems,
    selectMachineTarget: params.selectMachineTarget,
    toggleFavoriteMachine: params.toggleFavoriteMachine,
    machinePopoverGroups,
    machinePoolGroups,
    machinePoolSelection,
    takesMachinePools: params.onChooseMachinePool !== undefined || params.selectMachinePoolTarget !== undefined,
    onMachinePoolSelected: params.onMachinePoolSelected,
    onChooseMachinePool: params.onChooseMachinePool,
    selectedMachinePool: params.selectedMachinePool,
    onRefreshMachines: params.onRefreshMachines,
    onRefreshMachinePools: params.onRefreshMachinePools,
    onOpenMachinePoolSettings: params.onOpenMachinePoolSettings,
    onOpenMachinePresets: params.onOpenMachinePresets,
    onOpenAddMachine: params.onOpenAddMachine,
    recentMachines,
    selectedMachine: params.selectedMachine,
    selectedServerId: params.selectedServerId,
    useMachinePickerSearch: params.useMachinePickerSearch === true,
    executionTarget,
    temporaryComputers: params.temporaryComputers,
    destinations: params.destinations,
    bodyHeader: params.bodyHeader,
    managedMachines: params.managedMachines,
    selectedManagedMachine: params.selectedManagedMachine,
    managedPlacementPreset: params.managedPlacementPreset,
    managedPlacementSourceLabel: params.managedPlacementSourceLabel,
    onSelectManagedMachine: params.onSelectManagedMachine,
    onSelectManagedPreset: params.onSelectManagedPreset,
    managedMachineStartsSession: params.managedMachineStartsSession,
    project: params.project,
    testIdPrefix: params.testIdPrefix ?? 'new-session-machine',
    currentUiContextCommandScope: params.currentUiContextCommandScope,
    awayMachinesChoosable: params.awayMachinesChoosable === true,
    resolveMachineAvailability: params.resolveMachineAvailability,
    defaultChoice: params.defaultChoice,
    leadingOptions: params.leadingOptions,
    configuredSandboxChoice: params.configuredSandboxChoice,
    isolationWorkKind: params.isolationWorkKind,
    onOpen: params.onOpen,
    measureWebPickerReady: params.measureWebPickerReady === true,
  };
  const storeRef = React.useRef<MachinePopoverStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = { current: nextRenderParams, listeners: new Set() };
  }
  const store = storeRef.current;
  // Commit latest params after render and notify only when the popover content is mounted (open);
  // closed renders do zero serialization or re-render work and concurrent renders cannot tear the store.
  React.useLayoutEffect(() => {
    store.current = nextRenderParams;
    if (store.listeners.size === 0) return;
    for (const listener of store.listeners) {
      listener();
    }
  });

  return React.useMemo<AgentInputContentPopoverConfig>(
    () => ({
      renderContent: ({ maxHeight, requestClose, inline }) => (
        <SubscribedMachineSelectionContent
          store={store}
          maxHeight={maxHeight}
          requestClose={requestClose}
          inline={inline}
        />
      ),
      ...LARGE_PICKER_LAYOUT,
      scrollEnabled: false,
      onRequestOpen: () => {
        if (Platform.OS === 'web' && store.current.measureWebPickerReady) {
          store.journey?.cancel();
          store.journey = startMachinePickerOpenTelemetry();
        }
      },
      onRequestClose: () => {
        store.journey?.cancel();
        store.journey = undefined;
        store.current.machinePoolSelection.cancelPendingSelection();
      },
    }),
    [store],
  );
}

export type SessionPathChoiceParams = Readonly<{
  /** Explicit cloud Code selection; absence retains the own-Machine folder picker. */
  cloudCode?: CloudCodePickerProps;
  selectedMachine: Machine | null;
  /** The folder base when it is not the Machine's own home (a shared Machine's requester folder). */
  machineHomeDir?: string | null;
  requesterIsolation?: React.ComponentProps<typeof NewSessionPathSelectionContent>['requesterIsolation'];
  targetServerId: string | null;
  selectedPath: string;
  setSelectedPath: (path: string) => void;
  setDraftSelectedPath?: (path: string) => void;
  /** The draft has no folder; the picker marks "No folder". */
  noFolderSelected?: boolean;
  /** Chooses no folder; absent where no-folder is not offered (Temporary computer). */
  onSelectNoFolder?: () => void;
  /** A seeded draft's unresolved saved projects: the folder picker lists them first. */
  placementCandidates?: Readonly<{
    onSelect: (candidate: PluginUiSessionPlacementCandidateV1) => void;
  }> & (Readonly<{ rows: readonly SessionPlacementCandidateRow[] }>
    | Readonly<{ query: PluginUiSessionPlacementProjectQueryV1; scope: ServerAccountScope }>);
  recentPaths?: ReadonlyArray<string>;
  readRecentPaths?: () => ReadonlyArray<string>;
  favoriteDirectories: ReadonlyArray<string>;
  setFavoriteDirectories: (value: string[]) => void;
}>;

/** The folder popover New Session's folder chip opens; any host's folder chip opens the same. */
export function useSessionPathChoicePopover(
  params: SessionPathChoiceParams,
): AgentInputContentPopoverConfig {
  return React.useMemo<AgentInputContentPopoverConfig>(
    () => ({
      renderContent: ({ maxHeight, requestClose }) => {
        if (params.cloudCode) return <CloudCodeSelectionContent {...params.cloudCode} maxHeight={maxHeight} onRequestClose={requestClose} />;
        const source = params.placementCandidates;
        const onSelect = (candidate: PluginUiSessionPlacementCandidateV1) => {
          source?.onSelect(candidate);
          requestClose();
        };
        const title = t('newSession.pathPicker.suggestedTitle');
        return (
          <NewSessionPopoverPathSelectionContent
            machine={params.selectedMachine}
            requesterIsolation={params.requesterIsolation}
            machineHomeDir={params.machineHomeDir || resolveMachineHomeDirectory({
              machine: params.selectedMachine, ownStatus: params.requesterIsolation?.status,
            }) || '/home'}
            machinePlatform={params.selectedMachine?.metadata?.platform ?? null}
            selectedPath={params.selectedPath}
            initialSuggestionMode="history"
            onChangeSelectedPath={params.setSelectedPath}
            onChangeDraftSelectedPath={params.setDraftSelectedPath}
            // Keep the path popover mounted under the tree-browser modal so
            // dismissing the browser returns to the same picker state.
            submitBehavior="confirm"
            commitDraftOnBlur={true}
            onSubmitSelectedPath={(nextPath) => {
              announceAccessibilityMessage(
                t('newSession.folder.a11y.set', { path: nextPath }),
              );
              requestClose();
            }}
            recentPaths={params.recentPaths ?? NO_STRINGS}
            readRecentPaths={params.readRecentPaths}
            favoriteDirectories={params.favoriteDirectories}
            onChangeFavoriteDirectories={params.setFavoriteDirectories}
            focusInputOnSelect={false}
            leadingSections={
              source === undefined ? undefined : ['query' in source
                ? createSavedProjectPlacementSection({ ...source, title, onSelect })
                : createNewSessionPlacementCandidatesSection({ rows: source.rows, title, onSelect })]
            }
            noFolderOption={
              params.onSelectNoFolder
                ? {
                    selected: params.noFolderSelected === true,
                    onSelect: () => {
                      params.onSelectNoFolder?.();
                      requestClose();
                    },
                  }
                : undefined
            }
            machineBrowse={{
              enabled: true,
              machineId: params.selectedMachine?.id ?? null,
              serverId: params.targetServerId ?? null,
            }}
            maxHeight={maxHeight}
          />
        );
      },
      ...LARGE_PICKER_LAYOUT,
      scrollEnabled: false,
      edgeFades: undefined,
      edgeIndicators: undefined,
      initialVisibility: undefined,
    }),
    [
      params.cloudCode,
      params.favoriteDirectories,
      params.noFolderSelected,
      params.onSelectNoFolder,
      params.placementCandidates,
      params.recentPaths,
      params.readRecentPaths,
      params.selectedMachine,
      params.machineHomeDir,
      params.requesterIsolation,
      params.selectedPath,
      params.setDraftSelectedPath,
      params.setFavoriteDirectories,
      params.setSelectedPath,
      params.targetServerId,
    ],
  );
}
