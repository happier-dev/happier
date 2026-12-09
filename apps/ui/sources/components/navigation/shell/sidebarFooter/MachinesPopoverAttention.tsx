import * as React from 'react';
import { View } from 'react-native';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineResourceAutomaticActionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierPressable, HAPPIER_PRESS_FEEDBACK_V1, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { MachineSummaryStrip } from '@/components/machines/summary/MachineSummaryStrip';
import {
    describeAutomaticAction,
    describeMachineAttentionWord,
    describeMachineReasonDetail,
    resolveMachineReasonAction,
    selectHeadlineReason,
} from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { useMachineSummarySettingValue } from '@/components/machines/summary/useMachineSummarySetting';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { beginMachinePageTabIntent } from '@/components/machines/page/machinePageIntent';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { t } from '@/text';
import { useMachineField } from '@/sync/store/hooks';
import { useMachineWorkingCount } from '@/components/machines/work/machineWorkingCounts';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';
import type { MachineGuardActionEntry } from '@/sync/domains/machines/resources/useMachineAttention';

/**
 * "Needs you" (machine-surfaces-1204 a1, a3): each machine that needs you or is worth a look, worst first. The worst
 * one stands open: the reason in words, one line of detail, CPU, Memory and Disk named with their meters, its one
 * action and "Open <machine>". Each further one folds to its name and reason on one line and opens in place.
 * Absent when every machine is calm.
 */
export const MachinesNeedsYouGroup = React.memo(function MachinesNeedsYouGroup(props: Readonly<{
    subjects: readonly MachineAttentionEntry[];
    nowMs: number;
    onOpen: (href: string, tag: string) => void;
}>) {
    const { subjects } = props;
    return (
        <View testID="sidebar-machines-needs-you" style={stylesheet.needsYou}>
            <CollectionListGroupLabel first title={t('machineAttention.groups.needsYou')} count={subjects.length} />
            {subjects.map((entry, index) => (
                <MachineNeedsYouWindow key={entry.key} entry={entry} index={index} nowMs={props.nowMs} onOpen={props.onOpen} />
            ))}
        </View>
    );
});

type MachineNeedsYouProps = Readonly<{
    entry: MachineAttentionEntry;
    nowMs: number;
    onOpen: (href: string, tag: string) => void;
}>;

/** The shell holds disclosure and measured height when the roster puts its row body away. */
const MachineNeedsYouWindow = React.memo(function MachineNeedsYouWindow(props: MachineNeedsYouProps & Readonly<{ index: number }>) {
    const { entry, index } = props;
    const [expanded, setExpanded] = React.useState(index === 0);
    const toggle = React.useCallback(() => setExpanded(value => !value), []);
    return (
        <NearViewportWindow id={entry.key} testID={`sidebar-machines-needs-you-window.${entry.serverId}.${entry.machineId}`}
            pinned={false} overscan estimatedTop={index * PAGE_ROW_TOUCH_MIN_HEIGHT_PX} estimatedHeight={PAGE_ROW_TOUCH_MIN_HEIGHT_PX}>
            <MachineNeedsYouRow entry={entry} first={index === 0} expanded={expanded} toggle={toggle} nowMs={props.nowMs} onOpen={props.onOpen} />
        </NearViewportWindow>
    );
});

const MachineNeedsYouRow = React.memo(function MachineNeedsYouRow(props: MachineNeedsYouProps & Readonly<{
    first: boolean;
    expanded: boolean;
    toggle: () => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { entry, expanded, onOpen } = props;
    const working = useMachineWorkingCount({ serverId: entry.serverId, machineId: entry.machineId });
    const reason = selectHeadlineReason(entry.attention)!;
    const toneColor = resolveMachineAttentionWordColor(theme.colors);
    const action = resolveMachineReasonAction(reason);
    const word = describeMachineAttentionWord(reason);
    const detail = describeMachineReasonDetail(reason, props.nowMs);
    const workText = working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none');
    const target = { machineId: entry.machineId, serverId: entry.serverId };
    const id = `sidebar-machines-needs-you.${entry.serverId}.${entry.machineId}`;
    const platform = useMachineField(entry.machineId, 'metadata', 'platform', { serverId: entry.serverId });
    const glyph = resolveMachineKindGlyph({ isThisComputer: false, platform: typeof platform === 'string' ? platform : null });
    return (
        <View testID={id} style={props.first ? styles.entry : [styles.entry, styles.entryAfter]}>
            <HappierPressable
                testID={`${id}.header`}
                onPress={props.toggle}
                accessibilityRole="button"
                accessibilityLabel={`${entry.name}, ${word}`}
                expanded={expanded}
                style={(state) => [
                    styles.header,
                    state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                ]}
            >
                <View style={styles.mark}><Icon name={glyph} size={20} color={theme.colors.text.secondary} /></View>
                <Text style={styles.name} numberOfLines={1}>{entry.name}</Text>
                <Text style={styles.work} numberOfLines={1}>{workText}</Text>
            </HappierPressable>
            {expanded ? (
                <View style={styles.body}>
                    <View style={styles.reason}>
                        <Text style={[styles.word, { color: toneColor }]} numberOfLines={1}>{word}</Text>
                        <Text style={styles.detail} numberOfLines={2}>{detail}</Text>
                    </View>
                    <MachineNeedsYouReadings entry={entry} testID={`${id}.readings`} />
                    <View style={styles.actions}>
                        {action ? (
                            <RoundButton
                                testID={`${id}.action`}
                                size="small"
                                display="secondary"
                                title={action.label}
                                onPress={() => {
                                    beginMachinePageTabIntent(target, action.tab);
                                    onOpen(machinePageHref({ door: 'rail', target, tab: action.tab }), 'SidebarMachines.needsYouAction');
                                }}
                            />
                        ) : null}
                        <RoundButton
                            testID={`${id}.open`}
                            size="small"
                            display="ghost"
                            // "Open <machine>" keeps every word: a long name moves it under the action instead of shortening it.
                            title={t('allMachines.openMachine', { machine: entry.name })}
                            onPress={() => onOpen(machinePageHref({ door: 'rail', target }), 'SidebarMachines.needsYouOpen')}
                        />
                    </View>
                </View>
            ) : (
                <View style={styles.folded}>
                    <Text style={[styles.foldedWord, { color: toneColor }]} numberOfLines={1}>{word}</Text>
                    <Text style={styles.foldedDetail} numberOfLines={1}>{t('allMachines.foldedDetail', { detail })}</Text>
                </View>
            )}
        </View>
    );
});

/** The open row's meters: the summary, its alert marks and their live demand exist only while the row stands open. */
function MachineNeedsYouReadings(props: Readonly<{ entry: MachineAttentionEntry; testID: string }>) {
    const { entry } = props;
    const readingsRef = React.useRef<View>(null);
    const summarySetting = useMachineSummarySettingValue();
    const target = React.useMemo(() => ({ machineId: entry.machineId, serverId: entry.serverId }), [entry.machineId, entry.serverId]);
    const availability = useMachineResourceSummary(target);
    // Where each meter's alert fires (the machine's alert policy): CPU above its percent, disk once its free share drops.
    const alerts = useMachineResourcesPolicy(target).policy?.alerts ?? null;
    // A reporting machine may hold no summary yet (its first read): no total, no free-bytes mark.
    const diskTotal = availability?.kind === 'reporting' ? (availability.summary as { disk: { totalBytes: number | null } } | null)?.disk.totalBytes ?? null : null;
    const readingFacts = React.useMemo(() => {
        const disk = alerts?.disk.threshold;
        const diskMark = !disk ? undefined : 'freeFraction' in disk ? 1 - disk.freeFraction
            : diskTotal ? Math.max(0, 1 - disk.freeBytes / diskTotal) : undefined;
        return { attention: entry.attention, thresholds: {
            ...(alerts ? { cpu: alerts.cpu.abovePct / 100 } : {}), ...(diskMark !== undefined ? { disk: diskMark } : {}) } };
    }, [alerts, diskTotal, entry.attention]);
    return (
        <MachineResourceLiveDemand
            machineKeys={[target]}
            detail="summary"
            enabled={entry.online && summarySetting.metrics.length > 0}
            viewportRef={readingsRef}
        >
            {(measure) => (
                <View ref={readingsRef} collapsable={false} onLayout={measure}>
                    <MachineSummaryStrip availability={availability} style={summarySetting.style}
                        metrics={summarySetting.metrics} layout="readings" readingFacts={readingFacts} testID={props.testID} />
                </View>
            )}
        </MachineResourceLiveDemand>
    );
}

type LatestGuardAction = Readonly<{ entry: MachineAttentionEntry; action: MachineResourceAutomaticActionV1 }>;

/** The newest thing the guard did since this device last opened the popover, if any. */
export function selectLatestGuardAction(entries: readonly MachineGuardActionEntry[], guardSeenAt: number): LatestGuardAction | null {
    let latest: (LatestGuardAction & Pick<MachineGuardActionEntry, 'home' | 'ordinal'>) | undefined;
    for (const { entry, home, ordinal } of entries) {
        const action = entry.lastAutomaticAction;
        if (!action || action.at <= Math.max(guardSeenAt, 0)) continue;
        if (!latest || action.at > latest.action.at || (action.at === latest.action.at
            && (home < latest.home || (home === latest.home && ordinal < latest.ordinal)))) latest = { entry, action, home, ordinal };
    }
    return latest ?? null;
}

/**
 * "Since you last looked" (lab `rm` PS 6): what the guard did since the popover was last opened, with Undo
 * when the act can be undone. It leaves when the popover closes; the Guard tab keeps the log.
 */
export const MachinesSinceYouLastLooked = React.memo(function MachinesSinceYouLastLooked(props: Readonly<{
    latest: LatestGuardAction;
}>) {
    return (
        <View testID="sidebar-machines-since-last-looked">
            <CollectionListGroupLabel first title={t('machineAttention.groups.sinceYouLastLooked')} />
            <GuardActionRow entry={props.latest.entry} action={props.latest.action} />
        </View>
    );
});

const GuardActionRow = React.memo(function GuardActionRow(props: Readonly<{ entry: MachineAttentionEntry; action: MachineResourceAutomaticActionV1 }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const execution = useMountedActionExecution(props.entry.serverId);
    const [undoing, setUndoing] = React.useState(false);
    const [undone, setUndone] = React.useState(false);
    const undo = async () => {
        setUndoing(true);
        try {
            const result = await execution.execute('machines.guard.activity.undo', {
                serverId: props.entry.serverId, machineId: props.entry.machineId, entryId: props.action.entryId,
            });
            if (result.ok) setUndone(true);
        } finally {
            setUndoing(false);
        }
    };
    return (
        <View style={styles.guard} testID={`sidebar-machines-guard.${props.entry.serverId}.${props.entry.machineId}`}>
            <View style={styles.mark}><Icon name="shield-check" size={16} color={theme.colors.text.secondary} /></View>
            <Text style={styles.guardText} numberOfLines={2}>{describeAutomaticAction(props.action, props.entry.name)}</Text>
            {props.action.undoable && !undone ? (
                <RoundButton
                    testID={`sidebar-machines-guard.${props.entry.serverId}.${props.entry.machineId}.undo`}
                    size="small"
                    display="secondary"
                    title={t('machineAttention.actions.undo')}
                    loading={undoing}
                    disabled={undoing}
                    onPress={() => { void undo(); }}
                />
            ) : null}
        </View>
    );
});

// The group stands on the collection column's geometry (its rows' text edge, glyph column and glyph gap), so a machine
// that needs you shares its mark, name and readings edges with the machine rows below it.
const ROW_TEXT_EDGE = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap;

const stylesheet = StyleSheet.create((theme) => ({
    // The group ends on text, not on rows: the hairline after it (`afterRows`) leaves the rest of the one rhythm to it.
    needsYou: {
        paddingBottom: theme.space.s6,
    },
    entry: {
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        gap: theme.space.s10,
    },
    // A second machine that needs you sits after the one hairline, with the rhythm on both sides of it.
    entryAfter: {
        marginTop: theme.space.s12,
        paddingTop: theme.space.s12,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
    },
    mark: {
        width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
        alignItems: 'center',
    },
    name: {
        ...Typography.variant('label'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    work: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
    },
    // Everything under the name stands on the name's edge.
    body: {
        marginLeft: ROW_TEXT_EDGE,
        gap: theme.space.s10,
    },
    reason: {
        gap: theme.space.s2,
    },
    word: {
        ...Typography.variant('label'),
    },
    detail: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    folded: {
        marginLeft: ROW_TEXT_EDGE,
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s6,
    },
    foldedWord: {
        ...Typography.variant('body'),
        flexShrink: 0,
    },
    foldedDetail: {
        ...Typography.variant('body'),
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
    guard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingVertical: theme.space.s8,
    },
    guardText: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        flex: 1,
        color: theme.colors.text.primary,
    },
}));
