import * as React from 'react';
import { ReviewEngineInventorySchema, type ReviewEngineInventory } from '@happier-dev/protocol/reviews/reviewEngines';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { resolveReviewRunContinuityV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { prepareWorkflowRunStartV1, type WorkflowReviewNewRoundReviewerV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { resolveExecutionRunBackendLabel, resolveExecutionRunAgentMarkId } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useUnistyles } from 'react-native-unistyles';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import type { ReviewRoundReviewer } from '../reviewRoundReviewers';

import { ReviewNewRoundDialog, showReviewNewRoundDialog, type ReviewNewRoundReviewer, type ReviewNewRoundStart } from './ReviewNewRoundDialog';

type Round = ReviewArtifactV1['rounds'][number];
const NO_PREVIEW_ROWS: readonly WorkflowReviewNewRoundReviewerV1[] = Object.freeze([]);
type NativeRef = Extract<Round['runs'][number], { kind: 'execution' }>;
type Execution = ReturnType<typeof useMountedActionExecution>;
/** A reviewer being retried, as the page names it (`reviewRoundReviewers`), so the dialog names it the same way. */
export type ReviewRetriedReviewer = Pick<ReviewRoundReviewer, 'reviewerId' | 'name' | 'agentId'>;
type WorkflowPreview = Readonly<{ kind: 'loading' } | { kind: 'failed'; message: string }
    | { kind: 'ready'; machineId: string; reviewers: readonly WorkflowReviewNewRoundReviewerV1[]; inventory: ReviewEngineInventory }>;

async function readNewRoundInventory(execute: Execution['execute'], machineId: string,
    reviewers: readonly ReviewReviewerSelectionV1[]): Promise<ReviewEngineInventory> {
    if (!reviewers.some(reviewer => reviewer.kind === 'engine')) return { items: [] };
    const profileSelections = reviewers.flatMap(reviewer => reviewer.kind === 'engine' && reviewer.profileId
        ? [{ engineId: reviewer.engineId, profileId: reviewer.profileId,
            ...(reviewer.profileSourceCustody ? { profileSourceCustody: reviewer.profileSourceCustody } : {}) }] : []);
    const result = await execute('review.engines.list', { sessionId: null, machineId, includeDisabled: false,
        engineIds: [...new Set(reviewers.flatMap(reviewer => reviewer.kind === 'engine' ? [reviewer.engineId] : []))],
        ...(profileSelections.length ? { profileSelections } : {}) }, { executionRunTargetMachineId: machineId });
    if (!result.ok) throw Object.assign(new Error(resolveActionExecutionErrorMessage(result, t('common.error'))), result);
    return ReviewEngineInventorySchema.parse(result.result);
}

function costForReviewer(inventory: ReviewEngineInventory, reviewer: ReviewReviewerSelectionV1) {
    if (reviewer.kind !== 'engine') return undefined;
    const item = (reviewer.profileId ? inventory.selectionItems ?? inventory.items : inventory.items).find(item =>
        (item.engineId === reviewer.engineId || item.value === reviewer.engineId)
        && (!reviewer.profileId || item.profileId === reviewer.profileId));
    if (!item) throw new Error(t('common.unavailable'));
    return item.costConsent;
}

/** The accepted Workflow owns the repeat roster and a single replay, including every executable leaf. */
function WorkflowReviewNewRoundDialog(props: CustomModalInjectedProps & Readonly<{
    previousRound: number; runId: string; lifetime: ServerAccountScopeLifetime; execute: Execution['execute'];
    /** Retry only these reviewers of the round (they did not finish); absent repeats the whole roster. */
    retried?: readonly ReviewRetriedReviewer[];
    /** The retried reviewers are the round's whole roster. */
    retriedEveryone?: boolean;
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
        void createWorkflowRunDetailActions({ accountLifetime: props.lifetime }).getRun(props.runId, controller.signal, { includeUsage: false })
            .then(async opened => {
                const prepared = prepareWorkflowRunStartV1({ definition: opened.authoredDefinition,
                    acceptedContext: opened.acceptedContext, replay: { runId: props.runId, intent: 'another_round' } });
                if (controller.signal.aborted) return;
                // A retry reads and prices only the reviewers it runs again; another reviewer's engine never blocks it.
                const roster = prepared.reviewReviewers && retried
                    ? prepared.reviewReviewers.filter(row => retried.includes(row.id)) : prepared.reviewReviewers;
                const inventory = await readNewRoundInventory(props.execute, opened.run.machineId, roster?.map(row => row.reviewer) ?? []);
                for (const row of roster ?? []) costForReviewer(inventory, row.reviewer);
                if (!controller.signal.aborted) setPreview(roster && roster.length > 0 ? { kind: 'ready', machineId: opened.run.machineId,
                    reviewers: roster, inventory }
                    : { kind: 'failed', message: t('common.unavailable') });
            }).catch(error => {
                if (!controller.signal.aborted) setPreview({ kind: 'failed',
                    message: resolveActionExecutionErrorMessage(error, t('common.error')) });
            });
        return () => controller.abort();
        // The retried reviewers are part of what the preview reads (a refused retry reloads the whole roster).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attempt, props.execute, props.lifetime, props.runId, retriedKey]);
    const rows = preview.kind === 'ready' ? preview.reviewers : NO_PREVIEW_ROWS;
    const selected = React.useMemo(() => rows.map(row => row.reviewer), [rows]);
    const labels = useExecutableParticipantLabels(selected, props.lifetime.scope.serverId);
    const principals = React.useMemo(() => selected.flatMap(reviewer => reviewer.kind === 'person' ? [reviewer.principal] : []), [selected]);
    const { names } = useSharePrincipalNames(principals.length > 0 ? principals : null, props.lifetime.scope.serverId);
    const retriedById = new Map(retriedReviewers?.map(reviewer => [reviewer.reviewerId, reviewer]));
    // A retried reviewer keeps its row and the page's name while the preview loads or its Machine doesn't answer; the
    // dialog's reason line says why it can't start, so the row adds no second "Unavailable".
    const reviewers = preview.kind !== 'ready' ? (retriedReviewers ?? []).map((reviewer): ReviewNewRoundReviewer => ({
        id: reviewer.reviewerId, label: reviewer.name, continuity: null,
        mark: reviewer.agentId ? <ExecutionRunAgentMark size={18} agentId={reviewer.agentId} /> : null,
    })) : rows.map((row, index): ReviewNewRoundReviewer => {
        const reviewer = row.reviewer;
        if (reviewer.kind === 'person') {
            const presented = presentSharePrincipal({ ref: reviewer.principal,
                name: names?.get(sharePrincipalKey(reviewer.principal)) ?? null, viewerAccountId: props.lifetime.scope.accountId });
            return { id: row.id, label: reviewer.principal.kind === 'account' && reviewer.principal.accountId === props.lifetime.scope.accountId
                ? t('reviewWalkthrough.detail.you') : presented.displayName,
                mark: presented.avatar ? <Avatar id={presented.avatar.id} imageUrl={presented.avatar.imageUrl ?? null} size={18} /> : null,
                continuity: row.continuity, required: reviewer.required };
        }
        return { id: row.id, label: retriedById.get(row.id)?.name ?? labels[index] ?? (reviewer.kind === 'engine' ? reviewer.engineId : t('runPage.intentTitles.review')),
            // The identity mark the row had while loading stays once the preview lands (U8 R6).
            mark: reviewer.kind === 'model' ? <ExecutionRunAgentMark size={18}
                agentId={resolveBundledAgentIdFromContributionIdentity(reviewer.launch.agentTarget.identity)} />
                : retriedById.get(row.id)?.agentId ? <ExecutionRunAgentMark size={18} agentId={retriedById.get(row.id)!.agentId} /> : null,
            continuity: row.continuity, costConsent: costForReviewer(preview.inventory, reviewer) };
    });
    return <ReviewNewRoundDialog {...props} reviewers={reviewers} retrying={retriedReviewers?.map(reviewer => reviewer.name)}
        retryingEveryone={Boolean(retriedReviewers && props.retriedEveryone)} ready={preview.kind === 'ready'} loading={preview.kind === 'loading'}
        reason={preview.kind === 'failed' ? preview.message : null} onRetry={preview.kind === 'failed' ? retry : undefined}
        onStart={async costConsent => {
            if (preview.kind !== 'ready') return { ok: false, message: t('common.unavailable') };
            const result = await props.execute('review.new_round', { runId: props.runId,
                ...(retried ? { reviewerIds: [...retried] } : {}), ...(costConsent ? { costConsent: true } : {}) }, {
                externalActionTarget: { kind: 'machine', machineId: preview.machineId } });
            if (!result.ok && retried && result.errorCode === 'review_reviewer_retry_unavailable') {
                setRetryRefused(true);
                return { ok: false, message: t('reviewWalkthrough.detail.retryReviewerUnavailable') };
            }
            return result.ok ? { ok: true } : { ok: false, message: resolveActionExecutionErrorMessage(result, t('common.error')) };
        }} />;
}

/** The sealed native reference demands only its own header, and only while confirmation is open. */
function NativeReviewNewRoundDialog(props: CustomModalInjectedProps & Readonly<{
    previousRound: number; reference: NativeRef; lifetime: ServerAccountScopeLifetime;
    execute: Execution['execute']; people: readonly ReviewNewRoundReviewer[];
}>) {
    const { theme } = useUnistyles();
    const [fresh, setFresh] = React.useState(false);
    const [continuationFailure, setContinuationFailure] = React.useState<string | null>(null);
    const [refresh, retry] = React.useReducer(value => value + 1, 0);
    const source = React.useMemo(() => props.reference.sessionId
        ? { kind: 'execution_run' as const, sessionId: props.reference.sessionId, runId: props.reference.runId }
        : { kind: 'execution_run' as const, machineId: props.reference.machineId, runId: props.reference.runId }, [props.reference]);
    const references = React.useMemo((): readonly ExecutionRunHeaderReference[] => [{ source, demanded: true,
        refreshKey: String(refresh) }], [refresh, source]);
    const headers = useExecutionRunHeaders(props.lifetime, references);
    const snapshot = headers.owner?.read(source);
    const run = snapshot?.run;
    const [costs, setCosts] = React.useState<Readonly<{ ready: boolean; inventory?: ReviewEngineInventory; error?: string }>>({ ready: false });
    const profileSourceCustodyKey = JSON.stringify(run?.profileSourceCustody ?? null);
    const nativeSelection = React.useMemo((): ReviewReviewerSelectionV1 | null => run?.backendTarget.kind === 'builtInAgent'
        ? { kind: 'engine', engineId: run.backendTarget.agentId, ...(run.profileId ? { profileId: run.profileId } : {}),
            ...(run.profileSourceCustody ? { profileSourceCustody: run.profileSourceCustody } : {}) } : null,
        // Header publications reparse custody; the selected facts own the inventory request.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [run?.backendTarget.kind, run?.backendTarget.kind === 'builtInAgent' ? run.backendTarget.agentId : null, run?.profileId, profileSourceCustodyKey]);
    React.useEffect(() => {
        let active = true;
        if (!nativeSelection) { setCosts({ ready: Boolean(run) }); return; }
        setCosts({ ready: false });
        void readNewRoundInventory(props.execute, props.reference.machineId, [nativeSelection])
            .then(inventory => { costForReviewer(inventory, nativeSelection); if (active) setCosts({ ready: true, inventory }); })
            .catch(error => { if (active) setCosts({ ready: false, error: resolveActionExecutionErrorMessage(error, t('common.error')) }); });
        return () => { active = false; };
    }, [nativeSelection, props.execute, props.reference.machineId, refresh, Boolean(run)]);
    const continuity = run ? resolveReviewRunContinuityV1(run, { kind: 'new_round', ...(fresh ? { fresh: true } : {}) }) : null;
    const continuationUnavailable = !fresh && continuationFailure !== null;
    const ready = Boolean(run && costs.ready && continuity?.ok && !continuationUnavailable && !snapshot?.loading && !snapshot?.failed && !snapshot?.unavailable);
    const reviewer: ReviewNewRoundReviewer | null = run ? { id: run.runId,
        label: resolveExecutionRunBackendLabel(run.backendTarget) ?? resolveExecutionRunTitle(run),
        mark: <ExecutionRunAgentMark agentId={resolveExecutionRunAgentMarkId(run.backendTarget, theme)} size={18} />,
        continuity: continuity?.ok && !continuationUnavailable ? continuity.continuity : 'unavailable',
        ...(nativeSelection && costs.inventory ? { costConsent: costForReviewer(costs.inventory, nativeSelection) } : {}) } : null;
    const onStart: ReviewNewRoundStart = async costConsent => {
        const result = await props.execute('review.new_round', { runId: props.reference.runId,
            ...(props.reference.sessionId ? { sessionId: props.reference.sessionId } : { target: { kind: 'detached' } }),
            ...(fresh ? { fresh: true } : {}), ...(costConsent ? { costConsent: true } : {}) }, props.reference.sessionId ? undefined : {
            executionRunTargetMachineId: props.reference.machineId });
        if (!result.ok && !fresh && (result.errorCode === 'review_follow_up_resume_unavailable'
            || result.errorCode === 'review_follow_up_ended' || result.errorCode === 'review_follow_up_not_resumable')) {
            setContinuationFailure(resolveActionExecutionErrorMessage(result, t('common.unavailable')));
        }
        return result.ok ? { ok: true } : { ok: false, message: resolveActionExecutionErrorMessage(result, t('common.error')) };
    };
    const failed = snapshot?.failed || snapshot?.unavailable;
    return <ReviewNewRoundDialog {...props} reviewers={reviewer ? [reviewer, ...props.people] : props.people}
        ready={ready} loading={(snapshot?.loading ?? true) || Boolean(run && !costs.ready && !costs.error)} onStart={onStart}
        reason={costs.error ?? (continuationUnavailable ? continuationFailure : continuity && !continuity.ok ? resolveActionExecutionErrorMessage(continuity, t('common.unavailable'))
            : failed ? t('common.unavailable') : null)}
        onFresh={(continuationUnavailable || continuity && !continuity.ok) && !failed ? () => setFresh(true) : undefined}
        onRetry={failed || costs.error ? retry : undefined} />;
}

/** Repeat the opened Review through its public Action, retaining mounted approval and Account custody. */
export function useReviewNewRound(input: Readonly<{
    scope: ServerAccountScope | null;
    record: ReviewArtifactV1 | null;
    canEdit: boolean;
    people: readonly ReviewNewRoundReviewer[];
}>) {
    const execution = useMountedActionExecution(input.scope);
    const previous = input.record?.rounds.at(-1);
    const personOnly = previous?.runs.length === 0 && previous.reviewerIds.length === 0;
    const native = previous?.runs.find((run): run is NativeRef => run.kind === 'execution');
    const workflow = previous?.runs.find(run => run.kind === 'workflow');
    const available = input.canEdit && execution.ready && previous?.state !== 'running' && (personOnly || Boolean(native || workflow));
    const open = React.useCallback(() => {
        if (!available || !input.record || !previous) return;
        if (workflow && execution.binding) {
            Modal.show({ component: WorkflowReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                runId: workflow.runId, lifetime: execution.binding, execute: execution.execute } });
            return;
        }
        if (native && execution.binding) {
            Modal.show({ component: NativeReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                reference: native, lifetime: execution.binding, execute: execution.execute, people: input.people } });
            return;
        }
        showReviewNewRoundDialog({ previousRound: previous.ordinal, reviewers: input.people,
            onStart: async () => {
                const result = await execution.execute('review.new_round', { reviewId: input.record!.reviewId });
                return result.ok ? { ok: true } : { ok: false,
                    message: resolveActionExecutionErrorMessage(result, t('common.error')) };
            } });
    }, [available, execution.binding, execution.execute, input.people, input.record, native, previous, workflow]);
    // Retrying reviewers that didn't finish starts a new round of the same Workflow with only them (`review.new_round
    // { runId, reviewerIds }`); a round its Workflow did not run has no per-reviewer retry.
    const retryAvailable = available && Boolean(workflow);
    const retry = React.useCallback((reviewers: readonly ReviewRetriedReviewer[]) => {
        if (!retryAvailable || !previous || !workflow || !execution.binding || reviewers.length === 0) return;
        Modal.show({ component: WorkflowReviewNewRoundDialog, props: { previousRound: previous.ordinal, runId: workflow.runId,
            lifetime: execution.binding, execute: execution.execute, retried: reviewers,
            retriedEveryone: previous.reviewerIds.every(id => reviewers.some(reviewer => reviewer.reviewerId === id)) } });
    }, [execution.binding, execution.execute, previous, retryAvailable, workflow]);
    return { available, open, retry: retryAvailable ? retry : null, approval: execution.approval };
}
