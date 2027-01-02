import * as React from 'react';
import { View } from 'react-native';

import { Modal } from '@/modal';
import type { PopoverAnchor } from '@/components/ui/popover';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';

import type { CustomModalInjectedProps, ModalCommandBridgeProps } from '@/modal/types';

import type { ReviewInputSelection, ReviewInputSelectionProjection } from './useReviewExecutionRunLaunchOptions';
import { SessionInteractiveExecutionRunDraftView } from './SessionInteractiveExecutionRunDraftView';
import { askFirstReviewStep, type ReviewDraftStep } from '@/components/reviews/start/reviewTryItDraft';
import { readReviewLauncherSteps } from './reviewLauncherSelection';
import { createReviewStartSheetChrome, type ReviewStartSheetHead } from './reviewStartSheetChrome';

type LaunchSelection = ReviewInputSelection;
export type ReviewInputSelectionRequest = Readonly<{
    anchor?: PopoverAnchor;
    commandBridge?: React.ComponentType<ModalCommandBridgeProps>;
    sessionId: string | null;
    serverId: string;
    workspace?: React.ComponentProps<typeof SessionInteractiveExecutionRunDraftView>['workspace'];
    draft: Readonly<Record<string, unknown>>;
    /** The Session's Run QA keeps its own draft beside the ordinary Review's. */
    runQa?: boolean;
    /** The Review reads exactly this comparison; there is no Changes choice. */
    comparisonReview?: React.ComponentProps<typeof SessionInteractiveExecutionRunDraftView>['comparisonReview'];
    capturedSubjectLabel?: string | undefined;
    /** Omitting a projection starts the authored Review; projections return input without invoking it. */
    projection?: ReviewInputSelectionProjection;
    isCurrent: () => boolean;
}>;

/** Global Review authoring and no-invoke projections share one body and modal lifecycle. */
export function ReviewExecutionRunLaunchSelectionModal(props: CustomModalInjectedProps & ReviewInputSelectionRequest & Readonly<{
    onResolve: (selection: LaunchSelection | null) => void;
}>) {
    const { onResolve, setChrome } = props;
    // The start publishes its own footer (Machine, Save as workflow, Cancel, Start review); one stable sheet
    // binding and stable callbacks keep the memoized body from rendering again when the footer lands.
    const [footer, setFooter] = React.useState<React.ReactNode>(null);
    const [head, setHead] = React.useState<ReviewStartSheetHead | undefined>(undefined);
    const cancel = React.useCallback(() => onResolve(null), [onResolve]);
    const sheet = React.useMemo(() => ({ onFooterChange: setFooter, onHeadChange: setHead, onCancel: cancel }), [cancel]);
    // The sheet's one focus input is step Focus: drafted instructions seed the first step's Focus there.
    const initialActionInput = React.useMemo(() => seedReviewLauncherFocus(props.draft), [props.draft]);
    useModalCardChrome(setChrome, React.useMemo(() => ({ ...createReviewStartSheetChrome(props.anchor, head), footer }), [footer, head, props.anchor]));
    return <View testID="review-execution-run-launch-selection">
        <SessionInteractiveExecutionRunDraftView sessionId={props.sessionId} serverId={props.serverId} workspace={props.workspace}
            intent="review" initialActionInput={initialActionInput} capturedSubjectLabel={props.capturedSubjectLabel}
            comparisonReview={props.comparisonReview} runQa={props.runQa}
            reviewSelectionProjection={props.projection} selectionIsCurrent={props.isCurrent} onLaunchSelection={onResolve}
            onStartAccepted={cancel} onRunStarted={cancel} sheet={sheet} />
    </View>;
}

/** Native/modal lifecycle boundary; dismissal never admits a review or carries a readiness receipt. */
export function presentReviewExecutionRunLaunchSelection(request: ReviewInputSelectionRequest) {
    let modalId = '';
    let settled = false;
    let hideAfterShow = false;
    let resolveResult!: (selection: LaunchSelection | null) => void;
    const result = new Promise<LaunchSelection | null>((resolve) => { resolveResult = resolve; });
    const settle = (selection: LaunchSelection | null) => {
        if (settled) return;
        settled = true;
        resolveResult(selection);
        if (modalId) Modal.hide(modalId);
        else hideAfterShow = true;
    };
    const close = () => settle(null);
    modalId = Modal.show({
        component: ReviewExecutionRunLaunchSelectionModal,
        props: { ...request, onResolve: settle },
        commandBridge: request.commandBridge,
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
        webPlacement: 'top',
        chrome: createReviewStartSheetChrome(request.anchor),
    });
    if (!modalId) close();
    else if (hideAfterShow) Modal.hide(modalId);
    return { result, close, presented: Boolean(modalId) };
}

function seedReviewLauncherFocus(draft: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const instructions = typeof draft.instructions === 'string' ? draft.instructions.trim() : '';
    if (!instructions) return draft;
    const steps: readonly ReviewDraftStep[] = readReviewLauncherSteps({ ...draft });
    return { ...draft, steps: askFirstReviewStep(steps, instructions) };
}
