import * as React from 'react';
import { useMachinePublishedHeadlineReason } from '@/components/machines/summary/MachineListRowSummary';
import { MachineSummaryStrip } from '@/components/machines/summary/MachineSummaryStrip';
import { describeMachineAttentionWord } from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { StatusDot } from '@/components/ui/status/StatusDot';
import { MachineCliGlyphs } from '@/components/sessions/new/components/MachineCliGlyphs';
import { t } from '@/text';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';

import { resolveMachinePickerPresence } from '../resolveMachinePickerPresence';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { SelectionListExplicitRowFocusContext, SelectionListOptionStateContext, isSelectionListRowReached } from '@/components/ui/selectionList/SelectionListOptionStateContext';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { useManagedProvisionerPresentation } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { MachineSelectionRowColumns } from './MachineSelectionRowColumns';

type AccessoryPressEvent = Readonly<{ stopPropagation?: () => void; nativeEvent?: unknown }>;

export function MachinePickerStatusLine({ serverId, machineId, parts }: Readonly<{
    serverId: string;
    machineId: string;
    /** The status facts, highest priority first ("Online", "Linux", …). */
    parts: readonly string[];
}>): React.ReactElement {
    const reason = useMachinePublishedHeadlineReason(serverId, machineId);
    const rowSubtitleStyle = useItemSubtitleTextStyle();
    const { theme } = useUnistyles();
    // One line beside the columns (R4-6): the attention reason is always read whole, and a reason that lands while the
    // picker is open never wraps the row onto a second line. Every other fact gives way whole (D5-6): one that does not
    // fit wraps onto a second line, which is never drawn. The state word goes last: beside a reason that leaves it no
    // room, the row's own dot says it alone, never "O." ("wrap-reverse" keeps the reason on the drawn line).
    // So a narrow row reads "Online · System disk nearly full", never "Online · r… · System disk nearly full", and the
    // facts it drops leave no hole before the reason (W-3). The line is as tall as its lead: a later fact's box has no
    // height of its own, so the second line adds none whatever the row's text style or scale.
    // A separator opens its own text box, where the web drops a leading plain space ("Online· macOS", D6-1), so the
    // space before it is a non-breaking one.
    return (
        <View style={statusLineStyles.frame}>
            <View style={statusLineStyles.line}>
                <View style={[statusLineStyles.lead, reason ? statusLineStyles.leadWithReason : null]}>
                    {parts.length === 0 ? null : reason ? <View style={statusLineStyles.fact}>
                        <Text numberOfLines={1} style={[rowSubtitleStyle, statusLineStyles.whole]}>{`${parts[0]}\u00A0·\u00A0`}</Text>
                    </View> : <Text numberOfLines={1} style={[rowSubtitleStyle, statusLineStyles.leading]}>{parts[0]}</Text>}
                    {reason ? (
                        <Text numberOfLines={1} style={[rowSubtitleStyle, statusLineStyles.whole, { color: resolveMachineAttentionWordColor(theme.colors) }]}>
                            {describeMachineAttentionWord(reason)}
                        </Text>
                    ) : null}
                </View>
                {parts.slice(1).map((part, index) => (
                    <View key={`${index}:${part}`} style={statusLineStyles.fact}>
                        <Text numberOfLines={1} style={[rowSubtitleStyle, statusLineStyles.whole]}>{`\u00A0· ${part}`}</Text>
                    </View>
                ))}
            </View>
        </View>
    );
}

const statusLineStyles = StyleSheet.create({
    frame: { minWidth: 0 },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', overflow: 'hidden', minWidth: 0 },
    lead: { flexDirection: 'row', maxWidth: '100%', minWidth: 0 },
    leadWithReason: { flexWrap: 'wrap-reverse', alignItems: 'flex-end' },
    leading: { flexShrink: 1, minWidth: 0 },
    fact: { height: 0, flexShrink: 0 },
    whole: { flexShrink: 0 },
});

/**
 * The presence dot leading a machine row's status line ("● Online · …"). It carries the row's
 * readiness state (`data-state`: ready / offline / revoked / replaced) for tests and automation.
 */
export function MachinePresenceDot(props: Readonly<{
    machine: MachineDisplayRenderable;
    serverId?: string | null;
    readinessTestID?: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    if (props.machine.presence === null) return null;
    const presence = resolveMachinePickerPresence(props.machine, undefined, binding?.isCurrent() ? binding.scope : null);
    const readinessState = presence.selectable ? 'ready' : presence.status;
    return (
        <View
            testID={props.readinessTestID}
            {...({
                'data-state': readinessState,
                ...(Platform.OS === 'web' ? { dataSet: { state: readinessState } } : {}),
            } as Record<string, unknown>)}
        >
            <StatusDot
                color={presence.selectable ? theme.colors.status.connected : theme.colors.status.disconnected}
            />
        </View>
    );
}

/**
 * A machine that is not online says so beside its name (machine-pick-1204 p-cols): its quiet presence dot (which keeps
 * the row's readiness state) and the word, "Asleep" or "Offline", in the quiet meta ink.
 */
export function MachineStateTag(props: Readonly<{
    machine: MachineDisplayRenderable;
    serverId?: string | null;
    word: string;
    readinessTestID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <View style={stylesheet.stateTag}>
            <MachinePresenceDot machine={props.machine} serverId={props.serverId} readinessTestID={props.readinessTestID} />
            <Text variant="meta" numberOfLines={1} style={[stylesheet.stateWord, { color: theme.colors.text.tertiary }]}>{props.word}</Text>
        </View>
    );
}

/** The provider's own mark for a machine Happier created, read like its page header reads it. */
function ManagedMachineRowMark(props: Readonly<{ machine: ManagedMachineV1; serverId: string; size: number }>): React.ReactElement {
    const presentation = useManagedProvisionerPresentation({ serverId: props.serverId, controller: props.machine.controller,
        provider: props.machine.launch?.provider, schemaVersion: props.machine.launch?.schemaVersion, purpose: 'mark' });
    return <>{presentation.markAt(props.size)}</>;
}

/**
 * A machine row's leading mark (lab m-pick): the provider's mark for a machine Happier created, else the
 * glyph for the machine's kind.
 */
export function MachineRowMark(props: Readonly<{
    machineId: string;
    /** The machine's published OS platform (`metadata.platform`); unknown keeps the desktop glyph. */
    platform?: string | null;
    serverId: string;
    managedMachine?: ManagedMachineV1;
    size: number;
    color?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const thisComputerMachineId = useThisComputerMachineId();
    if (props.managedMachine) {
        return <ManagedMachineRowMark machine={props.managedMachine} serverId={props.serverId} size={props.size} />;
    }
    return (
        <Icon
            name={resolveMachineKindGlyph({ isThisComputer: props.machineId === thisComputerMachineId, platform: props.platform })}
            size={props.size}
            color={props.color ?? theme.colors.text.secondary}
        />
    );
}

export type MachineSelectionRowAccessoryProps<TMachine extends MachineDisplayRenderable = Machine> = Readonly<{
    machine: TMachine;
    serverId?: string | null;
    showCliGlyphs: boolean;
    autoDetectCliGlyphs: boolean;
    showFavoriteToggle: boolean;
    isFavorite: boolean;
    onToggleFavorite?: (machine: TMachine) => void;
    /**
     * The composer picker's CPU · Memory · Disk free columns (machine-pick-1204 p-cols), or on a phone its one trailing
     * fact; other lists keep the held memory fact.
     */
    columns?: Readonly<{ phone: boolean }>;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    // The word gives way before the name does (a long name beside columns): the name is how a machine is chosen.
    // The factor is large enough that the name's share of a squeeze stays under a layout unit, so it never ellipsizes
    // while any of the word is left.
    stateTag: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        flexShrink: 100000,
        minWidth: 0,
    },
    stateWord: {
        flexShrink: 1,
        minWidth: 0,
    },
    favoriteButton: {
        alignItems: 'center',
        justifyContent: 'center',
        width: 28,
        height: 28,
    },
}));

/** The held summary's memory fact for one machine; renders nothing until a summary is held. */
const MachineMemoryFact = React.memo(function MachineMemoryFact(props: Readonly<{ machineId: string; serverId: string | null }>) {
    const availability = useMachineResourceSummary({ machineId: props.machineId, serverId: props.serverId });
    return <MachineSummaryStrip availability={availability} style="numbers" metrics={MEMORY_ONLY} layout="fact"
        testID={`machine-selection-memory:${props.machineId}`} />;
});

const MEMORY_ONLY = ['memory'] as const;

export function MachineSelectionRowAccessory<TMachine extends MachineDisplayRenderable = Machine>(
    props: MachineSelectionRowAccessoryProps<TMachine>,
): React.ReactElement | null {
    const styles = stylesheet;

    // The star stays out of the way until the person reaches the row (machine-pick-1204 p-cols: a row at rest, a favorite
    // or the chosen one, is its status, columns and check). In the composer picker's roster it is the row's
    // `rosterMark`, in the check's slot; other lists draw it here.
    const reached = isSelectionListRowReached(React.useContext(SelectionListOptionStateContext),
        React.useContext(SelectionListExplicitRowFocusContext), useHoverCapablePrimaryPointer());
    const showFavoriteToggle = !props.columns && props.showFavoriteToggle && props.onToggleFavorite !== undefined && reached;
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const online = resolveMachinePickerPresence(props.machine, undefined, binding?.isCurrent() ? binding.scope : null).selectable;

    return (
        <View style={styles.container}>
            {/* MPG-35: the memory a reporting machine has free (or its pressure word in tone), from the held summary. */}
            {props.columns ? (
                <MachineSelectionRowColumns machineId={props.machine.id} serverId={props.serverId ?? null} online={online} phone={props.columns.phone} />
            ) : online ? <MachineMemoryFact machineId={props.machine.id} serverId={props.serverId ?? null} /> : null}
            {props.showCliGlyphs ? (
                <MachineCliGlyphs
                    machineId={props.machine.id}
                    serverId={props.serverId}
                    isOnline={online}
                    autoDetect={props.autoDetectCliGlyphs}
                />
            ) : null}
            {showFavoriteToggle ? (
                <MachineFavoriteStar machine={props.machine} isFavorite={props.isFavorite} onToggleFavorite={props.onToggleFavorite!} />
            ) : null}
        </View>
    );
}

/** A machine row's favourite star: adds or removes the machine from Favorites without choosing the row. */
export function MachineFavoriteStar<TMachine extends MachineDisplayRenderable = Machine>(props: Readonly<{
    machine: TMachine;
    isFavorite: boolean;
    onToggleFavorite: (machine: TMachine) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const selectedColor = theme.dark ? theme.colors.text.primary : theme.colors.button.primary.background;
    const { machine, onToggleFavorite } = props;
    const handleToggleFavorite = React.useCallback((event?: AccessoryPressEvent) => {
        event?.stopPropagation?.();
        (event?.nativeEvent as { stopImmediatePropagation?: () => void } | undefined)?.stopImmediatePropagation?.();
        onToggleFavorite(machine);
    }, [machine, onToggleFavorite]);
    return (
        <HappierPressable
            hitReach={0}
            onPress={handleToggleFavorite}
            style={stylesheet.favoriteButton}
            accessibilityRole="button"
            accessibilityLabel={props.isFavorite
                ? t('newSession.pathPicker.favoriteRemove')
                : t('newSession.pathPicker.favoriteAdd')}
        >
            <Icon
                name="star"
                size={20}
                color={props.isFavorite ? selectedColor : theme.colors.text.secondary}
                weight={props.isFavorite ? 'fill' : 'regular'}
            />
        </HappierPressable>
    );
}
