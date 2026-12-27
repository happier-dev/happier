import * as React from 'react';

import type { SerializedBackendTargetRouteParams } from '@/agents/backendCatalog/backendTargetRouteParams';
import { consumeSecretIdParam } from '@/profileRouteParams';
import { useSecretRequirementFlow } from '@/components/sessions/new/hooks/useSecretRequirementFlow';
import type { UseMachineEnvPresenceResult } from '@/hooks/machine/useMachineEnvPresence';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import type { UsableSavedSecret } from '@/utils/secrets/secretSatisfaction';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { getTempData } from '@/utils/sessions/tempDataStore';
import type {
    SecretBindingsByProfileId,
    SecretChoiceByProfileIdByEnvVarName,
} from '@/utils/secrets/secretRequirementApply';
import { sync } from '@/sync/sync';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';
import { resolveStrictProfileSecretSource } from '@/utils/secrets/strictProfileSecretSource';

type PersistedDraftLike = Readonly<{
    selectedSecretIdByProfileIdByEnvVarName?: unknown;
    sessionOnlySecretValueEncByProfileIdByEnvVarName?: unknown;
}> | null | undefined;

type NavigationParamController = Readonly<{
    setParams?: (params: Record<string, undefined>) => void;
    dispatch?: (action: unknown) => void;
}>;

type SessionOnlySecretValueEncByProfileIdByEnvVarName =
    NewSessionDraft['sessionOnlySecretValueEncByProfileIdByEnvVarName'];

export function useNewSessionSecretSelectionState(params: Readonly<{
    persistedDraft: PersistedDraftLike;
    selectedProfileId: string | null;
    selectedProfile: AIBackendProfile | null;
    secretBindingsByProfileId: SecretBindingsByProfileId;
    setSecretBindingsByProfileId: Parameters<typeof useSecretRequirementFlow>[0]['setSecretBindingsByProfileId'];
    secrets: readonly UsableSavedSecret[];
    selectedMachineId: string | null;
    machineEnvPresence: UseMachineEnvPresenceResult;
    allowSessionOnly?: boolean;
    setSelectedProfileId: (id: string | null) => void;
    router: { push: (options: any) => void };
    navigation: NavigationParamController;
    routeBackendParams: SerializedBackendTargetRouteParams;
    routeContextParams: Readonly<{
        dataId?: string;
        machineId?: string;
        spawnServerId?: string;
    }>;
    secretIdParam: string | undefined;
    secretSessionOnlyId: string | undefined;
    secretRequirementResultId: string | undefined;
}>): Readonly<{
    selectedSecretIdByProfileIdByEnvVarName: SecretChoiceByProfileIdByEnvVarName;
    setSelectedSecretIdByProfileIdByEnvVarName: React.Dispatch<React.SetStateAction<SecretChoiceByProfileIdByEnvVarName>>;
    sessionOnlySecretValueByProfileIdByEnvVarName: SecretChoiceByProfileIdByEnvVarName;
    setSessionOnlySecretValueByProfileIdByEnvVarName: React.Dispatch<React.SetStateAction<SecretChoiceByProfileIdByEnvVarName>>;
    getSessionOnlySecretValueEncByProfileIdByEnvVarName: () => SessionOnlySecretValueEncByProfileIdByEnvVarName;
    openSecretRequirementModal: (profile: AIBackendProfile, options: { revertOnCancel: boolean }) => void;
    prepareSecretPromptForProfileSelection: (prevProfileId: string | null) => void;
    suppressNextSecretAutoPromptKeyRef: React.MutableRefObject<string | null>;
    selectedSecretId: string | null;
    setSelectedSecretId: (next: string | null) => void;
    sessionOnlySecretValue: string | null;
    setSessionOnlySecretValue: (next: string | null) => void;
    activeSecretSource: 'sessionOnly' | 'saved' | 'machineEnv';
    secretRequirements: Array<{ name: string; required: boolean }>;
    shouldShowSecretSection: boolean;
    readySavedSecretEnvironmentNames: readonly string[];
    resolveSavedSecretReference: (ref: string) => SavedSecretReferenceResolution;
}> {
    // The composer stays mounted on Home: it consumes only the references it resolves.
    const [selectedSecretIdByProfileIdByEnvVarName, setSelectedSecretIdByProfileIdByEnvVarName] = React.useState<SecretChoiceByProfileIdByEnvVarName>(() => {
        const raw = params.persistedDraft?.selectedSecretIdByProfileIdByEnvVarName;
        if (!raw || typeof raw !== 'object') return {};
        const out: SecretChoiceByProfileIdByEnvVarName = {};
        for (const [profileId, byEnv] of Object.entries(raw)) {
            if (!byEnv || typeof byEnv !== 'object') continue;
            const inner: Record<string, string | null> = {};
            for (const [envVarName, value] of Object.entries(byEnv as Record<string, unknown>)) {
                if (value === null) inner[envVarName] = null;
                else if (typeof value === 'string') inner[envVarName] = value;
            }
            if (Object.keys(inner).length > 0) out[profileId] = inner;
        }
        return out;
    });

    const [sessionOnlySecretValueByProfileIdByEnvVarName, setSessionOnlySecretValueByProfileIdByEnvVarName] =
        React.useState<SecretChoiceByProfileIdByEnvVarName>(() => {
            const raw = params.persistedDraft?.sessionOnlySecretValueEncByProfileIdByEnvVarName;
            if (!raw || typeof raw !== 'object') return {};
            const out: SecretChoiceByProfileIdByEnvVarName = {};
            for (const [profileId, byEnv] of Object.entries(raw)) {
                if (!byEnv || typeof byEnv !== 'object') continue;
                const inner: Record<string, string | null> = {};
                for (const [envVarName, enc] of Object.entries(byEnv as Record<string, unknown>)) {
                    const decrypted = enc ? sync.decryptSecretValue(enc as never) : null;
                    if (typeof decrypted === 'string' && decrypted.trim().length > 0) {
                        inner[envVarName] = decrypted;
                    }
                }
                if (Object.keys(inner).length > 0) out[profileId] = inner;
            }
            return out;
        });

    const prevProfileIdBeforeSecretPromptRef = React.useRef<string | null>(null);
    const lastSecretPromptKeyRef = React.useRef<string | null>(null);
    const suppressNextSecretAutoPromptKeyRef = React.useRef<string | null>(null);
    const isSecretRequirementModalOpenRef = React.useRef(false);

    const getSessionOnlySecretValueEncByProfileIdByEnvVarName = React.useCallback(() => {
        const out: NonNullable<SessionOnlySecretValueEncByProfileIdByEnvVarName> = {};
        for (const [profileId, byEnv] of Object.entries(sessionOnlySecretValueByProfileIdByEnvVarName)) {
            if (!byEnv || typeof byEnv !== 'object') continue;
            for (const [envVarName, value] of Object.entries(byEnv)) {
                const exactValue = typeof value === 'string' ? value : '';
                if (exactValue.length === 0) continue;
                const enc = sync.encryptSecretValue(exactValue);
                if (!enc) continue;
                if (!out[profileId]) out[profileId] = {};
                out[profileId]![envVarName] = enc;
            }
        }
        return Object.keys(out).length > 0 ? out : null;
    }, [sessionOnlySecretValueByProfileIdByEnvVarName]);

    const prepareSecretPromptForProfileSelection = React.useCallback((prevProfileId: string | null) => {
        prevProfileIdBeforeSecretPromptRef.current = prevProfileId;
        lastSecretPromptKeyRef.current = null;
    }, []);

    const secretRequirements = React.useMemo(() => {
        const requirements = params.selectedProfile?.envVarRequirements ?? [];
        return requirements
            .filter((requirement) => (requirement?.kind ?? 'secret') === 'secret')
            .map((requirement) => ({ name: requirement.name, required: requirement.required === true }))
            .filter((requirement) => typeof requirement.name === 'string' && requirement.name.length > 0) as Array<{ name: string; required: boolean }>;
    }, [params.selectedProfile]);
    const shouldShowSecretSection = secretRequirements.length > 0;

    const selectedReferences = params.selectedProfileId ? selectedSecretIdByProfileIdByEnvVarName[params.selectedProfileId] : undefined;
    const defaultReferences = params.selectedProfileId ? params.secretBindingsByProfileId[params.selectedProfileId] : undefined;
    const savedSecretChoices = React.useMemo(() => secretRequirements.flatMap(({ name }) => {
        const selectedReference = selectedReferences?.[name];
        const defaultReference = defaultReferences?.[name];
        const { source } = resolveStrictProfileSecretSource({
            selectedReference, defaultReference, machineEnvironmentReady: false, required: false,
        });
        const ref = params.allowSessionOnly
            ? selectedReference ?? defaultReference
            : source.kind === 'saved_reference' ? source.reference : undefined;
        return ref ? [{ name, ref }] : [];
    }), [secretRequirements, selectedReferences, defaultReferences, params.allowSessionOnly]);
    const savedSecretRefs = React.useMemo(() => savedSecretChoices.map(({ ref }) => ref), [savedSecretChoices]);
    const savedSecretReferences = useSavedSecretReferenceResolver({ refs: savedSecretRefs });
    // A choice that is merely on its way is not a missing one, so nothing asks for it again.
    const savedSecretIsLoading = savedSecretRefs.some(ref => {
        const { status, errorCause, resolving, entry } = savedSecretReferences.resolve(ref);
        return status === 'temporarily_unavailable' && !errorCause && (resolving || entry?.materialStatus === 'ready');
    });
    // `params.secrets` is only read where Presets are listed; the chosen secret counts everywhere.
    const { usableSecrets, readySavedSecretEnvironmentNames } = React.useMemo(() => {
        const chosen = savedSecretChoices.filter(({ ref }) => savedSecretReferences.resolve(ref).status === 'ready');
        return {
            usableSecrets: [...params.secrets, ...chosen.map(({ ref }) => ({ id: ref }))],
            readySavedSecretEnvironmentNames: chosen.map(({ name }) => name),
        };
    }, [params.secrets, savedSecretChoices, savedSecretReferences]);

    const { openSecretRequirementModal } = useSecretRequirementFlow({
        router: params.router,
        navigation: params.navigation,
        routeBackendParams: params.routeBackendParams,
        routeContextParams: params.routeContextParams,
        selectedProfileId: params.selectedProfileId,
        selectedProfile: params.selectedProfile,
        setSelectedProfileId: params.setSelectedProfileId,
        shouldShowSecretSection,
        selectedMachineId: params.selectedMachineId,
        machineEnvPresence: params.machineEnvPresence,
        allowSessionOnly: params.allowSessionOnly,
        savedSecretIsLoading,
        secrets: usableSecrets,
        secretBindingsByProfileId: params.secretBindingsByProfileId,
        setSecretBindingsByProfileId: params.setSecretBindingsByProfileId,
        selectedSecretIdByProfileIdByEnvVarName,
        setSelectedSecretIdByProfileIdByEnvVarName,
        sessionOnlySecretValueByProfileIdByEnvVarName,
        setSessionOnlySecretValueByProfileIdByEnvVarName,
        secretRequirementResultId: params.secretRequirementResultId,
        prevProfileIdBeforeSecretPromptRef,
        lastSecretPromptKeyRef,
        suppressNextSecretAutoPromptKeyRef,
        isSecretRequirementModalOpenRef,
    });

    const primarySecretEnvVarName = React.useMemo(() => {
        const required = secretRequirements.find((requirement) => requirement.required)?.name ?? null;
        return required ?? (secretRequirements[0]?.name ?? null);
    }, [secretRequirements]);

    const selectedSecretId = React.useMemo(() => {
        if (!primarySecretEnvVarName) return null;
        if (!params.selectedProfileId) return null;
        const value = (selectedSecretIdByProfileIdByEnvVarName[params.selectedProfileId] ?? {})[primarySecretEnvVarName];
        return typeof value === 'string' ? value : null;
    }, [params.selectedProfileId, primarySecretEnvVarName, selectedSecretIdByProfileIdByEnvVarName]);

    const setSelectedSecretId = React.useCallback((next: string | null) => {
        const profileId = params.selectedProfileId;
        const envVarName = primarySecretEnvVarName;
        if (!envVarName || !profileId) return;
        setSelectedSecretIdByProfileIdByEnvVarName((prev) => ({
            ...prev,
            [profileId]: {
                ...(prev[profileId] ?? {}),
                [envVarName]: next,
            },
        }));
    }, [params.selectedProfileId, primarySecretEnvVarName]);

    const sessionOnlySecretValue = React.useMemo(() => {
        if (!primarySecretEnvVarName) return null;
        if (!params.selectedProfileId) return null;
        const value = (sessionOnlySecretValueByProfileIdByEnvVarName[params.selectedProfileId] ?? {})[primarySecretEnvVarName];
        return typeof value === 'string' ? value : null;
    }, [params.selectedProfileId, primarySecretEnvVarName, sessionOnlySecretValueByProfileIdByEnvVarName]);

    const setSessionOnlySecretValue = React.useCallback((next: string | null) => {
        const profileId = params.selectedProfileId;
        const envVarName = primarySecretEnvVarName;
        if (!envVarName || !profileId) return;
        setSessionOnlySecretValueByProfileIdByEnvVarName((prev) => ({
            ...prev,
            [profileId]: {
                ...(prev[profileId] ?? {}),
                [envVarName]: next,
            },
        }));
    }, [params.selectedProfileId, primarySecretEnvVarName]);

    React.useEffect(() => {
        if (!params.selectedProfileId) return;
        if (selectedSecretId !== null) return;
        if (!primarySecretEnvVarName) return;
        const nextDefault = params.secretBindingsByProfileId[params.selectedProfileId]?.[primarySecretEnvVarName] ?? null;
        if (typeof nextDefault === 'string' && nextDefault.length > 0) {
            setSelectedSecretId(nextDefault);
        }
    }, [params.secretBindingsByProfileId, params.selectedProfileId, primarySecretEnvVarName, selectedSecretId, setSelectedSecretId]);

    const activeSecretSource = sessionOnlySecretValue
        ? 'sessionOnly'
        : selectedSecretId
            ? 'saved'
            : 'machineEnv';

    React.useEffect(() => {
        const { nextSelectedSecretId, shouldClearParam } = consumeSecretIdParam({
            secretIdParam: params.secretIdParam,
            selectedSecretId,
        });

        if (nextSelectedSecretId === null) {
            if (selectedSecretId !== null) {
                setSelectedSecretId(null);
            }
        } else if (typeof nextSelectedSecretId === 'string') {
            setSelectedSecretId(nextSelectedSecretId);
        }

        if (shouldClearParam) {
            const setParams = params.navigation.setParams;
            if (typeof setParams === 'function') {
                setParams({ secretId: undefined });
            } else {
                params.navigation.dispatch?.({
                    type: 'SET_PARAMS',
                    payload: { params: { secretId: undefined } },
                });
            }
        }
    }, [params.navigation, params.secretIdParam, selectedSecretId, setSelectedSecretId]);

    React.useEffect(() => {
        if (typeof params.secretSessionOnlyId !== 'string' || params.secretSessionOnlyId.length === 0) {
            return;
        }

        const entry = getTempData<{ secret?: string }>(params.secretSessionOnlyId);
        const value = entry?.secret;
        if (typeof value === 'string' && value.length > 0) {
            setSessionOnlySecretValue(value);
            setSelectedSecretId(null);
        }

        const setParams = params.navigation.setParams;
        if (typeof setParams === 'function') {
            setParams({ secretSessionOnlyId: undefined });
        } else {
            params.navigation.dispatch?.({
                type: 'SET_PARAMS',
                payload: { params: { secretSessionOnlyId: undefined } },
            });
        }
    }, [params.navigation, params.secretSessionOnlyId, setSelectedSecretId, setSessionOnlySecretValue]);

    return {
        selectedSecretIdByProfileIdByEnvVarName,
        setSelectedSecretIdByProfileIdByEnvVarName,
        sessionOnlySecretValueByProfileIdByEnvVarName,
        setSessionOnlySecretValueByProfileIdByEnvVarName,
        getSessionOnlySecretValueEncByProfileIdByEnvVarName,
        openSecretRequirementModal,
        prepareSecretPromptForProfileSelection,
        suppressNextSecretAutoPromptKeyRef,
        selectedSecretId,
        setSelectedSecretId,
        sessionOnlySecretValue,
        setSessionOnlySecretValue,
        activeSecretSource,
        secretRequirements,
        shouldShowSecretSection,
        readySavedSecretEnvironmentNames,
        resolveSavedSecretReference: savedSecretReferences.resolve,
    };
}
