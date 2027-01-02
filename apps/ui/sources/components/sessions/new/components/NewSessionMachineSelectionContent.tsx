import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import { SelectionList, resolvePopoverSelectionListHeightBehavior, type SelectionListStep } from '@/components/ui/selectionList';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { ManagedSessionPlacementV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { MachineIsolationWorkKind } from '@/components/machines/security/isolation/machineIsolationChoices';

import type { ServerScopedMachineGroup } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import {
    useMachineSelectionListModel,
    type MachineSelectionAvailability,
    type MachineSelectionPresentation,
    type ScopedSelectionMachine,
    type ServerScopedMachinePoolGroup,
    type ServerScopedMachinePoolSelection,
    type TemporaryComputerSelection,
    type MachineSelectionDestination,
} from './machineSelection/useMachineSelectionListModel';
import type { MachinePoolSelectionStatus } from '@/components/sessions/new/hooks/machines/useMachinePoolSelection';
import type { ManagedMachineDestinationProjection, ManagedMachineSelectionDraft, ManagedMachineSelectionOffer, ManagedMachineUse, ManagedPresetChoice } from './machineSelection/managedMachineSelection';
import type { PresentManagedMachineConfiguration } from './machineSelection/ManagedMachineSelectionOffers';
import {
    MACHINE_PICKER_KINDS,
    NO_MACHINE_PICKER_KIND_FILTER,
    machinePickerKindAdapter,
    machinePickerKindLabel,
    type MachinePickerKindFacts,
    type MachinePickerKindFilter,
} from './machineSelection/machinePickerKind';
import { useCollectionConditionHeader } from '@/components/ui/lists/collection/useCollectionConditionHeader';
import type { WorkProject } from '@/hooks/projects/useWorkProjectTeam';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

const ManagedMachineSelectionOffers = retryableLazy<React.ComponentProps<
    typeof import('./machineSelection/ManagedMachineSelectionOffers').ManagedMachineSelectionOffers
>>(() => import('./machineSelection/ManagedMachineSelectionOffers')
    .then(module => ({ default: module.ManagedMachineSelectionOffers })));

/**
 * The one machine list: the new-session composer popover and picker route, and the settings
 * machine-scope chip, all render this content. Callers that are not launching a session turn off the
 * launch-only concepts (favorites, recents, CLI glyphs, pools, Temporary computer) and may supply
 * their own availability decision.
 */
export type NewSessionMachineSelectionContentProps<TMachine extends MachineDisplayRenderable = Machine> = Readonly<{
    groups: ReadonlyArray<ServerScopedMachineGroup<ScopedSelectionMachine<TMachine>>>;
    poolGroups?: ReadonlyArray<ServerScopedMachinePoolGroup>;
    selectedMachine: TMachine | null;
    selectedServerId: string | null;
    recentMachines: ReadonlyArray<TMachine>;
    favoriteMachines: ReadonlyArray<TMachine>;
    onSelectMachine: (machine: TMachine) => void;
    onSelectScopedMachine: (machine: ScopedSelectionMachine<TMachine>) => void;
    onRequestClose?: () => void;
    /** The host's own decision for a Machine; `undefined` leaves it to the list. */
    resolveMachineAvailability?: (machine: TMachine, serverId: string) => MachineSelectionAvailability | undefined;
    resolveMachinePresentation?: (machine: TMachine) => MachineSelectionPresentation;
    onSelectPool?: (selection: ServerScopedMachinePoolSelection) => void;
    temporaryComputers?: readonly TemporaryComputerSelection[];
    /** Places that are not one of your Machines (an Agent's own cloud), listed after the Machines. */
    destinations?: readonly MachineSelectionDestination[];
    managedMachines?: readonly ManagedMachineSelectionOffer[];
    /** With host-supplied `managedMachines`: the presets read failed, said in one row inside Presets with Retry. */
    managedMachinesFailure?: Readonly<{ onRetry: () => void }> | null;
    selectedManagedMachine?: ManagedMachineSelectionDraft | null;
    managedPlacementPreset?: Extract<ManagedSessionPlacementV1, { kind: 'preset' }> | null;
    managedPlacementSourceLabel?: string | null;
    onSelectManagedMachine?: ManagedMachineUse;
    /** Instead of `onSelectManagedMachine`, for a host that keeps only which saved preset to start. */
    onSelectManagedPreset?: ManagedPresetChoice;
    /** The composer holds a drafted prompt, read as the configurator opens: its receipt then creates and starts the session. */
    managedMachineStartsSession?: () => boolean;
    allowManagedMachinePrewarm?: boolean;
    /** The Project the work belongs to: its Team's cloud computer stands first. */
    project?: WorkProject | null;
    /** Opens the Machines presets from the managed group's header. */
    onOpenManagedPresets?: () => void;
    /** Opens the Add a machine flow from the list's last row ("Connect a computer…"). */
    onConnectMachine?: () => void;
    /** Called as a preset's or a one-off's configurator opens; a popover host closes itself here. */
    onConfigureManagedMachine?: () => void;
    /** A host sheet presents the "New machine" review in place of its own body instead of a second dialog. */
    presentManagedMachineConfiguration?: PresentManagedMachineConfiguration;
    onManagedMachineProjection?: (serverId: string, projection: ManagedMachineDestinationProjection) => void;
    poolSelectionStatus?: MachinePoolSelectionStatus;
    /** The Pool a host holds itself (a Run's place), marked instead of a Machine. */
    selectedPool?: Readonly<{ serverId: string; poolId: string }> | null;
    onRefreshMachines?: (serverId: string) => void;
    onRefreshPools?: (serverId: string) => void;
    onOpenPoolSettings?: (target: Readonly<{ serverId: string; poolId: string }>) => void;
    onDismissPoolSelection?: () => void;
    serverId?: string | null;
    onToggleFavorite?: (machine: TMachine) => void;
    showFavorites?: boolean;
    showRecent?: boolean;
    /** Domains that own availability keep canonical row order rather than launch prioritization. */
    disableOfflineMachines?: boolean;
    showSearch?: boolean;
    searchPlacement?: 'header' | 'favorites' | 'all';
    testIdPrefix?: string;
    rootRef?: React.Ref<View>;
    /** Test id of the list itself. */
    testID?: string;
    showCliGlyphs?: boolean;
    autoDetectCliGlyphs?: boolean;
    maxHeight?: number;
    /**
     * `inline`: laid out in a page (the New Session wizard's Machine section) rather than a popover or
     * the picker route: page rows at their natural height, and the search field waits for the user,
     * so opening the page does not scroll it down to this list.
     */
    presentation?: 'inline';
    /** Content before the search and machine rows that scrolls with the list. */
    bodyHeader?: React.ReactNode;
    /** Content after the last machine that scrolls with the list, so a long list cannot clip it (see `SelectionList` `bodyFooter`). */
    bodyFooter?: React.ReactNode;
    /** Exposes the list to an agent's UI commands under this scope, as `MachineSelector` does. */
    currentUiContextCommandScope?: string;
    /** Opt-in only where the selection callbacks set local drafts. */
    currentUiContextDraftCommandScope?: string;
    currentUiContextForegroundOverlay?: boolean;
    /**
     * A host's choice that is no particular Machine ("Your usual Machine", "Auto"), listed first and
     * marked while it holds, as the folder picker's "No folder".
     */
    defaultOption?: MachineSelectionDefaultOption;
    leadingOptions?: Readonly<{
        options: readonly Readonly<{ id: string; label: string; subtitle?: string; testID: string; onSelect: () => void }>[];
        selectedId: string | undefined;
    }>;
    /** The work a Session started from this list is; each reachable row then says what it does there (lab scene 2). */
    isolationWorkKind?: MachineIsolationWorkKind;
}>;

export type MachineSelectionDefaultOption = Readonly<{
    title: string;
    subtitle?: string;
    selected: boolean;
    onSelect: () => void;
}>;

const DEFAULT_OPTION_ID = 'machine-default';

export function NewSessionMachineSelectionContent<TMachine extends MachineDisplayRenderable = Machine>(
    props: NewSessionMachineSelectionContentProps<TMachine>,
) {
    const poolStart = props.poolSelectionStatus?.kind === 'start_preset' ? props.poolSelectionStatus : undefined;
    const offersServerId = poolStart?.serverId ?? props.selectedServerId;
    const expectedAccountId = poolStart?.accountId;
    const poolPresetId = poolStart?.presetId;
    const [loadedOffers, setLoadedOffers] = React.useState<Readonly<{
        serverId: string; expectedAccountId: string | undefined; offers: readonly ManagedMachineSelectionOffer[];
        projection: ManagedMachineDestinationProjection;
        poolPresetId: string | undefined;
        poolOffer: ManagedMachineSelectionOffer | undefined;
    }> | null>(null);
    const projectionHandler = React.useRef(props.onManagedMachineProjection);
    projectionHandler.current = props.onManagedMachineProjection;
    const receiveOffers = React.useCallback((serverId: string, offers: readonly ManagedMachineSelectionOffer[], projection: ManagedMachineDestinationProjection, poolOffer?: ManagedMachineSelectionOffer) => {
        setLoadedOffers(current => current?.serverId === serverId && current.expectedAccountId === expectedAccountId
            && current.offers === offers && current.projection.state === projection.state
            && current.poolPresetId === poolPresetId && current.poolOffer === poolOffer
            ? current : { serverId, expectedAccountId, offers, projection, poolPresetId, poolOffer });
        if (serverId === props.selectedServerId) projectionHandler.current?.(serverId, projection);
    }, [expectedAccountId, poolPresetId, props.selectedServerId]);
    const managedMachines = props.managedMachines ?? (loadedOffers?.serverId === props.selectedServerId ? loadedOffers.offers : undefined);
    const matchingPoolOffers = poolStart && loadedOffers?.serverId === poolStart.serverId
        && loadedOffers.expectedAccountId === poolStart.accountId && loadedOffers.poolPresetId === poolStart.presetId
        ? loadedOffers : undefined;
    const poolStartOffers = React.useMemo(() => matchingPoolOffers?.poolOffer
        ? [matchingPoolOffers.poolOffer]
        : matchingPoolOffers?.offers.filter(offer => offer.kind !== 'cloud'), [matchingPoolOffers]);
    const [presetsFailure, setPresetsFailure] = React.useState<Readonly<{ onRetry: () => void }> | null>(null);
    // The session list's filter, Filter → Kind (machine-pick-1204 p-menu / p-filter): a funnel ending the search field
    // and, while a kind is on, the token line under it.
    const [kindFilter, setKindFilter] = React.useState<MachinePickerKindFilter>(NO_MACHINE_PICKER_KIND_FILTER);
    const listModel = useMachineSelectionListModel<TMachine>({
        purpose: 'session',
        groups: props.groups,
        poolGroups: props.onSelectPool ? props.poolGroups : undefined,
        selectedMachine: props.selectedMachine,
        selectedServerId: props.selectedServerId,
        recentMachines: props.recentMachines,
        favoriteMachines: props.favoriteMachines,
        onSelectMachine: props.onSelectMachine,
        onSelectScopedMachine: props.onSelectScopedMachine,
        resolveMachineAvailability: props.resolveMachineAvailability,
        resolveMachinePresentation: props.resolveMachinePresentation,
        onSelectPool: props.onSelectPool,
        temporaryComputers: props.temporaryComputers,
        destinations: props.destinations,
        managedMachines,
        poolStartOffers,
        poolStartOffersPending: !!poolStart && props.managedMachines === undefined
            && (matchingPoolOffers === undefined || matchingPoolOffers.projection.state === 'pending'),
        managedMachinesFailure: (props.managedMachines !== undefined ? props.managedMachinesFailure : presetsFailure) ?? undefined,
        selectedManagedMachine: props.selectedManagedMachine,
        managedPlacementPreset: props.managedPlacementPreset,
        managedPlacementSourceLabel: props.managedPlacementSourceLabel,
        onSelectManagedMachine: props.onSelectManagedMachine,
        onOpenManagedPresets: props.onOpenManagedPresets,
        onConnectMachine: props.onConnectMachine,
        poolSelectionStatus: props.poolSelectionStatus,
        selectedPool: props.selectedPool,
        onRefreshMachines: props.onRefreshMachines,
        onRefreshPools: props.onRefreshPools,
        onOpenPoolSettings: props.onOpenPoolSettings,
        onDismissPoolSelection: props.onDismissPoolSelection,
        serverId: props.serverId,
        onToggleFavorite: props.onToggleFavorite,
        showFavorites: props.showFavorites ?? true,
        showRecent: props.showRecent ?? true,
        disableOfflineMachines: props.disableOfflineMachines,
        showSearch: props.showSearch ?? true,
        // A picker row says its status and nothing more at rest (lab m-pick); the agents live on the machine's page.
        showCliGlyphs: props.showCliGlyphs ?? false,
        autoDetectCliGlyphs: props.autoDetectCliGlyphs ?? true,
        favoriteGroupPlacement: 'afterRecent',
        testIdPrefix: props.testIdPrefix,
        isolationWorkKind: props.isolationWorkKind,
        kindFilter,
    });
    const kindHeader = useMachinePickerKindHeader({
        testIDPrefix: props.testIdPrefix ?? 'new-session-machine',
        facts: listModel.kindFacts,
        filter: kindFilter,
        setFilter: setKindFilter,
    });
    const showKindFilter = (props.showSearch ?? true) && listModel.kindFacts.length > 0;

    const defaultOption = props.defaultOption;
    const leadingOptions = props.leadingOptions;
    const rootStep = React.useMemo((): SelectionListStep => {
        const options = leadingOptions?.options ?? (defaultOption ? [{
            id: DEFAULT_OPTION_ID,
            label: defaultOption.title,
            ...(defaultOption.subtitle === undefined ? {} : { subtitle: defaultOption.subtitle }),
            ...(props.testIdPrefix ? { testID: `${props.testIdPrefix}-option:default` } : {}),
            onSelect: defaultOption.onSelect,
        }] : []);
        return options.length ? { ...listModel.rootStep,
            sections: [{ kind: 'static', id: DEFAULT_OPTION_ID, options }, ...listModel.rootStep.sections],
        } : listModel.rootStep;
    }, [defaultOption, leadingOptions, listModel.rootStep, props.testIdPrefix]);
    const selectedOptionId = leadingOptions?.selectedId
        ?? (defaultOption?.selected ? DEFAULT_OPTION_ID : listModel.selectedOptionId);

    const inline = props.presentation === 'inline';
    const maxHeight = inline ? undefined : props.maxHeight;
    return (
        <>
        {props.managedMachines === undefined && offersServerId && (props.onSelectManagedMachine || props.onSelectManagedPreset) ?
            <React.Suspense fallback={null}><ManagedMachineSelectionOffers key={offersServerId} serverId={offersServerId}
                expectedAccountId={expectedAccountId} poolPresetId={poolPresetId} selectedManagedMachine={props.selectedManagedMachine}
                currentUiContextForegroundOverlay={props.currentUiContextForegroundOverlay}
                onOffers={receiveOffers} onFailure={setPresetsFailure} onUse={props.onSelectManagedMachine} onChoosePreset={props.onSelectManagedPreset} startsSession={props.managedMachineStartsSession}
                allowPrewarm={props.allowManagedMachinePrewarm ?? props.managedMachineStartsSession !== undefined}
                project={props.project} onConfigure={props.onConfigureManagedMachine} presentConfiguration={props.presentManagedMachineConfiguration} /></React.Suspense> : null}
        <SelectionList
            rootRef={props.rootRef}
            testID={props.testID ?? 'new-session-machine-list'}
            currentUiContextCommandScope={props.currentUiContextDraftCommandScope ?? props.currentUiContextCommandScope}
            currentUiContextPresentationOptionIds={props.currentUiContextDraftCommandScope ? listModel.presentationOptionIds : undefined}
            currentUiContextForegroundOverlay={props.currentUiContextForegroundOverlay}
            rootStep={rootStep}
            selectedOptionId={selectedOptionId}
            onSelect={() => {}}
            onRequestClose={props.onRequestClose ?? (() => {})}
            autoFocusInputOnWeb={!inline}
            // In a popover the picker is a transient menu: the shared menu rows (inset, rounded,
            // menu height), as the composer's other pickers draw theirs. The picker page keeps list rows.
            optionPresentation={maxHeight === undefined ? undefined : 'menu'}
            maxHeight={maxHeight}
            // A roster of machines: one hairline parts each group and the columns align (machine-pick-1204 p-cols).
            roster
            inputSuffix={showKindFilter ? <View style={styles.filterSlot}>{kindHeader.filterButton}</View> : undefined}
            inputAccessoryRow={showKindFilter && kindHeader.tokenRow ? <View style={styles.tokenRow}>{kindHeader.tokenRow}</View> : undefined}
            inputPlacement={props.bodyHeader != null ? 'body' : undefined}
            bodyHeader={props.bodyHeader}
            bodyFooter={props.bodyFooter}
            // Narrowing by Kind or by search changes the rows, not the popover: it keeps its size and its anchored place.
            heightBehavior={
                maxHeight === undefined
                    ? undefined
                    : resolvePopoverSelectionListHeightBehavior('heldContentHeight')
            }
        />
        </>
    );
}

/** Filter → Kind over the kinds this list holds, counted from its held rows when the menu asks. */
function useMachinePickerKindHeader(input: Readonly<{
    testIDPrefix: string;
    facts: readonly MachinePickerKindFacts[];
    filter: MachinePickerKindFilter;
    setFilter: (filter: MachinePickerKindFilter) => void;
}>) {
    const language = usePreferredLanguage();
    const { facts } = input;
    const presentKinds = React.useMemo(() => {
        const held = new Set(facts.flatMap(fact => fact.fields.kind ?? []));
        return MACHINE_PICKER_KINDS.filter(kind => held.has(kind));
    }, [facts]);
    const bindings = React.useMemo(() => ({ fields: {
        kind: { label: t('storeInstalled.groupKind'), icon: 'grid' as const,
            valueOptions: presentKinds.map(value => ({ value, label: machinePickerKindLabel(value) })) },
    } }), [presentKinds, language]);
    const readHeldFacts = React.useCallback(() => facts, [facts]);
    return useCollectionConditionHeader({ testIDPrefix: input.testIDPrefix, registry: machinePickerKindAdapter.registry,
        bindings, filters: input.filter, setFilters: input.setFilter, baseFilter: NO_MACHINE_PICKER_KIND_FILTER, readHeldFacts });
}

const styles = StyleSheet.create((theme) => ({
    // The funnel overhangs the field's line instead of growing the search row (machine-pick-1204 p-cols: 38 px).
    filterSlot: {
        marginVertical: -theme.space.s4,
    },
    // The token line stands on the search field's edge, a rhythm step above the hairline that closes the header
    // (machine-pick-1204 p-filter); the tokens keep their own vertical padding.
    tokenRow: {
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s4,
    },
}));
