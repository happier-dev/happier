import * as React from 'react';

import { Modal } from '@/modal';
import { t } from '@/text';
import {
    isBackwardRouteRemovalAction,
    runUnsavedChangesGuard,
    type ActiveUnsavedChangesGuard,
} from '@/utils/navigation/runGuardedNavigation';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';

type NavigationDispatcher = Readonly<{ dispatch?: (action: unknown) => void }>;

/**
 * One unsaved-draft departure contract for an authoring page.
 *
 * Cancel, native/hardware Back, the shell's own navigation and a browser unload
 * are the same decision about the same dirty draft, and each authoring host was
 * re-deriving it: the canonical copy keys, the discard/save wiring, the
 * intercepted-action continuation and the Cancel runner. This binds a host's
 * dirty state to the existing guard owners once so the decision has a single
 * shape, and returns explicit departure and Back entry points for that page.
 * A host may pop on Back while explicit Discard returns to a fixed destination;
 * both continuations still run through this same dirty decision.
 *
 * It owns no draft: `isDirty`, `onDiscard` and `onSave` stay with the host that
 * knows what changed and how to commit it. `continueOnSave` is deliberately
 * fixed to `false` because a save owner decides where the person goes next, and
 * a refused save must never navigate away from work it did not persist.
 */
export function useUnsavedDraftNavigationGuard(params: Readonly<{
    navigation: unknown;
    focused?: boolean;
    isDirty: boolean;
    /** A mounted producer can publish its dirty fact before React commits its notification. */
    isDirtyRef?: React.MutableRefObject<boolean>;
    /** Clears the host's own dirty bookkeeping once the person discards. */
    onDiscard?: () => void;
    /** Commits through the host's canonical save owner; `false` keeps the page. */
    onSave?: () => boolean | Promise<boolean>;
    /** Where an allowed departure goes when no intercepted action was supplied. */
    onLeave?: () => void;
    /** Back/history may pop an existing entry while an explicit discard has a fixed destination. */
    onBack?: () => void;
    canLeaveHistoryWithoutDiscard?: () => boolean;
    /** A source-owning host can retire a pending decision without touching its replacement draft. */
    captureDecisionCurrentness?: () => () => boolean;
    enabled?: boolean;
    /** Settle pending editor work before asking about or continuing a departure. */
    prepareGuard?: ActiveUnsavedChangesGuard['prepareGuard'];
    /** Read pending editor state synchronously for browser unload. */
    readDirtyOnUnload?: () => boolean;
    tag: string;
}>): Readonly<{ requestLeave: () => void; requestLeaveAndWait: (isCurrent?: () => boolean) => Promise<boolean>; requestBack: () => void; allowSavedNavigation: () => void }> {
    const { isDirty, navigation, onDiscard, onLeave, onBack = onLeave, onSave, captureDecisionCurrentness, canLeaveHistoryWithoutDiscard, tag } = params;
    const { prepareGuard } = params;
    const localDirtyRef = React.useRef(isDirty);
    localDirtyRef.current = isDirty;
    const isDirtyRef = params.isDirtyRef ?? localDirtyRef;
    const ignoreRef = React.useRef(false);

    const requestDecision = React.useCallback(async () => {
        const isCurrent = captureDecisionCurrentness?.();
        const decision = await promptUnsavedChangesAlert(
        (title, message, buttons) => Modal.alert(title, message, buttons),
        {
            title: t('common.discardChanges'),
            message: t('common.unsavedChangesWarning'),
            discardText: t('common.discard'),
            ...(onSave ? { saveText: t('common.save') } : {}),
            keepEditingText: t('common.keepEditing'),
        },
        );
        return isCurrent && !isCurrent() ? 'keepEditing' : decision;
    }, [captureDecisionCurrentness, onSave]);
    const discard = React.useCallback(() => {
        isDirtyRef.current = false;
        onDiscard?.();
    }, [isDirtyRef, onDiscard]);
    const continueNavigation = React.useCallback((action: unknown) => {
        if (onBack && isBackwardRouteRemovalAction(action)) {
            onBack();
            return;
        }
        const dispatch = (navigation as NavigationDispatcher | null)?.dispatch;
        if (action && typeof dispatch === 'function') {
            dispatch(action);
            return;
        }
        onLeave?.();
    }, [navigation, onBack, onLeave]);

    const guard = React.useMemo<ActiveUnsavedChangesGuard>(() => ({
        isDirtyRef,
        ignoreRef,
        requestDecision,
        onDiscard: discard,
        onSave,
        continueOnSave: false,
        onHistoryLeave: onBack,
        canLeaveHistoryWithoutDiscard,
        prepareGuard,
        tag,
    }), [canLeaveHistoryWithoutDiscard, discard, isDirtyRef, onBack, onSave, prepareGuard, requestDecision, tag]);

    useUnsavedChangesBeforeRemoveGuard({
        focused: params.focused,
        isDirty,
        isDirtyRef,
        ignoreRef,
        requestDecision,
        onDiscard: discard,
        onSave,
        continueOnSave: false,
        onHistoryLeave: onBack,
        canLeaveHistoryWithoutDiscard,
        enabled: params.enabled,
        prepareGuard,
        readDirtyOnUnload: params.readDirtyOnUnload,
        interceptWhenClean: prepareGuard !== undefined,
        onContinue: continueNavigation,
        tag,
    });

    const requestLeaveAndWait = React.useCallback(async (isCurrent?: () => boolean) => {
        if (isCurrent && !isCurrent()) return false;
        return await runUnsavedChangesGuard(isCurrent ? {
            ...guard,
            requestDecision: async () => {
                const decision = await guard.requestDecision();
                return isCurrent() ? decision : 'keepEditing';
            },
        } : guard, () => onLeave?.());
    }, [guard, onLeave]);
    // UI event handlers open the decision without awaiting the person's response.
    // Actions await that same decision to report its actual terminal outcome.
    const requestLeave = React.useCallback(() => {
        void requestLeaveAndWait();
    }, [requestLeaveAndWait]);

    const requestBack = React.useCallback(() => {
        void runUnsavedChangesGuard(guard, () => onBack?.(), 'history');
    }, [guard, onBack]);

    const allowSavedNavigation = React.useCallback(() => {
        ignoreRef.current = true;
        isDirtyRef.current = false;
    }, [isDirtyRef]);

    return React.useMemo(() => ({ requestLeave, requestLeaveAndWait, requestBack, allowSavedNavigation }), [requestLeave, requestLeaveAndWait, requestBack, allowSavedNavigation]);
}
