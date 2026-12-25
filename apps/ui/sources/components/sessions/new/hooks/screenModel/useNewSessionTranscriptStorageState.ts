import * as React from 'react';

import { getBuiltInProfile } from '@/sync/domains/profiles/profileUtils';
import type { DirectUnavailable } from '@/components/sessions/agentInput/definitions/createTranscriptStorageActionChip';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import { readAccountTranscriptStorageDefaults, resolveNewSessionDefaultTranscriptStorage } from '@/sync/domains/session/transcriptStorageDefaults';
import {
    supportsDirectTranscriptStorageForNewSession,
    type NewSessionTranscriptStorage,
} from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { useSettingsSelector } from '@/sync/store/hooks';
import { getAgentUiSettingsKeys } from '@/agents/catalog/useAgentUiSettings';

type PersistedAuthoringDraftLike = Readonly<{
    transcriptStorage?: NewSessionTranscriptStorage | null;
    selectedProfileId?: string | null;
}> | null | undefined;

type TempAuthoringDraftLike = Readonly<{
    transcriptStorage?: NewSessionTranscriptStorage | null;
}> | null | undefined;

type ProfileDefaultsLike = Readonly<{
    defaultPersistenceModeByTargetKey?: Readonly<Record<string, NewSessionTranscriptStorage>> | null;
}> | null;

export function useNewSessionTranscriptStorageState(params: Readonly<{
    hydratedTempAuthoringDraft: TempAuthoringDraftLike;
    hydratedPersistedAuthoringDraft: PersistedAuthoringDraftLike;
    profileMap: ReadonlyMap<string, ProfileDefaultsLike>;
    selectedProfileId: string | null;
    newSessionDefaultPersistenceModeV1: Settings['newSessionDefaultPersistenceModeV1'];
    newSessionDefaultPersistenceModeByTargetKeyV1: Settings['newSessionDefaultPersistenceModeByTargetKeyV1'];
    resolvedBackendTargets: ReadonlyArray<PersistedBackendTargetRefV2>;
    agentType: string;
    /**
     * The machine the composer will spawn on. An installed Agent's transcript
     * storage declaration is a per-machine fact, so the control it drives is
     * read from the machine that will actually run the Session.
     */
    selectedMachineId: string | null;
    /** False for one Happier creates for this Session: it goes away, and the conversation with it. */
    computerStays: boolean;
    /** On somebody else's computer, how their setting runs Agents decides who can read the conversation. */
    machine: Readonly<{ isShared?: boolean; metadata: Pick<NonNullable<Machine['metadata']>, 'platform' | 'agentIsolation'> | null }> | null | undefined;
    backendTarget: PersistedBackendTargetRefV2;
    externalSessionsFeatureEnabled: boolean;
}>): Readonly<{
    /** What the Session starts with. */
    transcriptStorage: NewSessionTranscriptStorage;
    /** What the person or a saved default asked for: the draft keeps it. */
    requestedTranscriptStorage: NewSessionTranscriptStorage;
    setTranscriptStorage: React.Dispatch<React.SetStateAction<NewSessionTranscriptStorage>>;
    /** Why Direct can't be chosen; null when it can. */
    directUnavailable: DirectUnavailable;
    hasUserSelectedTranscriptStorageRef: React.MutableRefObject<boolean>;
}> {
    const agentSupportsDirect = useSettingsSelector(React.useCallback((settings) => (
        supportsDirectTranscriptStorageForNewSession({
            agentId: params.agentType,
            machineId: params.selectedMachineId,
            settings,
        })
    ), [params.agentType, params.selectedMachineId, params.resolvedBackendTargets]), getAgentUiSettingsKeys({
        agentIds: [params.agentType],
        machineId: params.selectedMachineId,
        domain: 'transcriptStorage',
    }));
    const placement = params.machine?.isShared ? presentMachineAuthorityV1({
        platform: params.machine.metadata?.platform, isolationPolicy: params.machine.metadata?.agentIsolation,
    }).separateUsers.placement : null;
    const directUnavailable = !agentSupportsDirect ? 'agent' : !params.computerStays ? 'computer'
        : placement !== null && placement !== 'daemon' ? 'separateUser' : null;
    const [requestedTranscriptStorage, setTranscriptStorage] = React.useState<NewSessionTranscriptStorage>(() => {
        const tempTranscriptStorage = params.hydratedTempAuthoringDraft?.transcriptStorage;
        if (tempTranscriptStorage === 'direct' || tempTranscriptStorage === 'persisted') {
            return tempTranscriptStorage;
        }

        const persistedSelectedProfileId = params.hydratedPersistedAuthoringDraft?.selectedProfileId ?? null;
        const profile = persistedSelectedProfileId
            ? (params.profileMap.get(persistedSelectedProfileId) || getBuiltInProfile(persistedSelectedProfileId))
            : null;
        const accountDefaults = readAccountTranscriptStorageDefaults({
            globalDefault: params.newSessionDefaultPersistenceModeV1,
            byTargetKey: params.newSessionDefaultPersistenceModeByTargetKeyV1,
            enabledBackendTargets: params.resolvedBackendTargets,
        });
        const resolvedDefault = resolveNewSessionDefaultTranscriptStorage({
            agentType: params.agentType,
            backendTarget: params.backendTarget,
            accountDefaults,
            profileDefaultsByTargetKey: profile?.defaultPersistenceModeByTargetKey ?? null,
        });
        return params.hydratedPersistedAuthoringDraft?.transcriptStorage ?? resolvedDefault;
    });

    const accountTranscriptStorageDefaults = React.useMemo(() => {
        return readAccountTranscriptStorageDefaults({
            globalDefault: params.newSessionDefaultPersistenceModeV1,
            byTargetKey: params.newSessionDefaultPersistenceModeByTargetKeyV1,
            enabledBackendTargets: params.resolvedBackendTargets,
        });
    }, [
        params.newSessionDefaultPersistenceModeByTargetKeyV1,
        params.newSessionDefaultPersistenceModeV1,
        params.resolvedBackendTargets,
    ]);

    const selectedProfileForTranscriptStorage = React.useMemo(() => {
        if (!params.selectedProfileId) return null;
        return params.profileMap.get(params.selectedProfileId) || getBuiltInProfile(params.selectedProfileId) || null;
    }, [params.profileMap, params.selectedProfileId]);

    const selectedProfileTranscriptStorageDefaultsByTargetKey = selectedProfileForTranscriptStorage?.defaultPersistenceModeByTargetKey ?? null;

    const hasUserSelectedTranscriptStorageRef = React.useRef<boolean>(
        params.hydratedPersistedAuthoringDraft?.transcriptStorage === 'direct'
            || params.hydratedPersistedAuthoringDraft?.transcriptStorage === 'persisted',
    );

    React.useEffect(() => {
        const resolvedDefault = resolveNewSessionDefaultTranscriptStorage({
            agentType: params.agentType,
            backendTarget: params.backendTarget,
            accountDefaults: accountTranscriptStorageDefaults,
            profileDefaultsByTargetKey: selectedProfileTranscriptStorageDefaultsByTargetKey,
        });
        if (!hasUserSelectedTranscriptStorageRef.current) setTranscriptStorage(resolvedDefault);
    }, [
        accountTranscriptStorageDefaults,
        params.agentType,
        params.backendTarget,
        selectedProfileTranscriptStorageDefaultsByTargetKey,
    ]);

    return {
        transcriptStorage: requestedTranscriptStorage === 'direct'
            && params.externalSessionsFeatureEnabled && directUnavailable === null ? 'direct' : 'persisted',
        requestedTranscriptStorage,
        setTranscriptStorage,
        directUnavailable,
        hasUserSelectedTranscriptStorageRef,
    };
}
