import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { PageCollectionVirtualizer, useOptionalPluginUiScrollActivityTracker, type CollectionVirtualizerRequest, type PageCollectionGeometry } from '@happier-dev/plugin-ui/advanced';

import {
    describeMachineAttentionWord,
    describeMachineLookDetail,
    resolveMachineReasonAction,
    selectHeadlineReason,
} from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { beginMachinePageTabIntent } from '@/components/machines/page/machinePageIntent';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageFrameWidthsContext } from '@/components/ui/lists/listPresentation';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import type { MachineAttentionEntry } from './collectMachineAttention';
import { useMachineAttentionRow, useMachineAttentionRowReader, type MachineAttentionRowReader } from './useMachineAttentionRow';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';

/**
 * "Needs you" (lab `rm` F, Fp, Hp): each machine that needs you or is worth a look, worst first — its mark,
 * name with the reason in tone, one line of detail, and its one action (the Hub attention anatomy).
 * Absent when every machine is calm. The caller turns a target into the link of its own door.
 */
export const MachinesNeedsYouList = React.memo(function MachinesNeedsYouList(props: Readonly<{
    keys: readonly string[];
    entriesByKey: ReadonlyMap<string, MachineAttentionEntry>;
    nowMs?: number;
    /** Opens the machine (no tab) or the tab its reason leads to. */
    onOpen: (entry: MachineAttentionEntry, tab: MachinePageTabParams | null) => void;
    /** A phone: the row itself takes its reason to the tab it names, with a chevron, instead of a button under each row. */
    compact?: boolean;
    testID?: string;
}>) {
    const { keys, compact, onOpen, nowMs, testID = 'machines.needs-you' } = props;
    const reader = useMachineAttentionRowReader(props.entriesByKey);
    const tracker = useOptionalPluginUiScrollActivityTracker() ?? untrackedPage;
    const active = useLayoutPresentationActive();
    const width = React.useContext(PageFrameWidthsContext)?.column ?? null;
    const { minHeightPx } = usePageRowMetrics();
    const geometry = React.useMemo<PageCollectionGeometry>(() => ({
        width, headerHeight: 0, defaultRowHeight: minHeightPx, rowHeight: () => minHeightPx, rowTabOrder: true,
    }), [width, minHeightPx]);
    const request = React.useMemo<CollectionVirtualizerRequest<string>>(() => ({
        kind: 'flat', role: 'group', items: keys, keyForItem: readKey, onHandle: ignoreHandle, testID: `${testID}.rows`,
        renderItem: key => <MachineNeedsYouItem reader={reader} rowKey={key} nowMs={nowMs} onOpen={onOpen} compact={compact === true} />,
    }), [compact, keys, nowMs, onOpen, reader, testID]);
    usePreferredLanguage();
    if (keys.length === 0) return null;
    return (
        // A titled section with its count, then the table (lab mIdx): content lists lie flat with no card (owner 11-15
        // ~15:45Z), like the table's own sections and Monitoring's Needs you. The phone's list groups bring their own gap.
        <View testID={testID} style={compact ? undefined : stylesheet.root}>
            <ItemGroup title={t('machineAttention.groups.needsYou')} titleAccessory={<ManagedSectionCount count={keys.length} />} surface="none">
                <PageCollectionVirtualizer request={request} geometry={geometry} tracker={tracker} tabStopKey={null} active={active} />
            </ItemGroup>
        </View>
    );
});

const untrackedPage = createNearViewportTracker({ initialViewportHeight: 0, quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX });
const readKey = (key: string) => key;
const ignoreHandle = () => {};

const MachineNeedsYouItem = React.memo(function MachineNeedsYouItem(props: Readonly<{
    reader: MachineAttentionRowReader;
    rowKey: string;
    nowMs?: number;
    onOpen: (entry: MachineAttentionEntry, tab: MachinePageTabParams | null) => void;
    compact: boolean;
}>) {
    const { theme } = useUnistyles();
    const entry = useMachineAttentionRow(props.reader, props.rowKey);
    const thisComputerMachineId = useThisComputerMachineId();
    usePreferredLanguage();
    if (!entry) return null;
    const reason = selectHeadlineReason(entry.attention);
    const tone = resolveMachineAttentionWordColor(theme.colors);
    // A machine listed only for its failing services says so in its word and opens its Services.
    const action = reason ? resolveMachineReasonAction(reason)
        : { label: t('machineAttention.actions.review'), tab: SERVICES_TAB };
    const word = reason ? describeMachineAttentionWord(reason)
        : t('machineAttention.words.servicesFailing', { count: entry.failingServices ?? 0 });
    const detail = reason ? describeMachineLookDetail(entry, reason, props.nowMs ?? Date.now()) : undefined;
    return (
        <Item
            testID={`machines.needs-you.${entry.serverId}.${entry.machineId}`}
            title={entry.titleParts?.name ?? entry.name}
            titleQualifier={entry.titleParts?.hint}
            titleQualifierWhole
            // On a phone the name keeps its line and the reason leads the line beneath it, so neither the name
            // wraps nor the reason truncates beside it (QA-RERUN-1113 F8); wider rows keep the word on the name's line.
            titleLines={props.compact ? 1 : undefined}
            titleAccessory={props.compact ? undefined : <Text style={[stylesheet.word, { color: tone }]} numberOfLines={1}>{word}</Text>}
            subtitle={props.compact ? <Text style={stylesheet.detail} numberOfLines={2}>
                <Text style={[stylesheet.word, { color: tone }]}>{word}</Text>{detail ? ` · ${detail}` : null}
            </Text> : detail}
            accessibilityLabel={[`${entry.name}, ${word}.`, detail].filter(Boolean).join(' ')}
            // The same Machine keeps one mark on the page: its kind glyph, as the table, sidebar and picker draw it.
            icon={<Icon name={resolveMachineKindGlyph({ isThisComputer: entry.machineId === thisComputerMachineId, platform: entry.platform })}
                color={theme.colors.text.secondary} />}
            showChevron={!action || props.compact}
            accessoryLayout="adaptive"
            onPress={() => {
                if (props.compact && action) { beginMachinePageTabIntent(entry, action.tab); props.onOpen(entry, action.tab); return; }
                props.onOpen(entry, null);
            }}
            rightElementOutsidePressable={Boolean(action) && !props.compact}
            rightElement={action && !props.compact ? (
                <View>
                    <RoundButton
                        testID={`machines.needs-you.${entry.serverId}.${entry.machineId}.action`}
                        size="small"
                        display="secondary"
                        title={action.label}
                        onPress={() => { beginMachinePageTabIntent(entry, action.tab); props.onOpen(entry, action.tab); }}
                    />
                </View>
            ) : undefined}
        />
    );
});

const SERVICES_TAB: MachinePageTabParams = Object.freeze({ id: 'services' });

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        paddingBottom: theme.space.s16,
    },
    detail: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    word: {
        ...Typography.variant('meta'),
        ...Typography.default('semiBold'),
    },
}));
