import * as React from 'react';
import type { ReviewDocumentSubjectV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewEngineInventorySchema, type ReviewEngineInventory, type ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { projectReviewRunnerOptionContextV1, ReviewEngineInputSchema,
    type ReviewEngineInput, type ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readReviewInventoryItemForReviewer, readReviewInventoryOptionsProfile } from '@/components/sessions/runs/launcher/reviewLauncherSelection';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { resolveReviewRunContinuityV1, type ReviewNewRoundRefusalV1, type ReviewNewRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { prepareWorkflowRunStartV1, type WorkflowReviewNewRoundReviewerV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { parseWorkflowRunStartActionResultReferenceV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import { SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS, useSessionExecutionRunLaunchability } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { useSession } from '@/sync/domains/state/storage';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { resolveExecutionRunBackendLabel, resolveExecutionRunAgentMarkId } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useUnistyles } from 'react-native-unistyles';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';

import { followReviewContinuation } from './reviewContinuation';
import { useKeepsFirstReviewer } from './useKeepsFirstReviewer';
import { projectReviewNewRoundStart, ReviewNewRoundDialog, type ReviewNewRoundPullRequest, type ReviewNewRoundReviewer, type ReviewNewRoundStart } from './ReviewNewRoundDialog';

type Round = ReviewArtifactV1['rounds'][number];
type PreviewedWorkflowReviewer = Omit<WorkflowReviewNewRoundReviewerV1, 'continuity'>
    & Readonly<{ continuity: WorkflowReviewNewRoundReviewerV1['continuity'] | 'unavailable';
        profile?: ReturnType<typeof readReviewInventoryOptionsProfile>; engine?: ReviewEngineListItem; optionsDraft?: ReviewEngineInput }>;
const NO_PREVIEW_ROWS: readonly PreviewedWorkflowReviewer[] = Object.freeze([]);
type NativeRef = Extract<Round['runs'][number], { kind: 'execution' }>;
type Execution = ReturnType<typeof useMountedActionExecution>;
type RoundScopeChoice = Readonly<{
    pullRequest?: ReviewNewRoundPullRequest;
    scope?: ReviewNewRoundScopeV1;
    /** The saved version this round reads, when the Review is about a Document. */
    subject?: ReviewDocumentSubjectV1;
    onRangeRefusal?: (refusal: ReviewNewRoundRefusalV1) => void;
}>;
import { reviewRoundReviewerIdentity, type ReviewRoundCrew, type reviewRosterOf } from '../reviewRoundReviewers';
import { readReviewerRoleEngine, readReviewerSessionModelSelection, useReviewerEngineChanges } from './reviewerEngineChange';
import type { ReviewRetriedReviewer } from './useReviewNewRound';
type PreviewFailure = Readonly<{ message: string; code?: string }>;
type WorkflowPreview = Readonly<{ kind: 'loading' } | { kind: 'failed'; failure: PreviewFailure }
    | { kind: 'ready'; runId: string; machineId: string; directory: string | null; reviewers: readonly PreviewedWorkflowReviewer[];
        /** Why no reviewer can run as it is; picking another Agent or model for one still can. */
        refusal?: PreviewFailure }>;

function previewFailure(error: unknown): PreviewFailure {
    return {
        message: resolveActionExecutionErrorMessage(error, t('common.error')),
        code: readActionFailureEnvelope(error)?.errorCode,
    };
}

/** A reviewer that runs in a Session is asked about there: a computer that is Restricted for this person answers only for their Session. */
async function readNewRoundInventory(execute: Execution['execute'], target: Readonly<{ machineId: string; sessionId?: string | null }>,
    reviewers: readonly ReviewReviewerSelectionV1[], includeExecutionRunProfiles = false): Promise<ReviewEngineInventory> {
    if (!reviewers.some(reviewer => reviewer.kind === 'engine')) return { items: [] };
    const profileSelections = reviewers.flatMap(reviewer => reviewer.kind === 'engine' && reviewer.profileId
        ? [{ engineId: reviewer.engineId, profileId: reviewer.profileId,
            ...(reviewer.profileSourceCustody ? { profileSourceCustody: reviewer.profileSourceCustody } : {}) }] : []);
    const { machineId, sessionId } = target;
    const result = await execute('review.engines.list', { ...(sessionId ? { sessionId } : { sessionId: null, machineId }), includeDisabled: false,
        ...(includeExecutionRunProfiles ? { includeExecutionRunProfiles: true } : {}),
        engineIds: [...new Set(reviewers.flatMap(reviewer => reviewer.kind === 'engine' ? [reviewer.engineId] : []))],
        ...(profileSelections.length ? { profileSelections } : {}) }, sessionId ? { defaultSessionId: sessionId } : { executionRunTargetMachineId: machineId });
    if (!result.ok) throw createActionExecuteFailureError(result);
    return ReviewEngineInventorySchema.parse(result.result);
}

/** Refuses with the engine's own reason when it can't review. */
function requireReviewerEngine(item: ReviewEngineListItem | undefined): ReviewEngineListItem {
    if (!item?.enabled) {
        const errorCode = item?.unavailableCode;
        if (errorCode) throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
        throw new Error(t('common.unavailable'));
    }
    return item;
}

/** Each reviewer starts on its own, so one that is not available never keeps the others from running. */
export function checkWorkflowReviewers(inventory: ReviewEngineInventory,
    roster: readonly WorkflowReviewNewRoundReviewerV1[]): readonly PreviewedWorkflowReviewer[] {
    let refusal: unknown;
    const previewed = roster.map((row): PreviewedWorkflowReviewer => {
        try {
            if (row.reviewer.kind !== 'engine') return row;
            const item = requireReviewerEngine(readReviewInventoryItemForReviewer(inventory, row.reviewer));
            return { ...row, engine: item, profile: readReviewInventoryOptionsProfile(inventory, item) };
        } catch (error) {
            refusal ??= error;
            return { ...row, continuity: 'unavailable' };
        }
    });
    if (refusal !== undefined && !previewed.some(row => row.reviewer.kind !== 'person' && row.continuity !== 'unavailable')) throw refusal;
    return previewed;
}

/** The rows stay when none of their engines can run: picking another Agent or model there is the way on. */
function previewWorkflowReviewers(inventory: ReviewEngineInventory, roster: readonly WorkflowReviewNewRoundReviewerV1[]) {
    try {
        return { reviewers: checkWorkflowReviewers(inventory, roster) };
    } catch (error) {
        return { refusal: previewFailure(error), reviewers: roster.map((row): PreviewedWorkflowReviewer => ({ ...row,
            ...(row.reviewer.kind === 'person' ? {} : { continuity: 'unavailable' as const }) })) };
    }
}

/** What a reviewer that starts an Agent runs on today; an open Session's model is its own and isn't in the round. */
function readWorkflowReviewerEngine(reviewer: ReviewReviewerSelectionV1, agentId: string | null) {
    if (reviewer.kind === 'engine') return readReviewerRoleEngine(reviewer.runnerAgentTarget ?? reviewer.engineId,
        reviewer.modelSelection ?? reviewer.teamCredentialModel?.modelId ?? reviewer.modelId);
    return reviewer.kind === 'model' ? readReviewerRoleEngine(reviewer.launch.agentTarget,
        readAuthoredSessionModelSelection(reviewer.launch)?.ref) : agentId ? readReviewerRoleEngine(agentId) : undefined;
}

/** The accepted Workflow owns the repeat roster and a single replay, including every executable leaf. */
export function WorkflowReviewNewRoundDialog(props: CustomModalInjectedProps & RoundScopeChoice & Readonly<{
    previousRound: number; reviewId: string; runId: string; lifetime: ServerAccountScopeLifetime; execute: Execution['execute'];
    onWorkflowStarted?: (runId: string) => void;
    /** The Review's reviewers as its record names them, so they have the same names here as on its page. */
    roster: ReturnType<typeof reviewRosterOf>;
    people: readonly ReviewNewRoundReviewer[];
    /** Retry only these reviewers of the round (they did not finish); absent repeats the whole roster. */
    retried?: readonly ReviewRetriedReviewer[];
    /** The retried reviewers are the round's whole roster. */
    retriedEveryone?: boolean;
    /** Who the whole round has, and who is retried. */
    crew?: ReviewRoundCrew;
    retriedCrew?: ReviewRoundCrew;
}>) {
    const [preview, setPreview] = React.useState<WorkflowPreview>({ kind: 'loading' });
    // A Review started before reviewer retry existed refuses it; the same dialog then offers the ordinary New round.
    const [retryRefused, setRetryRefused] = React.useState(false);
    const retriedReviewers = retryRefused ? undefined : props.retried;
    const retried = React.useMemo(() => retriedReviewers?.map(reviewer => reviewer.reviewerId), [retriedReviewers]);
    const retriedKey = retried?.join('\u0000') ?? null;
    const [attempt, retry] = React.useReducer(value => value + 1, 0);
    React.useEffect(() => {
        const controller = new AbortController();
        setPreview({ kind: 'loading' });
        const actions = createWorkflowRunDetailActions({ accountLifetime: props.lifetime });
        const read = (runId: string) => actions.getRun(runId, controller.signal, { includeUsage: false });
        // A Run has one next round. When that one ended before its round began, the next starts from it; a retry repeats
        // the round itself.
        void (retried ? Promise.resolve(props.runId) : followReviewContinuation(props.runId, read).then(({ sourceRunId }) => sourceRunId))
            .then(read).then(async opened => {
                const prepared = prepareWorkflowRunStartV1({ definition: opened.authoredDefinition,
                    acceptedContext: opened.acceptedContext, replay: { runId: opened.run.id, intent: 'another_round' } });
                if (controller.signal.aborted) return;
                // A retry reads and prices only the reviewers it runs again; another reviewer's engine never blocks it.
                const roster = prepared.reviewReviewers && retried
                    ? prepared.reviewReviewers.filter(row => retried.includes(row.id)) : prepared.reviewReviewers;
                const { machineId } = opened.run;
                if (!machineId || !roster?.length) {
                    setPreview({ kind: 'failed', failure: { message: t('common.unavailable') } });
                    return;
                }
                const inventory = await readNewRoundInventory(props.execute, { machineId }, roster.map(row => row.reviewer), true);
                if (!controller.signal.aborted) setPreview({ kind: 'ready', runId: opened.run.id, machineId,
                    directory: opened.acceptedContext.workspaceTarget?.project.directory ?? null, ...previewWorkflowReviewers(inventory, roster) });
            }).catch(error => {
                if (!controller.signal.aborted) setPreview({ kind: 'failed', failure: previewFailure(error) });
            });
        return () => controller.abort();
        // The retried reviewers are part of what the preview reads (a refused retry reloads the whole roster).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attempt, props.execute, props.lifetime, props.runId, retriedKey]);
    const rows = preview.kind === 'ready' ? preview.reviewers : NO_PREVIEW_ROWS;
    const patchOptions = (id: string, patch: Record<string, unknown>) => {
        setPreview(previous => previous.kind !== 'ready' ? previous : { ...previous,
            reviewers: previous.reviewers.map(row => row.id !== id || row.reviewer.kind !== 'engine' ? row : { ...row,
                optionsDraft: ReviewEngineInputSchema.parse(projectNativeJsonValueForTransport({ ...(row.optionsDraft ?? row.reviewer.options), ...patch })) }) });
    };
    const selected = React.useMemo(() => rows.map(row => row.reviewer), [rows]);
    const engines = useReviewerEngineChanges({ serverId: props.lifetime.scope.serverId,
        machineId: preview.kind === 'ready' ? preview.machineId : null, directory: preview.kind === 'ready' ? preview.directory : null });
    const labels = useExecutableParticipantLabels(selected, props.lifetime.scope.serverId);
    // A retried reviewer keeps its row and the page's name while the preview loads or its Machine doesn't answer; the
    // dialog's reason line says why it can't start, so the row adds no second "Unavailable".
    const reviewers = preview.kind !== 'ready' ? (retriedReviewers ?? []).map((reviewer): ReviewNewRoundReviewer => ({
        id: reviewer.reviewerId, label: reviewer.name, continuity: null,
        mark: reviewer.agentId ? <ExecutionRunAgentMark size={18} agentId={reviewer.agentId} /> : null,
    })) : rows.flatMap((row, index): ReviewNewRoundReviewer[] => {
        const reviewer = row.reviewer;
        // The accepted Workflow supplies executable reviewers. The Review owns the people asked again.
        if (reviewer.kind === 'person') return [];
        const recorded = reviewRoundReviewerIdentity(props.roster, row.id);
        const presented: ReviewNewRoundReviewer = { id: row.id, label: (recorded.named ? recorded.name : null) ?? labels[index] ?? (reviewer.kind === 'engine' ? reviewer.engineId : t('runPage.intentTitles.review')),
            // The identity mark the row had while loading stays once the preview lands (U8 R6).
            mark: reviewer.kind === 'model' ? <ExecutionRunAgentMark size={18}
                agentId={resolveBundledAgentIdFromContributionIdentity(reviewer.launch.agentTarget.identity)} />
                : recorded.agentId ? <ExecutionRunAgentMark size={18} agentId={recorded.agentId} /> : null,
            continuity: row.continuity };
        const model = reviewer.kind === 'engine' ? readReviewerSessionModelSelection(reviewer)
            : reviewer.kind === 'model' ? readAuthoredSessionModelSelection(reviewer.launch) : undefined;
        const rowWithEngine = engines.present(presented, readWorkflowReviewerEngine(reviewer, recorded.agentId), model);
        if (reviewer.kind !== 'engine' || !row.profile || engines.changed.has(row.id)) return [rowWithEngine];
        const engineKey = row.engine?.value ? readBackendTargetKeyV2(row.engine.value) : undefined;
        const target = engineKey ? parseBackendTargetKeyV2(engineKey) : undefined;
        return [{ ...rowWithEngine, profileOptions: { profile: row.profile, options: row.optionsDraft ?? reviewer.options ?? {},
            predicateContext: projectReviewRunnerOptionContextV1(reviewer,
                !row.engine?.runnerAgents?.length && target && 'identity' in target ? target.identity : undefined),
            onPatch: patch => patchOptions(row.id, patch) } }];
    });
    // Nothing could run as it was; a reviewer given another Agent or model can.
    const refusal = preview.kind === 'failed' ? preview.failure
        : preview.kind === 'ready' && engines.changed.size === 0 ? preview.refusal : undefined;
    return <ReviewNewRoundDialog {...props} reviewers={[...reviewers, ...props.people]} retrying={retriedReviewers?.map(reviewer => reviewer.name)}
        crew={retriedReviewers ? props.retriedCrew : props.crew}
        retryingEveryone={Boolean(retriedReviewers && props.retriedEveryone)} ready={preview.kind === 'ready' && !refusal} loading={preview.kind === 'loading'}
        reason={refusal?.message ?? null} reasonCode={refusal?.code}
        onRetry={refusal ? retry : undefined}
        onStart={async () => {
            if (preview.kind !== 'ready') return { ok: false, message: t('common.unavailable') };
            const reviewers = Object.fromEntries([...preview.reviewers.flatMap(row =>
                row.optionsDraft && row.reviewer.kind === 'engine'
                    ? [[row.id, { kind: 'options' as const, options: row.optionsDraft }] as const] : []), ...engines.changed]);
            const result = await props.execute('review.new_round', { runId: preview.runId, continuedReviewId: props.reviewId,
                ...(props.scope === undefined ? {} : { scope: props.scope }),
                ...(props.subject ? { subject: props.subject } : {}),
                ...(retried ? { reviewerIds: [...retried] } : {}),
                ...(Object.keys(reviewers).length > 0 ? { reviewers } : {}) }, {
                externalActionTarget: { kind: 'machine', machineId: preview.machineId } });
            if (!result.ok && retried && result.errorCode === 'review_reviewer_retry_unavailable') {
                setRetryRefused(true);
                return { ok: false, message: t('reviewWalkthrough.detail.retryReviewerUnavailable') };
            }
            if (result.ok && props.onWorkflowStarted && props.lifetime.isCurrent()) {
                const started = parseWorkflowRunStartActionResultReferenceV1(result);
                if (started) props.onWorkflowStarted(started.runId);
            }
            return projectReviewNewRoundStart(result, props.onRangeRefusal);
        }} />;
}

/** The sealed native reference demands only its own header, and only while confirmation is open. */
export function NativeReviewNewRoundDialog(props: CustomModalInjectedProps & RoundScopeChoice & Readonly<{
    previousRound: number; reviewId: string; reference: NativeRef; lifetime: ServerAccountScopeLifetime;
    execute: Execution['execute']; people: readonly ReviewNewRoundReviewer[];
}>) {
    const { theme } = useUnistyles();
    const [refresh, retry] = React.useReducer(value => value + 1, 0);
    const source = React.useMemo(() => props.reference.sessionId
        ? { kind: 'execution_run' as const, sessionId: props.reference.sessionId, runId: props.reference.runId }
        : { kind: 'execution_run' as const, machineId: props.reference.machineId, runId: props.reference.runId }, [props.reference]);
    const references = React.useMemo((): readonly ExecutionRunHeaderReference[] => [{ source, demanded: true,
        refreshKey: String(refresh) }], [refresh, source]);
    const headers = useExecutionRunHeaders(props.lifetime, references);
    const snapshot = headers.owner?.read(source);
    const run = snapshot?.run;
    const [engineCheck, setEngineCheck] = React.useState<Readonly<{ ready: boolean; failure?: PreviewFailure }>>({ ready: false });
    const profileSourceCustodyKey = JSON.stringify(run?.profileSourceCustody ?? null);
    const nativeSelection = React.useMemo((): ReviewReviewerSelectionV1 | null => run?.backendTarget.kind === 'builtInAgent'
        ? { kind: 'engine', engineId: run.backendTarget.agentId, ...(run.profileId ? { profileId: run.profileId } : {}),
            ...(run.profileSourceCustody ? { profileSourceCustody: run.profileSourceCustody } : {}) } : null,
        // Header publications reparse custody; the selected facts own the inventory request.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [run?.backendTarget.kind, run?.backendTarget.kind === 'builtInAgent' ? run.backendTarget.agentId : null, run?.profileId, profileSourceCustodyKey]);
    React.useEffect(() => {
        let active = true;
        if (!nativeSelection) { setEngineCheck({ ready: Boolean(run) }); return; }
        setEngineCheck({ ready: false });
        void readNewRoundInventory(props.execute, { machineId: props.reference.machineId, sessionId: props.reference.sessionId }, [nativeSelection])
            .then(inventory => {
                const item = nativeSelection.kind === 'engine' ? readReviewInventoryItemForReviewer(inventory, nativeSelection) : undefined;
                if (!active) return;
                requireReviewerEngine(item);
                setEngineCheck({ ready: true });
            })
            .catch(error => { if (active) setEngineCheck({ ready: false, failure: previewFailure(error) }); });
        return () => { active = false; };
    }, [nativeSelection, props.execute, props.reference.machineId, props.reference.sessionId, refresh, Boolean(run)]);
    const continuity = run ? resolveReviewRunContinuityV1(run, { kind: 'new_round' }) : null;
    const engines = useReviewerEngineChanges({ serverId: props.lifetime.scope.serverId, machineId: props.reference.machineId });
    const changed = run ? engines.changed.get(run.runId) : undefined;
    const [reviewerRequired, requireReviewer] = React.useState(false);
    const needsReviewer = reviewerRequired && !changed;
    const ready = Boolean(run && !needsReviewer && (engineCheck.ready || changed) && !snapshot?.loading && !snapshot?.failed && !snapshot?.unavailable);
    const keepsFirstReviewer = useKeepsFirstReviewer(props.reference, props.lifetime);
    const reviewerRow = run ? { id: run.runId,
        label: resolveExecutionRunBackendLabel(run.backendTarget) ?? resolveExecutionRunTitle(run),
        mark: <ExecutionRunAgentMark agentId={resolveExecutionRunAgentMarkId(run.backendTarget, theme)} size={18} />,
        // A finite engine resuming its interrupted scan says so; the Run owner decides it (reviewSavedWorkAvailable).
        continuity: !continuity?.ok ? 'unavailable' as const : continuity.savedWork ? 'continues_saved_work' as const : continuity.continuity } : null;
    const reviewer = run && reviewerRow && !keepsFirstReviewer ? engines.present(reviewerRow, readReviewerRoleEngine(run.backendTarget,
        run.resolvedSelection?.modelSelection ?? run.resolvedSelection?.teamCredentialModel?.modelId ?? run.resolvedSelection?.modelId,
        run.requestedConfiguration?.reasoningEffort), readReviewerSessionModelSelection(run.resolvedSelection)) : reviewerRow;
    // Another Agent or model never asks whether the one it replaces can run.
    const engineFailure = changed ? undefined : engineCheck.failure;
    const onStart: ReviewNewRoundStart = async () => {
        const result = await props.execute('review.new_round', { runId: props.reference.runId, continuedReviewId: props.reviewId,
            ...(props.scope === undefined ? {} : { scope: props.scope }),
            ...(props.subject ? { subject: props.subject } : {}),
            ...(props.reference.sessionId ? { sessionId: props.reference.sessionId } : { target: { kind: 'detached' } }),
            ...(changed ? { reviewer: changed } : !props.reference.sessionId && run?.reviewChoicesReceipt
                ? { reviewChoicesReceipt: run.reviewChoicesReceipt } : {}) }, props.reference.sessionId ? undefined : {
            executionRunTargetMachineId: props.reference.machineId });
        if (!changed && !props.reference.sessionId && !result.ok && result.errorCode === 'requester_agent_credential_isolation_unavailable') {
            requireReviewer(true);
            return { ok: false, message: null };
        }
        return projectReviewNewRoundStart(result, props.onRangeRefusal);
    };
    const failed = snapshot?.failed || snapshot?.unavailable;
    // A stopped Session can't show its Run or start one. Its launcher owns that sentence, so the Review form says the same.
    const sessionId = failed ? props.reference.sessionId ?? '' : '';
    const { serverId } = props.lifetime.scope;
    const blocked = useSessionExecutionRunLaunchability(sessionId, useSession(sessionId, serverId), serverId).launchUnavailableReason;
    const failedReason = !sessionId || !blocked ? t('common.unavailable') : blocked === 'machineOffline'
        ? t('sessionAgentActivity.roster.unavailable.machineOfflineUnnamed') : t(SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS[blocked]);
    return <ReviewNewRoundDialog {...props} reviewers={reviewer ? [reviewer, ...props.people] : props.people}
        ready={ready} loading={(snapshot?.loading ?? true) || Boolean(run && !changed && !engineCheck.ready && !engineCheck.failure)} onStart={onStart}
        reason={needsReviewer ? t('reviewWalkthrough.start.chooseOwnAgentSignIn') : engineFailure?.message ?? (failed ? failedReason : null)}
        reasonCode={engineFailure?.code} onRetry={failed || engineFailure ? retry : undefined} />;
}
