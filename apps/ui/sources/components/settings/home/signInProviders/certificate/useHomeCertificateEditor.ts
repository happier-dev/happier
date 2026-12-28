import * as React from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { HomeMtlsMappingReviewV1 } from '@happier-dev/protocol/home/governance';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { t } from '@/text';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { buildHomeSettingWrite, dropChoicesRecordedMeanwhile, type HomeSettingDraft, type HomeSettingDraftValue } from '../../governance/homeSettingDraft';
import { useHomeSettingsWrite } from '../../governance/useHomeSettingsWrite';
import { confirmHomeCertificateMapping } from './HomeCertificateMappingReviewSheet';
import { homeCertificateIdentityFormatWarning, homeCertificateSectionValue } from './homeCertificatePresentation';
import {
    homeCertificateDraftActions,
    useHomeCertificateDraft,
    useHomeCertificateDraftStore,
    type HomeCertificateDraftState,
} from './homeCertificateDraft';
import {
    homeCertificateDirtySections,
    readHomeCertificateMethod,
    resolveHomeCertificateStatus,
    selectHomeCertificateEntries,
    type HomeCertificateEntries,
    type HomeCertificateMethod,
    type HomeCertificateSectionId,
    type HomeCertificateState,
} from './homeCertificateSettings';

const selectValues = (state: HomeCertificateDraftState) => state.values;
const selectErrors = (state: HomeCertificateDraftState) => state.errors;
const selectFailure = (state: HomeCertificateDraftState) => state.failure;
const NO_SECTIONS: ReadonlySet<HomeCertificateSectionId> = new Set();

export type HomeCertificateEditor = Readonly<{
    store: StoreApi<HomeCertificateDraftState>;
    entries: HomeCertificateEntries | null;
    settingsRevision?: number;
    method: HomeCertificateMethod;
    state: HomeCertificateState | null;
    restartPending: boolean;
    values: HomeCertificateDraftState['values'];
    errors: HomeCertificateDraftState['errors'];
    failure: string | null;
    dirty: boolean;
    dirtySections: ReadonlySet<HomeCertificateSectionId>;
    /** The owner may edit and the Home accepts writes now. */
    editable: boolean;
    writing: boolean;
    stage: (key: string, value: HomeSettingDraftValue | null) => void;
    replaceValues: (values: HomeSettingDraft) => void;
    cancel: () => void;
    /** True once the draft is saved (or had nothing to save); a refused or pending write keeps it and says false. */
    save: (focusReturnRef?: FocusReturnRef) => Promise<boolean>;
}>;

/**
 * One Certificate editor over the Home's shared certificate draft: the wide card and a phone's setting page bind
 * the same store, stage into the same `HomeSettingDraft`, and Save through the one `useHomeSettingsWrite` path.
 */
export function useHomeCertificateEditor(context: HomeAdministrationContext, home: HomeSettingsRead): HomeCertificateEditor {
    const store = useHomeCertificateDraftStore(context.scope);
    const mountedStore = React.useRef<typeof store | null>(null);
    React.useLayoutEffect(() => {
        mountedStore.current = store;
        return () => { mountedStore.current = null; };
    }, [store]);
    const values = useHomeCertificateDraft(store, selectValues);
    const errors = useHomeCertificateDraft(store, selectErrors);
    const failure = useHomeCertificateDraft(store, selectFailure);
    const { failure: settingsReadFailure, loading, reload, settings } = home;
    const entries = React.useMemo(() => (settings ? selectHomeCertificateEntries(settings) : null), [settings]);
    const projection = context.projection;
    const method = React.useMemo(() => readHomeCertificateMethod(projection), [projection]);
    const status = React.useMemo(() => (entries ? resolveHomeCertificateStatus(entries, method) : null), [entries, method]);
    const dirty = Object.keys(values).length > 0;
    const dirtySections = React.useMemo(
        () => (entries && dirty ? homeCertificateDirtySections(entries, values) : NO_SECTIONS),
        [dirty, entries, values],
    );

    const onFieldError = React.useCallback((key: string, message: string | null) => homeCertificateDraftActions.setError(store, key, message), [store]);
    const onFailure = React.useCallback((message: string) => homeCertificateDraftActions.setFailure(store, message), [store]);
    const { writing, write } = useHomeSettingsWrite({ context, home, onFieldError, onFailure });

    const stage = React.useCallback((key: string, value: HomeSettingDraftValue | null) => {
        if (settings) homeCertificateDraftActions.stage(store, key, value, settings);
    }, [settings, store]);
    const replaceValues = React.useCallback((next: HomeSettingDraft) => {
        if (settings) homeCertificateDraftActions.replaceValues(store, next, settings);
    }, [settings, store]);
    const cancel = React.useCallback(() => homeCertificateDraftActions.clear(store), [store]);
    const saving = React.useRef(false);
    const save = React.useCallback(async (focusReturnRef?: FocusReturnRef) => {
        if (saving.current || !settings) return false;
        const { values: staged, baseline: original, rejectedRevision } = store.getState();
        if (!original) return true;
        // Linked identities can invalidate a review without changing the settings revision.
        // An in-flight review still keeps its original revision.
        if (rejectedRevision !== null) {
            if (loading) return false;
            if (settingsReadFailure || settings.revision < rejectedRevision) {
                void reload();
                return false;
            }
        }
        const baseline = rejectedRevision === null ? original : settings;
        const draft = rejectedRevision === null ? staged : dropChoicesRecordedMeanwhile(staged, original.entries, settings.entries);
        const built = buildHomeSettingWrite(baseline.entries, draft);
        if (!built.ok) {
            for (const key of built.invalidKeys) homeCertificateDraftActions.setError(store, key, t('homeSettings.row.invalid'));
            return false;
        }
        if (!built.changed) {
            homeCertificateDraftActions.clear(store);
            return true;
        }
        const proposedEntries = selectHomeCertificateEntries(baseline);
        if (proposedEntries && (draft[proposedEntries.forwardedFormat?.key ?? ''] || draft[proposedEntries.identitySource?.key ?? ''])) {
            const warning = homeCertificateIdentityFormatWarning(proposedEntries, draft);
            if (warning) {
                homeCertificateDraftActions.setFailure(store, warning);
                return false;
            }
        }
        homeCertificateDraftActions.setFailure(store, null);
        const request = {
            key: null,
            values: built.values,
            expectedRevision: baseline.revision,
            onRevisionConflict: () => homeCertificateDraftActions.rejectRevision(store, baseline.revision),
        };
        const reviewChange = async (mtlsMappingCursor?: string): Promise<Readonly<{
            saved: boolean;
            review: HomeMtlsMappingReviewV1 | 'revision_conflict' | null;
        }>> => {
            let review: HomeMtlsMappingReviewV1 | 'revision_conflict' | null = null;
            const saved = await write({
                ...request,
                ...(mtlsMappingCursor === undefined ? {} : { mtlsMappingCursor }),
                onRevisionConflict: () => {
                    request.onRevisionConflict();
                    review = 'revision_conflict';
                },
                onMappingReview: (result) => { review = result; },
            });
            return { saved, review };
        };

        saving.current = true;
        try {
            const proposed = await reviewChange();
            if (mountedStore.current !== store) return false;
            if (proposed.review === 'revision_conflict') return false;
            if (proposed.review) {
                const confirmation = await confirmHomeCertificateMapping({
                    serverId: context.scope.serverId,
                    canManageAccounts: context.projection.capabilities.manageAccounts,
                    recogniseBy: entries ? homeCertificateSectionValue('recognise', { entries, draft, projection: context.projection, dirty: false }) : '',
                    startsFingerprints: Boolean(entries?.identitySource && built.values[entries.identitySource.key] === 'fingerprint'),
                    viewerAccountId: context.scope.accountId,
                    focusReturnRef,
                    review: proposed.review,
                    onPage: async (cursor) => (await reviewChange(cursor)).review,
                });
                if (!confirmation || mountedStore.current !== store || store.getState().values !== staged) return false;
                if (!(await write({ ...request, mtlsMappingConfirmation: confirmation }))) return false;
            } else if (!proposed.saved) {
                return false;
            }
            if (mountedStore.current !== store || store.getState().values !== staged) return false;
            homeCertificateDraftActions.clear(store);
            if (proposed.review) announceAccessibilityMessage(t('homeGovernance.certificate.mappingReview.saved'));
            return true;
        } finally {
            saving.current = false;
        }
    }, [context.projection, context.scope.serverId, entries, loading, reload, settings, settingsReadFailure, store, write]);

    const editable = context.projection.capabilities.manageHomeSettings && context.mutationsAvailable;
    const settingsRevision = settings?.revision;
    return React.useMemo(
        () => ({ store, entries, settingsRevision, method, state: status?.state ?? null, restartPending: status?.restartPending ?? false, values, errors, failure, dirty, dirtySections, editable, writing, stage, replaceValues, cancel, save }),
        [store, entries, settingsRevision, method, status, values, errors, failure, dirty, dirtySections, editable, writing, stage, replaceValues, cancel, save],
    );
}
