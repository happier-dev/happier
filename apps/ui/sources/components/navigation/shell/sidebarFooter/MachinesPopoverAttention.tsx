import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineResourceAutomaticActionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { HAPPIER_COLLECTION_LIST_METRICS, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { reportGuardWayBackFailure } from '@/components/machines/guard/activity/useGuardWayBack';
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
import { Item, ItemTitleQualifier } from '@/components/ui/lists/Item';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { machineGuardStore } from '@/sync/domains/machines/guard/machineGuardStore';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useMachineField } from '@/sync/store/hooks';
import { useMachineWorkingCount } from '@/components/machines/work/machineWorkingCounts';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';
import { useMachineAttentionRow, type MachineAttentionRowReader } from '@/components/machines/attention/useMachineAttentionRow';
import type { MachineGuardActionEntry } from '@/sync/domains/machines/resources/useMachineAttention';

/**
 * "Needs you" (machine-surfaces-1204 a1, a3): each machine that needs you or is worth a look, worst first. The worst
 * one stands open: the reason in words, one line of detail, CPU, Memory and Disk named with their meters, its one
 * action and "Open <machine>". Each further one folds to its name and reason on one line and opens in place.
 * Absent when every machine is calm.
 */
type MachineNeedsYouRosterRowProps = Readonly<{
    rowKey: string;
    reader: MachineAttentionRowReader;
    first: boolean;
    last: boolean;
    expanded: boolean;
    presented: boolean;
    toggle: (key: string) => void;
    onOpen: (href: string, tag: string) => void;
}>;

export const MachineNeedsYouRosterRow = React.memo(function MachineNeedsYouRosterRow(props: MachineNeedsYouRosterRowProps) {
    const entry = useMachineAttentionRow(props.reader, props.rowKey);
    return entry ? <MachineNeedsYouRow {...props} entry={entry} /> : null;
});

function MachineNeedsYouRow(props: MachineNeedsYouRosterRowProps & Readonly<{ entry: MachineAttentionEntry }>) {
    usePreferredLanguage();
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { entry, expanded, onOpen } = props;
    const name = entry.titleParts?.name ?? entry.name;
    const shortId = entry.titleParts?.hint;
    const qualifier = shortId ? `· ${shortId}` : null;
    const working = useMachineWorkingCount({ serverId: entry.serverId, machineId: entry.machineId }, props.presented);
    const reason = selectHeadlineReason(entry.attention)!;
    const toneColor = resolveMachineAttentionWordColor(theme.colors);
    const action = resolveMachineReasonAction(reason);
    const word = describeMachineAttentionWord(reason);
    const detail = describeMachineReasonDetail(reason, Date.now());
    const workText = working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none');
    const target = { machineId: entry.machineId, serverId: entry.serverId };
    const id = `sidebar-machines-needs-you.${entry.serverId}.${entry.machineId}`;
    const platform = useMachineField(entry.machineId, 'metadata', 'platform', { serverId: entry.serverId });
    const glyph = resolveMachineKindGlyph({ isThisComputer: false, platform: typeof platform === 'string' ? platform : null });
    return (
        <View testID={id} style={[styles.entry, !props.first && styles.entryAfter, props.last && styles.needsYou]}>
            <Item
                rowRole="item"
                testID={`${id}.header`}
                onPress={() => props.toggle(props.rowKey)}
                accessibilityRole="button"
                accessibilityLabel={`${entry.name}, ${word}`}
                accessibilityExpanded={expanded}
                title={name}
                titleQualifier={qualifier}
                titleQualifierWhole
                titleStyle={styles.name}
                titleLines={1}
                leftElement={<Icon name={glyph} size={20} color={theme.colors.text.secondary} />}
                iconBoxSize={HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox}
                rightElement={<Text style={styles.work} numberOfLines={1}>{workText}</Text>}
                rightElementPassive
                density="compact"
                hoverFill={false}
                showDivider={false}
                showChevron={false}
                style={styles.header}
            />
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
                            title={t('allMachines.openMachine', { machine: name })}
                            accessibilityLabel={t('allMachines.openMachine', { machine: entry.name })}
                            trailing={qualifier ? <ItemTitleQualifier whole>{qualifier}</ItemTitleQualifier> : undefined}
                            style={styles.openAction}
                            textStyle={styles.openActionName}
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
}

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

export const GuardActionRow = React.memo(function GuardActionRow(props: Readonly<{ entry: MachineAttentionEntry; action: MachineResourceAutomaticActionV1 }>) {
    const execution = useMountedActionExecution(props.entry.serverId);
    return <GuardReceipt key={JSON.stringify([props.entry.serverId, props.entry.machineId, props.action.entryId])}
        {...props} execution={execution} />;
});

function GuardReceipt(props: Readonly<{
    entry: MachineAttentionEntry;
    action: MachineResourceAutomaticActionV1;
    execution: ReturnType<typeof useMountedActionExecution>;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { execution } = props;
    const [undoing, setUndoing] = React.useState(false);
    const [undone, setUndone] = React.useState(false);
    const undo = async () => {
        setUndoing(true);
        try {
            const { serverId, machineId } = props.entry;
            const expectedAccountId = execution.binding?.scope.accountId ?? null;
            const result = await execution.executeForPresentation('machines.guard.activity.undo', {
                serverId, machineId, entryId: props.action.entryId,
            });
            if (!result) return;
            machineGuardStore.refreshMachine({ serverId, machineId, expectedAccountId });
            if (result.ok) setUndone(true);
            else reportGuardWayBackFailure(result);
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
}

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
        minHeight: 0,
        paddingHorizontal: 0,
        paddingVertical: 0,
    },
    mark: {
        width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
        alignItems: 'center',
    },
    name: {
        ...Typography.variant('label'),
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
    openAction: {
        maxWidth: '100%',
    },
    openActionName: {
        minWidth: 0,
        flexShrink: 1,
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
