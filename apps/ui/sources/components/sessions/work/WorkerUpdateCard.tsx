import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { classifyWorkerUpdateEventV1, type WorkerDeliverableReferenceV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { FollowDeliveryProjectionV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import type { WorkerUpdateFollowMatchV1 } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { executeSessionFollowAction } from '@/sync/api/session/sessionFollowApi';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX, HappierWorkUpdateCard, type HappierWorkUpdateCardFact, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { workTextStyle } from '@/components/work/workTextStyle';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useCurrentWorkerUpdate } from '@/components/sessions/transcript/source/useCurrentWorkerUpdate';
import { useTranscriptWorkflowRunAnswer } from '@/components/sessions/transcript/source/TranscriptWorkflowRunAnswer';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { describeWorkKind, WORKER_KIND_GLYPHS } from './workerKindGlyphs';
import { Text } from '@/components/ui/text/Text';
import { describeWorkerUpdateHeadline, isContentFreeWorkerUpdateHeadline, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { presentExecutionRunFailure, presentSessionRuntimeIssue, readUnexplainedTurnReason, readUnreadableRunAnswer } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readableRuntimeIssue } from '@/components/sessions/presentation/visitorRuntimeIssue';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useActiveServerAccountScope, useSessionDisplayNameSource, useWorkflowRun } from '@/sync/domains/state/storage';
import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { t } from '@/text';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { StructuredFindText, useStructuredFindState, type StructuredFindTextBlock } from '@/components/sessions/transcript/structured/structuredFindText';
import { useOptionalDetailsTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { SessionPendingPromptCards } from '@/components/tools/shell/permissions/SessionPendingPromptCards';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { WorkflowRunReview } from '@/components/workflows/run/WorkflowRunReview';
import { describeKnownWorkflowRunFailure } from '@/components/workflows/presentation/workflowProblemPresentation';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useDeviceType } from '@/utils/platform/responsive';
import { createSessionPeekDetailsTab } from './createSessionPeekDetailsTab';
import { readWorkerResult } from './readWorkerResult';
import { useSessionWorkSources } from './sessionWorkSources';

const MARK_SIZE = HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX;

function workerUpdateFallbackTitle(update: WorkerUpdateV1): string {
    return isContentFreeWorkerUpdateHeadline(update) ? describeWorkKind(update.workerKind) : update.headline;
}

function buildWorkerUpdateDisplayText(update: WorkerUpdateV1, options: Readonly<{ title?: string; at?: number; canInspect?: boolean; stateWord?: string }> = {}) {
    const age = options.at === undefined ? '' : formatShortRelativeTime(options.at);
    const kind = describeWorkKind(update.workerKind);
    const engine = update.engine;
    const engineLabel = engine ? resolveExecutionRunBackendLabel({ kind: 'backend', backendId: engine.agentId }) ?? engine.agentId : null;
    // A failed worker's result that carries its runtime issue is that failure, not a result: the shared
    // presenter says it once, as one line, and keeps the raw text for Details.
    const preview = update.runtimeIssueV1?.sanitizedPreview;
    const unreadableAnswer = update.workerKind === 'execution_run' && !isEmbedWindowContext()
        ? readUnreadableRunAnswer(update.executionRunOutcome?.error) : null;
    const resultIsFailure = Boolean(update.runtimeIssueV1 && update.result
        && (update.result === unreadableAnswer || update.result === update.runtimeIssueV1.code || update.result === preview || (preview && update.result.includes(preview))));
    // A Run worker is run again, never restarted as a Session; a Session worker is a Session the person can restart.
    const runtimeIssue = update.runtimeIssueV1 && readableRuntimeIssue(update.runtimeIssueV1);
    const issue = presentSessionRuntimeIssue(runtimeIssue, {
        sessionRestart: update.workerKind === 'session' ? undefined : 'unavailable',
        ...(resultIsFailure && runtimeIssue === update.runtimeIssueV1 ? { failureText: update.result } : {}),
    });
    // A Run says here what its own page says; a Session worker, the Agent's reason where it carries one.
    const reason = !runtimeIssue ? null : update.workerKind === 'execution_run'
        ? presentExecutionRunFailure({ code: runtimeIssue.code, runtimeIssueV1: runtimeIssue }, engineLabel)?.message ?? null
        : readUnexplainedTurnReason(issue, runtimeIssue);
    // A report without a reason: none was recorded, or it left out one that the Run's own page may show.
    const withoutReason = issue.unexplained && (reason === null || reason === issue.summary)
        ? issue.details === runtimeIssue?.code ? t('approvals.failureNoReason')
            : update.workerKind === 'execution_run' && options.canInspect ? t('runs.runDetails.openForDetails') : null
        : null;
    const issueText = unreadableAnswer ?? (withoutReason ? `${issue.summary} ${withoutReason}` : reason ?? issue.summary);
    const event = classifyWorkerUpdateEventV1(update);
    const workflowEvent = update.workerKind === 'workflow_run' ? event : null;
    const workflowProblem = !resultIsFailure && update.result && (workflowEvent === 'failed_or_stopped' || workflowEvent === 'needs_you')
        ? describeKnownWorkflowRunFailure(update.result) : null;
    const title = options.title ?? workerUpdateFallbackTitle(update);
    // What a failed worker left behind can be the raw cause; a visitor reads only that it failed.
    const hidesCause = isEmbedWindowContext() && (runtimeIssue !== undefined || event === 'failed_or_stopped' || workflowProblem !== null);
    const result = resultIsFailure || workflowProblem || hidesCause ? null : readWorkerResult(update);
    return {
        title,
        state: describeWorkerUpdateHeadline(update, { title, stateWord: options.stateWord }),
        // A Run named by its kind does not say the kind again beside the state word.
        kind: joinHappierFacts(title === kind ? null : kind, age),
        result: result?.text,
        reviewId: result?.reviewId ?? null,
        deviations: update.deviations,
        nextStep: update.nextStep,
        issue: hidesCause ? runtimeIssue ? issueText : null : workflowProblem?.message ?? (!resultIsFailure && issueText === update.result ? null : issueText),
        technicalLines: hidesCause ? [] : workflowProblem && update.result ? [{ key: 'output', label: t('toolView.output'), value: update.result }] : issue.technicalLines,
        reset: issue.reset,
        engine: engineLabel ? joinHappierFacts(engineLabel, engine?.modelId) : null,
        truncated: update.truncated ? t('sessionWork.workerUpdate.truncated') : null,
        inspect: options.canInspect ? (update.transcriptPointer?.kind === 'session' ? t('runs.openSession') : t('runs.openRun')) : null,
    };
}

/** What the worker wrote, in its own Markdown; every other field is a plain sentence of ours. */
const MARKDOWN_FIELDS: ReadonlySet<string> = new Set(['result', 'deviations', 'nextStep']);

/** Historical completion rows consume the same human fields as the actual shared worker card. */
export function projectWorkerUpdateFindText(update: WorkerUpdateV1, options: Readonly<{ title?: string; at?: number; canInspect?: boolean }> = {}): readonly StructuredFindTextBlock[] {
    const content = buildWorkerUpdateDisplayText(update, options);
    return Object.entries(content).flatMap(([field, text]) => field !== 'inspect' && field !== 'technicalLines' && field !== 'reviewId' && typeof text === 'string' && text
        ? [{ id: `structured-worker-${field}`, text, ...(MARKDOWN_FIELDS.has(field) ? { format: 'markdown' as const } : {}) }] : []);
}

/** A session worker is named by its own title when this device knows it; a run by the name its Session gave it, else its producer's headline. */
function useWorkerTitle(update: WorkerUpdateV1, serverId: string | null | undefined, runName?: string): string {
    const source = useSessionDisplayNameSource(update.workerKind === 'session' ? update.workerId : '', serverId);
    return update.workerKind === 'session' && source ? sessionDisplayTitle(source, serverId) : runName || workerUpdateFallbackTitle(update);
}

const WorkerMark = React.memo(function WorkerMark(props: Readonly<{ update: WorkerUpdateV1 }>) {
    const { theme } = useUnistyles();
    const agentId = props.update.workerKind === 'workflow_run' ? null : props.update.engine?.agentId ?? null;
    if (agentId && hasAgentIconMark(agentId, theme)) return <AgentIcon agentId={agentId} size={MARK_SIZE} />;
    return <Icon name={WORKER_KIND_GLYPHS[props.update.workerKind]} size={MARK_SIZE} color={theme.colors.text.secondary} />;
});

/** Closed rows do no reads. File destinations own their reads; inline Artifacts recheck access. */
function WorkerDeliverable(props: Readonly<{
    reference: WorkerDeliverableReferenceV1;
    index: number;
    serverId: string | null | undefined;
    enabled: boolean;
}>) {
    const transcriptSource = useSessionTranscriptSource();
    const [preview, setPreview] = React.useState<Readonly<{ title: string; body: string }> | null>(null);
    const [unavailable, setUnavailable] = React.useState(false);
    const reference = props.reference;
    const operation = React.useRef<Readonly<{ controller: AbortController; dispose: () => void }> | null>(null);
    React.useEffect(() => () => {
        operation.current?.controller.abort();
        operation.current?.dispose();
    }, []);
    const open = async () => {
        operation.current?.controller.abort();
        operation.current?.dispose();
        operation.current = null;
        setPreview(null);
        if (preview) return;
        setUnavailable(false);
        const controller = new AbortController();
        operation.current = { controller, dispose: () => {} };
        let context: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>> | null = null;
        let keepPreview = false;
        try {
            if (!props.enabled || !props.serverId) throw new Error('content_unavailable');
            if (reference.kind === 'pull_request' || reference.kind === 'preview_url') {
                const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');
                if (!await requestOpenExternalUrl(reference.url, { serverId: props.serverId, signal: controller.signal })) {
                    setUnavailable(!controller.signal.aborted);
                }
                return;
            }
            if (reference.kind === 'check_outcome') return;
            if (reference.kind === 'workspace_file') {
                if (!transcriptSource.navigate) throw new Error('content_unavailable');
                // The existing Home-qualified file route owns hydration, access and file failures.
                transcriptSource.navigate(buildScopedSessionRouteHref({
                    sessionId: reference.sessionId, serverId: props.serverId,
                    suffix: '/file', query: { path: reference.path },
                }));
                return;
            }
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            context = await captureLazyActionAccountContext(props.serverId, controller.signal);
            const retirement = context.accountLifetime.onRetire(() => {
                if (!controller.signal.aborted) { setPreview(null); setUnavailable(true); }
            });
            operation.current = { controller, dispose: () => { retirement.dispose(); context?.dispose(); } };
            const artifact = await context.fetchArtifact(reference.artifactId);
            if (!artifact?.isDecrypted || (artifact.body !== null && typeof artifact.body !== 'string')) throw new Error('content_unavailable');
            context.assertCurrent();
            setPreview({ title: artifact.title ?? t('artifacts.untitled'), body: artifact.body ?? '' });
            keepPreview = true;
        } catch {
            if (!controller.signal.aborted) { setPreview(null); setUnavailable(true); }
        } finally {
            if (!keepPreview && operation.current?.controller === controller) {
                operation.current.dispose();
                operation.current = null;
            }
        }
    };
    if (reference.kind === 'check_outcome') {
        const label = reference.outcome === 'passed'
            ? t('workflows.triggers.checks.passed', { workflow: reference.name })
            : joinHappierFacts(reference.name, t(`workflows.runState.${reference.outcome}`));
        return <Text testID={`worker-deliverable:${props.index}`} style={styles.fact}>{label}</Text>;
    }
    const label = reference.kind === 'workspace_file' ? reference.path
        : 'url' in reference ? reference.url : preview?.title ?? t('artifacts.untitled');
    return <View style={styles.deliverable}>
        <RoundButton testID={`worker-deliverable:${props.index}`} size="small" display="inverted"
            title={label} titleNumberOfLines="complete" action={open} disabled={!props.enabled}
            expanded={preview !== null} />
        {unavailable || !props.enabled ? <Text testID="worker-deliverable-unavailable" style={styles.fact}>{t('common.unavailable')}</Text> : null}
        {preview ? <MarkdownView testID="worker-deliverable-preview" markdown={preview.body} selectable /> : null}
    </View>;
}

/**
 * A worker Session's waiting requests on its needs-you card (ORC S-1, lab `cards-T1`: "Deny · Allow
 * for this session · Allow once"): the real request cards, decided through that Session's own approval
 * custody — the same owner the composer, the peek and the Inbox answer through. Mounted only on a
 * current eligible card, so historical reports do not subscribe to or display later requests;
 * once it is answered anywhere, it leaves the current card.
 */
const WorkerUpdateAnswers = React.memo(function WorkerUpdateAnswers(props: Readonly<{ address: SessionAddress }>) {
    const { session, prompts } = useSessionPendingPrompts(props.address);
    if (!session || !prompts) return null;
    return (
        <View testID="worker-update-answers" style={styles.answers}>
            <WorkerPendingPrompts testID="worker-update-prompts" address={props.address} session={session} prompts={prompts} />
        </View>
    );
});

/**
 * A worker's waiting requests drawn where its lead shows it (a transcript card, Work › Needs you): the request,
 * its navigation and its custody are the worker's, whatever surface the card sits on.
 */
export function WorkerPendingPrompts(props: Readonly<{
    testID: string;
    address: SessionAddress;
    session: NonNullable<ReturnType<typeof useSessionPendingPrompts>['session']>;
    prompts: NonNullable<ReturnType<typeof useSessionPendingPrompts>['prompts']>;
}>) {
    return (
        <AppSessionTranscriptSourceProvider sessionId={props.address.sessionId} serverId={props.address.serverId}>
            <SessionPendingPromptCards
                testID={props.testID}
                sessionId={props.address.sessionId}
                serverId={props.address.serverId}
                session={props.session}
                permissions={props.prompts.permissions}
                userActions={props.prompts.userActions}
                chrome="inline"
            />
        </AppSessionTranscriptSourceProvider>
    );
}

/** Peek, mounted only where a pane host exists: it opens the worker in the lead's Details pane. */
function WorkerUpdatePeekAction(props: Readonly<{ sessionId: string; title: string }>) {
    const transcriptSource = useSessionTranscriptSource();
    const paneScopeId = useDestinationPaneScopeId(createSessionPaneScopeId(transcriptSource.sessionId, transcriptSource.serverId));
    const openDetailsTab = useOptionalDetailsTabOpener(paneScopeId);
    const peek = React.useCallback(
        () => openDetailsTab?.(createSessionPeekDetailsTab({ sessionId: props.sessionId, title: props.title }), { intent: 'preview' }),
        [openDetailsTab, props.sessionId, props.title],
    );
    return <RoundButton testID="worker-update-peek" size="small" display="inverted" title={t('sessionWork.workerUpdate.peek')} onPress={peek} />;
}

/** Which of the worker's updates a Mute silences for this receiver: the session itself, or the run. */
function readWorkerMuteScope(update: WorkerUpdateV1): FollowDeliveryMuteScopeV1 | null {
    if (update.workerKind === 'session') return { kind: 'sender_session', sessionId: update.workerId };
    if (update.workerKind === 'workflow_run') return { kind: 'source', source: { kind: 'workflow_run', runId: update.workerId } };
    const pointer = update.transcriptPointer;
    return pointer?.kind === 'execution_run'
        ? { kind: 'source', source: { kind: 'execution_run', sessionId: pointer.sessionId, runId: pointer.runId } } : null;
}

/**
 * The receiver's Mute (A10): this session stops hearing from the worker, through the Follow
 * family's mute Action, with Undo while the card is in view. Nothing is read to draw it.
 */
function WorkerUpdateMuteAction(props: Readonly<{ receiverSessionId: string; serverId: string; scope: FollowDeliveryMuteScopeV1 }>) {
    const [state, setState] = React.useState<'idle' | 'busy' | 'muted' | 'failed'>('idle');
    const change = (actionId: 'session.delivery.mute.set' | 'session.delivery.mute.remove') => {
        setState('busy');
        fireAndForget(executeSessionFollowAction({
            actionId,
            input: { receiver: { kind: 'session', sessionId: props.receiverSessionId }, scope: props.scope },
            serverId: props.serverId,
        }).then((result) => setState(result.kind === 'ok'
                ? (actionId === 'session.delivery.mute.set' ? 'muted' : 'idle') : 'failed'),
            () => setState('failed')), { tag: `WorkerUpdateMuteAction.${actionId}` });
    };
    if (state === 'muted') {
        return <View style={styles.muted}>
            <Text testID="worker-update-muted" style={styles.fact}>{t('sessionWork.workerUpdate.muted')}</Text>
            <RoundButton testID="worker-update-unmute" size="small" display="inverted" title={t('sessionWork.workerUpdate.unmute')}
                onPress={() => change('session.delivery.mute.remove')} />
        </View>;
    }
    return <RoundButton testID="worker-update-mute" size="small" display="inverted"
        title={state === 'failed' ? t('sessionWork.workerUpdate.muteFailed') : t('sessionWork.workerUpdate.mute')}
        loading={state === 'busy'} disabled={state === 'busy'} onPress={() => change('session.delivery.mute.set')} />;
}


const FOLLOW_STATUS_KEY = {
    queued: 'sessionWork.workerFollow.queued',
    next_turn: 'sessionWork.workerFollow.nextTurn',
    woke: 'sessionWork.workerFollow.woke',
    answered: 'sessionWork.workerFollow.answered',
} as const;
const FOLLOW_REASON_KEY = {
    held: 'sessionWork.workerFollow.held',
    offline: 'sessionWork.workerFollow.offline',
    archived: 'sessionWork.workerFollow.archived',
    locked: 'sessionWork.workerFollow.locked',
    muted: 'sessionWork.workerFollow.muted',
    unavailable: 'sessionWork.workerFollow.unavailable',
    check_in: 'sessionWork.workerFollow.checkIn',
    exchange_stopped: 'sessionWork.workerFollow.exchangeStopped',
} as const;

/** "Your worker · Next turn": the routes that matched, then the delivery the receiver accepted. */
export function describeWorkerFollowLine(
    matches: readonly WorkerUpdateFollowMatchV1[] | undefined,
    delivery: FollowDeliveryProjectionV1 | undefined,
): string | null {
    const why = [...new Set((matches ?? []).map((match) => match.kind === 'rule'
        ? t('sessionWork.workerFollow.rule')
        : match.relation === 'manager' ? t('sessionWork.workerFollow.manager') : t('sessionWork.workerFollow.follower')))];
    const how = delivery?.reason ? t(FOLLOW_REASON_KEY[delivery.reason])
        : delivery?.status ? t(FOLLOW_STATUS_KEY[delivery.status]) : null;
    const parts = [...why, ...(how ? [how] : [])];
    return parts.length > 0 ? parts.join(' · ') : null;
}


/**
 * One transcript card for host worker updates and retained historical completions (ORC §3.2, lab
 * `cards-T1`/`T2`), drawn with the shared Work update card (`HappierWorkUpdateCard`, the frame a
 * plugin's own work draws with): head (mark · worker · state word · kind · age), the result, then a
 * footer of facts and the actions its state calls for.
 *
 * - Healthy updates stay neutral with one quiet way in; the tone owner rings and tints the ones that
 *   need the person or failed.
 * - A worker Session that needs the person carries its waiting requests, answered in place, and a
 *   quiet Peek beside the lead.
 * - A workflow run that needs the person carries the one primary: Review, at the step that waits.
 *
 * Ids never show: the actions carry the pointer.
 */
type WorkerUpdateCardProps = Readonly<{
    update: WorkerUpdateV1;
    /** The admitted Follow routes for this particular event; absent for unrelated run cards. */
    followMatches?: readonly WorkerUpdateFollowMatchV1[];
    /** Exact existing input/batch identities; a caller may join only their own acceptance evidence. */
    followInputLocalId?: string;
    followWakeEventLocalId?: string;
    /** Existing accepted-input/Turn projection for this particular event; null means unknown. */
    delivery?: FollowDeliveryProjectionV1;
    /** Existing transcript row identity; historical or standalone cards do not infer answer ownership. */
    messageId?: string;
    serverId?: string | null;
    navigationEnabled?: boolean;
    /** When the update reached the transcript; drives the head's age. */
    at?: number;
    /** Replaces the result body while retaining the shared head, footer and inspection. */
    children?: React.ReactNode;
    /** Extra footer facts a caller owns (a PR, a review outcome), before the card's own. */
    facts?: React.ReactNode;
}>;

export function WorkerUpdateCard(props: WorkerUpdateCardProps) {
    return props.update.workerKind === 'execution_run' && isContentFreeWorkerUpdateHeadline(props.update)
        ? <NamedRunUpdateCard {...props} /> : <WorkerUpdateCardBody {...props} />;
}

/** A Run whose update names nobody has the name its Session knows it by. Only such a card follows that Session's work. */
function NamedRunUpdateCard(props: WorkerUpdateCardProps) {
    const sources = useSessionWorkSources();
    const pointer = props.update.transcriptPointer;
    const sessionId = pointer?.kind === 'execution_run' ? pointer.sessionId : null;
    const runId = pointer?.kind === 'execution_run' ? pointer.runId : props.update.workerId;
    const runName = sources && (sessionId === null || sources.sessionId === sessionId)
        ? sources.agentActivity.readExecutionRunEntry(runId)?.title : undefined;
    return <WorkerUpdateCardBody {...props} runName={runName} />;
}

const WorkerUpdateCardBody = React.memo(function WorkerUpdateCardBody(props: WorkerUpdateCardProps & Readonly<{ runName?: string }>) {
    const transcriptSource = useSessionTranscriptSource();
    const workTheme = useWorkTheme();
    const deviceType = useDeviceType();
    const { update } = props;
    const find = useStructuredFindState();
    const decorate = (field: string, text: string) => {
        const ranges = find.ranges(`structured-worker-${field}`);
        return ranges?.length ? <FindHighlightedText text={text} ranges={ranges} /> : text;
    };
    const written = (field: string, text: string) => <MarkdownView testID={`worker-update-${field}`} markdown={text} profile="document" textStyle={styles.result}
        findSourceRanges={find.ranges(`structured-worker-${field}`)} findActive={find.findActive} />;
    const engine = update.engine;
    const pointer = update.transcriptPointer;
    const serverId = props.serverId ?? transcriptSource.serverId;
    // The run's own progress and name, when this device already knows the run in its exact Home (the active
    // store holds only the active Account's runs). A stated fact, never a read the card starts.
    const activeScope = useActiveServerAccountScope();
    const runInActiveHome = update.workerKind === 'workflow_run' && activeScope !== null && Boolean(serverId)
        && areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId ?? '');
    const run = useWorkflowRun(runInActiveHome ? update.workerId : null);
    const { canOpen } = useTranscriptWorkflowRunAnswer(pointer?.kind === 'workflow_run' ? pointer.runId : null, run !== null);
    const canInspect = update.canInspect && props.navigationEnabled !== false && transcriptSource.navigate !== null && pointer !== undefined && canOpen;
    const progress = run?.summary ? describeWorkflowRunProgress(run.summary.stepProgress) : null;
    // A run is named by its workflow when this device reads it, so the state word says the outcome once.
    const workerTitle = useWorkerTitle(update, props.serverId, props.runName);
    const title = run?.metadata?.kind === 'available' ? run.metadata.value.title : workerTitle;
    // Transcript order owns currentness: a worker's latest notice asks and answers in place; an
    // earlier one keeps its result and says it needed you, in the past tense and neutral.
    const asksInTranscript = update.workerKind === 'session' && props.messageId !== undefined
        && (update.wake === 'needs_you' || update.ownerState === 'needs_input');
    const current = useCurrentWorkerUpdate(update, asksInTranscript ? props.messageId ?? null : null, serverId);
    const status = resolveWorkStatusTone({ kind: 'worker_update', facts: { update, earlier: asksInTranscript && !current } });
    const content = buildWorkerUpdateDisplayText(update, { title, at: props.at, canInspect, stateWord: status.word });
    const needsYou = status.bucket === 'needs_you';

    const inspect = () => {
        if (!canInspect || !pointer) return;
        if (pointer.kind === 'workflow_run') {
            // The step that waits when the update names it; otherwise the run.
            const route = pointer.invocationRecordId
                ? createWorkflowInvocationRoute(pointer.runId, pointer.invocationRecordId, props.serverId)
                : createWorkflowRunRoute(pointer.runId, props.serverId);
            transcriptSource.navigate?.(route);
            return;
        }
        const href = pointer.kind === 'session'
            ? buildScopedSessionRouteHref({ sessionId: pointer.sessionId, serverId: props.serverId })
            : buildSessionExecutionRunRouteHref({ sessionId: pointer.sessionId, runId: pointer.runId, serverId: props.serverId });
        if (href) transcriptSource.navigate?.(href);
    };

    // Peek: the worker beside the lead, in the lead's own Details pane (lab `session-D`). Offered only
    // where that pane exists: not on a phone (the one way in is the Session itself) and not where the
    // card renders outside a pane host (a run page, a shared transcript).
    const hasPaneHost = useOptionalAppPaneContext(() => true) !== null;
    const peekSessionId = canInspect && needsYou && pointer?.kind === 'session' && deviceType !== 'phone' && hasPaneHost
        ? pointer.sessionId : null;

    // A live transcript row in the receiving session can mute its worker; historical and standalone
    // cards cannot say whose delivery they are.
    const muteScope = props.messageId !== undefined && props.navigationEnabled !== false && transcriptSource.actions !== null
        && Boolean(transcriptSource.sessionId) && Boolean(serverId) ? readWorkerMuteScope(update) : null;
    const answersAddress = needsYou && current && update.workerKind === 'session' && props.navigationEnabled !== false
        ? normalizeSessionAddress(serverId, update.workerId) : null;
    const review = content.reviewId && canInspect && runInActiveHome
        ? <WorkflowRunReview runId={update.workerId} reviewId={content.reviewId} scope={activeScope} enabled workflowTranscript testID="worker-update-review" />
        : null;
    const resultBody = props.children === undefined
        ? (content.result || review ? <>
            {review}
            {content.result ? <ClippedMarkdown testID="worker-update-result" markdownTestID="worker-update-result" markdown={content.result} lines={6} selectable textStyle={styles.result}
                showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')}
                findBlockId="structured-worker-result" /> : null}
        </> : null)
        : props.children;
    const body = resultBody || content.issue || content.deviations || content.nextStep || update.deliverables?.length || answersAddress ? <>
        {resultBody}
        {content.deviations ? written('deviations', content.deviations) : null}
        {content.nextStep ? written('nextStep', content.nextStep) : null}
        {content.issue ? <StructuredFindText blockId="structured-worker-issue" testID="worker-update-issue"
            selectable style={styles.issue} text={content.issue} /> : null}
        {content.issue && content.technicalLines.length ? <TechnicalDetailsDisclosure testID="worker-update-details-toggle"
            title={t('approvals.technicalDetails')} lines={content.technicalLines} /> : null}
        {update.deliverables?.map((reference, index) => <WorkerDeliverable
            key={JSON.stringify([serverId, reference, index])} reference={reference} index={index}
            serverId={serverId} enabled={props.navigationEnabled !== false && Boolean(serverId)} />)}
        {answersAddress ? <WorkerUpdateAnswers address={answersAddress} /> : null}
    </> : null;

    const facts: HappierWorkUpdateCardFact[] = [];
    if (props.facts !== undefined) facts.push({ id: 'caller', label: props.facts });
    if (progress) facts.push({ id: 'progress', label: progress });
    if (content.reset) facts.push({ id: 'reset', label: <StructuredFindText blockId="structured-worker-reset"
        testID="worker-update-reset" style={styles.fact} text={content.reset} /> });
    if (engine) {
        facts.push({ id: 'engine', label: <StructuredFindText blockId="structured-worker-engine" testID="worker-update-engine" numberOfLines={1} style={styles.fact} text={content.engine ?? ''} /> });
    }
    if (content.truncated) {
        facts.push({ id: 'truncated', label: <StructuredFindText blockId="structured-worker-truncated" testID="worker-update-truncated" numberOfLines={1} style={styles.fact} text={content.truncated} /> });
    }

    // Why this card reached this session and how it landed (lab P1 L3): the admitted Follow routes and
    // the accepted-input projection. An unknown delivery says nothing rather than guessing.
    const followLine = describeWorkerFollowLine(props.followMatches, props.delivery);
    if (followLine) {
        facts.push({ id: 'follow', label: <Text testID="worker-update-follow" numberOfLines={1} style={styles.fact}>{followLine}</Text> });
    }

    // One primary at most, and only where the person is the blocker and the card cannot answer in
    // place: a run's review or request is decided on its own page.
    const asksForReview = canInspect && needsYou && update.workerKind === 'workflow_run';
    const actions = !content.inspect ? undefined : asksForReview ? (
        <RoundButton testID="worker-update-action:review" size="small" display="default" title={t('inbox.work.rows.review')} onPress={inspect} />
    ) : (
        <RoundButton testID="worker-update-inspect" size="small"
            display={needsYou && update.workerKind === 'execution_run' ? 'default' : 'inverted'}
            title={decorate('inspect', content.inspect)} onPress={inspect} />
    );

    return (
        <HappierWorkUpdateCard
            testID={`worker-update:${update.workerId}`}
            slotTestIDPrefix="worker-update"
            tone={status.tone}
            theme={workTheme}
            host={WORK_HOST}
            renderSurface={renderWorkUpdateCardSurface}
            mark={<WorkerMark update={update} />}
            title={<StructuredFindText blockId="structured-worker-title" testID="worker-update-title" numberOfLines={1} style={styles.title} text={content.title} />}
            state={<StructuredFindText blockId="structured-worker-state" testID="worker-update-state" numberOfLines={1} style={[styles.word, workStatusWordStyle(status.tone)]} text={content.state} />}
            meta={<StructuredFindText blockId="structured-worker-kind" testID="worker-update-kind" numberOfLines={1} style={styles.kind} text={content.kind} />}
            facts={facts}
            leadingAction={peekSessionId || muteScope ? <>
                {peekSessionId ? <WorkerUpdatePeekAction sessionId={peekSessionId} title={title} /> : null}
                {muteScope && serverId ? <WorkerUpdateMuteAction receiverSessionId={transcriptSource.sessionId} serverId={serverId} scope={muteScope} /> : null}
            </> : undefined}
            actions={actions}
        >{body}</HappierWorkUpdateCard>
    );
});

// The head's text is the shared card's own steps (`HAPPIER_WORK_TEXT`), drawn by the transcript's
// find-aware text so a match in a worker's name or state is marked and revealed.
const styles = StyleSheet.create((theme) => ({
    title: {
        ...workTextStyle('cardTitle'),
        color: theme.colors.text.primary,
    },
    word: {
        ...workTextStyle('cardWord'),
        color: theme.colors.text.secondary,
    },
    kind: {
        ...workTextStyle('cardMeta'),
        color: theme.colors.text.tertiary,
    },
    result: {
        ...Typography.default(),
        color: theme.colors.text.primary,
    },
    // A reason can wrap; it reads at the result's line height.
    issue: {
        ...Typography.default(),
        color: theme.colors.text.primary,
        lineHeight: 21,
    },
    deliverable: {
        alignItems: 'flex-start',
        alignSelf: 'stretch',
        gap: theme.space.s4,
        marginTop: theme.space.s8,
    },
    answers: {
        alignSelf: 'stretch',
        marginTop: theme.space.s8,
    },
    muted: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    fact: {
        ...workTextStyle('cardFact'),
        color: theme.colors.text.secondary,
    },
}));
