import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineResourceSummary, type MachineResourceAvailability } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { t } from '@/text';

import { describeMachineAttentionFigure, describeMachineAttentionWord, readMachinePublishedResources, selectHeadlineReason } from './machineResourceSentences';
import { buildMachineSummaryInstruments, resolveMachineAttentionWordColor } from './machineSummaryStripModel';

/** Published attention can be useful before sampled host vitals are available. */
export function useMachinePublishedHeadlineReason(serverId: string, machineId: string) {
    const targets = React.useMemo(() => [{ serverId, machineId }], [serverId, machineId]);
    const resources = useServerScopedMachineRecordSelection(targets, state =>
        resolveServerScopedMachine(state, serverId, machineId)?.daemonState?.resources ?? null);
    return React.useMemo(() => {
        const published = resources === null ? null : readMachinePublishedResources({ resources });
        return published ? selectHeadlineReason(published.attention) : null;
    }, [resources]);
}

/**
 * Whether this machine's row has a second line: it needs attention, from the facts its daemon publishes (no read or
 * demand of its own). A calm machine says nothing, so its row keeps the one-line height (OWNER-UI-1115B B2, owner
 * bar 11-16). Selects one boolean, so other publications render nothing.
 */
export function useMachineRowNeedsAttention(serverId: string, machineId: string): boolean {
    return useMachinePublishedHeadlineReason(serverId, machineId) !== null;
}

export function MachineEnrollmentRecoveryLine(props: Readonly<{ testID?: string }>) {
    const { theme } = useUnistyles();
    return (
        <Text testID={props.testID} numberOfLines={1} style={[stylesheet.word, { color: resolveMachineAttentionWordColor(theme.colors) }]}>
            {t('machineDetailPage.recovery.enrollmentRequired')}
        </Text>
    );
}

/**
 * The second line of a machine's row (the list column, a phone's All machines): what needs attention, labelled by its
 * word, with the one value behind it in the same attention tone ("Short on memory · 82%"); otherwise the quiet word
 * (Offline, Asleep, the owner's name), or nothing. Rows draw no unlabelled sparklines (owner bar 11-16); the
 * instruments stand where they are labelled (the table, the cards, the popover). Subscribes for this one machine only.
 */
type MachineListRowSummaryProps = Readonly<{
    serverId: string;
    machineId: string | null;
    online: boolean;
    /** The quiet word when nothing needs attention. */
    quietWord: string | null;
    /** `false` where the row's own columns already stand the figure beside it (a phone's All machines row): the word alone. */
    figure?: boolean;
    testID?: string;
}>;

export const MachineListRowSummary = React.memo(function MachineListRowSummary(props: MachineListRowSummaryProps) {
    const publishedHeadline = useMachinePublishedHeadlineReason(props.serverId, props.online ? props.machineId ?? '' : '');
    return <MachineListRowSummaryContent {...props} publishedHeadline={publishedHeadline} />;
});

/** A row that already reads its headline passes that same result to its second line. */
export const MachineListRowSummaryContent = React.memo(function MachineListRowSummaryContent(props: MachineListRowSummaryProps & Readonly<{
    publishedHeadline: ReturnType<typeof useMachinePublishedHeadlineReason>;
    availability?: MachineResourceAvailability | null;
}>) {
    const { theme } = useUnistyles();
    const observed = useMachineResourceSummary({ serverId: props.serverId,
        machineId: props.availability === undefined ? props.machineId ?? '' : '' });
    const availability = props.availability === undefined ? observed : props.availability;
    const { publishedHeadline } = props;
    const summary = availability?.kind === 'reporting' ? availability.summary : null;
    const instruments = React.useMemo(() => summary ? buildMachineSummaryInstruments(summary) : null, [summary]);
    if (availability?.kind === 'needs_recovery') return <MachineEnrollmentRecoveryLine testID={props.testID} />;
    if (publishedHeadline) {
        const figure = props.figure === false ? null : describeMachineAttentionFigure(publishedHeadline, instruments);
        return (
            <View testID={props.testID} style={stylesheet.line}>
                <Text numberOfLines={1} style={[stylesheet.word, { color: resolveMachineAttentionWordColor(theme.colors) }]}>
                    {describeMachineAttentionWord(publishedHeadline, 'compact')}
                    {figure ? <Text style={stylesheet.figure}>{` · ${figure}`}</Text> : null}
                </Text>
            </View>
        );
    }
    return props.quietWord ? <Text testID={props.testID} numberOfLines={1} style={stylesheet.quiet}>{props.quietWord}</Text> : null;
});

const stylesheet = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 0,
    },
    word: {
        ...Typography.variant('meta'),
        flexShrink: 1,
    },
    figure: {
        ...Typography.tabular(),
    },
    quiet: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
}));
