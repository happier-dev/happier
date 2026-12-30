import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { FiniteCommandFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/finiteCommandFailureV1';
import { WorkflowRunnerReadingV1Schema } from '@happier-dev/protocol/workflows/commandOutputV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { openProjectScriptPicker } from '@/components/projects/projectSetup/ProjectScriptPicker';
import { readProjectManifestInEffect } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { projectScriptRowKey, useProjectScriptRun } from '@/components/projects/projectSetup/projectScriptRuns';
import { useProjectDefinitionInspection } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { useProjectScriptsController } from '@/components/projects/projectSetup/useProjectScriptsController';
import { useSessionProjectCheckout } from '@/components/sessions/panes/scripts/SessionRightPanelScriptsView';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { SessionGoalConditionsEditor, type SessionGoalReadingMeaning, type SessionGoalScriptSource } from './SessionGoalConditions';
import { describeGoalReadingProblem } from './sessionGoalConditionViews';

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
    const scripts = React.useMemo(() => workspace === null ? [] : Object.entries(manifest?.scripts ?? {})
        .filter(([, script]) => script.report?.kind === 'reading')
        .map(([name]): SessionGoalScriptSource => ({
            kind: 'project_script', input: { workspace, selection: { kind: 'named', name } }, report: { kind: 'reading' },
        })), [manifest, workspace]);
    return (
        <SessionGoalConditionsEditor
            {...editor}
            scripts={scripts}
            renderReading={({ source, ...line }) => source.input.selection.kind === 'named' ? (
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

const noop = () => {};

/** What the run reported, or why it reported nothing. Any run of the script counts, wherever it was started. */
export function readScriptRunReading(run: ActionOperationProjection | null): WorkflowReadingV1 | null {
    const { result, error } = run?.snapshot ?? {};
    const report = result && typeof result === 'object' && 'report' in result
        ? WorkflowRunnerReadingV1Schema.safeParse(result.report) : null;
    if (report?.success) return report.data.reading;
    const failure = FiniteCommandFailureDetailsV1Schema.safeParse(error && 'details' in error ? error.details : undefined);
    return failure.success ? failure.data.report?.reading ?? null : null;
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
    const controller = useProjectScriptsController(workspace, noop, binding, { environmentBindingsEnabled: false, sessionId: props.sessionId });
    const run = useProjectScriptRun(workspace, { kind: 'named', name }, controller.accountId, binding);
    const key = projectScriptRowKey(workspace, name);
    const found = readScriptRunReading(run);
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
    const state = run?.snapshot.state;
    const needsPerson = controller.consent !== null || controller.choiceRequired?.key === key || controller.approvalPending;
    const reads = !needsPerson && (controller.pendingKeys[key] === true || state === 'accepted' || state === 'running');
    const refused = controller.failure?.key === key;
    const problem = refused ? t('goalControl.conditions.readingFailed')
        : otherUnit ? `${t('goalControl.conditions.reportsOther')} (${meaning.unit})`
        : otherMeasure ? `${t('goalControl.conditions.reportsOther')} (${meaning.measure}, ${meaning.subject})`
        : found?.kind === 'unavailable' ? describeGoalReadingProblem(found.reason) ?? t('goalControl.conditions.readingFailed')
        : state === 'failed' || state === 'cancelled' ? t('goalControl.conditions.scriptFailed') : undefined;
    return (
        <SessionGoalScriptReadingLine
            state={needsPerson ? { kind: 'needsPerson' } : reads ? { kind: 'reading' }
                : problem ? { kind: 'problem', reason: problem }
                : found?.kind === 'value' ? { kind: 'read', value: `${found.value} ${found.unit}`, at: run?.snapshot.settledAt ?? Date.now() }
                : { kind: 'unread', again: meaning !== null }}
            disabled={props.disabled || !controller.ready}
            onRead={() => { void controller.run(key, { kind: 'named', name }); }}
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
    onOpenScripts: () => void;
}>) {
    const words = state.kind === 'needsPerson' ? t('goalControl.conditions.needsYou')
        : state.kind === 'reading' ? t('goalControl.conditions.readingNow')
        : state.kind === 'read' ? t('goalControl.conditions.lastRead', { value: state.value, when: formatRelativeTime(state.at, Date.now()) })
        : state.kind === 'problem' ? `${state.reason.slice(0, 1).toLocaleUpperCase()}${state.reason.slice(1)}.` : null;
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
            {state.kind === 'problem' || state.kind === 'needsPerson' ? (
                <TextLinkButton testID="session-goal-script-open" size="meta" label={t('goalControl.conditions.openScripts')} onPress={onOpenScripts} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    words: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
}));
