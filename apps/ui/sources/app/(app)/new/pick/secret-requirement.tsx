import { useLastUsedBackendSelection } from '@/hooks/session/useLastUsedBackendSelection';
import { useAiLaunchProfilesForLegacyUi } from '@/sync/store/useAiLaunchProfiles';
import React from 'react';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import {
    useCurrentSecretBindingsByProfileIdMutable,
    useSettingsSelector,
} from '@/sync/domains/state/storage';
import { resolveProfileById } from '@/sync/domains/profiles/profileUtils';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { SecretRequirementScreen, type SecretRequirementModalResult } from '@/components/secrets/requirements';
import { storeTempData } from '@/utils/sessions/tempDataStore';
import { PopoverScope } from '@/components/ui/popover';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { buildBackendTargetRouteParams, resolveRouteCloseoutFallbackTarget } from '@/agents/backendCatalog/backendTargetRouteParams';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { buildNewSessionPickerFallbackHref, pickNewSessionRouteParams, setNewSessionPickerReturnParams } from '@/components/sessions/new/navigation/setNewSessionPickerReturnParams';
import { useNewSessionPickerReturnHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { resolveSpawnServerRouteParam } from '@/components/sessions/new/navigation/spawnServerRouteParam';

type SecretRequirementRoutePayload = Readonly<{
    profileId: string;
    revertOnCancel: boolean;
    result: SecretRequirementModalResult;
}>;

function parseUpperEnvVarList(raw: unknown): string[] {
    if (typeof raw !== 'string') return [];
    return raw
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
}

function parseJsonRecord(raw: unknown): Record<string, string | null | undefined> {
    if (typeof raw !== 'string' || raw.length === 0) return {};
    try {
        const decoded = decodeURIComponent(raw);
        const parsed = JSON.parse(decoded);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return parsed as Record<string, string | null | undefined>;
    } catch {
        return {};
    }
}

export default React.memo(function SecretRequirementPickerScreen() {
    const router = useRouter();
    const returnToHost = useNewSessionPickerReturnHost();
    const navigation = useNavigation();
    const params = useLocalSearchParams<{
        agentType?: string;
        newSessionHostDraftId?: string;
        backendTarget?: string;
        backendTargetKey?: string;
        dataId?: string;
        profileId?: string;
        secretEnvVarName?: string;
        secretEnvVarNames?: string;
        allowSessionOnly?: string;
        machineId?: string;
        revertOnCancel?: string;
        spawnServerId?: string;
        selectedSecretIdByEnvVarName?: string;
    }>();

    const profileId = typeof params.profileId === 'string' ? params.profileId : '';
    const machineId = typeof params.machineId === 'string' ? params.machineId : null;
    const revertOnCancel = params.revertOnCancel === '1';

    const profiles = useAiLaunchProfilesForLegacyUi();
    const [secretBindingsByProfileId, setSecretBindingsByProfileId] = useCurrentSecretBindingsByProfileIdMutable();
    const remembered = useLastUsedBackendSelection();
    const settings = useSettingsSelector((settings) => ({
        backendEnabledByTargetKey: settings.backendEnabledByTargetKey,
    }), ["backendEnabledByTargetKey"]);

    const profile = profileId ? resolveProfileById(profileId, profiles) : null;

    const secretEnvVarName = typeof params.secretEnvVarName === 'string'
        ? params.secretEnvVarName.trim().toUpperCase()
        : '';
    const secretEnvVarNames = parseUpperEnvVarList(params.secretEnvVarNames);

    const selectedSecretIdByEnvVarName = React.useMemo(() => {
        return parseJsonRecord(params.selectedSecretIdByEnvVarName);
    }, [params.selectedSecretIdByEnvVarName]);
    const currentRouteParams = React.useMemo(() => {
        return pickNewSessionRouteParams(params);
    }, [params]);
    const pickerFallbackHref = React.useMemo(() => buildNewSessionPickerFallbackHref(params), [params]);
    const spawnServerId = resolveSpawnServerRouteParam(params.spawnServerId);
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        // The backend preference reads Agent declarations only.
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
        machineId,
        serverId: spawnServerId,
        enabled: Boolean(machineId),
    });
    const { snapshot: acpCatalog } = useAcpCatalogForServer(spawnServerId);
    const preferredBackendTarget = React.useMemo(() => {
        return resolvePreferredBackendTarget({
            lastUsedAgent: remembered.lastUsedAgent,
            lastUsedBackendTarget: remembered.lastUsedBackendTarget,
            backendEnabledByTargetKey: settings.backendEnabledByTargetKey ?? undefined,
            acpCatalogSnapshot: acpCatalog && !acpCatalog.stale ? acpCatalog.catalog : undefined,
            daemonMergedProjectionInputs: daemonMergedProjection.inputs,
        });
    }, [
        daemonMergedProjection.inputs,
        acpCatalog,
        settings.backendEnabledByTargetKey,
        remembered.lastUsedAgent,
        remembered.lastUsedBackendTarget,
    ]);

    const didSendResultRef = React.useRef(false);

    const sendResultToNewSession = React.useCallback((result: SecretRequirementModalResult) => {
        if (!profileId) return;
        if (didSendResultRef.current) return;
        didSendResultRef.current = true;

        const payload: SecretRequirementRoutePayload = {
            profileId,
            revertOnCancel,
            result,
        };
        const id = storeTempData(payload);
        const roundTripFallbackTarget = resolveRouteCloseoutFallbackTarget({
            agentType: params.agentType,
            backendTarget: params.backendTarget,
            backendTargetKey: params.backendTargetKey,
            preferredBackendTarget,
        });
        const roundTripBackendParams = buildBackendTargetRouteParams({
            agentType: params.agentType,
            backendTarget: params.backendTarget,
            backendTargetKey: params.backendTargetKey,
            fallbackTarget: roundTripFallbackTarget,
        });

        const returnMode = setNewSessionPickerReturnParams({
            navigation: navigation as any,
            router,
            routeParams: {
                ...roundTripBackendParams,
                secretRequirementResultId: id,
            },
            currentParams: currentRouteParams,
            returnToHost,
            replaceParams: {
                ...roundTripBackendParams,
                ...(typeof params.dataId === 'string' && params.dataId.trim().length > 0 ? { dataId: params.dataId } : {}),
                ...(typeof params.machineId === 'string' && params.machineId.trim().length > 0 ? { machineId: params.machineId } : {}),
                ...(typeof params.profileId === 'string' && params.profileId.trim().length > 0 ? { profileId: params.profileId } : {}),
                ...(typeof params.spawnServerId === 'string' && params.spawnServerId.trim().length > 0 ? { spawnServerId: params.spawnServerId } : {}),
                secretRequirementResultId: id,
            },
        });
        if (returnMode === 'dispatch') {
            safeRouterBack({ router, navigation, fallbackHref: pickerFallbackHref });
        }
    }, [
        returnToHost,
        currentRouteParams,
        machineId,
        navigation,
        params.agentType,
        params.backendTarget,
        params.backendTargetKey,
        params.dataId,
        params.machineId,
        params.profileId,
        params.spawnServerId,
        profileId,
        revertOnCancel,
        router,
        settings.backendEnabledByTargetKey,
        remembered.lastUsedAgent,
        remembered.lastUsedBackendTarget,
        preferredBackendTarget,
        spawnServerId,
    ]);

    const handleCancel = React.useCallback(() => {
        sendResultToNewSession({ action: 'cancel' });
    }, [sendResultToNewSession]);

    React.useEffect(() => {
        const sub = (navigation as any)?.addListener?.('beforeRemove', () => {
            if (didSendResultRef.current) return;
            void sendResultToNewSession({ action: 'cancel' });
        });
        return () => sub?.();
    }, [navigation, sendResultToNewSession]);

    const hasUsableRouteState = Boolean(profile && secretEnvVarName);
    React.useEffect(() => {
        if (hasUsableRouteState) return;
        if (profileId) {
            void sendResultToNewSession({ action: 'cancel' });
            return;
        }
        safeRouterBack({ router, navigation, fallbackHref: pickerFallbackHref });
    }, [hasUsableRouteState, navigation, pickerFallbackHref, profileId, router, sendResultToNewSession]);

    if (!profile || !secretEnvVarName) {
        return (
            <>
            </>
        );
    }

    const defaultBindingsForProfile = secretBindingsByProfileId?.[profile.id] ?? null;

    return (
        <PopoverScope>
            <>

                <SecretRequirementScreen
                    profile={profile}
                    secretEnvVarName={secretEnvVarName}
                    secretEnvVarNames={secretEnvVarNames.length > 0 ? secretEnvVarNames : undefined}
                    machineId={machineId}
                    machineServerId={spawnServerId ?? getActiveServerId()}
                    defaultSecretId={defaultBindingsForProfile?.[secretEnvVarName] ?? null}
                    selectedSavedSecretId={
                        typeof selectedSecretIdByEnvVarName?.[secretEnvVarName] === 'string' &&
                            String(selectedSecretIdByEnvVarName?.[secretEnvVarName]).trim().length > 0
                            ? (selectedSecretIdByEnvVarName?.[secretEnvVarName] as string)
                            : null
                    }
                    selectedSecretIdByEnvVarName={selectedSecretIdByEnvVarName}
                    defaultSecretIdByEnvVarName={defaultBindingsForProfile}
                    onSetDefaultSecretId={(id) => {
                        if (!id) return;
                        setSecretBindingsByProfileId({
                            ...secretBindingsByProfileId,
                            [profile.id]: {
                                ...(secretBindingsByProfileId?.[profile.id] ?? {}),
                                [secretEnvVarName]: id,
                            },
                        });
                    }}
                    allowManage
                    strictLaunch={params.allowSessionOnly !== '1'}
                    onResolve={sendResultToNewSession}
                    onClose={handleCancel}
                />
            </>
        </PopoverScope>
    );
});
