import { isWorkflowActionApprovalInvocationV1, isWorkflowAdmissionReviewInvocationV1, WorkflowActionApprovalFactsV1Schema, WorkflowPrAdmissionReviewFactsV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WORKFLOW_AUTHORING_ACTION_ID } from '@happier-dev/protocol/actions/workflowAuthoringActionIds';
import * as React from 'react';
import { View } from 'react-native';
import { readWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, WorkflowResultContractSchema, workflowWaitAsksForAnswerV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowReviewDraftSetInputV1Schema } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { classifyWorkflowHoldV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { decodeExecutionRunResultObservation } from '@happier-dev/protocol/execution/runs/resultContract';
import { registerMountedWorkflowDraftOwner } from '@/sync/ops/actions/workflowAuthoringAction';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowSourceDefinitionId, type WorkflowRunAcceptedContextV1, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { matchesWorkflowAcceptedDefinitionV1 } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { getRepositoryWorkflow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { readPressFocusReturnTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { useWorkflowDraftComparison } from '../editor/WorkflowSaveStatus';
import { repositoryWorkflowTitle } from '../presentation/repositoryWorkflowPresentation';
import { projectAcceptedWorkflowRunTarget } from '@/sync/domains/workflows/projectAcceptedWorkflowRunTarget';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkflowPlanReviewSeed, deriveWorkflowPlanRunId, readWorkflowPlanResult,
    validateWorkflowPlanProposal } from '@/sync/domains/workflows/workflowPlanReview';
import type { WorkflowReviewedRunSeed } from '@/sync/domains/workflows/workflowReviewedRunSeed';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { isTerminalWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { WorkflowFlowView } from '../flow/WorkflowFlowView';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { t } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { resolveActionTitle } from '@/text/actionTitles';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { readHeldRunUpdate, readRefusedRunAnswer, useRunStepsGoAlong } from '@/components/experiments/experimentHeldChanges';
import { useOpenResource } from '@/utils/url/openResource';
import { requiresUncertainPriorEffectsAcknowledgement } from './workflowRunDetailPresentation';
import { WorkflowReviewCard, decodeWorkflowReviewDraft, serializeWorkflowReviewValue, type WorkflowReviewChoice,
    type WorkflowReviewCardProps, type WorkflowReviewDraft, type WorkflowReviewReading } from './WorkflowReviewCard';
import { resolveWorkflowInvocationBlock } from './workflowInvocationStructure';
import { useAnsweredByLabel } from './workflowAnsweredBy';

import type { WorkflowInvocationReviewBuffers } from '@/sync/store/domains/workflowRuns';
export type { WorkflowInvocationReviewBuffers } from '@/sync/store/domains/workflowRuns';

/** The selected exact-attempt UI owner. Typing stays here, not in the run/flow host. */
export function WorkflowInvocationReview(props: Readonly<{
    run: WorkflowRunSummaryV1;
    callerAccess: WorkflowRunGetResultV1['callerAccess'];
    acceptedContext?: WorkflowRunAcceptedContextV1;
    definition?: WorkflowDefinitionV1;
    invocation: WorkflowRunInvocationIndexV1;
    progress: WorkflowProgressEnvelopeV1;
    contentRevision: string;
    buffers: WorkflowInvocationReviewBuffers;
    active: boolean;
    confirmed: boolean;
    compact: boolean;
    stepTitle?: string;
    stepSubtitle?: string | null;
    viewerAccountId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    current: () => boolean;
    onSettled: (run: WorkflowRunSummaryV1, acceptedInvocationId?: string) => void;
    onOpenDraft: (seed: WorkflowReviewedRunSeed) => void;
    onOpenRun: (runId: string) => void;
    onDiscuss?: () => void;
    allowAuthoring?: boolean;
    readState?: React.ReactNode;
    /** The step's other facts, scrolled with the value above the pinned decision. */
    belowResult?: React.ReactNode;
    machineName?: string | null;
    machineReachable?: boolean;
    generation?: WorkflowReviewCardProps['generation'];
    previousAttemptResult?: JsonValue;
    waitPresentation?: Pick<NonNullable<WorkflowReviewCardProps['waitIdentity']>,
        'title' | 'subtitle' | 'waitingLabel' | 'primaryLabel' | 'consequence' | 'onStop' | 'stopConsequence' | 'previousResult'>;
    acknowledgeUncertainPriorEffects?: Readonly<{ recordId: string; contentRevision: string }>;
    /** `card`: the question with its answers inside the step's own card. */
    presentation?: WorkflowReviewCardProps['presentation'];
}>): React.ReactElement {
    const { invocation, buffers, allowAuthoring = true } = props;
    const accountLifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
    const { openResource } = useOpenResource({ serverId: accountLifetime?.scope.serverId, expectedAccountId: accountLifetime?.scope.accountId,
        sessionId: props.run.origin.originSessionId ?? undefined });
    const workflowRunDetailActions = React.useMemo(() => createWorkflowRunDetailActions({ accountLifetime }), [accountLifetime]);
    const actionApproval = isWorkflowActionApprovalInvocationV1(invocation);
    const approvalFacts = React.useMemo(() => actionApproval
        ? WorkflowActionApprovalFactsV1Schema.safeParse(props.progress.result).data : undefined, [actionApproval, props.progress.result]);
    const canAnswerActionApproval = approvalFacts !== undefined
        && props.viewerAccountId === props.run.ownerAccountId && !isTerminalWorkflowRunState(props.run.state);
    // The question's value to read is what the Action would do; the ids around it are bookkeeping.
    const block = React.useMemo(() => props.definition && props.acceptedContext
        ? resolveWorkflowInvocationBlock({ definition: props.definition, frozenChildren: props.acceptedContext.frozenChildren,
            invocationPath: props.progress.invocationPath })
        : undefined, [props.definition, props.acceptedContext, props.progress.invocationPath]);
    const progress = React.useMemo(() => {
        if (approvalFacts) return { ...props.progress, result: approvalFacts.input };
        if (block?.kind !== 'step' || props.progress.result === undefined) return props.progress;
        const { value } = readWorkflowStepResult(block, props.progress.result);
        return value === props.progress.result ? props.progress : { ...props.progress, result: value };
    }, [approvalFacts, block, props.progress]);
    const waitIdentity = React.useMemo<WorkflowReviewCardProps['waitIdentity']>(() => {
        if (progress.blockKind !== 'wait') return undefined;
        const approvalActionId = ActionIdSchema.safeParse(approvalFacts?.actionId).data;
        if (approvalFacts) return {
            allowWithdraw: false,
            title: resolveActionTitle(approvalFacts.actionId, approvalActionId ? getActionSpec(approvalActionId) : null),
            prompt: t('workflows.review.actionApprovalPrompt'),
            primaryLabel: t('notifications.actions.allow'),
        };
        if (isWorkflowAdmissionReviewInvocationV1(invocation)) {
            const facts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(progress.input);
            if (!facts.success) return undefined;
            const { repository, number, author, headSha } = facts.data;
            return { ...props.waitPresentation,
                allowWithdraw: false,
                title: t('workflows.review.prAdmissionTitle'),
                prompt: '',
                waitingLabel: `${repository} #${number} · ${author ?? t('workflows.review.prAdmissionUnknownAuthor')} · ${headSha}`,
                primaryLabel: t('workflows.review.prAdmissionApprove'),
                consequence: t('workflows.review.prAdmissionConsequence'),
            };
        }
        return block?.kind === 'wait' ? { allowWithdraw: workflowWaitAsksForAnswerV1(block), title: props.stepTitle === undefined ? workflowBlockReferenceLabel(block) : undefined,
            subtitle: props.stepTitle === undefined ? props.stepSubtitle : undefined, prompt: block.document.text,
            ...props.waitPresentation } : undefined;
    }, [block, props.stepSubtitle, props.stepTitle, props.waitPresentation, invocation, progress.blockKind, progress.input, approvalFacts]);
    // Only the answer to a question carries changed steps; an Action to allow and a pull request to let in carry none.
    const question = block?.kind === 'wait' && !actionApproval && !isWorkflowAdmissionReviewInvocationV1(invocation)
        ? `${props.run.id}:${invocation.id}:${invocation.attempt}` : null;
    const stepsGoAlong = useRunStepsGoAlong(props.run.id, accountLifetime?.scope ?? null, question);
    const mounted = useMountedRef();
    const [draft, setDraft] = React.useState(() => buffers.drafts.get(invocation.id));
    const visibleDraft = allowAuthoring || progress.blockKind === 'wait' ? draft : undefined;
    const [reading, setReading] = React.useState<WorkflowReviewReading>(() => buffers.readings.get(invocation.id)
        ?? { value: progress.result, revision: props.contentRevision });
    // Acceptance settles the pinned review to the authoritative invocation,
    // including answers made elsewhere and responses recovered after reconnect.
    if ((progress.review?.decision?.kind === 'use_result' || progress.review?.decision?.kind === 'withdraw') && reading.revision !== props.contentRevision) {
        setReading({ value: progress.result, revision: props.contentRevision });
        setDraft(undefined);
    }
    // An absent result is not a publication the person has read. Populate the
    // first private result as it arrives; established readings and edits stay pinned.
    if (reading.value === undefined && progress.result !== undefined) {
        setReading({ value: progress.result, revision: props.contentRevision });
    }
    React.useEffect(() => { buffers.readings.set(invocation.id, reading); }, [buffers, invocation.id, reading]);
    React.useEffect(() => {
        if (draft) buffers.drafts.set(invocation.id, draft); else buffers.drafts.delete(invocation.id);
    }, [buffers, invocation.id, draft]);
    const contractResult = React.useMemo(() => WorkflowResultContractSchema.safeParse(progress.resultContract), [progress.resultContract]);
    const contract = contractResult.success ? contractResult.data : undefined;
    const shown = React.useMemo(() => visibleDraft ? decodeWorkflowReviewDraft(visibleDraft.text, contract) : reading.value, [contract, visibleDraft, reading]);
    const canShowPlan = contract?.kind === 'json' && progress.blockKind !== 'wait';
    const plan = canShowPlan && shown !== undefined ? readWorkflowPlanResult(shown) : null;
    const rawProposal = plan?.proposal;
    const proposalContent = React.useMemo(() => rawProposal === undefined ? undefined : stableJsonStringify(rawProposal), [rawProposal]);
    const [validated, setValidated] = React.useState<Readonly<{ content: string; proposal: WorkflowDefinitionV1 | null }> | null>(null);
    const proposal = validated?.content === proposalContent ? validated?.proposal ?? null : null;
    const source = props.acceptedContext?.source;
    const definitionId = source === undefined ? undefined : readWorkflowSourceDefinitionId(source);
    const repository = source?.kind === 'repo' ? source.workflow : undefined;
    const project = props.acceptedContext?.workspaceTarget?.project;
    const sharesRunBlock = React.useMemo(() => {
        if (!props.definition || !proposal) return false;
        const runBlockIds = new Set(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(props.definition)).map(block => block.id));
        return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(proposal)).some(block => runBlockIds.has(block.id));
    }, [props.definition, proposal]);
    const canComparePlan = allowAuthoring && sharesRunBlock && (definitionId !== undefined || (repository !== undefined && project != null));
    type Comparison = NonNullable<Parameters<typeof useWorkflowDraftComparison>[0]['comparison']>;
    const [planComparison, setPlanComparison] = React.useState<{ proposal: WorkflowDefinitionV1; value: Comparison } | null>(null);
    const comparisonFocusReturnRef = React.useRef<FocusReturnTarget>(null);
    useWorkflowDraftComparison({
        comparison: canComparePlan && props.active && props.confirmed && props.callerAccess.canEdit && invocation.lifecycle !== 'superseded'
            && planComparison && planComparison.proposal === proposal ? planComparison.value : null,
        title: planComparison
            ? `${t('workflows.save.compare')} · ${planComparison.value.currentDraft.name}`
            : t('workflows.save.compare'),
        testIDPrefix: 'workflow-review-plan',
        focusReturnRef: comparisonFocusReturnRef,
        onRequestClose: () => setPlanComparison(null),
    });
    const uncertaintyAcknowledgementRequired = requiresUncertainPriorEffectsAcknowledgement({ invocation, progress });
    const uncertaintyAcknowledged = props.acknowledgeUncertainPriorEffects?.recordId === invocation.id
        && props.acknowledgeUncertainPriorEffects.contentRevision === props.contentRevision;
    const canGenerate = allowAuthoring && progress.blockKind === 'step' && (!uncertaintyAcknowledgementRequired || uncertaintyAcknowledged);
    const proposalMap = React.useMemo(() => proposal ? projectWorkflowFlow(proposal) : null, [proposal]);
    const resultSource = progress.review?.resultSource;
    const answeredBy = useAnsweredByLabel(resultSource);
    const resultSourceLabel = resultSource?.kind === 'human'
        ? answeredBy ?? undefined
        : resultSource?.kind === 'published'
            ? t(resultSource.by === 'agent' ? 'workflows.review.publishedByAgent' : 'workflows.review.publishedByYou') : undefined;
    const basePlanRunId = React.useMemo(() => deriveWorkflowPlanRunId(props.run.id, invocation.id), [props.run.id, invocation.id]);
    const [basePlanRun, setBasePlanRun] = React.useState<Readonly<{
        id: string; authoredDefinition: WorkflowDefinitionV1;
    }> | null>(null);
    const baseRun = basePlanRun?.id === basePlanRunId ? basePlanRun : null;
    const [proposalPlanRun, setProposalPlanRun] = React.useState<Readonly<{
        id: string; baseId: string; proposal: WorkflowDefinitionV1; matchesProposal: boolean;
    }> | null>(null);
    const matchesBaseProposal = React.useMemo(() => proposal !== null && baseRun !== null
        && matchesWorkflowAcceptedDefinitionV1(baseRun.authoredDefinition, proposal), [proposal, baseRun]);
    const alternateRun = proposal !== null && proposalPlanRun?.baseId === basePlanRunId && proposalPlanRun.proposal === proposal
        ? proposalPlanRun : null;
    const startedPlanRunId = matchesBaseProposal ? baseRun!.id : alternateRun?.matchesProposal ? alternateRun.id : null;
    const earlierPlanRunId = startedPlanRunId ? null : alternateRun?.id ?? baseRun?.id ?? null;
    const [pending, setPending] = React.useState(false);
    const busy = React.useRef(false);
    // An accepted answer stays busy until the hold itself moves on (its lifecycle or content changes),
    // so the primary shows one continuous pending state from the press to the answer (DESIGN-15 R8)
    // instead of going idle while the Run catches up.
    const awaitingHoldChange = React.useRef(false);
    React.useEffect(() => {
        if (!awaitingHoldChange.current) return;
        awaitingHoldChange.current = false;
        setPending(false);
    }, [invocation.lifecycle, props.contentRevision]);
    const [error, setError] = React.useState<WorkflowProblemPresentation | null>(null);
    const changeDraft = React.useCallback((next: WorkflowReviewDraft | undefined) => {
        if (next) buffers.drafts.set(invocation.id, next); else buffers.drafts.delete(invocation.id);
        setDraft(next);
    }, [buffers, invocation.id]);
    const changeReading = React.useCallback((next: WorkflowReviewReading) => {
        buffers.readings.set(invocation.id, next);
        setReading(next);
    }, [buffers, invocation.id]);
    const draftOwner = React.useRef({ props, progress, contract, contractResult, changeDraft, changeReading });
    draftOwner.current = { props, progress, contract, contractResult, changeDraft, changeReading };
    React.useLayoutEffect(() => {
        const lifetime = accountLifetime;
        if (!lifetime || actionApproval || !allowAuthoring) return;
        return registerMountedWorkflowDraftOwner({
            kind: 'review',
            getAddress: () => {
                const current = draftOwner.current.props;
                // Preparing the displayed buffer has no durable effect. Exact-read
                // confirmation still gates publishing and accepting this hold.
                return lifetime.isCurrent() && current.active && current.current()
                    && classifyWorkflowHoldV1({ lifecycle: current.invocation.lifecycle, isCurrent: true, progress: current.progress }) !== 'resolved'
                    ? { scope: lifetime.scope, draftId: current.invocation.id } : null;
            },
            execute: async (actionId, input, signal) => {
                if (actionId !== WORKFLOW_AUTHORING_ACTION_ID.reviewDraftSet) return { status: 'unavailable' };
                if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                if (!lifetime.isCurrent()) return { status: 'unavailable' };
                const latest = draftOwner.current;
                const parsed = WorkflowReviewDraftSetInputV1Schema.safeParse(input);
                if (!parsed.success) return { status: 'refused', reason: 'invalid_parameters' };
                if (parsed.data.runId !== latest.props.run.id) return { status: 'unavailable' };
                if (!latest.props.callerAccess.canEdit) return { status: 'refused', reason: 'workflow_draft_read_only' };
                if (busy.current) return { status: 'refused', reason: 'review_pending' };
                if (parsed.data.expectedContentRevision !== latest.props.contentRevision) return { status: 'refused', reason: 'stale_content_revision' };
                if ('operation' in parsed.data) {
                    const id = latest.props.invocation.id;
                    const hasDraft = latest.props.buffers.drafts.has(id);
                    if (parsed.data.operation === 'clear') {
                        if (!hasDraft) return { status: 'unchanged' };
                    } else {
                        if (!hasDraft && latest.props.buffers.readings.get(id)?.revision === latest.props.contentRevision) {
                            return { status: 'unchanged' };
                        }
                        latest.changeReading({ value: latest.progress.result, revision: latest.props.contentRevision });
                    }
                    latest.changeDraft(undefined);
                    return { status: 'applied' };
                }
                if (latest.props.progress.resultContract !== undefined && !latest.contractResult.success) return { status: 'refused', reason: 'invalid_review_contract' };
                const decoded = decodeExecutionRunResultObservation({ encoding: 'typed', value: parsed.data.value }, latest.contract);
                if (!decoded.ok) return { status: 'refused', reason: decoded.reason };
                const next = { text: serializeWorkflowReviewValue(decoded.value, latest.contract), contentRevision: parsed.data.expectedContentRevision };
                const before = latest.props.buffers.drafts.get(latest.props.invocation.id);
                if (before?.text === next.text && before.contentRevision === next.contentRevision) return { status: 'unchanged' };
                latest.changeDraft({ ...next, editedAt: Date.now() });
                return { status: 'applied' };
            },
        });
    }, [accountLifetime, props.run.id, invocation.id, props.active, invocation.lifecycle, actionApproval, allowAuthoring]);

    React.useEffect(() => {
        if (!allowAuthoring || !props.active || proposalContent === undefined) return;
        const controller = new AbortController();
        let current = true;
        void validateWorkflowPlanProposal(JSON.parse(proposalContent), controller.signal, accountLifetime).then((definition) => {
            if (current && props.current()) setValidated({ content: proposalContent, proposal: definition });
        }).catch((cause: unknown) => {
            if (current && props.current()) setError(resolveWorkflowProblemPresentation(cause));
        });
        return () => { current = false; controller.abort(); };
    }, [accountLifetime, allowAuthoring, props.active, props.current, proposalContent]);

    const canReadPlanRun = props.active && invocation.lifecycle !== 'superseded' && canShowPlan
        && ((reading.value !== undefined && readWorkflowPlanResult(reading.value) !== null)
            || plan !== null);
    React.useEffect(() => {
        if (!canReadPlanRun) return;
        const controller = new AbortController();
        let current = true;
        void workflowRunDetailActions.getRun(basePlanRunId, controller.signal).then(({ run, authoredDefinition, callerAccess }) => {
            if (current && props.current() && !callerAccess.historyOnly) setBasePlanRun({ id: run.id, authoredDefinition });
        }).catch(() => { /* An unavailable exact read leaves admission unconfirmed. */ });
        return () => { current = false; controller.abort(); };
    }, [canReadPlanRun, basePlanRunId, props.current, workflowRunDetailActions]);

    React.useEffect(() => {
        if (!canReadPlanRun || !baseRun || !proposal || matchesBaseProposal) return;
        const controller = new AbortController();
        let current = true;
        // The composer may edit the definition before admitting it at the proposal's reserved id.
        const readProposalRun = async () => {
            let fromRunId = props.run.id;
            while (current && props.current()) {
                const id = deriveWorkflowPlanRunId(fromRunId, invocation.id, proposal);
                const { run, authoredDefinition, callerAccess } = await workflowRunDetailActions.getRun(id, controller.signal);
                if (!current || !props.current() || callerAccess.historyOnly) return;
                const matchesProposal = matchesWorkflowAcceptedDefinitionV1(authoredDefinition, proposal);
                setProposalPlanRun({ id: run.id, baseId: baseRun.id, proposal, matchesProposal });
                if (matchesProposal) return;
                fromRunId = run.id;
            }
        };
        void readProposalRun().catch(() => { /* The last occupied Run remains available to open. */ });
        return () => { current = false; controller.abort(); };
    }, [canReadPlanRun, baseRun, matchesBaseProposal, proposal, props.current, props.run.id, invocation.id, workflowRunDetailActions]);

    const perform = async (operation: (current: () => boolean) => Promise<void>) => {
        if (busy.current || !props.callerAccess.canEdit || !props.active || !props.confirmed || !props.current()) return;
        const lifetime = accountLifetime;
        if (!lifetime) return;
        const current = () => mounted.current && lifetime.isCurrent() && props.current();
        busy.current = true;
        setPending(true);
        setError(null);
        try { await operation(current); }
        catch (cause) { if (current()) setError(readRefusedRunAnswer(props.run.id, lifetime.scope, cause)); }
        finally { busy.current = false; if (current() && !awaitingHoldChange.current) setPending(false); }
    };
    const complete = async (choice: WorkflowReviewChoice) => perform(async (current) => {
        if (actionApproval && (!canAnswerActionApproval || choice.mode !== 'use_result')) return;
        if (choice.mode === 'generate' && (!canGenerate || (uncertaintyAcknowledgementRequired
            && props.acknowledgeUncertainPriorEffects?.contentRevision !== choice.expectedContentRevision))) return;
        const scope = accountLifetime?.scope;
        const update = question !== null && scope && choice.mode === 'use_result'
            ? await readHeldRunUpdate({ runId: props.run.id, key: question, scope, actions: workflowRunDetailActions }) : undefined;
        if (!current()) return;
        const result = await workflowRunDetailActions.completeReview({ runId: props.run.id,
            invocation: { recordId: invocation.id }, ...choice,
            ...(choice.mode === 'use_result' && update ? { update } : {}),
            ...(actionApproval && choice.mode === 'use_result' ? { value: choice.value ?? 'allow' } : {}),
            ...(choice.mode === 'generate' && uncertaintyAcknowledgementRequired ? { acknowledgeUncertainPriorEffects: true as const } : {}),
            ...(choice.mode === 'use_result' && allowAuthoring && startedPlanRunId ? { followUp: { kind: 'run_started' as const, runId: startedPlanRunId } } : {}),
        });
        if (!current()) return;
        // `use_result` on a hold that is already completed (a plan result) leaves its lifecycle as it is.
        const latest = draftOwner.current.props;
        awaitingHoldChange.current = invocation.lifecycle !== 'completed'
            && latest.invocation.lifecycle === invocation.lifecycle && latest.contentRevision === props.contentRevision;
        props.onSettled(result.run, choice.mode === 'generate' ? undefined : invocation.id);
    });
    const comparePlan = async (event: unknown) => perform(async (current) => {
        if (!accountLifetime || proposal === null || !canComparePlan) return;
        comparisonFocusReturnRef.current = readPressFocusReturnTarget(event);
        let saved: Omit<Comparison, 'localDraft' | 'localDescription' | 'basis'>;
        if (definitionId) {
            const present = await getWorkflowDefinition({ definitionId, accountLifetime });
            const runRevision = source?.kind === 'saved' || source?.kind === 'automation' ? source.revision : undefined;
            saved = {
                sourceChangedSinceRun: runRevision !== undefined
                    && (runRevision.headerVersion !== present.revision.headerVersion || runRevision.bodyVersion !== present.revision.bodyVersion),
                currentDraft: buildWorkflowEditorDraftFromDefinition({ draftId: definitionId,
                    name: present.metadata.title, definition: present.definition }),
                currentDescription: present.metadata.description, currentRevision: present.revision,
                savedBy: present.savedBy, savedAt: present.savedAt,
            };
        } else if (repository && project) {
            const present = await getRepositoryWorkflow({ project: projectAcceptedWorkflowRunTarget(project),
                workflow: repository, accountLifetime });
            saved = {
                sourceChangedSinceRun: source?.kind === 'repo' && source.digest !== present.digest,
                currentDraft: buildWorkflowEditorDraftFromDefinition({ draftId: repository,
                    name: present.document.title ?? repositoryWorkflowTitle(present.path), definition: present.document.definition }),
                currentDescription: present.document.description, currentRevision: null,
            };
        } else return;
        if (!current()) return;
        setPlanComparison({ proposal, value: { ...saved, basis: 'proposal', localDescription: saved.currentDescription,
            localDraft: buildWorkflowEditorDraftFromDefinition({ draftId: saved.currentDraft.draftId,
                name: saved.currentDraft.name, definition: proposal }) } });
    });
    const editPlan = async (value: JsonValue, revision: string) => perform(async (current) => {
        if (!props.acceptedContext) return;
        const seed = buildWorkflowPlanReviewSeed({ value, proposal, run: props.run, acceptedContext: props.acceptedContext });
        if (invocation.lifecycle !== 'completed') {
            const result = await workflowRunDetailActions.completeReview({ runId: props.run.id, invocation: { recordId: invocation.id },
                expectedContentRevision: revision, mode: 'use_result', value, followUp: { kind: 'editing' } });
            if (!current()) return;
            props.onSettled(result.run);
        }
        if (current()) props.onOpenDraft(seed);
    });
    const runPlan = async (value: JsonValue, revision: string) => {
        if (!props.acceptedContext || !proposal || busy.current || !props.callerAccess.canEdit || !props.active || !props.confirmed || !props.current()) return;
        props.onOpenDraft({ ...buildWorkflowPlanReviewSeed({ value, proposal, run: props.run, acceptedContext: props.acceptedContext }),
            planReview: { invocationId: invocation.id, expectedContentRevision: revision, value,
                ...(earlierPlanRunId ? { runId: deriveWorkflowPlanRunId(alternateRun?.id ?? props.run.id, invocation.id, proposal) } : {}),
                completeReview: invocation.lifecycle !== 'completed',
                ...(props.run.origin.originSessionId ? { originSessionId: props.run.origin.originSessionId } : {}) } });
    };
    return <View style={!props.compact ? { flexGrow: 0, flexShrink: 1, minHeight: 0 } : progress.blockKind === 'wait' ? undefined : { flex: 1, minHeight: 0 }}>
        <WorkflowReviewCard progress={progress} contract={contract} waitForYou={progress.blockKind === 'wait'} invocationId={invocation.id}
            serverId={accountLifetime?.scope.serverId}
            presentation={props.presentation}
            onOpenWaitResource={accountLifetime?.isCurrent() ? async (intent) => (
                accountLifetime.isCurrent() && props.current() ? openResource(intent) : false
            ) : undefined}
            waitIdentity={waitIdentity ? { ...waitIdentity,
                alongside: stepsGoAlong && props.callerAccess.canEdit ? t('workflows.run.stepsEdit.goesWithAnswer') : undefined,
                stopLabel: actionApproval ? t('workflows.review.actionApprovalDeny') : undefined,
                onStop: actionApproval ? () => complete({ mode: 'use_result', value: 'deny', expectedContentRevision: reading.revision })
                    : waitIdentity.onStop ? () => perform(async () => { await waitIdentity.onStop?.(); }) : undefined } : undefined}
            previousAttemptResult={block?.kind === 'step' && props.previousAttemptResult !== undefined
                ? readWorkflowStepResult(block, props.previousAttemptResult).value : props.previousAttemptResult}
            generation={props.generation ? { ...props.generation,
                onStop: props.generation.onStop ? () => perform(async () => { await props.generation?.onStop?.(); }) : undefined } : undefined}
            contentRevision={props.contentRevision} lifecycle={invocation.lifecycle} isCurrent={invocation.lifecycle !== 'superseded'}
            reading={reading} onChangeReading={changeReading}
            draft={visibleDraft} onChangeDraft={changeDraft} onComplete={complete} canEditResult={allowAuthoring}
            onDiscuss={allowAuthoring ? props.onDiscuss : undefined}
            onComparePlan={canComparePlan ? comparePlan : undefined}
            onEditPlan={allowAuthoring ? editPlan : undefined} onRunPlan={allowAuthoring ? runPlan : undefined}
            startedPlanRunId={startedPlanRunId} earlierPlanRunId={earlierPlanRunId}
            onOpenPlanRun={props.onOpenRun} planProposalValid={proposal !== null}
            resultSourceLabel={resultSourceLabel}
            planProposalPreview={proposalMap ? <WorkflowFlowView projection={proposalMap} selectedNodeId={null} density="compact" /> : undefined}
            canGenerate={canGenerate} primaryActionPlacement="footer" fillHeight={props.compact} belowResult={props.belowResult}
            pending={pending} problem={error} disabled={!props.confirmed || !props.active || !props.current()}
            readOnly={!props.callerAccess.canEdit || invocation.lifecycle === 'superseded'
                || (actionApproval && !canAnswerActionApproval)
                || (progress.resultContract !== undefined && !contractResult.success)}
            parentPaused={props.run.state === 'paused' || props.run.state === 'pause_requested'}
            machineName={props.machineName} machineReachable={props.machineReachable} />
        {props.readState}
    </View>;
}
