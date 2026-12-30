import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { ServerScopedMachineSelector } from '@/components/sessions/new/components/ServerScopedMachineSelector';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { NewSessionMachineSelectionContent as NewSessionMachineSelectionContentImpl } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import type { MachineSelectionAvailability, MachineSelectionPresentation } from '@/components/sessions/new/components/machineSelection/useMachineSelectionListModel';

const LazyNewSessionMachineSelectionContent = retryableLazy(() =>
    import('@/components/sessions/new/components/NewSessionMachineSelectionContent').then((module) => ({
        default: module.NewSessionMachineSelectionContent,
    })),
) as unknown as typeof NewSessionMachineSelectionContentImpl;
import type {
    ServerScopedMachineGroup,
    ServerScopedMachinePresentation,
} from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import { Item } from '@/components/ui/lists/Item';
import { SELECTION_LIST_LARGE_POPOVER_SIZE } from '@/components/ui/selectionList/_constants';
import { Popover } from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon } from '@/components/ui/icons/Icon';
import { SelectionListFilterChip, type SelectionListFilter } from '@/components/ui/selectionList';
import type { HeaderFoldedChooser } from '@/components/ui/layout/NavigationHeaderActions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { resolveHomeDisplayNameForServerIdentity } from '@/components/settings/server/homeDisplayName';
import { isAddressOnlyName } from '@/sync/domains/server/serverProfiles';
import {
    isMachineAdministrationCandidateExplicitlySelectable,
    machineAdministrationTargetsEqual,
    readMachineAdministrationCandidateName,
    resolveMachineAdministrationTargetState,
    type MachineAdministrationCandidateV1,
    type MachineAdministrationExplicitSelectionPolicy,
    type MachineAdministrationTargetStateV1,
} from '@/sync/domains/machines/administration/targetSelection';
import {
    useOpenTargetSelectionChoices,
    type MachineAdministrationTargetSelectionV1,
} from '@/sync/domains/machines/administration/useTargetSelection';
import { t } from '@/text';
import { getMachineDisplayName, lockedMachineName, unnamedMachineName } from '@/utils/sessions/machineDisplayNames';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { linkMachineActivity } from '@/sync/domains/machines/machineActivity';

type MachineAdministrationPickerMachine = ServerScopedMachinePresentation & Readonly<{
    target: MachineAdministrationTargetV1;
    candidate: MachineAdministrationCandidateV1;
}>;

type CurrentTargetPresentation = Readonly<{
    title: string;
    subtitle?: string;
    detail?: string;
    selected: boolean;
    /** The stored target is gone from its Home: the row offers another machine instead of "Change". */
    gone: boolean;
}>;

export type MachineAdministrationTargetSelectorProps = Readonly<{
    selection: MachineAdministrationTargetSelectionV1;
    /**
     * `section`: a titled group. `context`: a compact scope row for screens whose content already
     * provides a heading. `chip`: a compact trigger for a page header's actions slot; the same picker
     * opens in a popover. `value`: a row's compact value. `field`: a flow sheet's bordered field under its label
     * (the Connect sheet's "Sign in on"): the Machine's mark, name and state, opening the same picker.
     */
    presentation?: 'section' | 'context' | 'chip' | 'value' | 'field';
    /** Stable test-id prefix for the selected state, clear action, and shared picker. */
    testIDPrefix?: string;
    /** Contextual label for the machine scope this selector presents. */
    groupTitle?: string;
    /**
     * A chip that chooses where one thing runs rather than scoping its page (the Connect sheet's sign-in) says so
     * before the Machine's name: "Sign in on · Mac Studio".
     */
    chipLabel?: string;
    /** Contextual copy for an unselected machine scope. */
    unselectedTitle?: string;
    /** The name of a choice that is not a Machine (a Machine Pool), drawn as chosen while no Machine is selected. */
    chosenTitle?: string;
    /** Domain-owned availability layered over the canonical Machine row. */
    resolveCandidateAvailability?: (candidate: MachineAdministrationCandidateV1) => Readonly<{
        detail: string;
        selectable: boolean;
        /** Omit from picker choices; a retained selection keeps its reason. */
        hidden?: boolean;
    }> | undefined;
    /** Add already-observed facts or present a safe title when opaque ids must not be shown. */
    resolveCandidatePresentation?: (candidate: MachineAdministrationCandidateV1) => MachineSelectionPresentation;
    /**
     * Which candidates the picker offers as choices. `live` (default) admits only a live online machine;
     * `lastKnown` also admits a machine whose presence is last known, for a draft choice whose execution is
     * revalidated later, so a failed list read never leaves the picker with nothing to choose.
     */
    selectionPolicy?: MachineAdministrationExplicitSelectionPolicy;
    missingTargetTitle?: string;
    /** A subtitle for a missing target (`null` or omitted: none; opaque ids are never shown). */
    missingTargetSubtitle?: string | null;
    disabled?: boolean;
    /**
     * `chip` only: control the picker popover from the page, so a state that says "Choose a machine"
     * can open the same list the chip does.
     */
    chipOpen?: boolean;
    onChipOpenChange?: (open: boolean) => void;
    /** Context after the Machine choices in the chip picker. */
    chipPickerFooter?: React.ReactNode;
    /** An alternative in the chip picker is active while the Machine choice is remembered. */
    chipAlternativeSelected?: boolean;
    /** Opt in only for choices owned by the mounted page or draft. */
    currentUiContextDraftCommandScope?: string;
}>;

function targetStatusDetail(kind: Exclude<MachineAdministrationTargetStateV1['kind'], 'unselected'>): string {
    switch (kind) {
        case 'online':
            return t('settingsProviders.detail.machineOnline');
        case 'offline':
            return t('settingsProviders.detail.machineOffline');
        case 'locked':
            return t('settingsPlugins.targetSelection.locked');
        case 'missing':
            return t('settingsPlugins.targetSelection.missing');
        case 'replaced':
            return t('settingsPlugins.targetSelection.replaced');
        case 'revoked':
            return t('settingsPlugins.targetSelection.revoked');
    }
}

function targetCandidate(state: Exclude<MachineAdministrationTargetStateV1, { kind: 'unselected' }>): MachineAdministrationCandidateV1 | null {
    switch (state.kind) {
        case 'online':
            return state.machine;
        case 'offline':
        case 'locked':
        case 'replaced':
        case 'revoked':
            return state.snapshot;
        case 'missing':
            return state.snapshot;
    }
}

/**
 * How a target's Home is named beside its machine: the Home's display name, else the server label the
 * inventory carries when it is a real name. Never an address or an identity id.
 */
function presentTargetHome(
    target: MachineAdministrationTargetV1,
    candidate: MachineAdministrationCandidateV1 | null,
): string | undefined {
    const homeName = resolveHomeDisplayNameForServerIdentity(target.serverIdentityId);
    if (homeName) return homeName;
    const serverLabel = candidate?.serverLabel.trim() ?? '';
    return serverLabel && !isAddressOnlyName(serverLabel) && serverLabel !== target.serverIdentityId
        ? serverLabel
        : undefined;
}

function presentCurrentTarget(
    state: MachineAdministrationTargetStateV1,
    unselectedTitle: string | undefined,
    missingTargetTitle: string | undefined,
    missingTargetSubtitle: string | null | undefined,
    resolveCandidatePresentation: MachineAdministrationTargetSelectorProps['resolveCandidatePresentation'],
    resolveCandidateAvailability: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'],
    compact: boolean,
    pickerRows: MachineAdministrationTargetSelectionV1['pickerRows'] = [],
): CurrentTargetPresentation {
    if (state.kind === 'unselected') {
        return {
            // Administration and install targets, not sessions: nothing is chosen yet, which is not unavailable.
            title: unselectedTitle ?? t('settingsPlugins.targetSelection.chooseMachine'),
            selected: false,
            gone: false,
        };
    }

    const candidate = targetCandidate(state);
    if (!candidate && state.kind === 'missing' && state.inventoryKnown === false) {
        const inventoryStatus = state.inventoryStatus ?? 'loading';
        return {
            title: inventoryStatus === 'loading'
                ? t('common.loading')
                : inventoryStatus === 'signedOut' ? t('server.signedOut') : t('common.unavailable'),
            subtitle: missingTargetSubtitle ?? undefined,
            selected: true,
            gone: false,
        };
    }
    if (!candidate) {
        // The saved machine is no longer in its Home's inventory. Its ids mean nothing to a person, so
        // the row says where it went and offers another machine.
        const homeName = resolveHomeDisplayNameForServerIdentity(state.target.serverIdentityId);
        return {
            title: missingTargetTitle ?? (compact
                ? t('settingsPlugins.targetSelection.chooseAnother')
                : homeName
                    ? t('settingsPlugins.targetSelection.missingInHome', { home: homeName })
                    : t('settingsPlugins.targetSelection.missingInThisHome')),
            subtitle: missingTargetSubtitle ?? undefined,
            selected: true,
            gone: true,
        };
    }
    const presentation = resolveCandidatePresentation?.(candidate);
    const availability = resolveCandidateAvailability?.(candidate);
    const row = pickerRows.find((entry) => machineAdministrationTargetsEqual(entry.candidate.target, candidate.target));
    const homeRows = row ? pickerRows.filter((entry) => entry.serverId === row.serverId).map((entry) => entry.machine) : [];
    const machineName = row && readMachineAdministrationCandidateName(candidate) !== null && candidate.availability !== 'locked'
        // A lone row (a consumer reading only its selected Machine) has no peers to tell it apart, so it is named against
        // its Home's Machine lists, exactly as the Machine list names it.
        ? getMachineDisplayName(row.machine, homeRows.length > 1 ? homeRows : undefined)
        : undefined;
    return {
        title: presentation?.title
            ?? machineName
            ?? readMachineAdministrationCandidateName(candidate)
            ?? (candidate.availability === 'locked' ? lockedMachineName() : unnamedMachineName()),
        subtitle: presentation?.subtitle ?? presentTargetHome(state.target, candidate),
        detail: availability?.detail ?? (state.kind === 'missing' && state.inventoryKnown === false
            ? t('common.unknown') : targetStatusDetail(state.kind)),
        selected: true,
        gone: false,
    };
}

/** The same scope explanation used by the selector, for a page blocked on its chosen machine. */
export function presentMachineAdministrationTargetState(state: MachineAdministrationTargetStateV1): Readonly<{ title: string; detail?: string }> {
    return presentCurrentTarget(state, undefined, undefined, undefined, undefined, undefined, false);
}

const NO_PICKER_GROUPS: readonly ServerScopedMachineGroup<MachineAdministrationPickerMachine>[] = [];

/** Whether the chooser has a Machine to offer; asks the domain only until the first one it does not hide. */
function hasPickerChoices(
    selection: MachineAdministrationTargetSelectionV1,
    resolveCandidateAvailability: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'],
): boolean {
    return selection.pickerRows.some((row) => resolveCandidateAvailability?.(row.candidate)?.hidden !== true);
}

/** The chooser's rows; built only while it is open, because each row is per-Machine work across the whole inventory. */
function buildPickerGroups(
    selection: MachineAdministrationTargetSelectionV1,
    resolveCandidateAvailability: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'],
): readonly ServerScopedMachineGroup<MachineAdministrationPickerMachine>[] {
    const groups = new Map<string, ServerScopedMachineGroup<MachineAdministrationPickerMachine>>();
    for (const row of selection.pickerRows) {
        if (resolveCandidateAvailability?.(row.candidate)?.hidden === true) continue;
        const machine: MachineAdministrationPickerMachine = {
            ...row.machine,
            serverId: row.serverId,
            serverName: row.serverName,
            target: row.candidate.target,
            candidate: row.candidate,
        };
        linkMachineActivity(row.machine, machine);
        const existing = groups.get(row.serverId);
        if (existing) {
            existing.machines.push(machine);
            continue;
        }
        groups.set(row.serverId, {
            serverId: row.serverId,
            serverName: row.serverName,
            machines: [machine],
            loading: false,
            signedOut: false,
        });
    }
    return [...groups.values()];
}

function resolvePickerAvailability(
    machine: MachineAdministrationPickerMachine,
    policy: MachineAdministrationExplicitSelectionPolicy = 'live',
): MachineSelectionAvailability {
    const presentation = presentMachineAdministrationTargetState(resolveMachineAdministrationTargetState({
        storedTarget: machine.target, candidates: [machine.candidate],
    }));
    const selectable = isMachineAdministrationCandidateExplicitlySelectable(machine.candidate, policy);
    return {
        // The shared row already states presence, including last-seen. Administration adds only
        // a different obstruction; repeating Offline here loses the row's useful identity detail.
        // An empty reason would hide that detail on a choosable row, so only a locked row says it has none.
        detail: machine.candidate.availability === 'online' || machine.candidate.availability === 'offline'
            ? (selectable ? undefined : '') : presentation.detail ?? presentation.title,
        selectable,
    };
}

function useTargetChange(intent: MachineAdministrationTargetSelectionV1['changeIntent']) {
    return React.useCallback((change: () => void) => {
        if (intent === 'draft') {
            change();
            return;
        }
        const result = runGuardedNavigation(change);
        if (result !== true) {
            fireAndForget(result, { tag: 'MachineAdministrationTargetSelector.changeTarget' });
        }
    }, [intent]);
}

function MachineTargetInlinePicker(props: Readonly<{
    selection: MachineAdministrationTargetSelectionV1;
    resolveCandidateAvailability: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'];
    resolveCandidatePresentation: MachineAdministrationTargetSelectorProps['resolveCandidatePresentation'];
    selectionPolicy: MachineAdministrationTargetSelectorProps['selectionPolicy'];
    disabled?: boolean;
    testIDPrefix: string;
    onSelect: (commit: () => void) => void;
}>) {
    const activeSelection = useOpenTargetSelectionChoices(props.selection);
    const groups = React.useMemo(
        () => buildPickerGroups(activeSelection, props.resolveCandidateAvailability),
        [activeSelection, props.resolveCandidateAvailability],
    );
    const selectedRow = activeSelection.selectedTarget
        ? activeSelection.pickerRows.find((row) => machineAdministrationTargetsEqual(
            row.candidate.target,
            activeSelection.selectedTarget!,
        ))
        : undefined;
    if (groups.length === 0) return null;
    return (
        <ServerScopedMachineSelector
            groups={groups}
            selectedMachineId={activeSelection.selectedTarget?.machineId ?? null}
            selectedServerId={selectedRow?.serverId ?? null}
            onSelect={(machine) => props.onSelect(() => {
                activeSelection.selectTarget(machine.target);
            })}
            resolveMachineAvailability={(machine) => {
                const availability = props.resolveCandidateAvailability?.(machine.candidate)
                    ?? resolvePickerAvailability(machine, props.selectionPolicy);
                return props.disabled ? { ...availability, selectable: false } : availability;
            }}
            resolveMachinePresentation={props.resolveCandidatePresentation
                ? (machine) => props.resolveCandidatePresentation!(machine.candidate)
                : undefined}
            testIdPrefix={`${props.testIDPrefix}.picker`}
        />
    );
}

/**
 * Thin Administration adapter around the incumbent grouped machine picker.
 * The controller remains the sole settings/authority owner; this component
 * only presents its snapshot rows and returns their already-portable target.
 */
export function MachineAdministrationTargetSelector(props: MachineAdministrationTargetSelectorProps) {
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const changeTarget = useTargetChange(props.selection.changeIntent);
    // The chip presents itself; nothing below is computed for it.
    if (props.presentation === 'chip') {
        return <MachineTargetChip {...props} />;
    }
    if (props.presentation === 'value' || props.presentation === 'field') {
        return <MachineTargetValue {...props} />;
    }
    const testIDPrefix = props.testIDPrefix ?? 'machine-administration-target';
    const groupTitle = props.groupTitle ?? t('settingsProviders.detail.targetMachine');
    const compact = props.presentation === 'context';
    const current = presentCurrentTarget(
        props.selection.state,
        props.chosenTitle ?? props.unselectedTitle,
        props.missingTargetTitle,
        props.missingTargetSubtitle,
        props.resolveCandidatePresentation,
        props.resolveCandidateAvailability,
        compact,
        props.selection.pickerRows,
    );
    const canOpenPicker = hasPickerChoices(props.selection, props.resolveCandidateAvailability)
        || ((compact || Boolean(props.selection.choicesSource)) && props.selection.selectedTarget !== null);
    const accessibilityLabel = [compact ? groupTitle : undefined, current.title, current.subtitle, current.detail]
        .filter((value): value is string => Boolean(value))
        .join(', ');

    return (
        <>
            <ItemGroup title={compact ? undefined : groupTitle}>
                <Item
                    testID={`${testIDPrefix}.current`}
                    title={current.title}
                    subtitle={[current.subtitle, current.detail].filter(Boolean).join(compact ? ' · ' : '\n')}
                    subtitleLines={0}
                    detail={canOpenPicker
                        ? t(current.gone ? 'settingsPlugins.targetSelection.chooseAnother' : 'common.change')
                        : undefined}
                    selected={!compact && current.selected}
                    mode={canOpenPicker ? 'interactive' : 'info'}
                    showChevron={canOpenPicker}
                    disabled={props.disabled}
                    accessibilityExpanded={canOpenPicker ? pickerOpen : undefined}
                    accessibilityHint={canOpenPicker
                        ? t(current.gone ? 'settingsPlugins.targetSelection.chooseAnother' : 'common.change')
                        : undefined}
                    onPress={canOpenPicker && !props.disabled ? () => setPickerOpen((open) => !open) : undefined}
                    accessibilityLabel={accessibilityLabel}
                />
                {props.selection.selectedTarget && (!compact || pickerOpen) ? (
                    <Item
                        testID={`${testIDPrefix}.clear`}
                        title={t('settingsPlugins.targetSelection.clear')}
                        accessibilityLabel={`${t('settingsPlugins.targetSelection.clear')}: ${groupTitle}`}
                        showChevron={false}
                        disabled={props.disabled}
                        onPress={() => changeTarget(() => {
                            props.selection.clearTarget();
                            setPickerOpen(false);
                        })}
                    />
                ) : null}
            </ItemGroup>
            {pickerOpen ? (
                <MachineTargetInlinePicker
                    selection={props.selection}
                    resolveCandidateAvailability={props.resolveCandidateAvailability}
                    resolveCandidatePresentation={props.resolveCandidatePresentation}
                    selectionPolicy={props.selectionPolicy}
                    disabled={props.disabled}
                    testIDPrefix={testIDPrefix}
                    onSelect={(commit) => changeTarget(() => {
                        commit();
                        setPickerOpen(false);
                    })}
                />
            ) : null}
        </>
    );
}

const NO_PINNED_MACHINES: readonly MachineAdministrationPickerMachine[] = [];

/**
 * Set by a page whose description names its chosen Machine ("The coding agents on Studio Mac."): the header chip
 * then reads "Machine" and opens the same chooser, so a phone's title line never truncates a name (owner
 * 2026-11-17, lab phone-system p4-provB). A chip that says where one thing runs (`chipLabel`) keeps its value.
 */
export const MachineScopeNamedByPageContext = React.createContext(false);

/**
 * The machine scope as a filter: its current machine (name and presence) and the canonical machine
 * list as its chooser. A page header shows it as a chip; a picker (external sessions) passes it to
 * `SelectionList` `filters`. One owner decides what the scope says and which machines it offers.
 */
export function useMachineAdministrationTargetFilter(
    props: Omit<MachineAdministrationTargetSelectorProps, 'presentation'> & Readonly<{ filterId?: string }>,
): SelectionListFilter {
    const { theme } = useUnistyles();
    const testIDPrefix = props.testIDPrefix ?? 'machine-administration-target';
    const namedByPage = React.useContext(MachineScopeNamedByPageContext) && props.chipLabel === undefined;
    const groupTitle = namedByPage ? t('sessionsList.filtersMachine') : props.groupTitle ?? t('settingsProviders.detail.targetMachine');
    const alternativeSelected = props.chipAlternativeSelected === true;
    const current = presentCurrentTarget(
        alternativeSelected ? { kind: 'unselected', candidates: [] } : props.selection.state,
        props.chosenTitle ?? props.unselectedTitle,
        props.missingTargetTitle,
        props.missingTargetSubtitle,
        props.resolveCandidatePresentation,
        props.resolveCandidateAvailability,
        true,
        props.selection.pickerRows,
    );
    const selectedRow = !alternativeSelected && props.selection.selectedTarget
        ? props.selection.pickerRows.find((row) => machineAdministrationTargetsEqual(
            row.candidate.target,
            props.selection.selectedTarget!,
        ))
        : undefined;
    const hasTarget = !alternativeSelected && props.selection.selectedTarget !== null && !current.gone;
    const presence = props.selection.state.kind === 'online' || props.selection.state.kind === 'offline'
        ? props.selection.state.kind
        : undefined;
    const changeTarget = useTargetChange(props.selection.changeIntent);
    const { selection, resolveCandidateAvailability, resolveCandidatePresentation, selectionPolicy, currentUiContextDraftCommandScope, chipPickerFooter } = props;
    const selectedServerId = selectedRow?.serverId ?? null;
    // Like the compact section, a chip with a stored target stays openable: a consumer reading only that row
    // still recovers a missing target, and its choices are read once the chooser opens.
    const canOpen = (hasPickerChoices(selection, resolveCandidateAvailability) || selection.selectedTarget !== null
        || alternativeSelected || props.chipOpen === true) && props.disabled !== true;
    const renderPopoverContent = React.useCallback(({ close, maxHeight }: Readonly<{ close: () => void; maxHeight: number }>) => (
        <MachineTargetChipList
            selection={selection}
            selectedServerId={selectedServerId}
            alternativeSelected={alternativeSelected}
            resolveCandidateAvailability={resolveCandidateAvailability}
            resolveCandidatePresentation={resolveCandidatePresentation}
            selectionPolicy={selectionPolicy}
            testIDPrefix={testIDPrefix}
            maxHeight={maxHeight}
            bodyFooter={chipPickerFooter}
            onRequestClose={close}
            currentUiContextDraftCommandScope={currentUiContextDraftCommandScope}
            onSelect={(machine, activeSelection) => changeTarget(() => {
                activeSelection.selectTarget(machine.target);
                close();
            })}
        />
    ), [alternativeSelected, changeTarget, chipPickerFooter, currentUiContextDraftCommandScope, resolveCandidateAvailability, resolveCandidatePresentation, selectedServerId, selection, selectionPolicy, testIDPrefix]);
    return {
        id: props.filterId ?? 'machine',
        label: props.chipLabel ?? groupTitle,
        // A chip names the Machine only; the step it scopes says why a Machine can't be used and what to do.
        valueLabel: current.title,
        ...(props.chipLabel !== undefined ? { showLabel: true } : {}),
        ...(namedByPage ? { nameOnly: true } : {}),
        icon: <Icon name="desktop" size={14} color={theme.colors.text.secondary} />,
        ...(hasTarget && presence ? { presence } : {}),
        muted: !hasTarget && props.chosenTitle === undefined,
        ...(canOpen ? { renderPopoverContent, popoverSize: 'large' as const } : {}),
        ...(props.chipOpen !== undefined ? { open: props.chipOpen } : {}),
        ...(props.onChipOpenChange ? { onOpenChange: props.onChipOpenChange } : {}),
        disabled: props.disabled,
        testID: `${testIDPrefix}.chip`,
    };
}

/**
 * The row form of the selector (an "Install on" row): the Machine's name as the row's compact value with the
 * dropdown chevron the other row values use, opening the same chooser as the chip. The name keeps the row's width
 * instead of a bordered chip's, so it does not truncate at pane width or on a phone.
 */
function MachineTargetValue(props: MachineAdministrationTargetSelectorProps) {
    const { theme } = useUnistyles();
    const filter = useMachineAdministrationTargetFilter(props);
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const close = React.useCallback(() => setOpen(false), []);
    const renderContent = filter.renderPopoverContent;
    const field = props.presentation === 'field';
    // A field names the chosen Machine's state beside it (lab connect-cli "maya-mbp · Signed in"); a row's value is the name.
    const state = field && !filter.muted ? presentCurrentTarget(props.selection.state, props.unselectedTitle, props.missingTargetTitle,
        props.missingTargetSubtitle, props.resolveCandidatePresentation, props.resolveCandidateAvailability, true,
        props.selection.pickerRows).detail ?? null : null;
    return (
        <>
            <View ref={anchorRef} collapsable={false} style={field ? { alignSelf: 'stretch' } : undefined}>
                <HappierPressable
                    testID={filter.testID}
                    accessibilityRole="button"
                    accessibilityLabel={[`${filter.label}: ${filter.valueLabel}`, state].filter(Boolean).join(', ')}
                    expanded={open}
                    disabled={!renderContent}
                    onPress={() => setOpen((current) => !current)}
                    // The field box inside draws the ring.
                    style={field ? HAPPIER_FOCUS_RING_DELEGATED_STYLE : undefined}
                >
                    {(pressState) => field ? renderDropdownItemTriggerRightElement({
                        leading: filter.icon,
                        detail: filter.muted ? null : filter.valueLabel ?? null,
                        placeholder: filter.valueLabel,
                        secondary: state,
                        secondaryColor: theme.colors.text.secondary,
                        secondaryAlign: 'end',
                        open,
                        detailColor: theme.colors.text.primary,
                        chevronColor: theme.colors.text.secondary,
                        fieldSpan: 'row',
                        field: resolveFieldBoxColors(theme, pressState.focused ? 'focused' : 'idle'),
                    }) : renderDropdownItemTriggerRightElement({
                        detail: filter.valueLabel ?? null,
                        open,
                        detailColor: filter.muted ? theme.colors.text.tertiary : theme.colors.text.secondary,
                        chevronColor: theme.colors.text.secondary,
                    })}
                </HappierPressable>
            </View>
            {open && renderContent ? (
                <Popover
                    open
                    anchorRef={anchorRef}
                    boundaryRef={null}
                    placement="auto-vertical"
                    phonePresentation="sheet"
                    sheetHeader="none"
                    accessibilityLabel={filter.label}
                    edgePadding={{ horizontal: 12, vertical: 12 }}
                    portal={{ web: { target: 'body' }, native: true, matchAnchorWidth: false }}
                    maxWidthCap={SELECTION_LIST_LARGE_POPOVER_SIZE.maxWidthCap}
                    onRequestClose={close}
                >
                    {({ maxHeight, maxWidth }) => (
                        <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme"
                            containerStyle={{ width: Math.min(maxWidth, SELECTION_LIST_LARGE_POPOVER_SIZE.maxWidthCap) }}>
                            {renderContent({ close, maxHeight })}
                        </FloatingOverlay>
                    )}
                </Popover>
            ) : null}
        </>
    );
}

/**
 * The page-header form of the selector: the machine filter as a chip. It stays mounted in loading,
 * empty and error states because it is the control that recovers them.
 */
function MachineTargetChip(props: MachineAdministrationTargetSelectorProps) {
    const filter = useMachineAdministrationTargetFilter(props);
    return <SelectionListFilterChip filter={filter} />;
}

/**
 * Folded into a phone bar's "⋯", the chip reads as one row: the desktop glyph and the chip's own words ("Machine ·
 * Studio Mac", or "Choose a machine" with none). Choosing the row opens this same chooser's list, under the bar's
 * control of its existing `chipOpen`, so the selection is the chip's own.
 */
MachineAdministrationTargetSelector.happierHeaderFold = (
    props: MachineAdministrationTargetSelectorProps,
): HeaderFoldedChooser<MachineAdministrationTargetSelectorProps> | null => {
    if (props.presentation !== 'chip') return null;
    const current = presentCurrentTarget(props.selection.state, props.unselectedTitle, props.missingTargetTitle,
        props.missingTargetSubtitle, props.resolveCandidatePresentation, props.resolveCandidateAvailability, true,
        props.selection.pickerRows);
    const hasTarget = props.selection.selectedTarget !== null && !current.gone;
    const label = props.chipLabel ?? t('sessionsList.filtersMachine');
    const testID = `${props.testIDPrefix ?? 'machine-administration-target'}.folded`;
    return {
        id: testID,
        testID,
        icon: 'desktop',
        title: hasTarget ? `${label} · ${current.title}` : current.title,
        ...(props.disabled ? { disabled: true } : {}),
        commandScope: props.currentUiContextDraftCommandScope,
        onOpen: () => props.onChipOpenChange?.(true),
        controlledOpen: (open, onOpenChange) => ({
            chipOpen: open || props.chipOpen === true,
            onChipOpenChange: (next: boolean) => { onOpenChange(next); props.onChipOpenChange?.(next); },
        }),
    };
};

/**
 * The chip's popover body: the one machine list new session uses, with the launch-only concepts
 * (favorites, recents, CLI glyphs, pools, Temporary computer) left out. Administration keeps its
 * own availability decision and naming, and mounts only while the popover is open.
 */
function MachineTargetChipList(props: Readonly<{
    selection: MachineAdministrationTargetSelectionV1;
    selectedServerId: string | null;
    alternativeSelected: boolean;
    resolveCandidateAvailability: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'];
    resolveCandidatePresentation: MachineAdministrationTargetSelectorProps['resolveCandidatePresentation'];
    selectionPolicy: MachineAdministrationTargetSelectorProps['selectionPolicy'];
    testIDPrefix: string;
    maxHeight: number;
    bodyFooter?: React.ReactNode;
    onRequestClose: () => void;
    currentUiContextDraftCommandScope?: string;
    onSelect: (machine: MachineAdministrationPickerMachine, activeSelection: MachineAdministrationTargetSelectionV1) => void;
}>) {
    const { resolveCandidateAvailability, resolveCandidatePresentation, selectionPolicy } = props;
    const activeSelection = useOpenTargetSelectionChoices(props.selection);
    const selectedTarget = props.alternativeSelected ? null : activeSelection.selectedTarget;
    const groups = React.useMemo(
        () => buildPickerGroups(activeSelection, resolveCandidateAvailability),
        [activeSelection, resolveCandidateAvailability],
    );
    const selectedMachine = React.useMemo(() => {
        if (!selectedTarget) return null;
        for (const group of groups) {
            const match = group.machines.find((machine) => machineAdministrationTargetsEqual(machine.target, selectedTarget));
            if (match) return match;
        }
        return null;
    }, [groups, selectedTarget]);
    const resolvedSelectedServerId = selectedMachine?.serverId ?? props.selectedServerId;
    const handleSelect = React.useCallback(
        (machine: MachineAdministrationPickerMachine) => props.onSelect(machine, activeSelection),
        [activeSelection, props.onSelect],
    );
    const resolveMachineAvailability = React.useCallback(
        (machine: MachineAdministrationPickerMachine): MachineSelectionAvailability => (
            resolveCandidateAvailability?.(machine.candidate) ?? resolvePickerAvailability(machine, selectionPolicy)
        ),
        [resolveCandidateAvailability, selectionPolicy],
    );
    const resolveMachinePresentation = React.useMemo(() => (resolveCandidatePresentation
        ? (machine: MachineAdministrationPickerMachine) => resolveCandidatePresentation(machine.candidate)
        : undefined), [resolveCandidatePresentation]);
    // Its rows are virtualized, so they cannot give the popover a natural width: the list fills the popover, which
    // takes the large picker's declared width (chip and row alike), where a long hostname, its id suffix and the
    // CPU, Memory and Disk columns read whole.
    // Administration owns admission, including last-known draft choices, and keeps its canonical
    // order instead of applying launch-only presence reprioritization while the list is open.
    return (
        <View style={machineChipListStyle}>
        <React.Suspense fallback={null}>
        <LazyNewSessionMachineSelectionContent<MachineAdministrationPickerMachine>
            currentUiContextDraftCommandScope={props.currentUiContextDraftCommandScope}
            currentUiContextForegroundOverlay
            onRequestClose={props.onRequestClose}
            groups={groups}
            selectedMachine={selectedMachine}
            selectedServerId={resolvedSelectedServerId}
            recentMachines={NO_PINNED_MACHINES}
            favoriteMachines={NO_PINNED_MACHINES}
            onSelectMachine={handleSelect}
            onSelectScopedMachine={handleSelect}
            resolveMachineAvailability={resolveMachineAvailability}
            resolveMachinePresentation={resolveMachinePresentation}
            showFavorites={false}
            showRecent={false}
            disableOfflineMachines={false}
            showSearch={false}
            showCliGlyphs={false}
            autoDetectCliGlyphs={false}
            testIdPrefix={`${props.testIDPrefix}.picker`}
            testID={`${props.testIDPrefix}.picker-list`}
            maxHeight={props.maxHeight}
            bodyFooter={props.bodyFooter}
        />
        </React.Suspense>
        </View>
    );
}

const machineChipListStyle = { width: '100%' } as const;
