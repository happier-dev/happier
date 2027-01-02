import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { CustomModalInjectedProps } from '@/modal';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { t } from '@/text';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { KeyboardShortcutContextBridge, useKeyboardShortcutContextSnapshot, type KeyboardShortcutContextSnapshot } from '@/keyboard';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowCardModal } from './useWorkflowCardModal';
import type { WorkflowRunComposer as WorkflowRunComposerComponent } from './WorkflowRunComposer';
import type { ExperimentOfferedVersions, ExperimentStartSeed } from '@/components/experiments/experimentStartDraft';
import { isUnchangedExperimentStarter } from '@/components/experiments/experimentStarter';
import { WorkflowAccountLifetimeProvider, useWorkflowAccountLifetime } from '../workflowAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const LazyWorkflowRunComposer = retryableLazy(async () => ({
    default: (await import('./WorkflowRunComposer')).WorkflowRunComposer,
}));

const LazyWorkflowExperimentStart = retryableLazy(async () => ({
    default: (await import('./WorkflowExperimentStart')).WorkflowExperimentStart,
}));

/**
 * The focused-modal presenter for the workflow start composer.
 *
 * Run now anchors to its button; other entry points use the canonical modal.
 * Both presentations share the same composer and preserve the caller's draft.
 *
 * Closing (outside press or Escape) cancels only the unsubmitted command. The caller's draft, values and
 * pending Run id are untouched.
 */
export type WorkflowRunComposerModalProps = React.ComponentProps<typeof WorkflowRunComposerComponent> & Readonly<{
    /** Only the start of an experiment compares versions. */
    offeredVersions?: ExperimentOfferedVersions;
    experimentSeed?: ExperimentStartSeed;
    experimentSettings?: Parameters<React.ComponentProps<typeof WorkflowRunComposerComponent>['onRun']>[7];
}>;

/**
 * A finished Run used again is a question of its own window (lab agents-at-work, story 4), and so is a suite: what is
 * chosen there is for this Run only, and leaves the suite as it is saved. Trying out an unsaved one stays at its button.
 */
const asksInWindow = (props: WorkflowRunComposerModalProps): boolean => props.reuseReview !== undefined
    || (props.definition?.purpose === 'suite' && !props.testRun);

function WorkflowRunComposerModal(
    props: WorkflowRunComposerModalProps & CustomModalInjectedProps & Readonly<{
        keyboardContext: KeyboardShortcutContextSnapshot;
        accountLifetime?: ServerAccountScopeLifetime | null;
    }>,
): React.ReactElement {
    // The modal owns dismissal (`onRequestClose`); the anchored composer has no Cancel row.
    const { keyboardContext, accountLifetime, offeredVersions: _offeredVersions, experimentSeed: _experimentSeed, experimentSettings: _experimentSettings, onClose, setChrome, ...composerProps } = props;
    const gutter = useFlowSheetGutterPx();
    const reviews = asksInWindow(composerProps);
    const reviewWindow = React.useMemo(() => reviews && setChrome ? { onClose, setChrome } : undefined, [onClose, reviews, setChrome]);
    return <WorkflowAccountLifetimeProvider value={accountLifetime}><KeyboardShortcutContextBridge snapshot={keyboardContext}>
        {/* The identity lead and form share the card's edge at every width. */}
        <View style={reviews ? styles.review : styles.inset}>
            <React.Suspense fallback={null}>
                <LazyWorkflowRunComposer {...composerProps} reviewWindow={reviewWindow} autoFocusComposer={composerProps.autoFocusComposer ?? !reviews}
                    contentPaddingHorizontal={composerProps.contentPaddingHorizontal ?? (reviews ? gutter : COMPOSER_CONTENT_HORIZONTAL_INSET)} />
            </React.Suspense>
        </View>
    </KeyboardShortcutContextBridge></WorkflowAccountLifetimeProvider>;
}

/** An experiment asks what should get better, not for its Workflow's inputs; the review around it is the same. */
function WorkflowExperimentStartModal(props: React.ComponentProps<typeof WorkflowRunComposerModal>): React.ReactElement {
    const { keyboardContext, ...start } = props;
    return <KeyboardShortcutContextBridge snapshot={keyboardContext}>
        <React.Suspense fallback={null}><LazyWorkflowExperimentStart {...start} /></React.Suspense>
    </KeyboardShortcutContextBridge>;
}

export function useWorkflowRunComposerModal(params: Readonly<{
    /** The caller's explicit intent to review and start this workflow. */
    open: boolean;
    /**
     * Composer props, or `null` while the definition they describe is unread.
     * A null value closes the presentation rather than showing an empty form.
     */
    props: WorkflowRunComposerModalProps | null;
    testID?: string;
    anchorRef?: React.RefObject<View | null>;
    /**
     * What the sheet opens below where the control that opened it isn't drawn as a view of its own (the editor's
     * compact header): the header's save line, never over it. Focus returns to `anchorRef`.
     */
    placementRef?: React.RefObject<View | null>;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Opened without a press on Run now (a link, a test run), or by a page that can't say where it runs: the sheet waits for Start. */
    waitForStart?: boolean;
}>): React.ReactElement | null {
    const keyboardContext = useKeyboardShortcutContextSnapshot();
    const accountLifetime = useWorkflowAccountLifetime(params.accountLifetime);
    // A retained page can finish preparing its review while a different page is shown.
    const presented = useLayoutPresentationActive(params.open);
    const open = params.open && presented;
    const hostedIntentRef = React.useRef(false);
    hostedIntentRef.current = open && params.props !== null;
    const onRunRef = React.useRef(params.props?.onRun);
    onRunRef.current = params.props?.onRun;
    // The canonical host retains content for its exit motion. Its retired Start must not
    // admit a new command; an already pending/reconciling command remains caller-owned.
    const runForCurrentIntent = React.useCallback<WorkflowRunComposerModalProps['onRun']>((...args) => {
        if (hostedIntentRef.current) onRunRef.current?.(...args);
    }, []);
    const onCancel = params.props?.onCancel;
    const cancelHostedIntent = React.useCallback(() => {
        hostedIntentRef.current = false;
        onCancel?.();
    }, [onCancel]);
    const modalProps = React.useMemo(() => params.props === null ? null
        : { ...params.props, onRun: runForCurrentIntent, startWhenNothingToChoose: params.waitForStart !== true,
            keyboardContext, accountLifetime }, [accountLifetime, keyboardContext, params.props, params.waitForStart, runForCurrentIntent]);
    // A test run tries out the Workflow as it is being written, so it always asks for that Workflow's inputs.
    const definition = params.props?.testRun || params.props?.reuseReview ? undefined : params.props?.definition;
    const experiment = React.useMemo(() => isUnchangedExperimentStarter(definition), [definition]);
    const question = params.props !== null && asksInWindow(params.props);
    useWorkflowCardModal({
        open,
        component: experiment ? WorkflowExperimentStartModal : WorkflowRunComposerModal,
        props: modalProps,
        title: params.props?.workflowName ?? t('workflows.start.workflow'),
        testID: params.testID ?? 'workflow-run-inputs-modal',
        // The card's body is the one scroller: a long preview (identity, steps, inputs, where it runs) keeps
        // Start reachable on a short phone or at large text instead of under the sheet's edge.
        ...(experiment || question ? { webPlacement: 'top' as const } : {}),
        chrome: experiment || question ? { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' },
            testID: experiment ? 'experiment-start-window' : params.testID ?? 'workflow-run-inputs-modal' } : { ...createAnchoredSheetChrome({
            title: params.props?.workflowName ?? t('workflows.start.workflow'),
            testID: params.testID ?? 'workflow-run-inputs-modal',
            ...(params.anchorRef?.current ? { anchor: { kind: 'view', ref: params.anchorRef } as const }
                : params.placementRef?.current ? { anchor: { kind: 'view', ref: params.placementRef } as const } : {}),
        }), header: 'none', bodyScroll: 'auto' },
        focusReturnRef: params.anchorRef,
        ...(params.props === null ? {} : { onRequestClose: cancelHostedIntent }),
    });
    return null;
}

const styles = StyleSheet.create((theme) => ({
    /** The anchored sheet has no header of its own: the composer's lead keeps its marks clear of the top edge. */
    inset: { paddingTop: theme.space.s12 },
    review: { paddingBottom: theme.space.s8 },
}));
