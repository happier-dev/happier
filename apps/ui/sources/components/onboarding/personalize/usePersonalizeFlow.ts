import * as React from 'react';

import type { ThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { useApplyThemeSelection } from '@/components/settings/appearance/useApplyThemeSelection';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getThemeTryOnOwner } from '@/theme/profiles/themeTryOnRuntime';
import { readSystemTheme, resolveThemeRuntimeVisualTheme } from '@/theme/profiles/themeProfileRuntime';
import { readThemeProfileReferenceSelection } from '@/theme/profiles/themeProfilePersistence';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useHomeSetupDismissals } from '@/components/hub/layout/useHomeSetupDismissals';
import { storage } from '@/sync/domains/state/storage';
import { personalizeProgressState, readPersonalizeProgress, useStoredPersonalizeProgress } from '@/sync/domains/state/onboardingUiState';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';

import { createPersonalizeFlowActions, type PersonalizeFlowPorts } from './personalizeFlowController';
import {
    PERSONALIZE_SETUP_ENTRY_ID,
    isPersonalizeStep,
    nextPersonalizePage,
    normalizePersonalizeProgress,
    previousPersonalizePage,
    resolvePersonalizeResumePage,
    type PersonalizeChoices,
    type PersonalizePageId,
    type PersonalizeProgress,
    type StartingStyleId,
    type ThemeModeChoice,
} from './personalizeFlowModel';

/** The flow's actions bound to the real writers: Account and device settings, the theme owner, Home setup. */
export function usePersonalizeFlowActions(assertCurrent: () => void) {
    const { setSetting } = useSettingActionFeedback({ beforeLocalCommit: assertCurrent });
    const applyThemeSelection = useApplyThemeSelection(assertCurrent);
    const { dismiss } = useHomeSetupDismissals();
    return React.useMemo(() => {
        const ports: PersonalizeFlowPorts = {
            readAccount: () => storage.getState().settings,
            readLocal: () => storage.getState().localSettings,
            writeSetting: (write) => { assertCurrent(); return setSetting(write, write.value); },
            applyTheme: mode => applyThemeSelection(mode),
            readProgress: () => normalizePersonalizeProgress(readPersonalizeProgress()),
            writeProgress: (progress) => {
                assertCurrent();
                personalizeProgressState.set('progress', { savedSteps: [...progress.savedSteps], resumeAt: progress.resumeAt });
            },
            completeSetup: () => { assertCurrent(); dismiss(PERSONALIZE_SETUP_ENTRY_ID); },
        };
        return createPersonalizeFlowActions(ports);
    }, [setSetting, applyThemeSelection, assertCurrent, dismiss]);
}

/** This device's visit memory for the Home card and the flow's resume page. */
export function usePersonalizeProgress(): PersonalizeProgress {
    const raw = useStoredPersonalizeProgress();
    return React.useMemo(() => normalizePersonalizeProgress(raw), [raw]);
}

export type PersonalizeFlowStatus = 'idle' | 'saving' | 'failed';

/**
 * One visit of the flow: the page on screen, the person's draft (pre-filled from current settings,
 * or from a starting style), and the save state of the current step. Next saves the step; Skip
 * keeps current values; Back revisits; Later closes with everything saved kept.
 */
export function usePersonalizeFlow(params: Readonly<{ initialPage?: PersonalizePageId; onExit: () => void }>) {
    const scope = useAccountSettingsScope();
    const [launchingScope] = React.useState(scope);
    const retired = React.useRef(false);
    const saving = React.useRef(false);
    const previewReceipt = React.useRef<string | null>(null);
    const previewLeave = React.useRef<(() => void) | null>(null);
    const previewRead = React.useRef<AbortController | null>(null);
    const isCurrent = React.useCallback(() => {
        const current = storage.getState().settingsScope;
        return !retired.current && (current === launchingScope || areAccountSettingsScopesEqual(current, launchingScope));
    }, [launchingScope]);
    const assertCurrent = React.useCallback(() => {
        if (!isCurrent()) throw new Error('Personalize Account scope changed');
    }, [isCurrent]);
    const actions = usePersonalizeFlowActions(assertCurrent);
    const [page, setPage] = React.useState<PersonalizePageId>(() => params.initialPage
        ?? resolvePersonalizeResumePage(normalizePersonalizeProgress(readPersonalizeProgress())));
    // The values as the visit found them: the summary's "was", and Skip's "keep what you have".
    const [openedWith] = React.useState<PersonalizeChoices>(() => actions.readCurrentChoices());
    const [draft, setDraft] = React.useState<PersonalizeChoices>(openedWith);
    const [style, setStyle] = React.useState<StartingStyleId | 'keep'>('keep');
    const [status, setStatus] = React.useState<PersonalizeFlowStatus>('idle');
    const [direction, setDirection] = React.useState<'forward' | 'backward'>('forward');
    // A step reopened from the summary ("Change") returns to the summary once it is saved or skipped.
    const [returnToSummary, setReturnToSummary] = React.useState(false);
    const onExitRef = React.useRef(params.onExit);
    onExitRef.current = params.onExit;

    const restoreThemePreview = React.useCallback(() => {
        previewRead.current?.abort();
        previewRead.current = null;
        const receipt = previewReceipt.current;
        previewReceipt.current = null;
        if (!receipt) return;
        try { getThemeTryOnOwner().revert(receipt); }
        catch (error) { if (readActionErrorCodeV1(error) !== 'theme_preview_stale') throw error; }
        finally { previewLeave.current?.(); previewLeave.current = null; }
    }, []);
    React.useEffect(() => {
        if (isCurrent()) return;
        if (retired.current) return;
        retired.current = true;
        restoreThemePreview();
        onExitRef.current();
    }, [isCurrent, restoreThemePreview, scope]);
    React.useEffect(() => {
        retired.current = false;
        return () => {
            retired.current = true;
            restoreThemePreview();
        };
    }, [restoreThemePreview]);

    const goTo = React.useCallback((next: PersonalizePageId | null, towards: 'forward' | 'backward') => {
        setStatus('idle');
        if (!next) return;
        if (next === 'summary') {
            setDraft(actions.readCurrentChoices());
            setReturnToSummary(false);
        }
        setDirection(towards);
        setPage(next);
    }, [actions]);

    const update = React.useCallback((patch: Partial<PersonalizeChoices>) => {
        if (!isCurrent() || saving.current) return;
        setStatus('idle');
        setDraft((current) => ({ ...current, ...patch }));
    }, [isCurrent]);

    /** Runtime-only preview: the durable theme owner commits this choice on Next. */
    const selectTheme = React.useCallback((theme: ThemeModeChoice) => {
        if (!isCurrent() || saving.current) return;
        update({ theme });
        previewRead.current?.abort();
        previewRead.current = null;
        const mode = resolveThemeRuntimeVisualTheme(theme, readSystemTheme());
        const reference = readThemeProfileReferenceSelection(storage.getState().localSettings.themeProfileSelection)[mode];
        const owner = getThemeTryOnOwner();
        // This page shows the preview's controls itself, so the shared Keep/Revert bar stays away.
        const hold = (document: ThemeProfileDocument | null) => {
            const { previewRef } = owner.begin({ mode, origin: { kind: 'editor' },
                ...(document ? { document, selection: reference } : { document: null, selection: null }) });
            const leave = previewLeave.current;
            previewReceipt.current = previewRef;
            previewLeave.current = owner.present(previewRef);
            leave?.();
        };
        if (!reference) {
            hold(null);
            return;
        }
        const controller = new AbortController();
        previewRead.current = controller;
        void getSyncSingleton().withThemeProfileLibrary(async library => {
            const document = await library.get(reference);
            if (controller.signal.aborted) return;
            // A deleted theme shows its mode's base, as everywhere else.
            hold(document);
        }, { expectedScope: launchingScope, signal: controller.signal }).catch(() => {
            if (!controller.signal.aborted && isCurrent()) setStatus('failed');
        });
    }, [isCurrent, launchingScope, update]);

    /** Next: saves the page's step and moves on. False when the save failed (the page stays). */
    const next = React.useCallback(async (): Promise<boolean> => {
        if (!isCurrent() || saving.current) return false;
        if (page === 'summary') {
            actions.complete();
            retired.current = true;
            restoreThemePreview();
            onExitRef.current();
            return true;
        }
        if (page === 'style') {
            setDraft((current) => actions.prefillStyle(current, style));
            actions.skipPage('style');
            goTo(nextPersonalizePage(page), 'forward');
            return true;
        }
        saving.current = true;
        setStatus('saving');
        const result = await actions.saveStep(page, draft);
        saving.current = false;
        if (!isCurrent()) return false;
        if (!result.ok) {
            setStatus(result.error === null ? 'idle' : 'failed');
            return false;
        }
        if (page === 'look') restoreThemePreview();
        goTo(returnToSummary ? 'summary' : nextPersonalizePage(page), 'forward');
        return true;
    }, [actions, draft, goTo, isCurrent, page, restoreThemePreview, returnToSummary, style]);

    const discardStepEdits = React.useCallback(() => {
        if (isPersonalizeStep(page)) {
            const saved = pickStepChoices(page, actions.readCurrentChoices());
            setDraft((existing) => ({ ...existing, ...saved }));
        }
        if (page === 'look') restoreThemePreview();
    }, [actions, page, restoreThemePreview]);

    const skip = React.useCallback(() => {
        if (!isCurrent() || saving.current) return;
        discardStepEdits();
        actions.skipPage(page);
        goTo(returnToSummary ? 'summary' : nextPersonalizePage(page), 'forward');
    }, [actions, discardStepEdits, goTo, isCurrent, page, returnToSummary]);

    const back = React.useCallback(() => {
        if (!isCurrent() || saving.current) return;
        const previous = previousPersonalizePage(page);
        if (!previous) return;
        discardStepEdits();
        goTo(previous, 'backward');
    }, [discardStepEdits, goTo, isCurrent, page]);
    const open = React.useCallback((target: PersonalizePageId) => {
        if (!isCurrent() || saving.current) return;
        setReturnToSummary(page === 'summary');
        goTo(target, 'backward');
    }, [goTo, isCurrent, page]);

    const later = React.useCallback(() => {
        if (!isCurrent()) return;
        retired.current = true;
        restoreThemePreview();
        onExitRef.current();
    }, [isCurrent, restoreThemePreview]);

    return { page, draft, openedWith, style, setStyle, status, direction, update, selectTheme, next, skip, back, open, later };
}

export type PersonalizeFlow = ReturnType<typeof usePersonalizeFlow>;

const STEP_FIELDS = {
    look: ['theme', 'glass', 'glassSettings'],
    conversation: ['transcriptLayout', 'thinking'],
    tools: ['toolChrome', 'toolDetail', 'toolTap'],
    work: ['listLayout', 'listDensity'],
    attention: ['attention'],
    notifications: ['notifyNeedsYou', 'notifyFinished', 'notifyPreview'],
} as const satisfies Record<string, readonly (keyof PersonalizeChoices)[]>;

function pickStepChoices(step: keyof typeof STEP_FIELDS, choices: PersonalizeChoices): Partial<PersonalizeChoices> {
    return Object.fromEntries(STEP_FIELDS[step].map((field) => [field, choices[field]])) as Partial<PersonalizeChoices>;
}
