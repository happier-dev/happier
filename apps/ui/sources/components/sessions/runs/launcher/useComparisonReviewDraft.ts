import * as React from 'react';
import type { ReviewEngineInventory } from '@happier-dev/protocol/reviews/reviewEngines';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import { applyReviewWalkthroughNarrator, resolveReviewWalkthroughPlan, type ReviewWalkthroughEngine } from '@/sync/domains/reviews/reviewWalkthroughPlan';
import type { ScmReviewComparisonSelector } from '@/sync/domains/scm/diffSummary/selection';
import { projectReviewWalkthroughEngine, projectReviewWalkthroughEngines, startReviewOfComparison } from '@/sync/ops/reviews/reviewWalkthrough';
import { t } from '@/text';
import type { useReviewEngineInventory } from './useReviewEngineInventory';
import { readReviewInventoryItemForReviewer, readReviewLauncherReviewers } from './reviewLauncherSelection';

const EMPTY_ENGINES: readonly ReviewWalkthroughEngine[] = [];

/** Declarative comparison context; instructions and reviewer choices stay in the Run draft. */
export type ComparisonReviewDraftInput = Readonly<{
    cwd: string;
    comparison: ScmReviewComparisonSelector;
    comparisonId?: string | null;
    originRunId?: string;
    scopeLabel: string;
    scopeDetail?: string | null;
    defaultWalkthrough: boolean;
    preselectedEngineIds?: readonly string[];
    /** The existing comparison pane receives the accepted reviewers and captured walkthrough. */
    origin?: Readonly<{ scopeId: string; tab: DetailsTab }>;
}>;

/** Comparison and narrator policy only. R owns Who, instructions, launch options and submission. */
export function useComparisonReviewDraft(params: Readonly<{
    sessionId: string | null;
    machineId?: string;
    serverId: string | null;
    comparisonReview: ComparisonReviewDraftInput | null;
    actionInput: Record<string, unknown>;
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    reviewInventory: ReturnType<typeof useReviewEngineInventory>;
}>) {
    const inventory = params.reviewInventory.status === 'ready' ? params.reviewInventory.inventory : null;
    const enginesError = params.reviewInventory.status === 'error' ? params.reviewInventory.error : null;
    const enginesFailure = params.reviewInventory.status === 'error' ? params.reviewInventory.failure : undefined;
    const walkthrough = Array.isArray(params.actionInput.outputs)
        ? params.actionInput.outputs.includes('walkthrough') : params.comparisonReview?.defaultWalkthrough ?? false;
    const narrator = params.actionInput.narrator;
    const narratorEngineId = narrator && typeof narrator === 'object' && 'engineId' in narrator && typeof narrator.engineId === 'string'
        ? narrator.engineId : null;
    const enabled = params.comparisonReview !== null;
    const pinnedComparisonId = params.comparisonReview?.comparisonId ?? params.comparisonReview?.comparison.comparisonId;
    const engines = React.useMemo(() => inventory ? projectReviewWalkthroughEngines(inventory) : EMPTY_ENGINES, [inventory]);
    const planForInventory = React.useCallback((current: ReviewEngineInventory | null, available: readonly ReviewWalkthroughEngine[]) =>
        resolveReviewWalkthroughPlan({ engines: available, reviewers: readReviewLauncherReviewers(params.actionInput),
            walkthrough, narratorEngineId, resolveReviewerEngine: reviewer => {
                const item = readReviewInventoryItemForReviewer(current ?? undefined, reviewer);
                return item && { ...projectReviewWalkthroughEngine(item), engineId: reviewer.engineId };
            } }), [params.actionInput, walkthrough, narratorEngineId]);
    const plan = React.useMemo(() => planForInventory(inventory, engines), [engines, inventory, planForInventory]);
    // The retained draft uses [] to remember an explicit findings-only choice.
    // The Action represents that choice by omitting outputs. A walkthrough carries the narrator the sheet names.
    const launchInput = React.useMemo(() => {
        const launchInput = pinnedComparisonId && pinnedComparisonId !== params.actionInput.comparisonId
            ? { ...params.actionInput, comparisonId: pinnedComparisonId }
            : params.actionInput;
        if (!enabled || !Array.isArray(launchInput.outputs) || launchInput.outputs.length > 0) {
            return applyReviewWalkthroughNarrator(launchInput, plan);
        }
        const { outputs: _outputs, ...input } = launchInput;
        return input;
    }, [enabled, params.actionInput, pinnedComparisonId, plan]);
    const submit = React.useCallback(async (submission: Readonly<{
        start: (actionId: 'review.start', input: Record<string, unknown>, operationId: string) => Promise<ActionExecuteResult>;
        input: Record<string, unknown>;
        instructions: string;
        operationId: string;
        readyInventory?: ReviewEngineInventory;
        authority?: Parameters<typeof startReviewOfComparison>[0]['authority'];
    }>) => {
        if (!params.comparisonReview) throw new Error(t('common.unavailable'));
        let actionResult: ActionExecuteResult | null = null;
        let capturedComparisonId = typeof submission.input.comparisonId === 'string' ? submission.input.comparisonId : null;
        const retainCapturedComparison = () => {
            if (capturedComparisonId) params.setActionInput(previous => ({ ...previous, comparisonId: capturedComparisonId }));
        };
        const instructions = typeof submission.input.instructions === 'string' ? submission.input.instructions : submission.instructions;
        const exactPlan = submission.readyInventory
            ? planForInventory(submission.readyInventory, projectReviewWalkthroughEngines(submission.readyInventory)) : plan;
        const comparison = await startReviewOfComparison({ ...params.comparisonReview,
            comparisonId: pinnedComparisonId ?? capturedComparisonId,
            sessionId: params.sessionId, machineId: params.machineId, serverId: params.serverId, plan: exactPlan,
            instructions: instructions.trim() || t('reviewWalkthrough.dialog.defaultInstructions'),
            launchInput: submission.input,
            authority: submission.authority,
            start: async input => {
                capturedComparisonId = typeof input.comparisonId === 'string' ? input.comparisonId : null;
                try {
                    actionResult = await submission.start('review.start', input, submission.operationId);
                } catch (error) {
                    retainCapturedComparison();
                    throw error;
                }
                return actionResult;
            },
        });
        // Accepted work clears the original draft currentness. Only a held/refused attempt
        // retains its captured source for the person's next explicit retry.
        if (!comparison.ok) retainCapturedComparison();
        return { comparison, actionResult, capturedComparisonId, walkthrough: exactPlan.walkthrough };
    }, [params.comparisonReview, params.sessionId, params.machineId, params.serverId, params.setActionInput, pinnedComparisonId, plan, planForInventory]);
    // One identity while nothing it shows changes: the form's options read it.
    const { setActionInput, reviewInventory: { refresh } } = params;
    const fields = React.useMemo(() => ({
        plan, walkthrough,
        onSelectNarrator: (engineId: string) => setActionInput(previous => ({ ...previous, narrator: { engineId } })),
        error: enginesError,
        failure: enginesFailure,
        onRetry: enginesError ? refresh : undefined,
    }), [enginesError, enginesFailure, refresh, plan, setActionInput, walkthrough]);
    return { plan, engines, enginesError, submit, fields, launchInput };
}
