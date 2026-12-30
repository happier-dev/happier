import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { BulkSessionComposer } from '@/components/sessions/bulkCompose/BulkSessionComposeScreen';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';

import type { WorkStateGroups } from './workProjection';
import { projectSelectedWorkChanges } from './selectedWorkChanges';
import type { WorkPiece } from './workPieces';
import { useWorkSelection } from './workSelection';
import { useWorkStops } from './workStops';

/**
 * One bar for everyone chosen in Work: who that is and who goes on working beside them, one Stop, and the ordinary
 * bulk composer whose message and changes go to them.
 */
export function WorkSelectionBar(props: Readonly<{ groups: WorkStateGroups; pieces: readonly WorkPiece[] }>) {
    const selection = useWorkSelection();
    const { lead, stop } = useWorkStops();
    const items = [...props.groups.needsYou, ...props.groups.working, ...props.groups.recent];
    // Their addresses keep one identity while Work refreshes, so an open composer re-reads nothing.
    const held = React.useRef<ReturnType<typeof projectSelectedWorkChanges> | null>(null);
    const controls = lead && selection.selecting ? retainDeep(held.current, projectSelectedWorkChanges({
        lead, workers: items.flatMap(item => [item, ...(item.projectCommands ?? [])]), pieces: props.pieces, selection: selection.keys,
    })) : null;
    const chosenWorkers = controls ? new Set(controls.selectedWorkerKeys) : selection.keys;
    const working = items.filter(item => !chosenWorkers.has(item.key) && item.status.bucket === 'working').length;
    React.useEffect(() => { held.current = controls; }, [controls]);
    if (!selection.selecting) return null;
    return (
        <View testID="work-selection-bar" style={styles.bar}>
            <View style={styles.head}>
                <View style={styles.words}>
                    <Text variant="label" emphasis="semiBold" style={styles.title}>{t('stepIn.chosen', { count: selection.keys.size })}</Text>
                    {working > 0 ? <Text variant="meta" style={styles.others}>{t('stepIn.othersWork', { count: working })}</Text> : null}
                </View>
                {controls && controls.stopTargets.length > 0 ? (
                    <RoundButton testID="work-selection-stop" size="small" display="secondary"
                        title={t('stepIn.stopCount', { count: controls.stopTargets.length })} onPress={() => {
                            // From here each row says how its own Stop went.
                            stop(controls.stopTargets);
                            selection.end();
                        }} />
                ) : null}
                <IconButton testID="work-selection-end" iconName="x" variant="plain" accessibilityLabel={t('stepIn.endSelecting')} onPress={selection.end} />
            </View>
            {lead && controls && controls.sessionTargets.length > 0 ? (
                <BulkSessionComposer seed={{ targets: controls.sessionTargets }} bar={{
                    onDone: selection.end,
                    describeSend: count => count < selection.keys.size
                        ? t('stepIn.coverage', { what: t('session.collaboration.discussion.quote.message'), applies: count, total: selection.keys.size })
                        : t('stepIn.getMessage', { count }),
                    describeApplicability: counts => <WorkChangeCoverage counts={counts} />,
                    work: { serverId: lead.serverId, expectedAccountId: lead.expectedAccountId, selection: controls.workSelection },
                }} />
            ) : null}
        </View>
    );
}

type WorkChangeCounts = Parameters<NonNullable<NonNullable<React.ComponentProps<typeof BulkSessionComposer>['bar']>['describeApplicability']>>[0];

/** "Model: 6 of 8": only what was changed, and only where it can't be for everyone chosen. The message says its own above. */
function WorkChangeCoverage(props: Readonly<{ counts: WorkChangeCounts }>) {
    const { model, effort, account, permissions } = props.counts;
    const partial = ([
        [t('newSession.startAs.model'), model],
        [t('message.runtimeConfigOutcomeKeyReasoningEffort'), effort],
        [t('settings.account'), account],
        [t('newSession.startAs.permission'), permissions],
    ] as const).filter(([, count]) => count.applies > 0 && count.applies < count.total);
    if (partial.length === 0) return null;
    return (
        <Text variant="meta" testID="work-selection-coverage" style={styles.others}>
            {joinHappierFacts(...partial.map(([what, count]) => t('stepIn.coverage', { what, ...count })))}
        </Text>
    );
}

const styles = StyleSheet.create((theme) => ({
    bar: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        paddingBottom: theme.space.s8,
    },
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        paddingTop: theme.space.s10,
    },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    others: { color: theme.colors.text.secondary },
}));
