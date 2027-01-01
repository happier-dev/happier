import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { BulkSessionComposer } from '@/components/sessions/bulkCompose/BulkSessionComposeScreen';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { WorkStateGroups } from './workProjection';
import { projectSelectedWorkChanges } from './selectedWorkChanges';
import { describePieceVerb, useWorkPieceVerbs, type WorkPieceOutcome, type WorkPieceVerbs } from './useWorkPieceVerbs';
import { WorkChosenHead, WorkFootBar } from './WorkFootBar';
import { WorkGiveVerb } from './WorkGiveVerb';
import { WorkPieceOutcomeTray } from './WorkPieceOutcomeTray';
import type { WorkPiece } from './workPieces';
import { useWorkSelection } from './workSelection';
import { useWorkStops } from './workStops';

type WorkSelectionProps = Readonly<{ groups: WorkStateGroups; pieces: readonly WorkPiece[] }>;

/**
 * One bar for everyone chosen in Work: who that is and who goes on working beside them, what can be done with the
 * pieces themselves, one Stop, and the ordinary bulk composer whose message and changes go to them. What came of a
 * press on the pieces stands here once nobody is chosen any more.
 */
export function WorkSelectionBar(props: WorkSelectionProps & Readonly<{ rise?: number }>) {
    const { selecting } = useWorkSelection();
    const [outcome, setOutcome] = React.useState<WorkPieceOutcome | null>(null);
    if (!selecting && !outcome) return null;
    return <OpenWorkSelectionBar {...props} outcome={outcome} onOutcome={setOutcome} />;
}

function OpenWorkSelectionBar(props: WorkSelectionProps & Readonly<{
    /** How far a field floating over the page's end reaches up; what came of it stands on that field. */
    rise?: number;
    outcome: WorkPieceOutcome | null;
    onOutcome: (outcome: WorkPieceOutcome | null) => void;
}>) {
    const selection = useWorkSelection();
    const items = [...props.groups.needsYou, ...props.groups.working, ...props.groups.recent];
    const workers = items.flatMap(item => [item, ...(item.projectCommands ?? [])]);
    const verbs = useWorkPieceVerbs({ pieces: props.pieces, selection: selection.keys, workers, onOutcome: outcome => {
        props.onOutcome(outcome);
        selection.end();
    } });
    const { lead, stop } = useWorkStops();
    // Their addresses keep one identity while Work refreshes, so an open composer re-reads nothing.
    const held = React.useRef<ReturnType<typeof projectSelectedWorkChanges> | null>(null);
    const controls = lead && selection.selecting ? retainDeep(held.current, projectSelectedWorkChanges({
        lead, workers, pieces: props.pieces, selection: selection.keys,
    })) : null;
    const chosenWorkers = controls ? new Set(controls.selectedWorkerKeys) : selection.keys;
    const working = items.filter(item => !chosenWorkers.has(item.key) && item.status.bucket === 'working').length;
    React.useEffect(() => { held.current = controls; }, [controls]);
    if (!selection.selecting) {
        const { outcome } = props;
        return outcome === null ? null : (
            <View style={props.rise === undefined ? null : [styles.overField, { bottom: props.rise }]}>
                <WorkPieceOutcomeTray outcome={outcome} busy={verbs.busy !== null}
                    onRetry={() => fireAndForget(verbs.retry(outcome), { tag: 'WorkSelectionBar.retry' })} onUndo={() => fireAndForget(verbs.undo(outcome), { tag: 'WorkSelectionBar.undo' })} onClose={() => props.onOutcome(null)} />
            </View>
        );
    }
    const chosenPieces = props.pieces.filter(({ key }) => selection.keys.has(key));
    return (
        <WorkFootBar testID="work-selection-bar">
            <WorkChosenHead marks={chosenPieces.map(({ key, group }) => ({ key, state: group }))} count={selection.keys.size} othersWorking={working} onEnd={selection.end}>
                {controls && controls.stopTargets.length > 0 ? (
                    <RoundButton testID="work-selection-stop" size="small" display="secondary"
                        title={t('stepIn.stopCount', { count: controls.stopTargets.length })} onPress={() => {
                            // From here each row says how its own Stop went.
                            stop(controls.stopTargets);
                            selection.end();
                        }} />
                ) : null}
            </WorkChosenHead>
            <PieceVerbs verbs={verbs} total={chosenPieces.length} lead={lead} />
            {lead && controls && (controls.sessionTargets.length > 0 || controls.runMessageTargets.length > 0) ? (
                <BulkSessionComposer seed={{ targets: controls.sessionTargets }} bar={{
                    onDone: selection.end,
                    describeSend: (count, coverage) => {
                        const { applies, total } = coverage ?? { applies: count, total: selection.keys.size };
                        return applies < total
                            ? t('stepIn.coverage', { what: t('session.collaboration.discussion.quote.message'), applies, total })
                            : t('stepIn.getMessage', { count });
                    },
                    describeApplicability: counts => <WorkChangeCoverage counts={counts} />,
                    work: { serverId: lead.serverId, expectedAccountId: lead.expectedAccountId,
                        selection: controls.workSelection, runMessageTargets: controls.runMessageTargets },
                }} />
            ) : null}
        </WorkFootBar>
    );
}

const VERB_ICONS = { again: 'arrows-clockwise', next: 'arrow-up', accept: 'check-circle', leave: 'minus' } as const;

/** What fits the chosen pieces; a number stands on it only where it doesn't fit all of them. */
function PieceVerbs({ verbs, total, lead }: Readonly<{ verbs: WorkPieceVerbs; total: number; lead: ReturnType<typeof useWorkStops>['lead'] }>) {
    const { theme } = useUnistyles();
    if (verbs.offers.length === 0) return null;
    return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.verbs} contentContainerStyle={styles.verbRow}>
            {verbs.offers.map(({ verb, applies }) => verb === 'give' ? lead && (
                <WorkGiveVerb key={verb} lead={lead} applies={applies} total={total} holderAgentIds={verbs.holderAgentIds}
                    busy={verbs.busy === verb} disabled={verbs.busy !== null && verbs.busy !== verb}
                    onGive={to => fireAndForget(verbs.give(to), { tag: 'WorkSelectionBar.give' })} />
            ) : (
                <RoundButton key={verb} testID={`work-selection-${verb}`} size="small" display="secondary" title={describePieceVerb(verb)}
                    accessibilityLabel={applies < total ? t('stepIn.coverage', { what: describePieceVerb(verb), applies, total }) : undefined}
                    leading={<Icon name={VERB_ICONS[verb]} size={14} color={theme.colors.text.secondary} />}
                    trailing={applies < total ? <Text variant="meta" style={styles.others}>{applies}</Text> : undefined}
                    loading={verbs.busy === verb} disabled={verbs.busy !== null && verbs.busy !== verb}
                    onPress={() => fireAndForget(verbs.run(verb), { tag: 'WorkSelectionBar.run' })} />
            ))}
        </ScrollView>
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
    overField: { position: 'absolute', left: 0, right: 0, zIndex: 13 },
    verbs: { flexGrow: 0, marginTop: theme.space.s10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    verbRow: { gap: 6, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
    others: { color: theme.colors.text.secondary },
}));
