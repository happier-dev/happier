import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { classifyWorkerUpdateEventV1, type WorkerDeliverableReferenceV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { isTerminalAgentActivityStatus } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';
import type { FollowDeliveryProjectionV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import type { WorkerUpdateFollowMatchV1 } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { ConfiguredSessionAgentTitle, isConfiguredAcpRunner, isConfiguredAcpStartSignInFailure } from '@/components/sessions/presentation/ConfiguredSessionAgentTitle';
import { useSessionDeliveryMute } from '@/components/sessions/follow/useSessionDeliveryMute';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX, HappierWorkUpdateCard, type HappierWorkUpdateCardFact, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { workTextStyle } from '@/components/work/workTextStyle';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptFileLinks } from '@/components/sessions/transcript/useTranscriptFileLinks';
import { useCurrentWorkerUpdate } from '@/components/sessions/transcript/source/useCurrentWorkerUpdate';
import { useTranscriptWorkflowRunAnswer } from '@/components/sessions/transcript/source/TranscriptWorkflowRunAnswer';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
    usePluginSurfaceDestinationNavigationBinding,
    type PluginSurfaceDestinationNavigationBinding,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { projectPluginUiOpenSurfaceFailureCauseV1, type PluginUiOpenSurfaceRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useArtifactOpener } from '@/components/artifacts/useArtifactOpener';
import type { UnkeptStepFile } from '@/components/results/returnedResult';
import { ReturnedResults, type ReturnedResultsItem } from '@/components/results/ReturnedResults';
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
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useSessionDisplayNameSource, useSessionListRowSelector, useSessionWorkspacePath, useWorkflowRun } from '@/sync/domains/state/storage';
import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { t } from '@/text';
import { findKnownModelName } from '@/sync/domains/models/knownModelName';
import { deriveTranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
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
import { ExperimentRunSummary } from '@/components/experiments/ExperimentRunSummary';
import { WorkflowRunReview } from '@/components/workflows/run/WorkflowRunReview';
import { describeKnownWorkflowRunFailure } from '@/components/workflows/presentation/workflowProblemPresentation';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useDeviceType } from '@/utils/platform/responsive';
import { createSessionPeekDetailsTab } from './createSessionPeekDetailsTab';
import { workerUpdateFallbackTitle } from './workerUpdateTitle';
import { isWorkerResultFailure, readWorkerResult } from './readWorkerResult';
import { readWorkReportSessionOutcome, useSessionWorkSources } from './sessionWorkSources';
import { resolveAgentActivityEntryStatus } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';
import type { WorkItem } from './workProjection';

const MARK_SIZE = HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX;

function usesConfiguredSessionEngine(update: WorkerUpdateV1): boolean {
    return update.workerKind === 'session' && !update.engine?.modelId && isConfiguredAcpRunner(update.engine?.agentId);
}

function buildWorkerUpdateDisplayText(update: WorkerUpdateV1, options: Readonly<{
    title?: string; at?: number; canInspect?: boolean; stateWord?: string; configuredAgentTitle?: string; settledQuietNotice?: boolean;
}> = {}) {
    const age = options.at === undefined ? '' : formatShortRelativeTime(options.at);
    const kind = describeWorkKind(update.workerKind);
    const engine = update.engine;
    // A Session follow report only carries the shared runner identity for configured Agents.
    const engineLabel = options.configuredAgentTitle
        ?? (engine && !usesConfiguredSessionEngine(update) ? resolveAgentCatalogTitle(engine.agentId) : null);
    const model = engine?.modelId ? findKnownModelName({ agentId: engine.agentId, agentTargetKey: engine.agentId, modelId: engine.modelId, serverId: null }) ?? engine.modelId : null;
    // A failed worker's result that carries its runtime issue is that failure, not a result: the shared
    // presenter says it once, as one line, and keeps the raw text for Details.
    const unreadableAnswer = update.workerKind === 'execution_run' && !isEmbedWindowContext()
        ? readUnreadableRunAnswer(update.executionRunOutcome?.error) : null;
    const resultIsFailure = isWorkerResultFailure(update, unreadableAnswer);
    // A Run worker is run again, never restarted as a Session; a Session worker is a Session the person can restart.
    const runtimeIssue = update.runtimeIssueV1 && readableRuntimeIssue(update.runtimeIssueV1);
    const issue = presentSessionRuntimeIssue(runtimeIssue, {
        sessionRestart: update.workerKind === 'session' ? undefined : 'unavailable',
        configuredAgentTitle: options.configuredAgentTitle,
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
    const result = options.settledQuietNotice || resultIsFailure || workflowProblem || hidesCause ? null : readWorkerResult(update);
    return {
        title,
        state: options.settledQuietNotice && options.stateWord ? options.stateWord : describeWorkerUpdateHeadline(update, { title, stateWord: options.stateWord }),
        // A Run named by its kind does not say the kind again beside the state word.
        kind: joinHappierFacts(title === kind ? null : kind, age),
        result: result?.format === 'plain' ? undefined : result?.text,
        quietResult: result?.format === 'plain' ? result.text : undefined,
        reviewId: result?.reviewId ?? null,
        deviations: update.deviations,
        nextStep: update.nextStep,
        issue: hidesCause ? runtimeIssue ? issueText : null : workflowProblem?.message ?? (!resultIsFailure && issueText === update.result ? null : issueText),
        technicalLines: hidesCause ? [] : workflowProblem && update.result ? [{ key: 'output', label: t('toolView.output'), value: update.result }] : issue.technicalLines,
        reset: issue.reset,
        engine: engineLabel ? joinHappierFacts(engineLabel, model) : null,
        truncated: update.truncated ? t('sessionWork.workerUpdate.truncated') : null,
        inspect: options.canInspect ? (update.transcriptPointer?.kind === 'session' ? t('runs.openSession') : t('runs.openRun')) : null,
    };
}

/** What the worker wrote, in its own Markdown; every other field is a plain sentence of ours. */
const MARKDOWN_FIELDS: ReadonlySet<string> = new Set(['result', 'deviations', 'nextStep']);

/** What the worker wrote beside its result, as `WorkerReportNotes` draws it. */
export function projectWorkerReportNotesFindText(notes: Pick<WorkerUpdateV1, 'deviations' | 'nextStep'>): readonly StructuredFindTextBlock[] {
    return (['deviations', 'nextStep'] as const).flatMap(field => notes[field] ? [{ id: `structured-worker-${field}`, text: notes[field], format: 'markdown' as const }] : []);
}

/** Historical completion rows consume the same human fields as the actual shared worker card. */
export function projectWorkerUpdateFindText(update: WorkerUpdateV1, options: Readonly<{ title?: string; at?: number; canInspect?: boolean }> = {}): readonly StructuredFindTextBlock[] {
    const content = buildWorkerUpdateDisplayText(update, options);
    return Object.entries(content).flatMap(([field, text]) => field !== 'inspect' && field !== 'technicalLines' && field !== 'reviewId' && typeof text === 'string' && text
        ? [{ id: `structured-worker-${field}`, text, ...(MARKDOWN_FIELDS.has(field) ? { format: 'markdown' as const } : {}) }] : []);
}

/** A session worker is named by its own title when this device knows it; a run by the name its Session gave it, else its producer's headline. */
function useWorkerTitle(update: WorkerUpdateV1, serverId: string | null, app: boolean, runName?: string): string {
    const sessionId = update.workerKind === 'session' ? update.workerId : '';
    const address = app ? normalizeSessionAddress(serverId, sessionId) : null;
    useSessionContentDemand(address ? [address] : [], { tag: 'transcript.readWorkerTitle', hydrate: 'unsettled', contentDemand: 'list-display' });
    const source = useSessionDisplayNameSource(sessionId, serverId);
    return update.workerKind === 'session' && source ? sessionDisplayTitle(source, serverId) : runName || workerUpdateFallbackTitle(update);
}

const WorkerMark = React.memo(function WorkerMark(props: Readonly<{ update: WorkerUpdateV1 }>) {
    const { theme } = useUnistyles();
    const agentId = props.update.workerKind === 'workflow_run' ? null : props.update.engine?.agentId ?? null;
    if (agentId && hasAgentIconMark(agentId, theme)) return <AgentIcon agentId={agentId} size={MARK_SIZE} />;
    return <Icon name={WORKER_KIND_GLYPHS[props.update.workerKind]} size={MARK_SIZE} color={theme.colors.text.secondary} />;
});

/** Why it didn't open, in the App's words for that refusal. */
async function describeOpenRefusal(failure: Extract<ActionExecuteResult, { ok: false }>): Promise<Readonly<{ reason: string }>> {
    const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    return { reason: resolveActionExecutionFailureMessage(failure, t('common.unavailable')) ?? t('common.unavailable') };
}

async function openDestination(navigation: PluginSurfaceDestinationNavigationBinding, scope: ServerAccountScope,
    request: PluginUiOpenSurfaceRequestV1): Promise<true | Readonly<{ reason: string }>> {
    const opened = await navigation.openSurface(request, scope);
    return opened.ok || describeOpenRefusal({ ok: false, errorCode: opened.code, error: opened.reason,
        failureCause: projectPluginUiOpenSurfaceFailureCauseV1(opened.reason) });
}

/** Opening is a press: the destination owns its read, its access and its failures. False: there was nothing to open. */
async function openDeliverable(reference: WorkerDeliverableReferenceV1, serverId: string, navigate: ((href: string) => void) | null,
    openArtifact: ReturnType<typeof useArtifactOpener>,
    navigation: PluginSurfaceDestinationNavigationBinding | null,
    scope: ServerAccountScope | null): Promise<boolean | Readonly<{ reason: string }>> {
    switch (reference.kind) {
        case 'pull_request':
        case 'preview_url': {
            const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');
            return requestOpenExternalUrl(reference.url, { serverId });
        }
        case 'source_item': {
            const { address } = reference;
            if (address.kind === 'plugin') {
                if (!scope || !navigation) return false;
                return openDestination(navigation, scope, address.open);
            }
            if (scope && navigation) {
                const [{ createFrontDoorActionExecute }, triage] = await Promise.all([
                    import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'), import('@happier-dev/triage-protocol/v1'),
                ]);
                const resolved = await createFrontDoorActionExecute()(ACTION_INVOKE_ACTION_ID_V1, {
                    action: triage.TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1,
                    input: { v: 1, kind: 'conversationAmongLinks', links: [{ url: address.url }] },
                }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: scope.accountId })
                    .catch(() => null);
                if (resolved?.ok) {
                    const result = triage.TriageResolveResourceActionResultV1Schema.safeParse(resolved.result);
                    if (result.success && result.data.kind === 'resolved') {
                        const { pluginId, localId, subPath } = triage.buildTriageEntryPageV1(result.data.entryRef);
                        return openDestination(navigation, scope, { destination: { pluginId, localId }, subPath });
                    }
                }
            }
            const { requestOpenExternalUrlResult } = await import('@/utils/url/requestOpenExternalUrl');
            const opened = await requestOpenExternalUrlResult(address.url, { serverId, expectedAccountId: scope?.accountId });
            if (!opened.ok) return describeOpenRefusal(opened);
            return typeof opened.result === 'object' && opened.result !== null
                && 'status' in opened.result && opened.result.status === 'opened';
        }
        case 'workspace_file':
            navigate?.(buildScopedSessionRouteHref({ sessionId: reference.sessionId, serverId, suffix: '/file', query: { path: reference.path } }));
            return navigate !== null;
        case 'artifact':
        case 'screenshot':
            // The version that came back, also after somebody has changed the entry.
            return openArtifact({ artifactId: reference.artifactId, bodyVersion: reference.bodyVersion }, 'title' in reference ? reference.title : undefined);
        case 'check_outcome': return false;
    }
}

/**
 * Whether this person may open the worker's Session: they can read it, or the lead is theirs and only this device hasn't
 * loaded the worker yet. A reader of the lead alone, and a lead that is still loading, offer no way in.
 */
export function useCanOpenWorkerSession(sessionId: string | null, leadSessionId: string, serverId: string | null | undefined): boolean {
    // A Run in the Session being read needs no second right.
    const elsewhere = sessionId !== null && sessionId !== leadSessionId;
    const worker = useSessionDisplayNameSource(elsewhere ? sessionId : '', serverId);
    const lead = useSessionDisplayNameSource(elsewhere ? leadSessionId : '', serverId);
    return !elsewhere || lead?.access?.level === 'owner'
        || deriveTranscriptInteraction({ kind: 'session', access: worker?.access }).canOpenFiles === true;
}

type WorkerFileLinks = Pick<React.ComponentProps<typeof MarkdownView>, 'workspaceFileLinks' | 'onLinkPress'>;

/**
 * The files a worker names lie on its own Session's computer and in its folder, so they open there, through the
 * opener its chat uses. Where this person can't open that Session's files, a path stays text.
 */
function useWorkerFileLinks(sessionId: string | null, serverId: string | null | undefined): WorkerFileLinks {
    const session = useSessionDisplayNameSource(sessionId ?? '', serverId);
    const workspacePath = useSessionWorkspacePath(sessionId, serverId);
    const { canOpen, onMarkdownLinkPress } = useTranscriptFileLinks({
        sessionId: sessionId ?? '', serverId, workspacePath, homeDir: session?.metadata?.homeDir ?? undefined,
        canOpenFiles: workspacePath !== null && deriveTranscriptInteraction({ kind: 'session', access: session?.access }).canOpenFiles === true,
    });
    return { workspaceFileLinks: canOpen, onLinkPress: canOpen ? onMarkdownLinkPress : undefined };
}

/** What the worker wrote beside its result, in its own Markdown. */
export function WorkerReportNotes({ deviations, nextStep, fileLinks }: Pick<WorkerUpdateV1, 'deviations' | 'nextStep'> & Readonly<{ fileLinks?: WorkerFileLinks }>) {
    const find = useStructuredFindState();
    const written = (field: string, text: string) => <MarkdownView testID={`worker-update-${field}`} markdown={text} profile="document" textStyle={styles.result} {...fileLinks}
        findSourceRanges={find.ranges(`structured-worker-${field}`)} findActive={find.findActive} />;
    return <>
        {deviations ? written('deviations', deviations) : null}
        {nextStep ? written('nextStep', nextStep) : null}
    </>;
}

export function WorkerDeliverables(props: Readonly<{ deliverables: readonly WorkerDeliverableReferenceV1[]; serverId: string | null | undefined; enabled: boolean; stepFile?: UnkeptStepFile; pictures?: false }>) {
    const { navigate, sessionId } = useSessionTranscriptSource();
    const { deliverables, serverId, enabled, stepFile } = props;
    const openArtifact = useArtifactOpener({ sessionId, serverId: serverId ?? null, navigate });
    const navigation = usePluginSurfaceDestinationNavigationBinding();
    const needsScope = enabled && navigation !== null && deliverables.some(ref => ref.kind === 'source_item');
    const { binding } = useServerCredentialAccountScopeBinding(needsScope ? serverId : null);
    const projection = navigation?.projection;
    const items = React.useMemo(() => deliverables.map((reference, index): ReturnedResultsItem => {
        const address = reference.kind === 'source_item' ? reference.address : null;
        const pluginId = address?.kind === 'plugin' ? address.open.destination.pluginId : null;
        const sourceName = pluginId && binding ? projection?.installedPackagesById[pluginId]?.displayName : undefined;
        const opens = enabled && serverId && (address?.kind === 'plugin'
            ? Boolean(binding && navigation)
            : address?.kind === 'url' || 'url' in reference || navigate !== null);
        return { key: `${serverId}:${index}`, testID: `worker-deliverable:${index}`, reference, stepFile, sourceName,
            ...(opens ? { onOpen: () => address && binding && !binding.isCurrent()
                ? false : openDeliverable(reference, serverId, navigate, openArtifact, navigation, binding?.scope ?? null) } : {}) };
    }), [binding, deliverables, enabled, navigate, navigation, openArtifact, projection, serverId, stepFile]);
    return <ReturnedResults testID="worker-deliverables" items={items} serverId={serverId} pictures={props.pictures} />;
}

/**
 * A worker Session's waiting requests on its needs-you card (ORC S-1, lab `cards-T1`: "Deny · Allow
 * for this session · Allow once"): the real request cards, decided through that Session's own approval
 * custody — the same owner the composer, the peek and the Inbox answer through. Mounted only on a
 * current eligible card, so historical reports do not subscribe to or display later requests;
 * once it is answered anywhere, it leaves the current card.
 */
const WorkerUpdateAnswers = React.memo(function WorkerUpdateAnswers({ address }: Readonly<{ address: SessionAddress }>) {
    const { serverId, sessionId } = address;
    const reports = React.useMemo<readonly Pick<WorkItem, 'open'>[]>(() => [
        { open: { kind: 'session', sessionId } },
    ], [sessionId]);
    useWorkReportContentDemand(reports, serverId, true, true);
    const { session, prompts } = useSessionPendingPrompts(address);
    if (!session || !prompts) return null;
    return (
        <View testID="worker-update-answers" style={styles.answers}>
            <WorkerPendingPrompts testID="worker-update-prompts" address={address} session={session} prompts={prompts} />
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
}> & Pick<React.ComponentProps<typeof SessionPendingPromptCards>, 'questionWaits' | 'questionAnswersInFoot'>) {
    return (
        <AppSessionTranscriptSourceProvider sessionId={props.address.sessionId} serverId={props.address.serverId}>
            <SessionPendingPromptCards
                testID={props.testID}
                sessionId={props.address.sessionId}
                serverId={props.address.serverId}
                session={props.session}
                permissions={props.prompts.permissions}
                userActions={props.prompts.userActions}
                questionWaits={props.questionWaits}
                questionAnswersInFoot={props.questionAnswersInFoot}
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

function WorkerUpdateMuteAction(props: Readonly<{ receiverSessionId: string; serverId: string; scope: FollowDeliveryMuteScopeV1 }>) {
    const { state, change } = useSessionDeliveryMute(props.serverId, props.receiverSessionId, props.scope);
    if (state === 'muted') {
        return <View style={styles.muted}>
            <Text testID="worker-update-muted" style={styles.fact}>{t('sessionWork.workerUpdate.muted')}</Text>
            <RoundButton testID="worker-update-unmute" size="small" display="inverted" title={t('sessionWork.workerUpdate.unmute')}
                onPress={() => fireAndForget(change(false), { tag: 'WorkerUpdateMuteAction.undo' })} />
        </View>;
    }
    return <RoundButton testID="worker-update-mute" size="small" display="inverted"
        title={state === 'failed' ? t('sessionWork.workerUpdate.muteFailed') : t('sessionWork.workerUpdate.mute')}
        loading={state === 'busy'} disabled={state === 'busy'} onPress={() => fireAndForget(change(true), { tag: 'WorkerUpdateMuteAction.mute' })} />;
}


/** How an experiment ended, in its own words; its result is a record for the Agent that asked. */
function WorkerExperimentEnd(props: Readonly<{ run: React.ComponentProps<typeof ExperimentRunSummary>['run']; title: string }>) {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    return accountLifetime === null ? null
        : <ExperimentRunSummary run={props.run} accountLifetime={accountLifetime} title={props.title} fallback={null} />;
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
    if (usesConfiguredSessionEngine(props.update) || (props.update.workerKind === 'session'
        && isConfiguredAcpStartSignInFailure(props.update.runtimeIssueV1))) {
        return <ConfiguredSessionWorkerUpdateCard {...props} />;
    }
    return props.update.workerKind === 'execution_run'
        && (isContentFreeWorkerUpdateHeadline(props.update) || (props.messageId !== undefined && props.update.wake === 'quiet'))
        ? <RunUpdateCard {...props} /> : <WorkerUpdateCardBody {...props} />;
}

function RunUpdateCard(props: WorkerUpdateCardProps) {
    const sources = useSessionWorkSources();
    const transcript = useSessionTranscriptSource();
    const serverId = props.serverId ?? transcript.serverId;
    const pointer = props.update.transcriptPointer;
    const sessionId = pointer?.kind === 'execution_run' ? pointer.sessionId : null;
    const runId = pointer?.kind === 'execution_run' ? pointer.runId : props.update.workerId;
    const run = sources?.serverId && serverId && areServerProfileIdentifiersEquivalent(sources.serverId, serverId)
        && (sessionId === null || sources.sessionId === sessionId) ? sources.agentActivity.readExecutionRunEntry(runId) : null;
    const runName = isContentFreeWorkerUpdateHeadline(props.update) ? run?.title : undefined;
    // The old lead keeps its quiet notice after handover. Show where the Run stands, without
    // copying the result its new lead received or rewriting the retained transcript event.
    const settledStatus = props.messageId !== undefined && props.update.wake === 'quiet' && sessionId
        && run && isTerminalAgentActivityStatus(run.status) ? resolveAgentActivityEntryStatus(run).workStatus : undefined;
    return <WorkerUpdateCardBody {...props} runName={runName} settledStatus={settledStatus} />;
}

function ConfiguredSessionWorkerUpdateCard(props: WorkerUpdateCardProps) {
    const source = useSessionTranscriptSource();
    const serverId = props.serverId ?? source.serverId;
    if (source.kind !== 'app' || !serverId || isEmbedWindowContext()) return <WorkerUpdateCardBody {...props} />;
    return <ConfiguredSessionAgentTitle serverId={serverId} sessionId={props.update.workerId}>
        {configuredAgentTitle => <WorkerUpdateCardBody {...props} configuredAgentTitle={configuredAgentTitle} />}
    </ConfiguredSessionAgentTitle>;
}

const WorkerUpdateCardBody = React.memo(function WorkerUpdateCardBody(props: WorkerUpdateCardProps & Readonly<{
    runName?: string;
    settledStatus?: ReturnType<typeof resolveWorkStatusTone>;
    configuredAgentTitle?: string;
}>) {
    const transcriptSource = useSessionTranscriptSource();
    const workTheme = useWorkTheme();
    const deviceType = useDeviceType();
    const { update } = props;
    const find = useStructuredFindState();
    const decorate = (field: string, text: string) => {
        const ranges = find.ranges(`structured-worker-${field}`);
        return ranges?.length ? <FindHighlightedText text={text} ranges={ranges} /> : text;
    };
    const pointer = update.transcriptPointer;
    const serverId = props.serverId ?? transcriptSource.serverId;
    // The run's own progress and name, when this device already knows the run in its exact Home (the active
    // store holds only the active Account's runs). A stated fact, never a read the card starts.
    const activeScope = useActiveServerAccountScope();
    const runInActiveHome = update.workerKind === 'workflow_run' && activeScope !== null && Boolean(serverId)
        && areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId ?? '');
    const run = useWorkflowRun(runInActiveHome ? update.workerId : null);
    const { canOpen } = useTranscriptWorkflowRunAnswer(pointer?.kind === 'workflow_run' ? pointer.runId : null, run !== null);
    const canOpenSession = useCanOpenWorkerSession(pointer && pointer.kind !== 'workflow_run' ? pointer.sessionId : null, transcriptSource.sessionId, serverId);
    const canInspect = update.canInspect && props.navigationEnabled !== false && transcriptSource.navigate !== null && pointer !== undefined && canOpen && canOpenSession;
    const fileLinks = useWorkerFileLinks(canInspect && pointer?.kind !== 'workflow_run' ? pointer?.sessionId ?? null : null, serverId);
    const experiment = run?.summary?.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN ? run.summary : null;
    const progress = run?.summary && experiment === null ? describeWorkflowRunProgress(run.summary.stepProgress) : null;
    // A run is named by its workflow when this device reads it, so the state word says the outcome once.
    const workerTitle = useWorkerTitle(update, serverId, transcriptSource.kind === 'app', props.runName);
    const title = run?.metadata?.kind === 'available' ? run.metadata.value.title : workerTitle;
    // Transcript order owns currentness: a worker's latest notice asks and answers in place; an
    // earlier one keeps its result and says it needed you, in the past tense and neutral.
    const asksInTranscript = update.workerKind === 'session' && props.messageId !== undefined
        && (update.wake === 'needs_you' || update.ownerState === 'needs_input');
    const current = useCurrentWorkerUpdate(update, asksInTranscript ? props.messageId ?? null : null, serverId);
    const quietSessionId = update.workerKind === 'session' && update.wake === 'quiet' && props.messageId !== undefined
        ? update.workerId : '';
    const sessionOutcome = useSessionListRowSelector(serverId, quietSessionId, readWorkReportSessionOutcome);
    const settledStatus = props.settledStatus ?? (sessionOutcome === null ? undefined : resolveWorkStatusTone({
        kind: 'worker_update', facts: { update: { workerKind: 'session', wake: 'finished', ownerState: sessionOutcome } },
    }));
    const status = settledStatus ?? resolveWorkStatusTone({ kind: 'worker_update', facts: { update, earlier: asksInTranscript && !current } });
    const content = buildWorkerUpdateDisplayText(update, { title, at: props.at, canInspect, stateWord: settledStatus?.state === 'succeeded' ? t('sessionWork.workerUpdate.state.finished') : status.word,
        settledQuietNotice: settledStatus !== undefined,
        configuredAgentTitle: props.configuredAgentTitle });
    const needsYou = status.bucket === 'needs_you';

    const inspect = () => {
        if (!canInspect || !pointer) return;
        if (pointer.kind === 'workflow_run') {
            // The step that waits when the update names it; otherwise the run.
            const route = pointer.invocationRecordId && experiment === null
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
        ? experiment !== null && !content.issue ? <WorkerExperimentEnd run={experiment} title={title} /> : (content.result || content.quietResult || review ? <>
            {review}
            {content.quietResult ? <StructuredFindText blockId="structured-worker-quietResult" testID="worker-update-result"
                selectable style={styles.result} text={content.quietResult} /> : null}
            {content.result ? <ClippedMarkdown testID="worker-update-result" markdownTestID="worker-update-result" markdown={content.result} lines={6} selectable textStyle={styles.result} {...fileLinks}
                showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')}
                findBlockId="structured-worker-result" /> : null}
        </> : null)
        : props.children;
    const body = resultBody || content.issue || content.deviations || content.nextStep || update.deliverables?.length || answersAddress ? <>
        {resultBody}
        <WorkerReportNotes deviations={content.deviations} nextStep={content.nextStep} fileLinks={fileLinks} />
        {content.issue ? <StructuredFindText blockId="structured-worker-issue" testID="worker-update-issue"
            selectable style={styles.issue} text={content.issue} /> : null}
        {content.issue && content.technicalLines.length ? <TechnicalDetailsDisclosure testID="worker-update-details-toggle"
            title={t('approvals.technicalDetails')} lines={content.technicalLines} /> : null}
        {update.deliverables?.length ? <WorkerDeliverables deliverables={update.deliverables}
            serverId={serverId} enabled={props.navigationEnabled !== false} /> : null}
        {answersAddress ? <WorkerUpdateAnswers address={answersAddress} /> : null}
    </> : null;

    const facts: HappierWorkUpdateCardFact[] = [];
    if (props.facts !== undefined) facts.push({ id: 'caller', label: props.facts });
    if (progress) facts.push({ id: 'progress', label: progress });
    if (content.reset) facts.push({ id: 'reset', label: <StructuredFindText blockId="structured-worker-reset"
        testID="worker-update-reset" style={styles.fact} text={content.reset} /> });
    if (content.engine) {
        facts.push({ id: 'engine', label: <StructuredFindText blockId="structured-worker-engine" testID="worker-update-engine" numberOfLines={1} style={styles.fact} text={content.engine} /> });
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
            title={experiment === null ? decorate('inspect', content.inspect) : t('experiments.openOne')} onPress={inspect} />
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
