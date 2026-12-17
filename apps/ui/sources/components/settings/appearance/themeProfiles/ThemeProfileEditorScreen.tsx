import { useThemeProfilesMutable } from '@/sync/domains/state/storage';
import { createThemeProfileNavigationParams, rebaseThemeProfileUiChange, resolveThemeProfileNavigationId, type ThemeProfileView } from '@/sync/domains/settings/themeProfiles';
import { applyThemeProfilesFromUi } from '@/sync/store/settingsWriters';
import * as React from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Appearance, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SettingsActionFooter } from '@/components/ui/settingsSurface/SettingsActionFooter';
import { Text, TextInput } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import { createThemeProfileDraft, resetThemeProfileDraftMode, resetThemeProfileDraftToken, updateThemeProfileDraftColor } from '@/theme/profiles/createThemeProfileDraft';
import { THEME_PROFILE_MAX_PROFILES } from '@/theme/profiles/themeProfileConstants';
import { sanitizeThemeProfileName } from '@/theme/profiles/themeProfileImportExport';
import { isThemeProfileAssetAppearance, resolveThemeProfileAssetAppearance } from '@/theme/profiles/themeProfileAssetAppearance';
import { applyThemeRuntimeSelection } from '@/theme/profiles/themeProfileRuntime';
import {
    clearActiveThemeProfileReferences,
    findActiveThemeProfileForMode,
    isThemeProfileActive,
    setActiveThemeProfileForMode,
} from '@/theme/profiles/themeProfilePersistence';
import type { ThemeProfileMode, ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';
import { ThemeColorTokenRow } from './ThemeColorTokenRow';
import { ThemeProfilePresetDropdown } from './ThemeProfilePresetDropdown';
import { ThemeProfilePreviewPane } from './ThemeProfilePreviewPane';
import { buildThemeProfileTokenGroups, getThemeProfileRecentColors } from './themeProfileEditorModel';
import { Icon } from '@/components/ui/icons/Icon';
import {
    buildThemePresetSourceOptions,
    replaceThemeProfileDraftFromPresetSource,
    resolveThemePresetSourcePreferredMode,
    themeProfileDraftMatchesPresetSource,
} from './themeProfilePresetOptions';
import {
    activateThemeProfileFromSettingsScreen,
    createThemeProfileId,
    nowThemeProfileTimestamp,
    removeThemeProfile,
    upsertThemeProfile,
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
    permission: 'settingsAppearance.themeProfiles.groups.permission',
    overlay: 'settingsAppearance.themeProfiles.groups.overlay',
} as const;

const getProfileIdParam = (value: string | string[] | undefined): string | null => {
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
};

const resolveInitialEditorMode = (themePreference: 'adaptive' | 'light' | 'dark'): ThemeProfileMode => {
    if (themePreference === 'adaptive') {
        return Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
    }
    return themePreference;
};

const profileHasAnyColorOverrides = (profile: ThemeProfileV1): boolean => (
    Object.keys(profile.overrides.light).length > 0 || Object.keys(profile.overrides.dark).length > 0
);

const profileEditorRoute = (profileId: string, view?: ThemeProfileView) => ({
    pathname: '/settings/appearance/themes/[profileId]' as const,
    params: createThemeProfileNavigationParams(view, profileId),
});

const profileExportRoute = (profileId: string, view?: ThemeProfileView) => ({
    pathname: '/settings/appearance/themes/export' as const,
    params: createThemeProfileNavigationParams(view, profileId),
});

const createProfileName = (count: number): string => t('settingsAppearance.themeProfiles.newProfileName', { count });

const createNewProfileRouteId = 'new';

export const ThemeProfileEditorScreen = React.memo(function ThemeProfileEditorScreen() {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const params = useLocalSearchParams();
    const reduceMotion = useReducedMotionPreference();
    const [themePreference, setThemePreference] = useLocalSettingMutable('themePreference');
    const [themeProfiles, setThemeProfiles, themeProfileView] = useThemeProfilesMutable();
    const routeProfileId = getProfileIdParam(params.profileId);
    const routeIdentity = getProfileIdParam(params.themeProfileIdentity);
    const routeKey = JSON.stringify([routeProfileId, routeIdentity]);
    const profileId = resolveThemeProfileNavigationId(themeProfileView, routeProfileId, routeIdentity);
    const isNewProfile = profileId === createNewProfileRouteId;
    const builtInDefinition = BUILT_IN_THEME_PROFILES.find((definition) => definition.profile.id === profileId);
    const storedProfile = themeProfiles.profiles.find((profile) => profile.id === profileId) ?? null;
    const sourceProfile = storedProfile ?? builtInDefinition?.profile ?? null;
    const readonly = builtInDefinition !== undefined && !isNewProfile;
    const persisted = storedProfile !== null;
    const presetOptions = React.useMemo(() => buildThemePresetSourceOptions(themeProfiles), [themeProfiles]);
    const resolveInitialPresetId = React.useCallback((): string => {
        if (isNewProfile) {
            const activeProfile = findActiveThemeProfileForMode(themeProfiles, resolveInitialEditorMode(themePreference));
            if (activeProfile) return activeProfile.id;
            return resolveInitialEditorMode(themePreference);
        }
        return sourceProfile?.id ?? resolveInitialEditorMode(themePreference);
    }, [isNewProfile, sourceProfile?.id, themePreference, themeProfiles]);
    const initialPresetIdRef = React.useRef<string | null>(null);
    if (initialPresetIdRef.current === null) {
        initialPresetIdRef.current = resolveInitialPresetId();
    }
    const resolveInitialMode = React.useCallback((): ThemeProfileMode => {
        const initialPreset = presetOptions.find((option) => option.id === initialPresetIdRef.current) ?? null;
        if (initialPreset?.profile && !profileHasAnyColorOverrides(initialPreset.profile)) {
            return resolveInitialEditorMode(themePreference);
        }
        if (initialPreset) return initialPreset.preferredMode;
        if (sourceProfile && profileHasAnyColorOverrides(sourceProfile)) return resolveThemePresetSourcePreferredMode(sourceProfile);
        return resolveInitialEditorMode(themePreference);
    }, [presetOptions, sourceProfile, themePreference]);
    const [selectedPresetId, setSelectedPresetId] = React.useState(initialPresetIdRef.current);
    const selectedPreset = React.useMemo(() => (
        presetOptions.find((option) => option.id === selectedPresetId) ?? presetOptions[0] ?? null
    ), [presetOptions, selectedPresetId]);
    const [mode, setMode] = React.useState<ThemeProfileMode>(() => resolveInitialMode());
    const [draft, setDraft] = React.useState<ThemeProfileV1 | null>(() => {
        if (!isNewProfile) return sourceProfile;
        const now = nowThemeProfileTimestamp();
        const initialPreset = presetOptions.find((option) => option.id === initialPresetIdRef.current) ?? null;
        return createThemeProfileDraft({
            id: createThemeProfileId(),
            name: createProfileName(themeProfiles.profiles.length + 1),
            now,
            sourceProfile: initialPreset?.profile ?? undefined,
        });
    });
    const editSessionRef = React.useRef({ routeKey, themeProfiles, setThemeProfiles, themeProfileView });
    const [presetMenuOpen, setPresetMenuOpen] = React.useState(false);
    const [assetAppearanceMenuOpen, setAssetAppearanceMenuOpen] = React.useState(false);
    const [invalidByToken, setInvalidByToken] = React.useState<Readonly<Record<string, boolean>>>({});
    const previewAppliedRef = React.useRef(false);
    const committedRef = React.useRef(false);
    const stableSelectionRef = React.useRef({ themePreference, themeProfiles });

    React.useEffect(() => {
        if (editSessionRef.current.routeKey !== routeKey || (!draft && sourceProfile)) {
            editSessionRef.current = { routeKey, themeProfiles, setThemeProfiles, themeProfileView };
            if (!isNewProfile) setDraft(sourceProfile);
        }
    }, [draft, isNewProfile, routeKey, setThemeProfiles, sourceProfile, themeProfiles, themeProfileView]);

    React.useEffect(() => {
        stableSelectionRef.current = { themePreference, themeProfiles };
    }, [themePreference, themeProfiles]);

    const profileDisplayName = builtInDefinition ? t(builtInDefinition.translationKey) : draft?.name;
    const assetAppearance = React.useMemo(() => (
        draft ? resolveThemeProfileAssetAppearance(draft) : mode
    ), [draft, mode]);
    const assetAppearanceItems = React.useMemo((): readonly DropdownMenuItem[] => ([
        {
            id: 'light',
            title: t('settingsAppearance.themeOptions.light'),
            subtitle: t('settingsAppearance.themeDescriptions.light'),
            icon: <Icon name="sun" size={20} color={theme.colors.accent.blue} />,
        },
        {
            id: 'dark',
            title: t('settingsAppearance.themeOptions.dark'),
            subtitle: t('settingsAppearance.themeDescriptions.dark'),
            icon: <Icon name="moon" size={20} color={theme.colors.accent.blue} />,
        },
    ]), [theme.colors.accent.blue]);
    const groups = React.useMemo(() => buildThemeProfileTokenGroups(), []);
    const recentColors = React.useMemo(() => (draft ? getThemeProfileRecentColors(draft) : []), [draft]);
    const hasInvalidColor = Object.values(invalidByToken).some(Boolean);
    const hasInvalidProfileName = !readonly && draft ? sanitizeThemeProfileName(draft.name) === null : false;
    const hasProfileLimitReached = !readonly && isNewProfile
        && !themeProfiles.profiles.some(profile => profile.id === draft?.id)
        && themeProfiles.profiles.length >= THEME_PROFILE_MAX_PROFILES;
    const saveDisabled = hasInvalidColor || hasInvalidProfileName || hasProfileLimitReached;

    const selectPreset = React.useCallback(async (presetId: string) => {
        if (!draft || readonly) return;
        const nextPreset = presetOptions.find((option) => option.id === presetId);
        if (!nextPreset) return;

        if (selectedPreset && !themeProfileDraftMatchesPresetSource(draft, selectedPreset)) {
            const confirmed = await Modal.confirm(
                t('settingsAppearance.themeProfiles.replacePresetTitle'),
                t('settingsAppearance.themeProfiles.replacePresetSubtitle'),
                { confirmText: t('common.continue'), destructive: true },
            );
            if (!confirmed) return;
        }

        setSelectedPresetId(nextPreset.id);
        setMode(nextPreset.preferredMode);
        setInvalidByToken({});
        setDraft(replaceThemeProfileDraftFromPresetSource(draft, nextPreset, nowThemeProfileTimestamp()));
    }, [draft, presetOptions, readonly, selectedPreset]);

    const cloneProfile = React.useCallback(async () => {
        if (!draft || themeProfiles.profiles.length >= THEME_PROFILE_MAX_PROFILES) return;
        const id = createThemeProfileId();
        const now = nowThemeProfileTimestamp();
        const profile = createThemeProfileDraft({
            id,
            name: t('settingsAppearance.themeProfiles.cloneName', { name: profileDisplayName ?? draft.name }),
            now,
            sourceProfile: draft,
        });
        await setThemeProfiles(upsertThemeProfile(themeProfiles, profile));
        router.push(profileEditorRoute(id, themeProfileView));
    }, [draft, profileDisplayName, router, setThemeProfiles, themeProfiles, themeProfileView]);

    const exportProfile = React.useCallback(() => {
        if (!draft) return;
        router.push(profileExportRoute(draft.id, editSessionRef.current.themeProfileView));
    }, [draft, router]);

    const updateColor = React.useCallback((tokenId: string, value: string) => {
        if (readonly) return;
        setDraft((current) => current ? updateThemeProfileDraftColor(current, mode, tokenId, value, nowThemeProfileTimestamp()) : current);
    }, [mode, readonly]);

    const updateInvalid = React.useCallback((tokenId: string, invalid: boolean) => {
        if (readonly) return;
        setInvalidByToken((current) => ({ ...current, [`${mode}:${tokenId}`]: invalid }));
    }, [mode, readonly]);

    const resetToken = React.useCallback((tokenId: string) => {
        if (readonly) return;
        setInvalidByToken((current) => ({ ...current, [`${mode}:${tokenId}`]: false }));
        setDraft((current) => current ? resetThemeProfileDraftToken(current, mode, tokenId, nowThemeProfileTimestamp()) : current);
    }, [mode, readonly]);

    const resetMode = React.useCallback(() => {
        if (readonly) return;
        setInvalidByToken((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${mode}:`))));
        setDraft((current) => current ? resetThemeProfileDraftMode(current, mode, nowThemeProfileTimestamp()) : current);
    }, [mode, readonly]);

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
        const editSession = editSessionRef.current;
        const commit: { view?: ThemeProfileView } = {};
        const nextThemeProfiles = {
            ...setActiveThemeProfileForMode(upsertThemeProfile(editSession.themeProfiles, draft), assetAppearance, draft.id),
        };
        await activateThemeProfileFromSettingsScreen({
            profileId: draft.id,
            profileMode: assetAppearance,
            themePreference,
            themeProfiles: nextThemeProfiles,
            setThemePreference,
            setThemeProfiles: async next => {
                const accepted = await editSession.setThemeProfiles(next);
                commit.view = accepted;
                return accepted;
            },
            forceAnimate: true,
            reduceMotion,
        });
        committedRef.current = true;
        if (commit.view && editSessionRef.current.routeKey === routeKey) {
            const accepted = commit.view;
            const identity = createThemeProfileNavigationParams(editSession.themeProfileView, draft.id).themeProfileIdentity;
            const acceptedId = editSession.themeProfiles.profiles.some(profile => profile.id === draft.id)
                ? resolveThemeProfileNavigationId(accepted, draft.id, identity ?? null) : draft.id;
            editSessionRef.current = { routeKey, themeProfiles: accepted.state, themeProfileView: accepted,
                setThemeProfiles: next => applyThemeProfilesFromUi(next, accepted) };
            setDraft(current => current && acceptedId ? { ...current, id: acceptedId } : current);
        }
    }, [assetAppearance, draft, readonly, reduceMotion, routeKey, saveDisabled, setThemePreference, themePreference]);

    const deactivate = React.useCallback(async () => {
        if (draft) {
            const editSession = editSessionRef.current;
            const nextThemeProfiles = clearActiveThemeProfileReferences(editSession.themeProfiles, draft.id);
            const accepted = await editSession.setThemeProfiles(nextThemeProfiles);
            committedRef.current = true;
            applyThemeRuntimeSelection({
                themePreference,
                themeProfiles: accepted.state,
                systemTheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
            });
        }
        router.back();
    }, [draft, router, setThemeProfiles, themePreference, themeProfiles]);

    const previewThemeProfiles = React.useMemo(() => {
        if (!draft || readonly) return themeProfiles;
        const editSession = editSessionRef.current;
        const requested = setActiveThemeProfileForMode(upsertThemeProfile(editSession.themeProfiles, draft), assetAppearance, draft.id);
        try {
            return rebaseThemeProfileUiChange(editSession.themeProfileView, requested, themeProfileView);
        } catch {
            // An expired or unavailable identity is shown through the existing missing-profile state.
            return null;
        }
    }, [assetAppearance, draft, readonly, themeProfiles, themeProfileView]);
    const activeDraftId = draft ? resolveThemeProfileNavigationId(themeProfileView, draft.id,
        createThemeProfileNavigationParams(editSessionRef.current.themeProfileView, draft.id).themeProfileIdentity ?? null) : null;

    const deleteProfile = React.useCallback(async () => {
        if (!draft || readonly) return;
        const editSession = editSessionRef.current;
        const confirmed = await Modal.confirm(
            t('settingsAppearance.themeProfiles.deleteProfile'),
            t('settingsAppearance.themeProfiles.deleteProfileSubtitle'),
            { confirmText: t('common.delete'), destructive: true },
        );
        if (!confirmed) return;
        const nextThemeProfiles = removeThemeProfile(editSession.themeProfiles, draft.id);
        const accepted = await editSession.setThemeProfiles(nextThemeProfiles);
        committedRef.current = true;
        applyThemeRuntimeSelection({
            themePreference,
            themeProfiles: accepted.state,
            systemTheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
        });
        router.back();
    }, [draft, readonly, router, setThemeProfiles, themePreference, themeProfiles]);

    React.useEffect(() => {
        if (!draft || !previewThemeProfiles || readonly || hasInvalidColor || hasInvalidProfileName || hasProfileLimitReached) return;
        const timeout = setTimeout(() => {
            previewAppliedRef.current = true;
            applyThemeRuntimeSelection({
                themePreference: assetAppearance,
                themeProfiles: previewThemeProfiles,
                systemTheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
            });
        }, 150);

        return () => clearTimeout(timeout);
    }, [assetAppearance, draft, hasInvalidColor, hasInvalidProfileName, hasProfileLimitReached, readonly, previewThemeProfiles]);

    React.useEffect(() => () => {
        if (!previewAppliedRef.current || committedRef.current) return;
        const stableSelection = stableSelectionRef.current;
        applyThemeRuntimeSelection({
            themePreference: stableSelection.themePreference,
            themeProfiles: stableSelection.themeProfiles,
            systemTheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
        });
    }, []);

    if (!draft || !previewThemeProfiles) {
        return (
            <ItemList testID="settings-theme-profile-editor" style={{ paddingTop: 0 }}>
                <ItemGroup>
                    <Item title={t('settingsAppearance.themeProfiles.missingProfile')} mode="info" />
                </ItemGroup>
            </ItemList>
        );
    }

    return (
        <ItemList testID="settings-theme-profile-editor" style={{ paddingTop: 0 }}>
            <ItemGroup title={readonly ? t('settingsAppearance.themeProfiles.presetGroup') : t('settingsAppearance.themeProfiles.detailsGroup')}>
                <Item
                    title={readonly ? t('settingsAppearance.themeProfiles.readOnlyPreset') : (
                        <View style={styles.profileNameRow}>
                            <Text style={styles.profileNameLabel}>{t('settingsAppearance.themeProfiles.profileName')}</Text>
                            <TextInput
                                testID="settings-theme-profile-name"
                                value={draft.name}
                                onChangeText={(name) => setDraft({ ...draft, name, updatedAt: nowThemeProfileTimestamp() })}
                                style={styles.profileNameInput}
                            />
                        </View>
                    )}
                    mode="info"
                    icon={<Icon name="palette" size={29} color={theme.colors.accent.indigo} />}
                    detail={readonly ? profileDisplayName : undefined}
                />
                {hasInvalidProfileName ? (
                    <Text
                        testID="settings-theme-profile-name-error"
                        style={{
                            color: theme.colors.state.danger.foreground,
                            paddingHorizontal: 16,
                            paddingBottom: 8,
                        }}
                    >
                        {t('settingsAppearance.themeProfiles.invalidProfileName')}
                    </Text>
                ) : null}
                {hasProfileLimitReached ? (
                    <Text
                        testID="settings-theme-profile-limit-error"
                        style={{
                            color: theme.colors.state.danger.foreground,
                            paddingHorizontal: 16,
                            paddingBottom: 8,
                        }}
                    >
                        {t('settingsAppearance.themeProfiles.profileLimitReached')}
                    </Text>
                ) : null}
                {!readonly ? (
                    <ThemeProfilePresetDropdown
                        open={presetMenuOpen}
                        onOpenChange={setPresetMenuOpen}
                        options={presetOptions}
                        selectedOption={selectedPreset}
                        onSelect={(presetId) => { void selectPreset(presetId); }}
                    />
                ) : null}
                {!readonly ? (
                    <DropdownMenu
                        open={assetAppearanceMenuOpen}
                        onOpenChange={setAssetAppearanceMenuOpen}
                        variant="selectable"
                        search={false}
                        selectedId={assetAppearance}
                        showCategoryTitles={false}
                        matchTriggerWidth={true}
                        connectToTrigger={true}
                        rowKind="item"
                        itemTrigger={{
                            title: t('settingsAppearance.themeProfiles.assetAppearance'),
                            subtitle: t('settingsAppearance.themeProfiles.assetAppearanceSubtitle'),
                            icon: <Icon name="image" size={29} color={theme.colors.accent.indigo} />,
                            showSelectedSubtitle: false,
                            itemProps: { testID: 'settings-theme-profile-asset-appearance' },
                        }}
                        items={assetAppearanceItems}
                        onSelect={updateAssetAppearance}
                    />
                ) : null}
                <Item
                    testID={`settings-theme-profile-clone-${draft.id}`}
                    title={t('settingsAppearance.themeProfiles.cloneProfile')}
                    subtitle={profileDisplayName ?? draft.name}
                    icon={<Icon name="copy" size={29} color={theme.colors.accent.blue} />}
                    onPress={cloneProfile}
                    disabled={themeProfiles.profiles.length >= THEME_PROFILE_MAX_PROFILES}
                />
                <Item
                    testID={`settings-theme-profile-export-${draft.id}`}
                    title={t('settingsAppearance.themeProfiles.exportProfile')}
                    subtitle={t('settingsAppearance.themeProfiles.exportProfileSubtitle')}
                    icon={<Icon name="download" size={29} color={theme.colors.accent.green} />}
                    onPress={exportProfile}
                />
            </ItemGroup>

            <ThemeProfilePreviewPane profile={draft} mode={mode} />

            {groups.map((group) => (
                <ItemGroup key={group.group} title={t(groupTitleKeys[group.group as keyof typeof groupTitleKeys] ?? 'settingsAppearance.themeProfiles.groups.background')}>
                    {group.tokens.map((token) => (
                        <ThemeColorTokenRow
                            key={token.id}
                            profile={draft}
                            mode={mode}
                            token={token}
                            invalid={invalidByToken[`${mode}:${token.id}`] === true}
                            readonly={readonly}
                            recentColors={recentColors}
                            onChange={updateColor}
                            onInvalidChange={updateInvalid}
                            onReset={resetToken}
                        />
                    ))}
                </ItemGroup>
            ))}

            {!readonly ? (
                <ItemGroup title={t('settingsAppearance.themeProfiles.resetGroup')}>
                    <Item
                        testID={`settings-theme-profile-reset-${mode}`}
                        title={t('settingsAppearance.themeProfiles.resetMode')}
                        icon={<Icon name="arrow-clockwise" size={29} color={theme.colors.accent.orange} />}
                        onPress={resetMode}
                    />
                    {persisted && activeDraftId && isThemeProfileActive(themeProfiles, activeDraftId) ? (
                        <>
                            <Item
                                testID="settings-theme-profile-deactivate"
                                title={t('settingsAppearance.themeProfiles.deactivateProfile')}
                                subtitle={t('settingsAppearance.themeProfiles.deactivateProfileSubtitle')}
                                icon={<Icon name="circle-half" size={29} color={theme.colors.status.connecting} />}
                                onPress={() => { void deactivate(); }}
                            />
                            <Item
                                testID="settings-theme-profile-delete"
                                title={t('settingsAppearance.themeProfiles.deleteProfile')}
                                subtitle={t('settingsAppearance.themeProfiles.deleteProfileSubtitle')}
                                destructive
                                icon={<Icon name="trash" size={29} color={theme.colors.state.danger.foreground} />}
                                onPress={() => { void deleteProfile(); }}
                            />
                        </>
                    ) : null}
                </ItemGroup>
            ) : null}

            {!readonly ? (
                <SettingsActionFooter
                    primaryLabel={t('settingsAppearance.themeProfiles.saveAndActivate')}
                    primaryTestID="settings-theme-profile-save"
                    primaryDisabled={saveDisabled}
                    onPrimaryPress={() => { void saveAndActivate(); }}
                />
            ) : null}
        </ItemList>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    profileNameRow: {
        alignItems: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 16,
        width: '100%',
    },
    profileNameLabel: {
        color: theme.colors.text.primary,
        fontSize: 16,
        fontWeight: '700',
    },
    profileNameInput: {
        backgroundColor: 'transparent',
        borderWidth: 0,
        color: theme.colors.input.text,
        flex: 1,
        minWidth: 180,
        paddingHorizontal: 0,
        paddingVertical: 0,
        textAlign: 'left',
    },
}));
