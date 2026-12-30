import { useThemeLibraryEntries, useThemeProfileDocument, useThemeProfileReferenceSelection } from '@/sync/store/useThemeProfiles';
import { mergeThemeProfileDocumentEdit, parseThemeProfileDocument, THEME_PROFILE_NAME_MAX_LENGTH, type ThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import * as React from 'react';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { BUNDLED_THEME_TYPEFACES } from '@/constants/bundledFonts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemList } from '@/components/ui/lists/ItemList';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { isActionApprovalDeclinedErrorCode, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { Modal } from '@/modal';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import { createThemeProfileDraft, resetThemeProfileDraftMode, resetThemeProfileDraftToken, updateThemeProfileDraftColor } from '@/theme/profiles/createThemeProfileDraft';
import { sanitizeThemeProfileName } from '@/theme/profiles/themeProfileImportExport';
import { isThemeProfileAssetAppearance, resolveThemeProfileAssetAppearance } from '@/theme/profiles/themeProfileAssetAppearance';
import { readSystemTheme } from '@/theme/profiles/themeProfileRuntime';
import { getThemeTryOnOwner } from '@/theme/profiles/themeTryOnRuntime';
import type { ThemeProfileMode, ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';
import type { ThemeRadiusScaleName, ThemeReference } from '@happier-dev/protocol/account/settings/themeProfiles';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useThemeProfileEditorCss } from './useThemeProfileEditorCss';
import { ThemeProfileEditorView } from './ThemeProfileEditorView';
import { confirmThemeProfileDelete, useThemeActionExecution } from './useThemeActionExecution';
import { createThemeProfileEditorActions } from './themeProfileEditorActions';
import { useThemeProfileEditorPreview } from './useThemeProfileEditorPreview';
import { useThemePluginShare } from './useThemePluginShare';
import { useThemeStorePublish } from './useThemeStorePublish';
import type { ThemeEditorView, ThemeProfileEditorViewProps } from './themeProfileEditorViewTypes';
import { buildThemeProfileTokenGroups, getThemeProfileRecentColors, resolveThemeProfileEditorDraft } from './themeProfileEditorModel';
import {
    buildThemePresetSourceOptions,
    getThemePresetSourceReferenceId,
    readThemePresetSourceReferenceId,
    replaceThemeProfileDraftFromPresetSource,
    resolveThemePresetSourcePreferredMode,
    themeProfileDraftMatchesPresetSource,
} from './themeProfilePresetOptions';
import {
    createThemeProfileId,
    nowThemeProfileTimestamp,
} from './themeProfileScreenUtils';

const groupTitleKeys = {
    background: 'settingsAppearance.themeProfiles.groups.background',
    surface: 'settingsAppearance.themeProfiles.groups.surface',
    border: 'settingsAppearance.themeProfiles.groups.border',
    effect: 'settingsAppearance.themeProfiles.groups.effect',
    chrome: 'settingsAppearance.themeProfiles.groups.chrome',
    text: 'settingsAppearance.themeProfiles.groups.text',
    state: 'settingsAppearance.themeProfiles.groups.state',
    control: 'settingsAppearance.themeProfiles.groups.control',
    composer: 'settingsAppearance.themeProfiles.groups.composer',
    message: 'settingsAppearance.themeProfiles.groups.message',
    syntax: 'settingsAppearance.themeProfiles.groups.syntax',
    versionControl: 'settingsAppearance.themeProfiles.groups.versionControl',
    diff: 'settingsAppearance.themeProfiles.groups.diff',
    find: 'settingsAppearance.themeProfiles.groups.find',
    permission: 'settingsAppearance.themeProfiles.groups.permission',
    overlay: 'settingsAppearance.themeProfiles.groups.overlay',
} as const;

const getProfileIdParam = (value: string | string[] | undefined): string | null => {
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
};

const resolveInitialEditorMode = (themePreference: 'adaptive' | 'light' | 'dark'): ThemeProfileMode => {
    if (themePreference === 'adaptive') {
        return readSystemTheme();
    }
    return themePreference;
};

const profileHasAnyColorOverrides = (profile: ThemeProfileV1): boolean => (
    Object.keys(profile.overrides.light).length > 0 || Object.keys(profile.overrides.dark).length > 0
);

const profileEditorRoute = (profileId: string) => ({
    pathname: '/settings/appearance/themes/[profileId]' as const,
    params: { profileId },
});

const profileExportRoute = (profileId: string) => ({
    pathname: '/settings/appearance/themes/export' as const,
    params: { profileId },
});

const createProfileName = (count: number): string => t('settingsAppearance.themeProfiles.newProfileName', { count });

const createNewProfileRouteId = 'new';

const themesListRoute = '/settings/appearance/themes' as const;

export const ThemeProfileEditorScreen = React.memo(function ThemeProfileEditorScreen() {
    const params = useLocalSearchParams();
    const profileId = getProfileIdParam(params.profileId);
    const isNewProfile = profileId === createNewProfileRouteId;
    const previewRef = isNewProfile ? getProfileIdParam(params.previewRef) : null;
    const startFrom = isNewProfile && !previewRef ? getProfileIdParam(params.from) : null;
    const viewParam = getProfileIdParam(params.view);
    const requestedView = viewParam === 'css' || viewParam === 'style' ? viewParam : 'colors';
    const draftKey = isNewProfile ? JSON.stringify([profileId, previewRef, startFrom, requestedView]) : profileId;
    return <ThemeProfileEditorDraft key={draftKey} profileId={profileId} previewRef={previewRef}
        startFrom={startFrom} requestedView={requestedView} />;
});

function ThemeProfileEditorDraft({ profileId, previewRef, startFrom, requestedView }: Readonly<{
    profileId: string | null;
    previewRef: string | null;
    startFrom: string | null;
    requestedView: ThemeEditorView;
}>) {
    const presented = useLayoutPresentationActive();
    const router = useRouter();
    const themePreference = useLocalSetting('themePreference');
    const selection = useThemeProfileReferenceSelection(presented);
    const scope = useAccountSettingsScope();
    const { execute } = useMountedActionExecution(scope);
    const executeTheme = useThemeActionExecution();
    const editorActions = React.useMemo(() => createThemeProfileEditorActions(executeTheme), [executeTheme]);
    const isNewProfile = profileId === createNewProfileRouteId;
    const previewSource = React.useMemo(() => {
        try { return { snapshot: previewRef ? getThemeTryOnOwner().read(previewRef) : null, error: null }; }
        catch (error) { return { snapshot: null, error }; }
    }, [previewRef]);
    const initialMode = isThemeProfileAssetAppearance(startFrom) ? startFrom : resolveInitialEditorMode(themePreference);
    const reference = previewRef ? null : isNewProfile
        ? startFrom ? readThemePresetSourceReferenceId(startFrom) : selection[initialMode]
        : readThemePresetSourceReferenceId(profileId);
    const initialSource = React.useRef(reference);
    const saveTarget = React.useRef<{ reference: ThemeReference; revision?: ArtifactRevisionV1 } | null>(null);
    const sourceRead = useThemeProfileDocument(initialSource.current, presented);
    const sourceDocument = previewSource.snapshot?.document ?? sourceRead.document;
    const sourceProfile = sourceDocument?.profile ?? null;
    const builtInPresetId = initialSource.current?.kind === 'built-in' ? initialSource.current.presetId : null;
    const builtInDefinition = BUILT_IN_THEME_PROFILES.find(definition => definition.presetId === builtInPresetId);
    const readonly = !isNewProfile && sourceProfile?.source !== undefined && sourceProfile.source.kind !== 'yours';
    const entries = useThemeLibraryEntries(presented && (isNewProfile || sourceProfile !== null && !readonly));
    const share = useThemePluginShare(executeTheme, entries);
    const publishToStore = useThemeStorePublish();
    const persisted = !isNewProfile && sourceDocument !== null;
    const presetOptions = React.useMemo(() => buildThemePresetSourceOptions(entries), [entries]);
    const initialPresetId = initialSource.current ? getThemePresetSourceReferenceId(initialSource.current) : initialMode;
    const [selectedPresetId, setSelectedPresetId] = React.useState(initialPresetId);
    const selectedPreset = React.useMemo(() => presetOptions.find(option => option.id === selectedPresetId) ?? null,
        [presetOptions, selectedPresetId]);
    const [mode, setMode] = React.useState<ThemeProfileMode>(() => sourceProfile && (sourceProfile.assetAppearance !== undefined || profileHasAnyColorOverrides(sourceProfile))
        ? resolveThemePresetSourcePreferredMode(sourceProfile) : initialMode);
    const [draft, setDraft] = React.useState<ThemeProfileV1 | null>(null);
    const retainedDocument = React.useRef<ThemeProfileDocument | null>(null);
    const loadedPresetProfile = React.useRef<ThemeProfileV1 | null>(null);
    const initialized = React.useRef(false);
    React.useEffect(() => {
        if (!presented) return;
        if (initialized.current) return;
        if (previewRef && !previewSource.snapshot?.document) return;
        if (initialSource.current && !sourceDocument && (!isNewProfile || sourceRead.state !== 'missing')) return;
        initialized.current = true;
        retainedDocument.current = sourceDocument;
        loadedPresetProfile.current = sourceProfile;
        if (!isNewProfile) {
            if (initialSource.current?.kind === 'artifact') {
                saveTarget.current = { reference: initialSource.current, revision: sourceRead.revision };
            }
            setDraft(sourceProfile);
            if (sourceProfile && (sourceProfile.assetAppearance !== undefined || profileHasAnyColorOverrides(sourceProfile)))
                setMode(resolveThemePresetSourcePreferredMode(sourceProfile));
            return;
        }
        const profile = createThemeProfileDraft({ id: createThemeProfileId(),
            name: createProfileName(entries.filter(entry => entry.source.kind === 'yours').length + 1),
            now: nowThemeProfileTimestamp() });
        const next = sourceDocument ? mergeThemeProfileDocumentEdit(sourceDocument, {
            id: profile.id, name: previewSource.snapshot ? sourceDocument.profile.name : profile.name, createdAt: profile.createdAt, updatedAt: profile.updatedAt, source: { kind: 'yours' },
        }).profile : { ...profile, assetAppearance: initialMode };
        if (previewSource.snapshot) {
            setDraft({ ...next, assetAppearance: previewSource.snapshot.mode });
            setMode(previewSource.snapshot.mode);
            return;
        }
        setDraft(next);
        if (sourceDocument) setMode(resolveThemePresetSourcePreferredMode(sourceDocument.profile));
    }, [presented, entries, initialMode, isNewProfile, previewRef, previewSource, sourceDocument, sourceProfile, sourceRead.revision, sourceRead.state]);
    const draftDocument = React.useCallback((profile: ThemeProfileV1,
        removeKnownFields?: NonNullable<Parameters<typeof mergeThemeProfileDocumentEdit>[2]>['removeKnownFields']): ThemeProfileDocument => {
        const retained = retainedDocument.current;
        if (retained) {
            // A full editor draft replaces supported optional fields; canonical merge retains unknown children.
            return mergeThemeProfileDocumentEdit(retained, profile, { replaceKnownPresentation: true, removeKnownFields });
        }
        const parsed = parseThemeProfileDocument(profile);
        if (!parsed.ok) throw new Error(parsed.error);
        return parsed.document;
    }, []);
    // A new Theme's view param seeds its draft. A saved Theme can change the addressed view in place.
    const [newProfileView, setNewProfileView] = React.useState(requestedView);
    const view = isNewProfile ? newProfileView : requestedView;
    const selectView = React.useCallback((nextView: ThemeEditorView) => {
        if (isNewProfile) setNewProfileView(nextView);
        else router.setParams({ view: nextView });
    }, [isNewProfile, router]);
    const [colorQuery, setColorQuery] = React.useState('');
    const codeEditorRef = React.useRef<CodeEditorHandle>(null);
    const [invalidByToken, setInvalidByToken] = React.useState<Readonly<Partial<Record<string, string>>>>({});

    const profileDisplayName = builtInDefinition && !isNewProfile ? t(builtInDefinition.translationKey) : draft?.name;
    const assetAppearance = React.useMemo(() => (
        draft ? resolveThemeProfileAssetAppearance(draft) : mode
    ), [draft, mode]);
    const groups = React.useMemo(() => buildThemeProfileTokenGroups(), []);
    const recentColors = React.useMemo(() => (draft ? getThemeProfileRecentColors(draft) : []), [draft]);
    const hasInvalidColor = Object.keys(invalidByToken).length > 0;
    const hasInvalidProfileName = !readonly && draft ? sanitizeThemeProfileName(draft.name) === null : false;
    const saveDisabled = hasInvalidColor || hasInvalidProfileName;

    const selectPreset = React.useCallback(async (presetId: string) => {
        if (!draft || readonly) return;
        const option = presetOptions.find(candidate => candidate.id === presetId);
        if (!option) return;
        const currentSource = selectedPreset ? { ...selectedPreset,
            profile: selectedPreset.profile ?? loadedPresetProfile.current } : null;
        if (currentSource && !themeProfileDraftMatchesPresetSource(draft, currentSource)) {
            if (!await Modal.confirm(t('settingsAppearance.themeProfiles.replacePresetTitle'),
                t('settingsAppearance.themeProfiles.replacePresetSubtitle'),
                { confirmText: t('common.continue'), destructive: true })) return;
        }
        let document: ThemeProfileDocument | null = null;
        try {
            const reference = option.reference;
            document = reference ? await getSyncSingleton().withThemeProfileLibrary(library => library.get(reference)) : null;
            if (reference && !document) { Modal.alert(t('common.error'), t('settingsAppearance.themeProfiles.missingProfileDescription')); return; }
        } catch (error) {
            Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
            return;
        }
        const source = { ...option, profile: document?.profile ?? option.profile };
        const replacement = replaceThemeProfileDraftFromPresetSource(draft, source, nowThemeProfileTimestamp());
        retainedDocument.current = document ? mergeThemeProfileDocumentEdit(document, {
            id: draft.id, name: draft.name, createdAt: draft.createdAt, updatedAt: replacement.updatedAt, source: { kind: 'yours' },
        }) : null;
        loadedPresetProfile.current = document?.profile ?? null;
        setDraft(replacement);
        setSelectedPresetId(option.id);
        setMode(option.preferredMode);
        setInvalidByToken({});
    }, [draft, presetOptions, readonly, selectedPreset]);

    const cloneProfile = React.useCallback(async () => {
        if (!draft) return;
        try {
            const now = nowThemeProfileTimestamp();
            const formatCopyName = (name: string) => t('settingsAppearance.themeProfiles.cloneName', { name });
            const available = THEME_PROFILE_NAME_MAX_LENGTH - formatCopyName('').length;
            const sourceName = (profileDisplayName ?? draft.name).trim().slice(0, available).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
            const document = draftDocument({ ...draft, id: createThemeProfileId(), name: formatCopyName(sourceName),
                createdAt: now, updatedAt: now, source: { kind: 'yours' } });
            const saved = await executeTheme(THEME_ACTION_IDS.save, { document });
            router.push(profileEditorRoute(getThemePresetSourceReferenceId(saved.entry.reference)));
        } catch (error) {
            if (isActionApprovalDeclinedErrorCode(readActionErrorCodeV1(error))) return;
            alertActionFailure({ code: readActionErrorCodeV1(error), reason: resolveActionExecutionErrorMessage(error, t('common.requestFailed')) });
        }
    }, [draft, draftDocument, executeTheme, profileDisplayName, router]);

    const exportProfile = React.useCallback(() => {
        if (!initialSource.current) return;
        router.push(profileExportRoute(getThemePresetSourceReferenceId(initialSource.current)));
    }, [router]);
    const savedProfileName = sourceRead.document?.profile.name;
    const publishSavedTheme = React.useCallback(() => {
        if (reference?.kind !== 'artifact' || savedProfileName === undefined) return;
        publishToStore?.open(reference, savedProfileName);
    }, [publishToStore, reference, savedProfileName]);

    const updateColor = React.useCallback((tokenId: string, value: string) => {
        if (readonly) return;
        setDraft((current) => current ? updateThemeProfileDraftColor(current, mode, tokenId, value, nowThemeProfileTimestamp()) : current);
    }, [mode, readonly]);

    const updateInvalid = React.useCallback((tokenId: string, text: string | undefined) => {
        if (readonly) return;
        const key = `${mode}:${tokenId}`;
        setInvalidByToken((current) => {
            if (current[key] === text) return current;
            if (text !== undefined) return { ...current, [key]: text };
            const { [key]: _removed, ...rest } = current;
            return rest;
        });
    }, [mode, readonly]);

    const resetToken = React.useCallback((tokenId: string) => {
        if (readonly) return;
        updateInvalid(tokenId, undefined);
        setDraft((current) => current ? resetThemeProfileDraftToken(current, mode, tokenId, nowThemeProfileTimestamp()) : current);
    }, [mode, readonly, updateInvalid]);

    const resetMode = React.useCallback(() => {
        if (readonly || !draft) return;
        const { seeds: _seeds, style: _style, css: _css, ...profile } = draft;
        const cleared = draftDocument(profile, ['seeds', 'style', 'css']);
        retainedDocument.current = cleared;
        setInvalidByToken((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${mode}:`))));
        setDraft(resetThemeProfileDraftMode(cleared.profile, mode, nowThemeProfileTimestamp()));
    }, [draft, draftDocument, mode, readonly]);

    const updateAssetAppearance = React.useCallback((nextAssetAppearance: string) => {
        if (readonly || !isThemeProfileAssetAppearance(nextAssetAppearance)) return;
        setMode(nextAssetAppearance);
        setDraft((current) => current ? {
            ...current,
            assetAppearance: nextAssetAppearance,
            updatedAt: nowThemeProfileTimestamp(),
        } : current);
    }, [readonly]);

    const saveAndActivate = React.useCallback(async () => {
        if (!draft || readonly || saveDisabled) return;
        try {
            // The code field's latest bytes, even when its debounced change has not reached the draft yet.
            await codeEditorRef.current?.flushPendingChange();
            const css = codeEditorRef.current?.getValue() ?? draft.css;
            const profile = { ...draft, ...(css !== undefined ? { css } : {}), assetAppearance };
            const document = draftDocument(profile);
            const target = saveTarget.current;
            const saved = await editorActions.saveAndUse({ document, mode: assetAppearance,
                ...(target ? { reference: target.reference, expectedRevision: target.revision } : {}) });
            saveTarget.current = { reference: saved.entry.reference, revision: saved.revision };
        } catch (error) {
            if (isActionApprovalDeclinedErrorCode(readActionErrorCodeV1(error))) return;
            alertActionFailure({ code: readActionErrorCodeV1(error), reason: resolveActionExecutionErrorMessage(error, t('common.requestFailed')) });
            return;
        }
        // From the list, not "back": an Ask-first review opened above this editor would otherwise land here again.
        router.dismissTo(themesListRoute);
    }, [assetAppearance, draft, draftDocument, editorActions, readonly, router, saveDisabled]);

    const deactivate = React.useCallback(async () => {
        if (!draft) return;
        try {
            await getSyncSingleton().withThemeProfileLibrary(
                library => library.clearSelection({ kind: 'artifact', id: draft.id }),
                { expectedScope: scope },
            );
            router.back();
        } catch (error) {
            alertActionFailure({ code: readActionErrorCodeV1(error), reason: resolveActionExecutionErrorMessage(error, t('common.requestFailed')) });
        }
    }, [draft, router, scope]);

    const deleteProfile = React.useCallback(async () => {
        if (!draft || readonly) return;
        const reference = { kind: 'artifact', id: draft.id } as const;
        if (!await confirmThemeProfileDelete(reference, selection)) return;
        const result = await execute(THEME_ACTION_IDS.delete, { ref: reference });
        if (!result.ok) {
            alertActionFailure({ reason: resolveActionExecutionFailureMessage(result, t('common.requestFailed')) ?? t('common.requestFailed'),
                code: result.errorCode, requestId: result.requestId });
            return;
        }
        router.back();
    }, [draft, execute, readonly, router, selection]);

    const previewDraft = React.useMemo(() => draft && !readonly && !hasInvalidColor && !hasInvalidProfileName
        ? { document: draftDocument(draft), mode: assetAppearance } : null,
    [assetAppearance, draft, draftDocument, hasInvalidColor, hasInvalidProfileName, readonly]);
    const reportPreviewFailure = React.useCallback((error: unknown) => {
        Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
    }, []);
    useThemeProfileEditorPreview({ owner: getThemeTryOnOwner(), draft: previewDraft,
        preview: editorActions.preview, onFailure: reportPreviewFailure });

    const inUse = persisted && initialSource.current !== null
        && (['light', 'dark'] as const).some(mode => sameStrictJsonValue(selection[mode], initialSource.current));
    const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => [
        ...(!readonly ? [{ id: 'reset', title: t('settingsAppearance.themeProfiles.resetMode'), onSelect: resetMode }] : []),
        // Duplicating and exporting work on a saved or built-in theme, never an unsaved draft.
        ...(!isNewProfile ? [
            {
                id: 'duplicate',
                title: t('settingsAppearance.themeProfiles.duplicateTheme'),
                onSelect: cloneProfile,
            },
            { id: 'export', title: t('settingsAppearance.themeProfiles.exportFile'), onSelect: exportProfile },
        ] : []),
        ...(persisted && !readonly && reference?.kind === 'artifact' && publishToStore
            ? [{ id: 'publish-store', title: publishToStore.title, onSelect: publishSavedTheme }] : []),
        ...(inUse && !readonly ? [{ id: 'deactivate', title: t('settingsAppearance.themeProfiles.deactivateProfile'), onSelect: deactivate }] : []),
        ...(persisted && !readonly ? [{ id: 'delete', title: t('settingsAppearance.themeProfiles.deleteTheme'), onSelect: deleteProfile }] : []),
    ], [cloneProfile, deactivate, deleteProfile, exportProfile, inUse, isNewProfile, persisted, publishSavedTheme, publishToStore, readonly, reference?.kind, resetMode]);
    const resolvedDraft = React.useMemo(() => draft ? resolveThemeProfileEditorDraft(draft, mode) : null, [draft, mode]);
    const markPalette = resolvedDraft?.theme;

    const updateSeed = React.useCallback((seed: 'canvas' | 'accent', value: string) => {
        if (readonly) return;
        setDraft((current) => {
            if (!current) return current;
            const base = resolveThemeProfile({ mode: assetAppearance, profile: { ...current, seeds: undefined } }).colors;
            const seeds = current.seeds ?? { canvas: base.background.canvas, accent: base.button.primary.background };
            return { ...current, seeds: { ...seeds, [seed]: value }, updatedAt: nowThemeProfileTimestamp() };
        });
    }, [assetAppearance, readonly]);
    const resetSeed = React.useCallback((seed: 'canvas' | 'accent') => {
        if (readonly) return;
        updateInvalid(`seed:${seed}`, undefined);
        setDraft((current) => {
            if (!current?.seeds) return current;
            const base = resolveThemeProfile({ mode: assetAppearance, profile: { ...current, seeds: undefined } }).colors;
            const seeds = { ...current.seeds, [seed]: seed === 'canvas' ? base.background.canvas : base.button.primary.background };
            const baseSeeds = { canvas: base.background.canvas, accent: base.button.primary.background };
            const unchanged = seeds.canvas === baseSeeds.canvas && seeds.accent === baseSeeds.accent;
            const { seeds: _previous, ...rest } = current;
            return unchanged ? { ...rest, updatedAt: nowThemeProfileTimestamp() } : { ...current, seeds, updatedAt: nowThemeProfileTimestamp() };
        });
    }, [assetAppearance, readonly, updateInvalid]);
    const updateRadius = React.useCallback((radius: ThemeRadiusScaleName) => {
        if (readonly) return;
        setDraft((current) => current ? { ...current, style: { ...current.style, radius }, updatedAt: nowThemeProfileTimestamp() } : current);
    }, [readonly]);
    const updateTypeface = React.useCallback((fontFamily: string | null) => {
        if (readonly || !draft) return;
        const { fontFamily: _previous, ...style } = draft.style ?? {};
        const next = { ...draft, style: { ...style, ...(fontFamily ? { fontFamily } : {}) }, updatedAt: nowThemeProfileTimestamp() };
        if (fontFamily === null) retainedDocument.current = draftDocument(next, ['style.fontFamily']);
        setDraft(next);
    }, [draft, draftDocument, readonly]);
    const updateCss = React.useCallback((css: string) => {
        if (readonly) return;
        setDraft((current) => current && (current.css ?? '') !== css ? { ...current, css, updatedAt: nowThemeProfileTimestamp() } : current);
    }, [readonly]);
    const updateName = React.useCallback((name: string) => {
        setDraft((current) => current ? { ...current, name, updatedAt: nowThemeProfileTimestamp() } : current);
    }, []);
    const startOptions = React.useMemo(() => presetOptions
        .filter((option) => option.preferredMode === assetAppearance && option.id !== draft?.id)
        .map((option) => ({
            key: option.id,
            name: option.kind === 'base' ? t('settingsAppearance.themeProfiles.defaultTheme') : option.title,
            sourceLabel: option.kind === 'custom' ? option.subtitle : t('settingsAppearance.themeProfiles.builtInTheme'),
            preview: option.miniature ? { kind: 'miniature' as const, miniature: option.miniature }
                : { kind: 'palette' as const, palette: resolveThemeProfile({ mode: assetAppearance, profile: option.profile }) },
        })), [assetAppearance, draft?.id, presetOptions]);
    const tokenGroups = React.useMemo(() => groups.map((group) => ({
        id: group.group,
        title: t(groupTitleKeys[group.group as keyof typeof groupTitleKeys] ?? 'settingsAppearance.themeProfiles.groups.background'),
        tokens: group.tokens,
    })), [groups]);

    const cssEditor = useThemeProfileEditorCss({
        draft,
        mode,
        view,
        presented,
        readonly,
        editorRef: codeEditorRef,
        onChange: updateCss,
        onViewChange: selectView,
        onQueryChange: setColorQuery,
    });

    if (!draft || !resolvedDraft || !markPalette) {
        return (
            <ItemList testID="settings-theme-profile-editor" style={{ paddingTop: 0 }}>
                <PageHeader
                    alwaysShowTitle
                    title={t(sourceRead.state === 'loading' ? 'common.loading' : 'settingsAppearance.themeProfiles.missingProfile')}
                    description={sourceRead.state === 'loading' ? undefined : t('settingsAppearance.themeProfiles.missingProfileDescription')}
                />
                {previewSource.error || sourceRead.state === 'failed' ? <SurfaceStateCard kind="error" title={t('common.error')}
                    reason={resolveActionExecutionErrorMessage(previewSource.error ?? sourceRead.failure, t('artifacts.browser.loadFailedBody'), { safeToRetry: true })}
                    {...(!previewSource.error ? { action: { label: t('common.retry'), onPress: sourceRead.retry } } : {})}
                    accessibilitySemantics="alert" /> : null}
            </ItemList>
        );
    }

    const title = profileDisplayName?.trim() || t('settingsAppearance.themeProfiles.newTheme');
    const meta: PageHeaderMetaFact[] = [
        { key: 'mode', text: t(assetAppearance === 'dark' ? 'settingsAppearance.themeOptions.dark' : 'settingsAppearance.themeOptions.light') },
        { key: 'kind', text: t(readonly ? 'settingsAppearance.themeProfiles.builtInTheme' : 'settingsAppearance.themeProfiles.customTheme') },
        ...(inUse ? [{ key: 'inUse', text: t('settingsAppearance.themeProfiles.inUse') }] : []),
    ];
    const radius = draft.style?.radius ?? 'soft';
    const preview = { kind: 'palette' as const, palette: markPalette, radius };
    const viewProps: ThemeProfileEditorViewProps = {
        header: {
            title,
            description: t(readonly
                ? 'settingsAppearance.themeProfiles.builtInThemeDescription'
                : 'settingsAppearance.themeProfiles.editorDescription'),
            meta,
            mark: preview,
            ...(!readonly ? { save: { disabled: saveDisabled, onPress: saveAndActivate } } : {}),
            menu: menuActions,
            ...(cssEditor.error ? { error: resolveActionExecutionErrorMessage(cssEditor.error, t('common.requestFailed')) } : {}),
            ...(persisted && !readonly && reference ? { onShare: () => share([reference]) } : {}),
        },
        readonly,
        view,
        onViewChange: selectView,
        ...(!readonly ? {
            details: {
                name: draft.name,
                nameInvalid: hasInvalidProfileName,
                autoFocus: isNewProfile,
                onNameChange: updateName,
                appearance: assetAppearance,
                onAppearanceChange: updateAssetAppearance,
            },
            startFrom: { options: startOptions,
                selectedKey: startOptions.some(option => option.key === selectedPreset?.id) ? selectedPreset?.id ?? null : null,
                onChoose: (key: string) => { void selectPreset(key); } },
        } : {}),
        seeds: {
            canvas: draft.seeds?.canvas ?? markPalette.colors.background.canvas,
            accent: draft.seeds?.accent ?? markPalette.colors.button.primary.background,
            canvasChanged: draft.seeds !== undefined,
            accentChanged: draft.seeds !== undefined,
            contrast: resolvedDraft.seeds,
            onChange: updateSeed,
            onReset: resetSeed,
        },
        colors: {
            resolvedDraft,
            mode,
            groups: tokenGroups,
            invalidByToken,
            recentColors,
            query: colorQuery,
            pickedTokenIds: cssEditor.pickedTokenIds,
            highlightedTokenId: cssEditor.highlightedTokenId,
            onQueryChange: setColorQuery,
            onChange: updateColor,
            onInvalidChange: updateInvalid,
            onReset: resetToken,
        },
        preview,
        picker: cssEditor.picker,
        style: {
            radius,
            onRadiusChange: updateRadius,
            radiusPreview: (choice) => ({ kind: 'palette', palette: markPalette, radius: choice }),
            typefaces: BUNDLED_THEME_TYPEFACES,
            typeface: BUNDLED_THEME_TYPEFACES.find(face => face.id === draft.style?.fontFamily)?.id ?? null,
            onTypefaceChange: updateTypeface,
        },
        css: cssEditor.css,
    };
    return <ThemeProfileEditorView {...viewProps} />;
}
