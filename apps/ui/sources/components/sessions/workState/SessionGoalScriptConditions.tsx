import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { useReviewListItems } from '@/components/reviews/useReviewList';
import { openProjectScriptPicker } from '@/components/projects/projectSetup/ProjectScriptPicker';
import { readProjectManifestInEffect } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { useProjectDefinitionInspection } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { readReportingScripts, useProjectScriptReading } from '@/components/projects/projectSetup/useProjectScriptReading';
import { useSessionProjectCheckout } from '@/components/sessions/panes/scripts/SessionRightPanelScriptsView';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { formatCheckPeriod } from '@/components/workflows/checks/checkFormat';
import { useSavedReadingPlaceName } from '@/components/workflows/checks/useSavedReadingPlaceName';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { readSavedReadingPlace } from '@/components/workflows/triggers/useSavedDataViews';
import { Typography } from '@/constants/Typography';
import { useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { SessionGoalConditionsEditor, type SessionGoalCatalogSource, type SessionGoalReadingMeaning, type SessionGoalReview, type SessionGoalScriptSource } from './SessionGoalConditions';
import { describeGoalNumber, describeGoalReadingProblem } from './sessionGoalConditionViews';

/** The Goal's conditions while they are edited, with the project's reporting scripts as a place a number can come from. */
export function SessionGoalScriptConditions({ sessionId, serverId, ...editor }: Readonly<{
    sessionId: string;
    serverId: string;
}> & Pick<React.ComponentProps<typeof SessionGoalConditionsEditor>, 'drafts' | 'onChange' | 'focusId' | 'disabled' | 'reason'>) {
    const workspace = useSessionProjectCheckout(useSession(sessionId, serverId), serverId);
    const homes = React.useMemo(() => [serverId], [serverId]);
    const binding = useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null;
    const { read } = useProjectDefinitionInspection(workspace, binding);
    const manifest = read && 'value' in read ? readProjectManifestInEffect(read.value) : null;
    const scripts = React.useMemo(() => workspace === null ? [] : readReportingScripts(manifest)
        .map((name): SessionGoalScriptSource => ({
            kind: 'project_script', input: { workspace, selection: { kind: 'named', name } }, report: { kind: 'reading' },
        })), [manifest, workspace]);
    // A Home without Reviews, or a Session without one, offers none.
    const rows = useReviewListItems({ sourceSessionIds: [sessionId], includeRoundEvidence: true, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 },
        { scope: binding?.scope ?? null, enabled: binding !== null });
    const reviews = React.useMemo(() => (rows ?? []).map((row): SessionGoalReview => ({
        id: row.reviewId, title: row.openedTitle || t('detailsSurface.review.title'),
        rounds: (row.rounds ?? [{ ordinal: row.currentRoundOrdinal, state: row.state }]).map(({ ordinal, state }) => ({ ordinal, state: reviewStateLabel(state) }))
            .sort((left, right) => left.ordinal - right.ordinal),
    })), [rows]);
    return (
        <SessionGoalConditionsEditor
            {...editor}
            scripts={scripts}
            reviews={reviews}
            pickSavedNumber={binding ? onPick => fireAndForget(import('@/components/workflows/checks/CheckNumberPickSheet')
                .then(({ showCheckNumberPickSheet }) => showCheckNumberPickSheet({ lifetime: binding, onPickReading: onPick }))) : undefined}
            renderReading={({ source, ...line }) => source.kind === 'reading' ? (
                <SavedNumberReading key={createCanonicalJsonSigningInput(source.binding)} source={source} serverId={serverId} binding={binding} disabled={line.disabled} />
            ) : source.input.selection.kind === 'named' ? (
                <ScriptReading
                    key={source.input.selection.name}
                    workspace={source.input.workspace}
                    name={source.input.selection.name}
                    sessionId={sessionId}
                    binding={binding}
                    unit={line.unit}
                    measures={line.measures}
                    chosen={line.chosen}
                    onReading={line.onReading}
                    disabled={line.disabled}
                />
            ) : null}
        />
    );
}

type SavedNumberState = Exclude<SessionGoalScriptReadingState, { kind: 'needsPerson' }>;

/** A saved number: nothing is read before the person asks, and one read is all a press does. */
function SavedNumberReading({ source, serverId, binding, disabled }: Readonly<{
    source: SessionGoalCatalogSource;
    serverId: string;
    binding: ServerCredentialAccountScopeBinding | null;
    disabled: boolean;
}>) {
    const [state, setState] = React.useState<SavedNumberState>({ kind: 'unread', again: false });
    const place = React.useMemo(() => readSavedReadingPlace(source.binding), [source.binding]);
    const where = useSavedReadingPlaceName(serverId, place);
    const active = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => active.current?.abort(), [binding]);
    const read = async (lifetime: ServerCredentialAccountScopeBinding) => {
        const controller = new AbortController();
        active.current = controller;
        const retirement = lifetime.onRetire(() => controller.abort());
        setState({ kind: 'reading' });
        let next: SavedNumberState;
        try {
            const { readLatestCompleteReading } = await import('@/sync/domains/workflows/hostedDataViewAutomation');
            const found = await readLatestCompleteReading(source.binding, { accountLifetime: lifetime, signal: controller.signal });
            next = found.kind === 'unavailable'
                ? { kind: 'problem', reason: describeGoalReadingProblem(found.reason) ?? t('goalControl.conditions.readingFailed') }
                : { kind: 'read', at: Date.now(), value: `${describeGoalNumber(found.value, source.binding.unit)} (${describePeriod(found.period)})` };
        } catch (error) {
            next = { kind: 'problem', reason: resolveWorkflowProblemPresentation(error).message };
        } finally {
            retirement.dispose();
        }
        setState(controller.signal.aborted ? { kind: 'unread', again: false } : next);
    };
    return <>
        {where === undefined ? null : <Text testID="session-goal-saved-number-place" style={styles.words}>{where}</Text>}
        <SessionGoalScriptReadingLine state={state} disabled={disabled || binding === null}
            onRead={() => { if (binding) fireAndForget(read(binding)); }} />
    </>;
}

/** "30 Dec", "22 Dec – 28 Dec" or "30 Dec, 14:00 – 15:00": the period the number was counted for. */
function describePeriod({ from, to }: Readonly<{ from: number; to: number }>): string {
    const day = 86_400_000;
    if ((to - from) % day !== 0) return `${formatCheckPeriod(from, false, 'tick')}, ${formatCheckPeriod(from, false, 'hourTick')} – ${formatCheckPeriod(to, false, 'hourTick')}`;
    const first = formatCheckPeriod(from, true, 'tick');
    return to - from === day ? first : `${first} – ${formatCheckPeriod(to - day, true, 'tick')}`;
}

/** Why a script's number couldn't be read, once nothing else stands in its way. */
export function describeScriptReadingProblem({ refused, found, failed }: Pick<ReturnType<typeof useProjectScriptReading>, 'refused' | 'found' | 'failed'>): string | undefined {
    return refused ? t('goalControl.conditions.readingFailed')
        : found?.kind === 'unavailable' ? describeGoalReadingProblem(found.reason) ?? t('goalControl.conditions.readingFailed')
        : failed ? t('goalControl.conditions.scriptFailed') : undefined;
}

function ScriptReading(props: Readonly<{
    workspace: WorkspaceAddressV1;
    name: string;
    sessionId: string;
    binding: ServerCredentialAccountScopeBinding | null;
    unit: string;
    measures: Readonly<{ measure: string; subject: string }> | null;
    chosen: boolean;
    onReading: (reading: SessionGoalReadingMeaning) => void;
    disabled: boolean;
}>) {
    const { workspace, name, binding, unit, measures, chosen, onReading } = props;
    const reading = useProjectScriptReading({ workspace, name, binding, sessionId: props.sessionId });
    const { found, needsPerson, reads } = reading;
    const meaning = found && found.kind !== 'unavailable' ? found : null;
    // The unit belongs to the number the person wrote, so another unit is said and never taken over.
    const otherUnit = meaning !== null && unit !== '' && meaning.unit !== unit;
    const otherMeasure = meaning !== null && !chosen && measures !== null
        && (meaning.measure !== measures.measure || meaning.subject !== measures.subject);
    const learn = React.useEffectEvent(() => {
        if (chosen && meaning && !otherUnit && (unit === '' || meaning.measure !== measures?.measure || meaning.subject !== measures.subject)) {
            onReading({ measure: meaning.measure, subject: meaning.subject, unit: meaning.unit });
        }
    });
    React.useEffect(() => learn(), [meaning?.measure, meaning?.subject, meaning?.unit, otherUnit, chosen]);
    const problem = reading.refused ? describeScriptReadingProblem(reading)
        : otherUnit ? `${t('goalControl.conditions.reportsOther')} (${meaning.unit})`
        : otherMeasure ? `${t('goalControl.conditions.reportsOther')} (${meaning.measure}, ${meaning.subject})`
        : describeScriptReadingProblem(reading);
    return (
        <SessionGoalScriptReadingLine
            state={needsPerson ? { kind: 'needsPerson' } : reads ? { kind: 'reading' }
                : problem ? { kind: 'problem', reason: problem }
                : found?.kind === 'value' ? { kind: 'read', value: describeGoalNumber(found.value, found.unit), at: reading.settledAt ?? Date.now() }
                : { kind: 'unread', again: meaning !== null }}
            disabled={props.disabled || !reading.ready}
            onRead={reading.read}
            onOpenScripts={() => openProjectScriptPicker(workspace)}
        />
    );
}

export type SessionGoalScriptReadingState =
    | Readonly<{ kind: 'needsPerson' | 'reading' }>
    | Readonly<{ kind: 'problem'; reason: string }>
    | Readonly<{ kind: 'read'; value: string; at: number }>
    | Readonly<{ kind: 'unread'; again: boolean }>;

/** One line under the choice: the last number, or what stands in its way, and the one thing to press. */
export function SessionGoalScriptReadingLine({ state, disabled, onRead, onOpenScripts }: Readonly<{
    state: SessionGoalScriptReadingState;
    disabled: boolean;
    onRead: () => void;
    /** Only where a script stands behind the number. */
    onOpenScripts?: () => void;
}>) {
    const words = state.kind === 'needsPerson' ? t('goalControl.conditions.needsYou')
        : state.kind === 'reading' ? t('goalControl.conditions.readingNow')
        : state.kind === 'read' ? t('goalControl.conditions.lastRead', { value: state.value, when: formatRelativeTime(state.at, Date.now()) })
        : state.kind === 'problem' ? `${state.reason.slice(0, 1).toLocaleUpperCase()}${state.reason.slice(1)}${/[.!?\u3002]$/u.test(state.reason) ? '' : '.'}` : null;
    const again = state.kind === 'read' || state.kind === 'problem' || (state.kind === 'unread' && state.again);
    return (
        <View testID="session-goal-script-reading" style={styles.line} accessibilityLiveRegion="polite">
            {words ? <Text style={styles.words}>{words}</Text> : null}
            {state.kind === 'reading' || state.kind === 'needsPerson' ? null : (
                <TextLinkButton
                    testID="session-goal-script-read"
                    size="meta"
                    label={t(again ? 'goalControl.conditions.readAgain' : 'goalControl.conditions.readNow')}
                    disabled={disabled}
                    onPress={onRead}
                />
            )}
            {onOpenScripts && (state.kind === 'problem' || state.kind === 'needsPerson') ? (
                <TextLinkButton testID="session-goal-script-open" size="meta" label={t('goalControl.conditions.openScripts')} onPress={onOpenScripts} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    words: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
}));
