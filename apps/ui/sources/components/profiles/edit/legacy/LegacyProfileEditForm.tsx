import { useMachineFavorites } from '@/sync/store/settingsWriters';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import React from 'react';
import { ViewStyle, Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { normalizeProfileDefaultPermissionMode, type PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { getPermissionModeOptionsForAgentType, normalizePermissionModeForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { Switch } from '@/components/ui/forms/Switch';
import { getBuiltInProfileDocumentation } from '@/sync/domains/profiles/profileUtils';
import { EnvironmentVariablesList, type EnvironmentVariableAddition } from '@/components/profiles/environmentVariables/EnvironmentVariablesList';
import { useSetting, useSettingsSelector, useMachine, useActiveMachineFacts } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { projectMachineAgentsToCliAvailability } from '@/agents/machineAgents/machineAgentCliAvailability';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useEnabledAgentIds } from '@/agents/hooks/useEnabledAgentIds';
import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { getResolvedBackendCatalogEntries, type ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { NEUTRAL_AGENT_ICON_NAME } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { buildBackendTargetRouteParams } from '@/agents/backendCatalog/backendTargetRouteParams';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supportsDirectTranscriptStorageForNewSession } from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import { readAccountTranscriptStorageDefaults, type SessionTranscriptStorageMode } from '@/sync/domains/session/transcriptStorageDefaults';
import { MachinePreviewModal } from '../MachinePreviewModal';
import { resolveMachineLoginRequirementForProfileTargets } from '../resolveMachineLoginRequirementForProfileTargets';
import {
    isProfileCompatibleWithResolvedBackendEntry,
    readProfileTargetKeyValueForEntry,
    resolveProfileBackendTargetKeyForEntry,
} from '../profileBackendEntryStorage';
import { LegacyProfileDefaultsSections } from './LegacyProfileDefaultsSections';
import { LegacyProfileBackendCompatibilitySection } from './LegacyProfileBackendCompatibilitySection';
import { buildLegacyProfileSave } from './buildLegacyProfileSave';
import { useLegacyProfileSecretRequirements } from './useLegacyProfileSecretRequirements';
import { ProfileNameSection } from '../ProfileNameSection';
import { ProfilePreferredAgentField } from '../ProfilePreferredAgentField';
import { ProfileEditActions } from '../ProfileEditActions';
import { Icon } from '@/components/ui/icons/Icon';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import type { ProfileRecordV1, ProfileLegacyCloneSourceV1 } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { readConfiguredAcpLoginCommandV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';

export interface LegacyProfileEditFormProps {
    profile: AIBackendProfile;
    machineId: string | null;
    /**
     * Resolve true when the profile was acknowledged, or false when saving failed.
     */
    onSave: (profile: AIBackendProfile, secretBindings: ProfileRecordV1['secretBindings']) => boolean | Promise<boolean>;
    draftSecretBindings?: ProfileRecordV1['secretBindings'];
    legacyCloneSource?: ProfileLegacyCloneSourceV1;
    onCancel: () => void;
    onDirtyChange?: (isDirty: boolean) => void;
    containerStyle?: ViewStyle;
    saveRef?: React.MutableRefObject<(() => boolean | Promise<boolean>) | null>;
    /**
     * The host's page header (entity header with Save). When present the host owns saving and
     * leaving, so the editor renders no action row of its own.
     */
    header?: React.ReactNode;
    readOnlyContent?: React.ReactNode;
    /** The name as it is typed, for a host that shows it (a collection's draft row). */
    onNameChange?: (name: string) => void;
    /** A captured compatibility clone permits only source-preserving Save As. */
    sourcePreservingClone?: boolean;
}

function catalogAvailability(catalog: AcpCatalogSnapshotV1 | undefined) {
    const loading = !catalog || catalog.status === 'loading';
    return <SurfaceStateCard testID="profile-legacy-catalog-availability" kind={loading ? 'loading' : 'unavailable'}
        title={t(loading ? 'common.loading' : 'common.error')}
        diagnosticCode={catalog && 'reason' in catalog ? catalog.reason : undefined} />;
}

export function LegacyProfileEditForm(props: LegacyProfileEditFormProps) {
    const scope = useAccountSettingsScope();
    const { snapshot } = useAcpCatalog(scope);
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const mountedScope = React.useRef<string | null>(null);
    // Initial field defaults require a real catalog. Subsequent refreshes must
    // keep that same editor mounted so an unsaved draft is never replaced.
    if (snapshot?.catalog.status === 'ready' && !snapshot.stale) mountedScope.current = scopeKey;
    if (!scopeKey || mountedScope.current !== scopeKey) {
        return <ItemList>{props.header}{props.readOnlyContent ?? catalogAvailability(snapshot?.catalog)}</ItemList>;
    }
    return <LegacyProfileEditFormReady key={scopeKey} {...props} acpCatalogSnapshot={snapshot?.stale ? undefined : snapshot?.catalog} />;
}

function LegacyProfileEditFormReady({
    profile,
    machineId,
    onSave,
    onCancel,
    onDirtyChange,
    containerStyle,
    saveRef,
    header,
    readOnlyContent,
    onNameChange,
    sourcePreservingClone = false,
    draftSecretBindings,
    legacyCloneSource,
    acpCatalogSnapshot,
}: LegacyProfileEditFormProps & Readonly<{ acpCatalogSnapshot: AcpCatalogSnapshotV1 | undefined }>) {
    // Save the captured draft against its original row revision, as its fields
    // also remain intact when the catalog refreshes the same Profile.
    const initialProfile = React.useRef(profile).current;
    const { theme, rt } = useUnistyles();
    const router = useRouter();
    const routeParams = useLocalSearchParams<{
        agentType?: string | string[];
        backendTarget?: string | string[];
        backendTargetKey?: string | string[];
        previewMachineId?: string | string[];
    }>();
    const previewMachineIdParam = Array.isArray(routeParams.previewMachineId) ? routeParams.previewMachineId[0] : routeParams.previewMachineId;
    const previewMachineRouteParams = React.useMemo(() => {
        const agentType = Array.isArray(routeParams.agentType) ? routeParams.agentType[0] : routeParams.agentType;
        const backendTarget = Array.isArray(routeParams.backendTarget) ? routeParams.backendTarget[0] : routeParams.backendTarget;
        const backendTargetKey = Array.isArray(routeParams.backendTargetKey) ? routeParams.backendTargetKey[0] : routeParams.backendTargetKey;
        return buildBackendTargetRouteParams({
            agentType,
            backendTarget,
            backendTargetKey,
            fallbackTarget: null,
        });
    }, [routeParams.agentType, routeParams.backendTarget, routeParams.backendTargetKey]);
    const selectedIndicatorColor = rt.themeName === 'dark' ? theme.colors.text.primary : theme.colors.button.primary.background;
    const popoverBoundaryRef = React.useRef<any>(null);
    const enabledAgentIds = useEnabledAgentIds();
    const machines = useActiveMachineFacts();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const opencodeBackendMode = useSettingsSelector((settings) => (
        (settings as Record<string, unknown>).opencodeBackendMode
    ), ["opencodeBackendMode"]);
    const transcriptStorageSettings = React.useMemo(() => ({ opencodeBackendMode }), [opencodeBackendMode]);
    const externalSessionsEnabled = useFeatureEnabled('sessions.direct');
    const [favoriteMachines, toggleFavoriteMachineId] = useMachineFavorites('first');
    const routeMachine = machineId;
    const [previewMachineId, setPreviewMachineId] = React.useState<string | null>(routeMachine);

    React.useEffect(() => {
        setPreviewMachineId(routeMachine);
    }, [routeMachine]);

    React.useEffect(() => {
        if (routeMachine) return;
        if (typeof previewMachineIdParam !== 'string') return;
        const trimmed = previewMachineIdParam.trim();
        if (trimmed.length === 0) {
            setPreviewMachineId(null);
            return;
        }
        setPreviewMachineId(trimmed);
    }, [previewMachineIdParam, routeMachine]);

    const resolvedMachineId = routeMachine ?? previewMachineId;
    const resolvedMachine = useMachine(resolvedMachineId ?? '');
    const activeServerId = getActiveServerId();
    const { binding: machineBinding } = useServerCredentialAccountScopeBinding(activeServerId);
    const observedMachines = React.useMemo(() => resolvedMachine ? [resolvedMachine] : [], [resolvedMachine]);
    const presenceNowMs = useMachinePresenceNowMs(observedMachines);
    useMachineReachabilityRevision(Boolean(resolvedMachine && machineBinding), machineBinding?.scope, resolvedMachineId);
    const machinePresence = resolvedMachine ? resolveMachineReachability(machineBinding?.isCurrent() ? machineBinding.scope : null, resolvedMachine, presenceNowMs) : 'unknown';
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
        machineId: resolvedMachineId,
        serverId: activeServerId,
        enabled: Boolean(resolvedMachineId),
    });
    const backendCatalogAvailable = acpCatalogSnapshot?.status === 'ready';
    const resolvedBackendEntries = React.useMemo(() => {
        return getResolvedBackendCatalogEntries({
            enabledAgentIds,
            acpCatalogSnapshot,
            backendEnabledByTargetKey,
            discoveredBackendIds: daemonMergedProjection.inputs?.discoveredBackendIds ?? undefined,
            mergedProviderProjectionById: daemonMergedProjection.inputs?.mergedProviderProjectionById ?? null,
            mergedBackendProjectionById: daemonMergedProjection.inputs?.mergedBackendProjectionById ?? null,
        });
    }, [
        backendEnabledByTargetKey,
        daemonMergedProjection.inputs?.discoveredBackendIds,
        daemonMergedProjection.inputs?.mergedBackendProjectionById,
        daemonMergedProjection.inputs?.mergedProviderProjectionById,
        enabledAgentIds,
        acpCatalogSnapshot,
    ]);
    const machineAgents = useMachineAgents({
        machineId: resolvedMachineId,
        serverId: activeServerId,
    });
    const cliDetection = React.useMemo(() => projectMachineAgentsToCliAvailability(machineAgents), [machineAgents]);

    const getPermissionAgentIdForEntry = React.useCallback((entry: ResolvedBackendCatalogEntry): string => {
        return entry.builtInAgentId ?? entry.catalogAgentId ?? entry.agentId;
    }, []);

    const getRuntimeCarrierAgentIdForEntry = React.useCallback((entry: ResolvedBackendCatalogEntry): AgentId | null => {
        return entry.builtInAgentId ?? entry.catalogAgentId ?? null;
    }, []);

    const getDisplayAgentIdForEntry = React.useCallback((entry: ResolvedBackendCatalogEntry): AgentId | null => {
        return entry.iconAgentId ?? entry.builtInAgentId ?? entry.catalogAgentId ?? null;
    }, []);

    const getDisplayAgentIconNameForEntry = React.useCallback((entry: ResolvedBackendCatalogEntry): string => {
        const displayAgentId = getDisplayAgentIdForEntry(entry);
        return getAgentCore(displayAgentId ?? '')?.ui.agentPickerIconName ?? NEUTRAL_AGENT_ICON_NAME;
    }, [getDisplayAgentIdForEntry]);


    const MachinePreviewModalWrapper = React.useCallback(({ onClose }: { onClose: () => void }) => {
        return (
            <MachinePreviewModal
                machines={machines}
                favoriteMachineIds={favoriteMachines}
                selectedMachineId={previewMachineId}
                onSelect={setPreviewMachineId}
                onToggleFavorite={toggleFavoriteMachineId}
                onClose={onClose}
            />
        );
    }, [favoriteMachines, machines, previewMachineId, toggleFavoriteMachineId]);

    const showMachinePreviewPicker = React.useCallback(() => {
        if (Platform.OS !== 'web') {
            const params = {
                ...previewMachineRouteParams,
                ...(previewMachineId ? { selectedId: previewMachineId } : {}),
            };
            router.push({ pathname: '/new/pick/preview-machine', params } as any);
            return;
        }
        Modal.show({
            component: MachinePreviewModalWrapper,
            props: {},
            chrome: {
                kind: 'card',
                title: t('profiles.previewMachine.title'),
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.85, size: 'md' as const },
            },
        });
    }, [MachinePreviewModalWrapper, previewMachineId, previewMachineRouteParams, router]);

    const profileDocs = React.useMemo(() => {
        if (!profile.isBuiltIn) return null;
        return getBuiltInProfileDocumentation(profile.id);
    }, [profile.id, profile.isBuiltIn]);

    const [environmentVariables, setEnvironmentVariables] = React.useState<Array<{ name: string; value: string; isSecret?: boolean }>>(
        profile.environmentVariables || [],
    );

    const [name, setName] = React.useState(profile.name || '');
    React.useEffect(() => {
        onNameChange?.(name);
    }, [name, onNameChange]);
    const {
        sourceRequirementsByName,
        derivedEnvVarRequirements,
        profileSecretBindings,
        readPrivateSecretBindingsForSave,
        notifySaveUnavailable,
        getDefaultSecretNameForSourceVar,
        openDefaultSecretModalForSourceVar,
        updateSourceRequirement,
    } = useLegacyProfileSecretRequirements({ profile, profileName: name, environmentVariables,
        preserveSourceDefinition: sourcePreservingClone, draftSecretBindings, legacyCloneSource });
    const sessionDefaultPermissionModeByTargetKey = useSetting('sessionDefaultPermissionModeByTargetKey');
    const newSessionDefaultPersistenceModeV1 = useSetting('newSessionDefaultPersistenceModeV1');
    const newSessionDefaultPersistenceModeByTargetKeyV1 = useSetting('newSessionDefaultPersistenceModeByTargetKeyV1');

    const [defaultPermissionModesByTargetKey, setDefaultPermissionModesByTargetKey] = React.useState<Record<string, PermissionMode | null>>(() => {
        const explicitByTargetKey = (profile.defaultPermissionModeByTargetKey as Record<string, PermissionMode | undefined>) ?? {};
        const out: Record<string, PermissionMode | null> = {};

        for (const entry of resolvedBackendEntries) {
            const permissionAgentId = getPermissionAgentIdForEntry(entry);
            const explicit = readProfileTargetKeyValueForEntry(explicitByTargetKey, entry);
            out[resolveProfileBackendTargetKeyForEntry(entry)] = explicit
                ? normalizePermissionModeForAgentType(explicit, permissionAgentId)
                : null;
        }

        const hasAnyExplicit = resolvedBackendEntries.some((entry) => Boolean(out[resolveProfileBackendTargetKeyForEntry(entry)]));
        if (hasAnyExplicit) return out;

        const legacyRaw = profile.defaultPermissionMode as PermissionMode | undefined;
        const legacy = legacyRaw ? normalizeProfileDefaultPermissionMode(legacyRaw) : undefined;
        if (!legacy) return out;

        for (const entry of resolvedBackendEntries) {
            const isCompat = isProfileCompatibleWithResolvedBackendEntry(profile, entry);
            if (!isCompat) continue;
            out[resolveProfileBackendTargetKeyForEntry(entry)] = normalizePermissionModeForAgentType(legacy, getPermissionAgentIdForEntry(entry));
        }

        return out;
    });
    const [defaultTranscriptStorageModesByTargetKey, setDefaultTranscriptStorageModesByTargetKey] = React.useState<Record<string, SessionTranscriptStorageMode | null>>(() => {
        const explicitByTargetKey = (profile.defaultPersistenceModeByTargetKey as Record<string, SessionTranscriptStorageMode | undefined>) ?? {};
        const out: Record<string, SessionTranscriptStorageMode | null> = {};

        for (const entry of resolvedBackendEntries) {
            const permissionAgentId = getPermissionAgentIdForEntry(entry);
            const explicit = readProfileTargetKeyValueForEntry(explicitByTargetKey, entry);
            const profileTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
            out[profileTargetKey] = explicit === 'direct' || explicit === 'persisted' ? explicit : null;
            if (!supportsDirectTranscriptStorageForNewSession({
                agentId: permissionAgentId,
                machineId: resolvedMachineId,
                settings: transcriptStorageSettings,
            })) {
                out[profileTargetKey] = null;
            }
        }

        return out;
    });

    const [compatibilityByTargetKeyState, setCompatibilityByTargetKeyState] = React.useState<Record<string, boolean>>(() => {
        const out: Record<string, boolean> = {};
        for (const entry of resolvedBackendEntries) {
            out[resolveProfileBackendTargetKeyForEntry(entry)] = isProfileCompatibleWithResolvedBackendEntry(profile, entry);
        }
        if (resolvedBackendEntries.length > 0 && resolvedBackendEntries.every((entry) => out[resolveProfileBackendTargetKeyForEntry(entry)] !== true)) {
            out[resolveProfileBackendTargetKeyForEntry(resolvedBackendEntries[0]!)] = true;
        }
        return out;
    });

    React.useEffect(() => {
        setCompatibilityByTargetKeyState((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const entry of resolvedBackendEntries) {
                const profileTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
                if (typeof next[profileTargetKey] !== 'boolean') {
                    next[profileTargetKey] = profile.isBuiltIn ? false : entry.kind === 'builtInAgent';
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [profile.isBuiltIn, resolvedBackendEntries]);

    const [defaultBackendTargetKey, setDefaultBackendTargetKey] = React.useState<string | null>(profile.defaultBackendTargetKey ?? null);
    const [authMode, setAuthMode] = React.useState<AIBackendProfile['authMode']>(profile.authMode);
    const [requiresMachineLogin, setRequiresMachineLogin] = React.useState<AIBackendProfile['requiresMachineLogin']>(profile.requiresMachineLogin);
    const compatibleBackendEntries = React.useMemo(() => {
        return resolvedBackendEntries.filter((entry) => {
            const profileTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
            return compatibilityByTargetKeyState[profileTargetKey] === true;
        });
    }, [compatibilityByTargetKeyState, resolvedBackendEntries]);
    const compatibleMachineLoginTargets = React.useMemo(() => {
        const definitions = new Map(acpCatalogSnapshot?.status === 'ready'
            ? acpCatalogSnapshot.record.definitions.map(definition => [definition.id, definition] as const) : []);
        return compatibleBackendEntries.flatMap((entry) => {
            const targetKey = resolveProfileBackendTargetKeyForEntry(entry);
            if (entry.kind === 'configuredBackend') {
                const definition = definitions.get(entry.backendId);
                const machineLoginKey = definition?.auth?.machineLoginKey ?? (readConfiguredAcpLoginCommandV1(definition?.auth) ? targetKey : undefined);
                return machineLoginKey ? [{ targetKey, machineLoginKey }] : [];
            }
            const runtimeCarrierAgentId = getRuntimeCarrierAgentIdForEntry(entry);
            const machineLoginKey = getAgentCore(runtimeCarrierAgentId ?? '')?.cli?.machineLoginKey;
            if (!machineLoginKey) return [];
            return [{
                targetKey,
                machineLoginKey,
            }];
        });
    }, [acpCatalogSnapshot, compatibleBackendEntries, getRuntimeCarrierAgentIdForEntry]);
    const machineLoginRequirement = React.useMemo(() => {
        return resolveMachineLoginRequirementForProfileTargets({
            compatibleTargets: compatibleMachineLoginTargets,
        });
    }, [compatibleMachineLoginTargets]);

    const [openPermissionProvider, setOpenPermissionProvider] = React.useState<null | string>(null);
    const [openStorageProvider, setOpenStorageProvider] = React.useState<null | string>(null);

    const canSelectMachineLogin = machineLoginRequirement.selectableTargetKey !== null;
    const effectiveAuthMode = authMode === 'machineLogin' && canSelectMachineLogin ? 'machineLogin' : undefined;

    const setDefaultPermissionModeForTarget = React.useCallback((targetKey: string, next: PermissionMode | null) => {
        setDefaultPermissionModesByTargetKey((prev) => {
            if (prev[targetKey] === next) return prev;
            return { ...prev, [targetKey]: next };
        });
    }, []);

    const supportedDirectBackendEntries = React.useMemo(() => {
        return resolvedBackendEntries.filter((entry) => {
            const runtimeCarrierAgentId = getRuntimeCarrierAgentIdForEntry(entry);
            return runtimeCarrierAgentId !== null && supportsDirectTranscriptStorageForNewSession({
                agentId: runtimeCarrierAgentId,
                machineId: resolvedMachineId,
                settings: transcriptStorageSettings,
            });
        });
    }, [getRuntimeCarrierAgentIdForEntry, resolvedBackendEntries, resolvedMachineId, transcriptStorageSettings]);

    const accountTranscriptStorageDefaults = React.useMemo(() => {
        return readAccountTranscriptStorageDefaults({
            globalDefault: newSessionDefaultPersistenceModeV1,
            byTargetKey: newSessionDefaultPersistenceModeByTargetKeyV1,
            enabledBackendTargets: supportedDirectBackendEntries.map((entry) => entry.backendTarget),
        });
    }, [newSessionDefaultPersistenceModeByTargetKeyV1, newSessionDefaultPersistenceModeV1, supportedDirectBackendEntries]);

    const setDefaultTranscriptStorageModeForTarget = React.useCallback((
        targetKey: string,
        next: SessionTranscriptStorageMode | null,
    ) => {
        setDefaultTranscriptStorageModesByTargetKey((prev) => {
            if (prev[targetKey] === next) return prev;
            return { ...prev, [targetKey]: next };
        });
    }, []);

    const accountDefaultPermissionModes = React.useMemo(() => {
        const out: Record<string, PermissionMode> = {};
        for (const agentId of enabledAgentIds) {
            try {
                const targetKey = buildBackendTargetKeyV2({
                    kind: 'backend',
                    backendId: agentId,
                    sourceKind: 'built_in',
                });
                const raw = (sessionDefaultPermissionModeByTargetKey as any)?.[targetKey] as PermissionMode | undefined;
                out[agentId] = normalizePermissionModeForAgentType((raw ?? 'default') as PermissionMode, agentId);
            } catch {
                // Ignore legacy compat agent ids (e.g. `customAcp`).
            }
        }
        return out;
    }, [enabledAgentIds, sessionDefaultPermissionModeByTargetKey]);

    const getPermissionIconNameForAgent = React.useCallback((agent: string, mode: PermissionMode) => {
        return getPermissionModeOptionsForAgentType(agent).find((opt) => opt.value === mode)?.icon ?? 'shield-outline';
    }, []);

    React.useEffect(() => {
        if (sourcePreservingClone || !backendCatalogAvailable) return;
        if (authMode === 'machineLogin' && !canSelectMachineLogin) {
            setAuthMode(undefined);
        }
        if (effectiveAuthMode !== 'machineLogin') {
            if (!requiresMachineLogin) return;
            setRequiresMachineLogin(undefined);
            return;
        }
        if (!machineLoginRequirement.machineLoginKey) return;
        if (requiresMachineLogin !== machineLoginRequirement.machineLoginKey) {
            setRequiresMachineLogin(machineLoginRequirement.machineLoginKey);
        }
    }, [authMode, canSelectMachineLogin, effectiveAuthMode, machineLoginRequirement.machineLoginKey, requiresMachineLogin, sourcePreservingClone, backendCatalogAvailable]);

    const bodySnapshot = React.useMemo(() => JSON.stringify({ environmentVariables, defaultPermissionModesByTargetKey,
        defaultTranscriptStorageModesByTargetKey, defaultBackendTargetKey, compatibilityByTargetKeyState, authMode, requiresMachineLogin,
        derivedEnvVarRequirements, secretBindings: profileSecretBindings }), [
        authMode,
        compatibilityByTargetKeyState,
        defaultPermissionModesByTargetKey,
        defaultBackendTargetKey,
        defaultTranscriptStorageModesByTargetKey,
        environmentVariables,
        derivedEnvVarRequirements,
        requiresMachineLogin,
        profileSecretBindings,
    ]);
    const initialBodySnapshotRef = React.useRef(bodySnapshot);
    const initialNameRef = React.useRef(name);
    const bodyUnchanged = bodySnapshot === initialBodySnapshotRef.current;
    const isDirty = !bodyUnchanged || name !== initialNameRef.current;

    React.useEffect(() => {
        onDirtyChange?.(isDirty);
    }, [isDirty, onDirtyChange]);

    const toggleCompatibility = React.useCallback((targetKey: string) => {
        const next = { ...compatibilityByTargetKeyState, [targetKey]: !compatibilityByTargetKeyState[targetKey] };
        const enabledCount = resolvedBackendEntries.filter(entry => next[resolveProfileBackendTargetKeyForEntry(entry)] === true).length;
        if (enabledCount === 0) {
            Modal.alert(t('common.error'), t('profiles.aiBackend.selectAtLeastOneError'));
            return;
        }
        setCompatibilityByTargetKeyState(next);
        if (defaultBackendTargetKey === targetKey && next[targetKey] === false) setDefaultBackendTargetKey(null);
    }, [compatibilityByTargetKeyState, defaultBackendTargetKey, resolvedBackendEntries]);

    const openSetupGuide = React.useCallback(async () => {
        const url = profileDocs?.setupGuideUrl;
        if (!url) return;
        try {
            await requestOpenExternalUrl(url);
        } catch (error) {
            console.error('Failed to open URL:', error);
        }
    }, [profileDocs?.setupGuideUrl]);

    const handleSave = React.useCallback((): boolean | Promise<boolean> => {
        if (!backendCatalogAvailable) return false;
        const secretBindings = readPrivateSecretBindingsForSave();
        if (secretBindings === null) {
            notifySaveUnavailable();
            return false;
        }
        if (!name.trim()) {
            Modal.alert(t('common.error'), t('profiles.nameRequired'));
            return false;
        }
        return onSave(buildLegacyProfileSave({
            profile: initialProfile,
            name,
            environmentVariables,
            envVarRequirements: derivedEnvVarRequirements,
            authMode: effectiveAuthMode,
            machineLoginTargetKey: machineLoginRequirement.selectableTargetKey,
            resolvedBackendEntries,
            supportedDirectBackendEntries,
            defaultPermissionModesByTargetKey,
            defaultTranscriptStorageModesByTargetKey,
            compatibilityByTargetKey: compatibilityByTargetKeyState,
            defaultBackendTargetKey,
            updatedAt: Date.now(),
            preserveSourceDefinition: sourcePreservingClone && bodyUnchanged,
        }), secretBindings);
    }, [
        initialProfile,
        compatibilityByTargetKeyState,
        defaultBackendTargetKey,
        defaultPermissionModesByTargetKey,
        defaultTranscriptStorageModesByTargetKey,
        derivedEnvVarRequirements,
        effectiveAuthMode,
        environmentVariables,
        machineLoginRequirement.selectableTargetKey,
        name,
        onSave,
        readPrivateSecretBindingsForSave,
        notifySaveUnavailable,
        resolvedBackendEntries,
        supportedDirectBackendEntries,
        sourcePreservingClone,
        bodyUnchanged,
        backendCatalogAvailable,
    ]);

    const readOnly = readOnlyContent != null;
    React.useEffect(() => {
        if (readOnly || !saveRef) {
            return;
        }
        saveRef.current = handleSave;
        return () => {
            saveRef.current = null;
        };
    }, [handleSave, saveRef, readOnly]);

    const addEnvironmentVariable = React.useCallback(({ variable, requirement }: EnvironmentVariableAddition) => {
        setEnvironmentVariables(existing => [...existing, variable]);
        if (requirement) updateSourceRequirement(requirement.name, requirement, requirement.secretId);
    }, [updateSourceRequirement]);

    if (readOnly) return <ItemList style={containerStyle}>{header}{readOnlyContent}</ItemList>;
    if (!backendCatalogAvailable) return <ItemList>{header}{catalogAvailability(acpCatalogSnapshot)}</ItemList>;

    return (
        <ItemList ref={popoverBoundaryRef} style={containerStyle} keyboardAware keyboardShouldPersistTaps="handled">
            {header}
            <ProfileNameSection testIDPrefix="profile-legacy" name={name} onChangeName={setName} />

            {profile.isBuiltIn && profileDocs?.setupGuideUrl && (
                <ItemGroup title={t('profiles.setupInstructions.title')} description={profileDocs.description}>
                    <Item
                        title={t('profiles.setupInstructions.viewCloudGuide')}
                        icon={<Icon name="book" />}
                        onPress={() => void openSetupGuide()}
                    />
                </ItemGroup>
            )}

            <ItemGroup title={t('profiles.requirements.sectionTitle')} description={t('profiles.requirements.sectionSubtitle')}>
                <Item
                    title={t('profiles.machineLogin.title')}
                    subtitle={t('profiles.machineLogin.subtitle')}
                    rightElement={(
                        <Switch
                            value={effectiveAuthMode === 'machineLogin'}
                            disabled={!canSelectMachineLogin}
                            onValueChange={(next) => {
                                if (!canSelectMachineLogin) return;
                                if (!next) {
                                    setAuthMode(undefined);
                                    setRequiresMachineLogin(undefined);
                                    return;
                                }
                                setAuthMode('machineLogin');
                                setRequiresMachineLogin(undefined);
                            }}
                        />
                    )}
                    showChevron={false}
                    onPress={() => {
                        if (!canSelectMachineLogin) return;
                        const next = effectiveAuthMode !== 'machineLogin';
                        if (!next) {
                            setAuthMode(undefined);
                            setRequiresMachineLogin(undefined);
                            return;
                        }
                        setAuthMode('machineLogin');
                        setRequiresMachineLogin(undefined);
                    }}
                    showDivider={false}
                />
            </ItemGroup>

            <LegacyProfileBackendCompatibilitySection
                entries={resolvedBackendEntries}
                compatibilityByTargetKey={compatibilityByTargetKeyState}
                machineLoginEnabled={effectiveAuthMode === 'machineLogin'}
                resolvedMachineId={resolvedMachineId}
                loginByAgentId={cliDetection.login}
                getRuntimeCarrierAgentId={getRuntimeCarrierAgentIdForEntry}
                getDisplayAgentId={getDisplayAgentIdForEntry}
                getDisplayAgentIconName={getDisplayAgentIconNameForEntry}
                toggleCompatibility={toggleCompatibility}
            />
            <ItemGroup title={t('profiles.sessionStart.title')} description={t('profiles.sessionStart.description')}>
                <ProfilePreferredAgentField
                    entries={compatibleBackendEntries}
                    preferredAgentTargetKey={defaultBackendTargetKey ?? undefined}
                    onChange={targetKey => setDefaultBackendTargetKey(targetKey ?? null)}
                />
            </ItemGroup>
            <LegacyProfileDefaultsSections
                resolvedBackendEntries={resolvedBackendEntries}
                supportedDirectBackendEntries={supportedDirectBackendEntries}
                compatibilityByTargetKey={compatibilityByTargetKeyState}
                defaultPermissionModesByTargetKey={defaultPermissionModesByTargetKey}
                sessionDefaultPermissionModeByTargetKey={sessionDefaultPermissionModeByTargetKey}
                accountDefaultPermissionModes={accountDefaultPermissionModes}
                defaultTranscriptStorageModesByTargetKey={defaultTranscriptStorageModesByTargetKey}
                accountTranscriptStorageDefaults={accountTranscriptStorageDefaults}
                externalSessionsEnabled={externalSessionsEnabled}
                openPermissionTargetKey={openPermissionProvider}
                setOpenPermissionTargetKey={setOpenPermissionProvider}
                openStorageTargetKey={openStorageProvider}
                setOpenStorageTargetKey={setOpenStorageProvider}
                popoverBoundaryRef={popoverBoundaryRef}
                getPermissionAgentId={getPermissionAgentIdForEntry}
                getDisplayAgentIconName={getDisplayAgentIconNameForEntry}
                getPermissionIconName={getPermissionIconNameForAgent}
                setDefaultPermissionMode={setDefaultPermissionModeForTarget}
                setDefaultTranscriptStorageMode={setDefaultTranscriptStorageModeForTarget}
            />

            {!routeMachine && (
                <ItemGroup title={t('profiles.previewMachine.title')}>
                    <Item
                        title={t('profiles.previewMachine.itemTitle')}
                        subtitle={resolvedMachine ? t('profiles.previewMachine.resolveSubtitle') : t('profiles.previewMachine.selectSubtitle')}
                        detail={getMachineDisplayName(resolvedMachine) ?? undefined}
                        detailStyle={resolvedMachine
                            ? { color: machinePresence === 'reachable' ? theme.colors.status.connected : machinePresence === 'unreachable' ? theme.colors.status.disconnected : theme.colors.text.secondary }
                            : undefined}
                        onPress={showMachinePreviewPicker}
                    />
                </ItemGroup>
            )}

            <EnvironmentVariablesList
                environmentVariables={environmentVariables}
                machineId={resolvedMachineId}
                machineName={getMachineDisplayName(resolvedMachine)}
                profileDocs={profileDocs}
                onChange={setEnvironmentVariables}
                onAddVariable={addEnvironmentVariable}
                sourceRequirementsByName={sourceRequirementsByName}
                onUpdateSourceRequirement={updateSourceRequirement}
                getDefaultSecretNameForSourceVar={getDefaultSecretNameForSourceVar}
                onPickDefaultSecretForSourceVar={openDefaultSecretModalForSourceVar}
            />

            {header ? null : (
                <ProfileEditActions saveAs={profile.isBuiltIn === true} onSave={handleSave} onCancel={onCancel} />
            )}
        </ItemList>
    );
}
