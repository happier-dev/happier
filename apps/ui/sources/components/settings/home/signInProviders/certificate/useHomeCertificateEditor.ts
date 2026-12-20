import * as React from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import { t } from '@/text';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import type { HomeSettingDraftValue } from '../../governance/homeSettingDraft';
import { useHomeSettingsWrite } from '../../governance/useHomeSettingsWrite';
import {
    homeCertificateDraftActions,
    useHomeCertificateDraft,
    useHomeCertificateDraftStore,
    type HomeCertificateDraftState,
} from './homeCertificateDraft';
import {
    buildHomeCertificateWrite,
    draftTouchesGateway,
    draftedTrustedProxies,
    homeCertificateDirtySections,
    readHomeCertificateMethod,
    resolveHomeCertificateState,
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
    method: HomeCertificateMethod;
    state: HomeCertificateState | null;
    values: HomeCertificateDraftState['values'];
    errors: HomeCertificateDraftState['errors'];
    failure: string | null;
    dirty: boolean;
    dirtySections: ReadonlySet<HomeCertificateSectionId>;
    /** The owner may edit and the Home accepts writes now. */
    editable: boolean;
    writing: boolean;
    stage: (key: string, value: HomeSettingDraftValue | null) => void;
    cancel: () => void;
    /** True once the draft is saved (or had nothing to save); a refused or pending write keeps it and says false. */
    save: () => Promise<boolean>;
}>;

/**
 * One Certificate editor over the Home's shared certificate draft: the wide card and a phone's setting page bind
 * the same store, stage into the same `HomeSettingDraft`, and Save through the one `useHomeSettingsWrite` path. A
 * saved gateway (its addresses) also grants the forwarded-details trust in that write; nothing else ever does.
 */
export function useHomeCertificateEditor(context: HomeAdministrationContext, home: HomeSettingsRead): HomeCertificateEditor {
    const store = useHomeCertificateDraftStore(context.scope);
    const values = useHomeCertificateDraft(store, selectValues);
    const errors = useHomeCertificateDraft(store, selectErrors);
    const failure = useHomeCertificateDraft(store, selectFailure);
    const settings = home.settings;
    const entries = React.useMemo(() => (settings ? selectHomeCertificateEntries(settings) : null), [settings]);
    const projection = context.projection;
    const method = React.useMemo(() => readHomeCertificateMethod(projection), [projection]);
    const state = React.useMemo(() => (entries ? resolveHomeCertificateState(entries, method) : null), [entries, method]);
    const dirty = Object.keys(values).length > 0;
    const dirtySections = React.useMemo(
        () => (entries && dirty ? homeCertificateDirtySections(entries, values) : NO_SECTIONS),
        [dirty, entries, values],
    );

    const onFieldError = React.useCallback((key: string, message: string | null) => homeCertificateDraftActions.setError(store, key, message), [store]);
    const onFailure = React.useCallback((message: string) => homeCertificateDraftActions.setFailure(store, message), [store]);
    const { writing, write } = useHomeSettingsWrite({ context, home, onFieldError, onFailure });

    const stage = React.useCallback((key: string, value: HomeSettingDraftValue | null) => homeCertificateDraftActions.stage(store, key, value), [store]);
    const cancel = React.useCallback(() => homeCertificateDraftActions.clear(store), [store]);
    const save = React.useCallback(async () => {
        if (!settings || !entries) return false;
        const draft = store.getState().values;
        const gateway = draftTouchesGateway(entries, draft) && draftedTrustedProxies(entries, draft).kind === 'list';
        const built = buildHomeCertificateWrite(settings, entries, draft, { grantForwardedTrust: gateway });
        if (!built.ok) {
            for (const key of built.invalidKeys) homeCertificateDraftActions.setError(store, key, t('homeSettings.row.invalid'));
            return false;
        }
        if (!built.changed) {
            homeCertificateDraftActions.clear(store);
            return true;
        }
        homeCertificateDraftActions.setFailure(store, null);
        // A refused or pending write keeps the draft: the owner's edits stay where they made them.
        if (!(await write({ key: null, values: built.values }))) return false;
        homeCertificateDraftActions.clear(store);
        return true;
    }, [entries, settings, store, write]);

    const editable = context.projection.capabilities.manageHomeSettings && context.mutationsAvailable;
    return { store, entries, method, state, values, errors, failure, dirty, dirtySections, editable, writing, stage, cancel, save };
}
