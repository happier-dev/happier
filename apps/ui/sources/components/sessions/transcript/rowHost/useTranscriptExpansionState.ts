import * as React from 'react';
import { Platform } from 'react-native';
import { useTranscriptSetting } from '@/components/sessions/transcript/density/useTranscriptDensity';
import { createThinkingFoldedPredicate } from './transcriptRowRhythm';
import { isTranscriptPlanStepActive, type TranscriptPlanSteps } from '../planSteps/transcriptPlanSteps';
import { useCommittedTranscriptRef } from '../viewport/lifecycle/host/useCommittedTranscriptRef';
import type { TranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { useTranscriptToolCallsExpansionState } from './useTranscriptToolCallsExpansionState';

/** What decides a plan step's default disclosure. */
export type TranscriptPlanStepDisclosureFacts = Readonly<{
    /** The step has not finished (it runs, waits for the person, or is blocked). */
    active: boolean;
    /** It holds rows that were unread when this transcript was opened. */
    holdsUnread: boolean;
    /** One of its calls waits for the person's approval. */
    awaitsApproval: boolean;
}>;

export type TranscriptPlanStepDisclosure = Readonly<{ expanded: boolean; foldable: boolean }>;

const OPEN_UNFOLDABLE: TranscriptPlanStepDisclosure = Object.freeze({ expanded: true, foldable: false });
const OPEN: TranscriptPlanStepDisclosure = Object.freeze({ expanded: true, foldable: true });
const FOLDED: TranscriptPlanStepDisclosure = Object.freeze({ expanded: false, foldable: true });

/**
 * A plan step is open while it is active and folds when done, like thinking's default; a finished step that holds
 * unread rows stays open so the New divider is never buried. A person's open or close wins for the visit, except
 * that a step waiting on an approval cannot fold.
 */
export function resolveTranscriptPlanStepDisclosure(
    facts: TranscriptPlanStepDisclosureFacts,
    override: boolean | undefined,
): TranscriptPlanStepDisclosure {
    if (facts.awaitsApproval) return OPEN_UNFOLDABLE;
    const expanded = override ?? (facts.active || facts.holdsUnread);
    return expanded ? OPEN : FOLDED;
}

export function useTranscriptExpansionState(params: Readonly<{
    showToolCalls?: boolean;
    planSteps?: TranscriptPlanSteps | null;
    readVisiblePlanSteps?: () => ReadonlySet<string> | null;
    recordLocalTranscriptInteractionIntent: () => void;
    prepareLocalHeightChange: (mutation: TranscriptRowLayoutMutation) => 'anchor' | 'bottom' | 'none';
}>) {
    const {
        recordLocalTranscriptInteractionIntent,
        prepareLocalHeightChange,
    } = params;
    const sessionThinkingDisplayMode = useTranscriptSetting('sessionThinkingDisplayMode');
    const sessionThinkingInlinePresentation = useTranscriptSetting('sessionThinkingInlinePresentation');
    const thinkingDefaultExpanded =
        sessionThinkingDisplayMode === 'inline' && sessionThinkingInlinePresentation === 'full';
    const [thinkingExpandedByMessageId, setThinkingExpandedByMessageId] = React.useState<ReadonlyMap<string, boolean>>(
        () => new Map<string, boolean>(),
    );

    const resolveThinkingExpanded = React.useCallback((messageId: string): boolean => {
        return thinkingExpandedByMessageId.get(messageId) ?? thinkingDefaultExpanded;
    }, [thinkingDefaultExpanded, thinkingExpandedByMessageId]);

    const applyThinkingExpanded = React.useCallback((messageId: string, expanded: boolean) => {
        setThinkingExpandedByMessageId((prev) => {
            const prevValue = prev.get(messageId);
            if (prevValue === expanded) return prev;
            const next = new Map(prev);
            if (expanded === thinkingDefaultExpanded) {
                next.delete(messageId);
            } else {
                next.set(messageId, expanded);
            }
            return next;
        });
    }, [thinkingDefaultExpanded]);

    const prepareExpansionStateChange = React.useCallback((mutation: TranscriptRowLayoutMutation) => {
        const heightPolicy = prepareLocalHeightChange(mutation);
        if (Platform.OS !== 'web' || heightPolicy !== 'bottom') {
            recordLocalTranscriptInteractionIntent();
        }
    }, [prepareLocalHeightChange, recordLocalTranscriptInteractionIntent]);

    const toolCallsExpansion = useTranscriptToolCallsExpansionState({
        showToolCalls: params.showToolCalls,
        prepareExpansionStateChange,
    });

    // Keep an explicit disclosure or a step the person was reading when it finished for this visit.
    const [planStepExpandedById, setPlanStepExpandedById] = React.useState<ReadonlyMap<string, boolean>>(
        () => new Map<string, boolean>(),
    );
    const { planSteps, readVisiblePlanSteps } = params;
    const previousPlanSteps = React.useRef(planSteps);
    const keepReading = React.useMemo(() => {
        const previous = previousPlanSteps.current;
        if (!previous || !planSteps || previous === planSteps || !readVisiblePlanSteps) return null;
        const finished = planSteps.steps.filter(step => {
            const before = previous.byId.get(step.id);
            return before && isTranscriptPlanStepActive(before) && !isTranscriptPlanStepActive(step)
                && !planStepExpandedById.has(step.id);
        });
        if (finished.length === 0) return null;
        const visible = readVisiblePlanSteps();
        if (!visible?.size) return null;
        const reading = finished.filter(step => visible.has(step.id)).map(step => step.id);
        return reading.length === 0 ? null : new Set(reading);
    }, [planSteps, planStepExpandedById, readVisiblePlanSteps]);
    useCommittedTranscriptRef(previousPlanSteps, planSteps);
    React.useLayoutEffect(() => {
        if (!keepReading) return;
        setPlanStepExpandedById(previous => {
            const next = new Map(previous);
            for (const id of keepReading) {
                if (!next.has(id)) next.set(id, true);
            }
            return next;
        });
    }, [keepReading]);

    const resolvePlanStepDisclosure = React.useCallback(
        (stepId: string, facts: TranscriptPlanStepDisclosureFacts): TranscriptPlanStepDisclosure =>
            resolveTranscriptPlanStepDisclosure(facts, planStepExpandedById.get(stepId)
                ?? (keepReading?.has(stepId) ? true : undefined)),
        [keepReading, planStepExpandedById],
    );
    const setPlanStepExpanded = React.useCallback((stepId: string, expanded: boolean) => {
        prepareExpansionStateChange({ reason: expanded ? 'expand' : 'collapse', sourceId: stepId });
        setPlanStepExpandedById((prev) => {
            if (prev.get(stepId) === expanded) return prev;
            const next = new Map(prev);
            next.set(stepId, expanded);
            return next;
        });
    }, [prepareExpansionStateChange]);

    const setThinkingExpanded = React.useCallback((messageId: string, expanded: boolean) => {
        if (resolveThinkingExpanded(messageId) === expanded) return;
        prepareExpansionStateChange({
            reason: expanded ? 'expand' : 'collapse',
            sourceId: messageId,
        });
        applyThinkingExpanded(messageId, expanded);
    }, [applyThinkingExpanded, prepareExpansionStateChange, resolveThinkingExpanded]);

    // An inline thought folded to its one line: it draws no action row, so it joins its run (`transcriptRowRhythm.ts`).
    const resolveThinkingFolded = React.useMemo(
        () => createThinkingFoldedPredicate(sessionThinkingDisplayMode, resolveThinkingExpanded),
        [resolveThinkingExpanded, sessionThinkingDisplayMode],
    );

    return {
        ...toolCallsExpansion,
        resolvePlanStepDisclosure,
        resolveThinkingExpanded,
        resolveThinkingFolded,
        setPlanStepExpanded,
        setThinkingExpanded,
    };
}
