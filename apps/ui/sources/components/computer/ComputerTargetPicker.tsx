import * as React from 'react';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computerTargetKeyV1, type ComputerAccessV1, type ComputerTargetV1 } from '@happier-dev/protocol/computer/v1';
import { HappierRadioMark } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { Eyebrow } from '@/components/ui/text/Eyebrow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { keepHyphenatedNameTogether } from '@/utils/sessions/machineDisplayNames';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { groupComputerTargets, resolveComputerRecovery, type ComputerTargetEntry } from '@/sync/domains/computer/targets';
export { resolveSuggestedTargetKey, type ComputerTargetEntry, type ComputerTargetPickerState } from '@/sync/domains/computer/targets';
import type { ComputerTargetPickerState } from '@/sync/domains/computer/targets';

import { ComputerPermissionCard, type ComputerOpenSettingsState } from './ComputerPermissionCard';

/** The exact physical target, in the computer owner's own key shape (display, kind, process, window). */
export const computerTargetKey = computerTargetKeyV1;

/** Why a share did not land, said once above the buttons (the list stays as it was). */
const NOTICE_KEY: Readonly<Record<string, Parameters<typeof t>[0]>> = {
    computer_target_in_use: 'computerUse.picker.inUse',
    computer_target_not_available: 'computerUse.picker.closed',
};

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        gap: theme.space.s4,
    },
    state: {
        paddingVertical: theme.space.s24,
    },
    // From "Looking for windows" on, the dialog keeps the height of its shortest list answer (one window and one
    // screen with the access row and Share, measured live at 1440), so neither a recovery card nor the list
    // arriving after it grows the dialog under the person's eyes.
    stateReserve: {
        minHeight: 481,
        justifyContent: 'center',
    },
    notice: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s4,
    },
    noticeText: {
        ...Typography.variant('meta'),
        flex: 1,
        color: theme.colors.state.warning.textForeground,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s16,
    },
    // The picture fills the box its row or tile sizes.
    thumbnailFill: {
        width: '100%',
        height: '100%',
    },
    grow: {
        flex: 1,
    },
    footerCompact: {
        flexDirection: 'column',
        alignItems: 'stretch',
    },
    fullWidth: {
        alignSelf: 'stretch',
    },
    policy: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s4,
    },
    policyText: {
        ...Typography.variant('meta'),
        flex: 1,
        color: theme.colors.text.secondary,
    },
    // Inside the group's own header box (its insets): the title, then the action at the trailing edge.
    groupHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    groupTitle: {
        ...Typography.variant('meta'),
        flex: 1,
        color: theme.colors.text.secondary,
        textTransform: 'none',
        letterSpacing: 0,
    },
    policyLink: {
        color: theme.colors.accent.blue,
    },
}));

/** What the person chose to share, when the leaf decides it at the press (a switcher row). */
export type ComputerTargetShareChoice = Readonly<{ key: string; access: ComputerAccessV1 }>;

/** The share button's words: the app named as its row spells it (a window titled after its app keeps the title's case). */
export function resolveComputerShareTitle(chosen: ComputerTargetEntry | null): string {
    if (chosen?.target.kind === 'display') return t('computerUse.picker.shareScreen');
    return chosen?.appName ? t('computerUse.picker.shareApp', { app: chosen.title && sameName(chosen.appName, chosen.title) ? chosen.title.trim() : chosen.appName })
        : t('computerUse.picker.share');
}

/** A window's app line repeats nothing: an app whose window carries its own name ("xmessage" / "Xmessage") shows it once. */
function sameName(appName: string | null | undefined, title: string): boolean {
    return typeof appName === 'string' && appName.trim().toLowerCase() === title.trim().toLowerCase();
}

function useTargetDraftCommands(
    entries: readonly Readonly<{ entry: ComputerTargetEntry; label: string }>[],
    onSelect: (key: string) => void,
    draft: boolean,
) {
    useCurrentUiContextLocalCommands(draft ? entries.map(({ entry, label }) => {
        const key = computerTargetKey(entry.target);
        return { key, title: label, invoke: () => onSelect(key) };
    }) : [], { foregroundOverlay: true });
}

function TargetRows(props: Readonly<{
    /** The rows' own heading; a list whose place already says what it holds has none. */
    title?: string;
    accessibilityLabel?: string;
    /** `detail` replaces the row's own second line. */
    entries: readonly Readonly<{ entry: ComputerTargetEntry; label: string; detail?: string | null }>[];
    iconName: 'browsers' | 'desktop';
    selectedKey: string | null;
    onSelect: (key: string) => void;
    /** The agent's suggestion (an approval of its `computer.target.select`), marked on its row. */
    suggestedKey?: string | null;
    suggestedLabel?: string;
    /** The switcher marks what is shared now with a check; the form marks the pending choice with a radio. */
    mark: 'radio' | 'check';
    /** Pressing a row chooses it for a share still to come, so the rows can be said too. */
    draft?: boolean;
    /** What is shared with the agent right now, said on its row. */
    currentKey?: string | null;
    /** The group's own action (Refresh). */
    action?: React.ReactNode;
    testID: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    useTargetDraftCommands(props.entries, props.onSelect, props.draft ?? props.mark === 'radio');
    if (props.entries.length === 0) return null;
    return (
        <ItemGroup
            // The group's own action sits on its title line; a plain title keeps the group's header.
            title={props.action ? (
                <View style={stylesheet.groupHeader}>
                    <Eyebrow style={stylesheet.groupTitle}>{props.title}</Eyebrow>
                    {props.action}
                </View>
            ) : props.title}
            accessibilityRole="radiogroup"
            accessibilityLabel={props.accessibilityLabel ?? props.title}
        >
            {props.entries.map(({ entry, label, detail }) => {
                const key = computerTargetKey(entry.target);
                const selected = props.selectedKey === key;
                const display = entry.target.kind === 'display';
                return (
                    <Item
                        key={key}
                        testID={`${props.testID}:${entry.target.kind}`}
                        title={label}
                        subtitle={detail !== undefined ? detail ?? undefined : [sameName(entry.appName, label) ? null : entry.appName, display && entry.width && entry.height ? `${entry.width} × ${entry.height}` : null,
                            display ? t('computerUse.picker.displayShared') : null,
                            props.currentKey === key ? t('computerUse.picker.usingIt') : null,
                            props.suggestedKey === key ? props.suggestedLabel : null].filter(Boolean).join(' · ') || undefined}
                        // The row shows the thing itself: its real thumbnail in the landscape media box.
                        leadingMedia={entry.thumbnail ? <SafeExpoImage
                            source={{ uri: `data:${entry.thumbnail.mimeType};base64,${entry.thumbnail.base64}` }}
                            contentFit="contain"
                            style={stylesheet.thumbnailFill}
                            testID={`${props.testID.replace('-target', '-thumbnail')}:${entry.target.kind}`}
                        /> : undefined}
                        icon={entry.thumbnail ? undefined : <Icon name={props.iconName} size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                        accessibilityRole="radio"
                        webRole="radio"
                        selected={selected}
                        rightElement={props.mark === 'check' ? (
                            selected ? <Icon name="check" size={ICON_SIZE.md} color={theme.colors.text.primary} /> : undefined
                        ) : (
                            <HappierRadioMark selected={selected} theme={presentationTheme} />
                        )}
                        onPress={() => props.onSelect(key)}
                        showChevron={false}
                    />
                );
            })}
        </ItemGroup>
    );
}

/**
 * The first consent on a wide screen (lab `computer` TP): every window and screen as its real
 * thumbnail, so the person picks the thing itself, not its name. The shared visual picker owns the
 * tiles, their selection mark and the grid; rows stay for the phone sheet and the anchored switcher.
 */
function TargetTiles(props: Readonly<{
    title: string;
    entries: readonly Readonly<{ entry: ComputerTargetEntry; label: string }>[];
    iconName: 'browsers' | 'desktop';
    selectedKey: string | null;
    onSelect: (key: string) => void;
    suggestedKey?: string | null;
    suggestedLabel?: string;
    currentKey?: string | null;
    action?: React.ReactNode;
    testID: string;
}>): React.ReactElement | null {
    useTargetDraftCommands(props.entries, props.onSelect, true);
    if (props.entries.length === 0) return null;
    return (
        <ItemGroup title={props.title} action={props.action} surface="none">
            <SelectionTiles
                variant="visual"
                labelLines={1}
                accessibilityLabel={props.title}
                testIdPrefix={props.testID}
                value={props.entries.some(({ entry }) => computerTargetKey(entry.target) === props.selectedKey) ? props.selectedKey : null}
                onChange={(key) => { if (key) props.onSelect(key); }}
                options={props.entries.map(({ entry, label }) => {
                    const key = computerTargetKey(entry.target);
                    const display = entry.target.kind === 'display';
                    return {
                        id: key,
                        title: label,
                        subtitle: [display ? (entry.width && entry.height ? `${entry.width} × ${entry.height}` : null) : sameName(entry.appName, label) ? null : entry.appName,
                            props.currentKey === key ? t('computerUse.picker.usingIt') : null,
                            props.suggestedKey === key ? props.suggestedLabel : null].filter(Boolean).join(' · ') || undefined,
                        icon: props.iconName,
                        preview: entry.thumbnail ? (
                            <SafeExpoImage
                                source={{ uri: `data:${entry.thumbnail.mimeType};base64,${entry.thumbnail.base64}` }}
                                contentFit="contain"
                                style={stylesheet.thumbnailFill}
                                testID={`${props.testID.replace('-target', '-thumbnail')}:${entry.target.kind}`}
                            />
                        ) : undefined,
                        testID: `${props.testID}:${entry.target.kind}`,
                    };
                })}
            />
        </ItemGroup>
    );
}

/**
 * Choose exactly what the agent may use (lab `computer` TP/OG): one window or one whole screen on the
 * machine the request names, from that machine's own list. A suggested choice still needs the person's Share press.
 * When the machine lacks the OS permission the picker
 * shows why and opens the settings pane there instead of an empty list.
 *
 * One leaf, three densities. `form` (the first consent and an approval, in a dialog or a sheet): choose,
 * set what the agent may do, then Share. `switcher` (anchored to the viewer's source switch, lab
 * `b-mac` A): the rows are the action, so pressing one watches it with the access already granted,
 * the shared one carries a check, and there is no footer. Choosing a whole display says what it shows.
 * `source` (Voice's Show Happier, lab `see:window`): one Machine's rows of one kind in a card that owns the access and
 * the share, so this leaf adds only the rows and the states of that Machine.
 */
export function ComputerTargetPicker(props: Readonly<{
    machineName: string;
    state: ComputerTargetPickerState;
    selectedKey: string | null;
    onSelect: (key: string) => void;
    access: ComputerAccessV1;
    maxAccess?: ComputerAccessV1;
    onAccessChange: (access: ComputerAccessV1) => void;
    /** The share is being applied by the machine. */
    sharing: boolean;
    /** The machine's refusal of the last share, if any. */
    noticeCode: string | null;
    noticeFailure?: ActionExecuteFailure;
    /** A target is already shared: offer to stop sharing it. */
    canStopSharing: boolean;
    /** Share the pending choice, or exactly `choice` when the leaf decided it at the press. */
    onShare: (choice?: ComputerTargetShareChoice) => void;
    onStopSharing: () => void;
    onCancel: () => void;
    onRetry: () => void;
    onRepairDriver?: () => void;
    repairingDriver?: boolean;
    onOpenSettings: (permission: 'capture' | 'input') => void;
    openSettings: ComputerOpenSettingsState;
    openSettingsFailure?: ActionExecuteFailure;
    /** The agent's name, for what it may do and the ask-first line. */
    agentName: string;
    /** No agent resolves: the sentences speak of agents instead of putting a fallback name mid-sentence. */
    agentless?: boolean;
    /**
     * The person's own Ask-first preferences for the agent's screenshots and its clicks/keys (the
     * existing Actions approval owner), said as one line with Change.
     */
    policy: Readonly<{ asksBeforeScreenshots: boolean; asksBeforeInput: boolean }>;
    onChangePolicy?: () => void;
    /** Phone: a bottom sheet with one full-width primary (no Cancel; the sheet closes). */
    compact?: boolean;
    /**
     * The window the agent suggested (the approval of an agent's `computer.target.select`): it starts
     * chosen and its row says "{agent} suggests"; the person may pick another before approving.
     */
    suggestedKey?: string | null;
    density?: 'form' | 'switcher' | 'source';
    /** `source`: the one kind of target its tab lists. */
    targetKind?: ComputerTargetV1['kind'];
    /** `source`: the Machine heads its rows, where the list holds several Machines. */
    machineTitled?: boolean;
    /** What is shared with the agent right now (the switcher marks it). */
    currentKey?: string | null;
    /**
     * Someone the Machine is shared with for use: the list holds only their own bot desktop and its
     * windows, so the display reads as theirs and its prerequisites say who can provide them.
     */
    ownDesktop?: boolean;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const testID = props.testID ?? 'computer-target-picker';
    const { state, machineName } = props;
    const recovery = resolveComputerRecovery(state, props.access);
    const failure = state.kind === 'failed' ? state.actionFailure : undefined;
    const presentation = failure ? presentActionExecutionFailure(failure, t('computerUse.picker.failedBody'), { closedCodesOnly: true }) : null;
    const diagnosticDetail = presentation?.technicalDetails.filter(line => line.key !== 'code')
        .map(line => `${line.label}: ${line.value}`).join('\n');
    const switcher = props.density === 'switcher';
    const source = props.density === 'source';
    // A switcher is anchored to the viewer's source switch and sizes to its row; the dialog form reserves its answer.
    const reserve = switcher || source ? null : stylesheet.stateReserve;

    if (state.kind === 'loading') {
        return (
            <View style={[stylesheet.state, reserve]} testID={`${testID}-loading`}>
                <SurfaceStateCard kind="loading" title={t('computerUse.picker.loadingTitle', { machine: machineName })} />
            </View>
        );
    }
    if (state.kind === 'failed' && props.ownDesktop
        && (recovery?.cause === 'headless' || state.code === 'agent_isolation_unavailable')) {
        // A guest's desktop is the Machine's to provide (Linux and its virtual display), or their
        // identity there could not be confirmed yet; never the owner's screen as a fallback.
        const identity = state.code === 'agent_isolation_unavailable';
        return (
            <View style={[stylesheet.state, reserve]} testID={`${testID}-own-desktop-unavailable`}>
                <SurfaceStateCard
                    kind="unavailable"
                    iconName="desktop"
                    title={t('computerUse.picker.ownDesktopUnavailableTitle', { machine: machineName })}
                    reason={t(identity ? 'computerUse.picker.ownDesktopIdentityBody' : 'computerUse.picker.ownDesktopUnavailableBody',
                        { machine: keepHyphenatedNameTogether(machineName) })}
                    diagnosticCode={state.code}
                    diagnosticDetail={diagnosticDetail}
                    action={identity ? { label: t('computerUse.picker.tryAgain'), onPress: props.onRetry } : undefined}
                />
            </View>
        );
    }
    if (state.kind === 'failed') {
        const noScreen = recovery?.cause === 'headless';
        const unsupported = recovery?.cause === 'unsupported';
        const repairDriver = recovery?.action === 'repair_driver';
        const installingDriver = repairDriver && props.repairingDriver === true;
        if (recovery?.cause === 'machine_mismatch') {
            return (
                <View style={stylesheet.state} testID={`${testID}-failed`}>
                    <SurfaceStateCard
                        kind="unavailable"
                        iconName="laptop"
                        title={t('computerUse.picker.otherMachineTitle', { machine: machineName })}
                        reason={t('computerUse.picker.otherMachineBody')}
                        diagnosticCode={state.code}
                        diagnosticDetail={diagnosticDetail}
                    />
                </View>
            );
        }
        return (
            <View style={[stylesheet.state, reserve]} testID={`${testID}-failed`}>
                <SurfaceStateCard
                    testID={repairDriver ? `${testID}-recovery` : undefined}
                    kind={installingDriver ? 'loading' : noScreen || unsupported ? 'unavailable' : 'error'}
                    iconName={noScreen || unsupported ? 'desktop' : undefined}
                    title={installingDriver ? t('computerUse.presentation.driverInstalling') : repairDriver
                        ? t(recovery?.cause === 'driver_missing' ? 'computerUse.presentation.driverMissing' : 'computerUse.presentation.driverInvalid')
                        : noScreen
                        ? t('computerUse.picker.noScreenSessionTitle')
                        : unsupported
                            ? t('computerUse.picker.unsupportedTitle', { machine: machineName })
                            : t('computerUse.picker.failedTitle', { machine: machineName })}
                    reason={repairDriver ? t('computerUse.presentation.driverRepairBody', { machine: keepHyphenatedNameTogether(machineName) }) : noScreen
                        ? t('computerUse.picker.noScreenBody')
                        : unsupported ? t('computerUse.picker.unsupportedBody') : presentation?.reason ?? t('computerUse.picker.failedBody')}
                    diagnosticCode={installingDriver ? undefined : state.code}
                    diagnosticDetail={installingDriver ? undefined : diagnosticDetail}
                    action={noScreen || unsupported || installingDriver ? undefined : repairDriver
                        ? props.onRepairDriver ? { label: t('computerUse.presentation.repairDriver'), onPress: props.onRepairDriver } : undefined
                        : { label: t('computerUse.picker.tryAgain'), onPress: props.onRetry }}
                />
            </View>
        );
    }
    const accessChoice = <ComputerTargetAccessChoice access={props.access} maxAccess={props.maxAccess} onAccessChange={props.onAccessChange}
        agentName={props.agentName} agentless={props.agentless} sharing={props.sharing} inputDenied={state.grants.input === 'denied'} testID={testID} />;
    const displayNotice = state.displays?.status === 'unavailable' ? (
        <ItemGroup title={t('computerUse.picker.screens')}>
            <SurfaceStateCard
                kind="unavailable"
                size="line"
                title={t('computerUse.picker.displayUnavailable')}
                diagnosticCode={state.displays.code}
                testID={`${testID}-displays-unavailable`}
            />
        </ItemGroup>
    ) : null;
    if (recovery?.cause === 'permission_denied' || recovery?.cause === 'permission_unknown') {
        return (
            <View style={stylesheet.state} testID={`${testID}-permission`}>
                {state.grants.capture === 'granted' && !source ? accessChoice : null}
                {/* The phone sheet takes the phone step: the card sits in the sheet's flow with its actions stacked full width. */}
                <SurfaceStateSizeProvider size={props.compact ? 'phone' : undefined}>
                    <ComputerPermissionCard
                        machineName={machineName}
                        grants={state.grants}
                        openSettings={props.openSettings}
                        openSettingsFailure={props.openSettingsFailure}
                        onOpenSettings={props.onOpenSettings}
                        onCheckAgain={props.onRetry}
                    />
                </SurfaceStateSizeProvider>
            </View>
        );
    }
    if (recovery?.cause === 'empty') {
        return (
            <View style={stylesheet.state} testID={`${testID}-empty`}>
                {displayNotice}
                <SurfaceStateCard
                    kind="empty"
                    iconName="browsers"
                    title={t('computerUse.picker.emptyTitle', { machine: machineName })}
                    reason={t('computerUse.picker.emptyBody')}
                    action={{ label: t('computerUse.permission.checkAgain'), onPress: props.onRetry }}
                />
            </View>
        );
    }

    const groups = groupComputerTargets(state.targets);
    const windows = groups.windows
        .map((entry) => ({ entry, label: entry.title?.trim() || t('computerUse.picker.untitledWindow') }));
    const screens = groups.displays
        .map((entry, index) => ({ entry, label: props.ownDesktop ? t('computerUse.picker.ownDesktop')
            : entry.label?.trim() || entry.title?.trim() || t('computerUse.picker.screenLabel', { index: String(index + 1) }) }));
    const chosen = state.targets.find((entry) => computerTargetKey(entry.target) === props.selectedKey) ?? null;
    const chosenDisplay = chosen?.target.kind === 'display' ? screens.find(({ entry }) => entry === chosen) : undefined;
    const notice = props.noticeCode ? <ComputerTargetNotice code={props.noticeCode} failure={props.noticeFailure} testID={`${testID}-notice`} /> : null;

    // In the switcher a row is the action: a window or display is watched at once.
    const onRowPress = switcher
        ? (key: string) => { if (key !== props.currentKey) props.onShare({ key, access: props.access }); }
        : props.onSelect;
    const rows = {
        selectedKey: switcher ? props.currentKey ?? null : props.selectedKey,
        onSelect: onRowPress,
        mark: switcher ? 'check' : 'radio',
        currentKey: props.currentKey,
        suggestedKey: props.suggestedKey,
        suggestedLabel: props.agentless ? t('computerUse.picker.suggestsMachine') : t('computerUse.picker.suggests', { agent: props.agentName }),
        testID: `${testID}-target`,
    } as const;
    const refresh = (
        <IconButton
            variant="plain"
            iconName="arrows-clockwise"
            accessibilityLabel={t('computerUse.picker.refresh')}
            tooltip={t('computerUse.picker.refresh')}
            onPress={props.onRetry}
            testID={`${testID}-refresh`}
        />
    );

    if (source) {
        // The tab already says window or display: a window reads by its app, then what it shows; a display by its size.
        const display = props.targetKind === 'display';
        const entries = display
            ? screens.map(row => ({ ...row, detail: row.entry.width && row.entry.height ? `${row.entry.width} × ${row.entry.height}` : null }))
            : windows.map(({ entry, label }) => {
                const app = entry.appName?.trim();
                return !app || sameName(app, label) ? { entry, label, detail: null } : { entry, label: app, detail: label };
            });
        const unavailable = display ? displayNotice : null;
        return (
            <View style={stylesheet.root} testID={`${testID}-ready`}>
                {unavailable}
                {entries.length === 0 && !unavailable ? <SurfaceStateCard kind="empty" size="line"
                    title={display ? t('computerUse.picker.displayUnavailable') : t('computerUse.picker.emptyTitle', { machine: machineName })}
                    testID={`${testID}-empty`} /> : null}
                <TargetRows {...rows} title={props.machineTitled ? machineName : undefined} entries={entries} mark="check" draft
                    accessibilityLabel={props.machineTitled ? machineName : t(display ? 'computerUse.picker.screens' : 'computerUse.picker.windows')}
                    iconName={display ? 'desktop' : 'browsers'} />
            </View>
        );
    }

    if (switcher) {
        return (
            <View style={stylesheet.root} testID={`${testID}-ready`}>
                <TargetRows title={t('computerUse.picker.windows')} entries={windows} iconName="browsers" action={refresh} {...rows} />
                {displayNotice}
                <TargetRows title={t('computerUse.picker.screens')} entries={screens} iconName="desktop" action={windows.length === 0 ? refresh : undefined} {...rows} />
                {notice}
            </View>
        );
    }

    // Tiles carry their own selection mark; the rows take the radio or the check.
    const { mark: _mark, ...tileRows } = rows;
    const windowsGroup = { key: 'window', title: t('computerUse.picker.windows'), entries: windows, iconName: 'browsers', action: refresh } as const;
    const screensGroup = { key: 'display', title: t('computerUse.picker.screens'), entries: screens, iconName: 'desktop',
        action: windows.length === 0 ? refresh : undefined } as const;
    const targetGroups = [windowsGroup, screensGroup];
    return (
        <View style={stylesheet.root} testID={`${testID}-ready`}>
            {targetGroups.map(({ key, ...group }) => (
                <React.Fragment key={key}>
                    {key === 'display' ? displayNotice : null}
                    {props.compact ? <TargetRows {...group} {...rows} /> : <TargetTiles {...group} {...tileRows} />}
                </React.Fragment>
            ))}
            {notice}
            {accessChoice}
            {chosenDisplay ? (
                <View style={stylesheet.policy}>
                    <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <Text style={stylesheet.policyText} testID={`${testID}-display-exposure`}>
                        {t('computerUse.picker.wholeDisplayBody', { display: chosenDisplay.label })}
                    </Text>
                </View>
            ) : null}
            <View style={stylesheet.policy}>
                <Icon name="shield-check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text style={stylesheet.policyText} testID={`${testID}-policy`}>
                    {props.agentless ? t(props.policy.asksBeforeScreenshots && props.policy.asksBeforeInput
        ? 'computerUse.picker.policyBothMachine'
        : props.policy.asksBeforeInput
            ? 'computerUse.picker.policyInputMachine'
            : props.policy.asksBeforeScreenshots
                ? 'computerUse.picker.policyCaptureMachine'
                : 'computerUse.picker.policyNoneMachine') : t(props.policy.asksBeforeScreenshots && props.policy.asksBeforeInput
        ? 'computerUse.picker.policyBoth'
        : props.policy.asksBeforeInput
            ? 'computerUse.picker.policyInput'
            : props.policy.asksBeforeScreenshots
                ? 'computerUse.picker.policyCapture'
                : 'computerUse.picker.policyNone', { agent: props.agentName })}
                    {props.onChangePolicy ? (
                        <ComputerPolicyLink onPress={props.onChangePolicy} testID={`${testID}-policy-change`} />
                    ) : null}
                </Text>
            </View>
            <View style={[stylesheet.footer, props.compact ? stylesheet.footerCompact : null]}>
                {props.canStopSharing ? (
                    <RoundButton
                        size="small"
                        display="secondary"
                        title={t('computerUse.picker.stopSharing')}
                        onPress={props.onStopSharing}
                        testID={`${testID}-stop-sharing`}
                    />
                ) : null}
                {props.compact ? null : <View style={stylesheet.grow} />}
                {props.compact ? null : (
                    <ComputerPickerCancel onPress={props.onCancel} testID={`${testID}-cancel`} />
                )}
                <RoundButton
                    size={props.compact ? 'normal' : 'small'}
                    title={resolveComputerShareTitle(chosen)}
                    disabled={!chosen || props.sharing}
                    loading={props.sharing}
                    onPress={() => props.onShare()}
                    style={props.compact ? stylesheet.fullWidth : undefined}
                    testID={`${testID}-share`}
                />
            </View>
        </View>
    );
}

/** Why a share did not land. */
export function ComputerTargetNotice(props: Readonly<{ code: string; failure?: ActionExecuteFailure; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const text = t(NOTICE_KEY[props.code] ?? 'computerUse.picker.selectFailed');
    if (props.failure) {
        const presentation = presentActionExecutionFailure(props.failure, text, { closedCodesOnly: true });
        return <SurfaceStateCard kind="error" size="line" title={presentation.reason}
            diagnosticCode={props.failure.errorCode}
            diagnosticDetail={presentation.technicalDetails.filter(line => line.key !== 'code')
                .map(line => `${line.label}: ${line.value}`).join('\n')}
            testID={props.testID} />;
    }
    return (
        <View style={stylesheet.notice} accessibilityLiveRegion="polite" testID={props.testID}>
            <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />
            <Text style={stylesheet.noticeText}>{text}</Text>
        </View>
    );
}

function ComputerPolicyLink(props: Readonly<{ onPress: () => void; testID: string }>): React.ReactElement {
    const commands = useCurrentUiContextLocalCommands([
        { key: 'policy', title: t('computerUse.picker.policyChange'), description: t('common.actions'), invoke: props.onPress },
    ], { foregroundOverlay: true, unbound: 'local' });
    return <Text accessibilityRole="link" onPress={() => { void commands.invoke('policy'); }}
        style={stylesheet.policyLink} testID={props.testID}>{` ${t('computerUse.picker.policyChange')}`}</Text>;
}


function ComputerTargetAccessChoice(props: Readonly<{
    access: ComputerAccessV1;
    maxAccess?: ComputerAccessV1;
    onAccessChange: (access: ComputerAccessV1) => void;
    agentName: string;
    agentless?: boolean;
    sharing: boolean;
    inputDenied: boolean;
    testID: string;
}>): React.ReactElement {
    const options = [
        { id: 'see' as const, label: t('computerUse.picker.accessSee'), description: props.agentless ? t('computerUse.picker.accessSeeHintMachine') : t('computerUse.picker.accessSeeHint', { agent: props.agentName }) },
        { id: 'use' as const, label: t('computerUse.picker.accessValue'), description: props.agentless ? t('computerUse.picker.accessUseHintMachine') : t('computerUse.picker.accessUseHint', { agent: props.agentName }),
            unavailableReason: props.inputDenied ? `${t('computerUse.permission.input')}: ${t('computerUse.permission.denied')}` : undefined },
    ].filter(option => props.maxAccess !== 'see' || option.id === 'see');
    useCurrentUiContextLocalCommands(props.sharing ? [] : options.map(option => ({
        key: option.id,
        title: option.label,
        description: option.unavailableReason ?? option.description,
        invoke: () => option.unavailableReason
            ? { ok: false as const, code: 'unavailable' as const, errorCode: 'unavailable', message: option.unavailableReason }
            : props.onAccessChange(option.id),
    })), { foregroundOverlay: true });
    return <ItemGroup><SegmentedChoiceItem
        title={props.agentless ? t('computerUse.picker.accessMachine') : t('computerUse.picker.access', { agent: props.agentName })}
        value={props.access} onChange={props.onAccessChange} options={options} disabled={props.sharing} subtitleLines={0}
        testID={`${props.testID}-access`} testIDPrefix={`${props.testID}-access`} />
    </ItemGroup>;
}

function ComputerPickerCancel(props: Readonly<{ onPress: () => void; testID: string }>): React.ReactElement {
    useCurrentUiContextLocalCommands([{ key: 'cancel', title: t('common.cancel'), invoke: props.onPress }], { foregroundOverlay: true });
    return <RoundButton size="small" display="inverted" title={t('common.cancel')} onPress={props.onPress} testID={props.testID} />;
}
