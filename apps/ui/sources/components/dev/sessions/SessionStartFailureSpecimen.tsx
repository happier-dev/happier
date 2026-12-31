import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { SessionStartFailureBanner } from '@/components/sessions/startFailure/SessionStartFailureBanner';
import { resolveSessionStartFailureNotice } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { projectManualSessionSpawnOperationResult } from '@/sync/ops/actions/sessionSpawnNewAction';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';

/**
 * Dev-only: the start-failure notice an inactive Session shows above its composer, mounted through the
 * real notice owner and banner for each closed-cause shape a QA Machine cannot produce on demand:
 * a retryable startup refusal, a non-retryable one, a disabled Agent plugin and a model that must be
 * chosen, and a computer that couldn't get the Agent or an attachment ready. `?cause=retry|blocked|plugin|model|computer|attachment|attachmentOnMessage|all` (default all). `?cause=teamCode` opens the alert for a failed Start operation that carries only the Team credential code (the real projector and presenter). `?cause=teamRefusal` instead opens the real alert
 * New Session shows when the Home refuses its Team model binding (an older shared-model revision). No RPC is issued.
 */
export type SessionStartFailureSpecimenCause = 'retry' | 'blocked' | 'plugin' | 'model' | 'computer' | 'attachment' | 'attachmentOnMessage' | 'teamRefusal' | 'teamCode';

const ATTACHMENT = { code: 'attachment_unavailable', source: 'dependency_failure', sanitizedPreview: 'The agent stopped with an error.',
    failureCause: { phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false,
        preparationCause: { code: 'plugin_account_execution_artifact_unavailable', stage: 'dispatch', requestId: 'req-7f3a' } } } as const;

const ISSUES = {
    computer: { code: 'preparation_pending', source: 'dependency_failure', sanitizedPreview: 'The agent stopped with an error.',
        failureCause: { phase: 'turn_start', failureReason: 'unknown',
            preparationCause: { code: 'triage_account_storage_unavailable', stage: 'dispatch', requestId: 'req-7f3a' } } },
    attachment: ATTACHMENT,
    attachmentOnMessage: ATTACHMENT,
    retry: { code: 'agent_startup_model_reconciliation_failed', source: 'agent_session_error',
        failureCause: { phase: 'client_start', failureReason: 'unknown', requestId: 'req-7f3a' } },
    blocked: { code: 'codex_refresh_free_auth_unsupported', source: 'auth_error', agentId: 'codex' },
    plugin: { code: 'plugin_disabled', source: 'agent_session_error' },
    model: { code: 'agent_startup_model_reconciliation_failed', source: 'agent_session_error',
        failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
} as const;

function noticeFor(cause: Exclude<SessionStartFailureSpecimenCause, 'teamRefusal' | 'teamCode'>) {
    const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
        occurredAt: Date.UTC(2026, 10, 17, 9, 40), ...ISSUES[cause] });
    const notice = resolveSessionStartFailureNotice({ issue, sessionActive: false });
    // The message above the notice already says the cause.
    return notice && cause === 'attachmentOnMessage' ? { ...notice, causeStatedByMessage: true as const } : notice;
}

const noop = () => {};

/** The alert New Session raises for a refused Team model binding, with the same presenter and request line. */
function TeamRefusalScene() {
    React.useEffect(() => {
        Modal.alert(t('common.error'), resolveSessionSpawnNewResultFailureMessage({ type: 'error',
            code: 'session_team_credential_binding_rejected', reason: 'resource_changed', retryable: false }, 'req-7f3a'));
    }, []);
    return <View testID="session-start-failure-specimen-teamRefusal" style={styles.scene} />;
}

/**
 * The alert New Session raises when the daemon's failed Start operation carries only the Team credential code: the real
 * terminal-operation projector and failure presenter, then the same Technical details alert. No RPC is issued.
 */
function TeamCodeScene() {
    React.useEffect(() => {
        const failure = { errorCode: 'session_team_credential_binding_rejected', error: 'session_team_credential_binding_rejected' };
        const operation: ActionOperationSnapshotV1 = { version: 1, operationId: 'failed-start', revision: 3, actionId: 'session.spawn_new',
            state: 'failed', scope: { accountId: 'account-1', machineId: 'machine-1' }, requestId: 'req-7f3a', title: 'Create session',
            createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported', error: failure };
        const settled = projectManualSessionSpawnOperationResult(operation, { serverId: 'server-1', machineId: 'machine-1' });
        if (settled.ok) return;
        alertActionFailure({ reason: resolveSessionSpawnNewActionFailureMessage(settled, 'details'), code: settled.errorCode,
            requestId: settled.requestId, failureCause: settled.failureCause, context: readSafeFailureDetails(settled.details) });
    }, []);
    return <View testID="session-start-failure-specimen-teamCode" style={styles.scene} />;
}

function Scene(props: Readonly<{ cause: SessionStartFailureSpecimenCause }>) {
    if (props.cause === 'teamRefusal') return <TeamRefusalScene />;
    if (props.cause === 'teamCode') return <TeamCodeScene />;
    return <NoticeScene cause={props.cause} />;
}

function NoticeScene(props: Readonly<{ cause: Exclude<SessionStartFailureSpecimenCause, 'teamRefusal' | 'teamCode'> }>) {
    const notice = React.useMemo(() => noticeFor(props.cause), [props.cause]);
    if (!notice) return <Text>{`No notice for ${props.cause}`}</Text>;
    return (
        <View testID={`session-start-failure-specimen-${props.cause}`} style={styles.scene}>
            <Text style={styles.label}>{props.cause}</Text>
            <SessionStartFailureBanner notice={notice} retry={{ run: noop, busy: false }}
                {...(props.cause === 'plugin' ? { managePlugin: noop } : {})}
                {...(props.cause === 'model' ? { chooseModel: noop } : {})}
                {...(props.cause === 'blocked' ? { signIn: noop } : {})} />
        </View>
    );
}

const ALL: readonly SessionStartFailureSpecimenCause[] = ['retry', 'blocked', 'plugin', 'model', 'computer', 'attachment', 'attachmentOnMessage'];

export function SessionStartFailureSpecimen(props: Readonly<{ cause: SessionStartFailureSpecimenCause | 'all' }>) {
    const causes = props.cause === 'all' ? ALL : [props.cause];
    return (
        <ScrollView testID="session-start-failure-specimen" style={styles.root} contentContainerStyle={styles.content}>
            {causes.map(cause => <Scene key={cause} cause={cause} />)}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s24, gap: theme.space.s24 },
    scene: { gap: theme.space.s8 },
    label: { ...Typography.variant('meta'), color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16 },
}));
