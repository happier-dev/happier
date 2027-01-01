import * as React from 'react';
import type { AgentSessionModeDescriptor } from '@happier-dev/agents';
import type { OrganizationPolicyLimitsV3, OrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { type AgentId } from '@/agents/catalog/catalog';
import {
    readAccountPermissionDefaults,
    resolveNewSessionDefaultPermissionModeDecision,
    type NewSessionNativeSandboxInput,
} from '@/sync/domains/permissions/permissionDefaults';
import { getPermissionModesWithinCeiling } from '@/sync/domains/permissions/permissionModeOptions';
import { isPermissionMode, type PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';

type PersistedAuthoringDraftLike = Readonly<{
    permissionMode?: string | null;
}> | null | undefined;

type TempAuthoringDraftLike = Readonly<{
    permissionMode?: string | null;
}> | null | undefined;

export function useNewSessionPermissionModeState(params: Readonly<{
    agentType: string;
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    backendTarget: PersistedBackendTargetRefV2;
    agentTarget?: AgentExecutionTargetV1 | null;
    hydratedTempAuthoringDraft: TempAuthoringDraftLike;
    hydratedPersistedAuthoringDraft: PersistedAuthoringDraftLike;
    persistedPermissionModeExplicit?: boolean;
    /** The mode the chosen Preset or Crew lead starts with, as the Session start owner projects it. */
    inheritedPermissionMode?: PermissionMode;
    /** What was chosen for this one start; how much agents ask also picks the Agent's mode. */
    startSettings?: LeveledSettingChoicesV1;
    enabledAgentIds: ReadonlyArray<AgentId>;
    sessionDefaultPermissionModeByTargetKey: Settings['sessionDefaultPermissionModeByTargetKey'];
    managedDefaults?: ManagedSessionDefaultsContext;
    machinePermissionCeiling?: OrganizationPolicyLimitsV3['permissionCeiling'];
}> & NewSessionNativeSandboxInput): Readonly<{
    permissionMode: PermissionMode;
    nativeSandbox: ReturnType<typeof resolveNewSessionDefaultPermissionModeDecision>['nativeSandbox'];
    permissionModeForPersistence: PermissionMode;
    permissionModeExplicit: boolean;
    permissionModeLock: OrganizationPolicyLock | null;
    allowedPermissionModes: readonly PermissionMode[] | undefined;
    permissionModeSource: ReturnType<typeof resolveNewSessionDefaultPermissionModeDecision>['source'];
    permissionStartSource: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartComposerSourcesV1['permission'];
    hasUserSelectedPermissionModeRef: React.MutableRefObject<boolean>;
    permissionModeRef: React.MutableRefObject<PermissionMode>;
    applyPermissionMode: (mode: PermissionMode, source: 'user' | 'auto') => void;
    handlePermissionModeChange: (mode: PermissionMode) => void;
}> {
    const allowedPermissionModes = React.useMemo(
        () => getPermissionModesWithinCeiling(params.machinePermissionCeiling),
        [params.machinePermissionCeiling],
    );
    const accountDefaults = React.useMemo(() => {
        return readAccountPermissionDefaults(
            params.sessionDefaultPermissionModeByTargetKey,
            params.enabledAgentIds,
        );
    }, [params.enabledAgentIds, params.sessionDefaultPermissionModeByTargetKey]);

    // Draft hydration can finish after mount. Store only a choice made in this
    // editor; until then the hydrated draft remains the source of intent.
    const [authoredPermissionMode, setAuthoredPermissionMode] = React.useState<PermissionMode | null>(null);
    const tempPermissionMode = params.hydratedTempAuthoringDraft?.permissionMode;
    const persistedPermissionMode = params.hydratedPersistedAuthoringDraft?.permissionMode;
    const draftPermissionMode = isPermissionMode(tempPermissionMode)
        ? tempPermissionMode
        : isPermissionMode(persistedPermissionMode) && (persistedPermissionMode !== 'default'
            || params.persistedPermissionModeExplicit === true)
            ? persistedPermissionMode : undefined;
    const explicitPermissionMode = authoredPermissionMode ?? draftPermissionMode;
    const hasUserSelectedPermissionModeRef = React.useRef(explicitPermissionMode !== undefined);
    hasUserSelectedPermissionModeRef.current = explicitPermissionMode !== undefined;

    const resolvePermissionModeDecision = React.useCallback((explicitPermissionMode?: PermissionMode) => {
        return resolveNewSessionDefaultPermissionModeDecision({
            agentType: params.agentType,
            sessionModeDescriptor: params.sessionModeDescriptor,
            backendTarget: params.backendTarget,
            agentTarget: params.agentTarget ?? undefined,
            accountDefaults,
            inheritedPermissionMode: params.inheritedPermissionMode,
            startSettings: params.startSettings,
            managedDefaults: params.managedDefaults,
            explicitPermissionMode,
            machineIsolation: params.machineIsolation,
            machineIsolationPolicy: params.machineIsolationPolicy,
            sandboxTypeSupportsNativeSandbox: params.sandboxTypeSupportsNativeSandbox,
            nativeSandboxAvailable: params.nativeSandboxAvailable,
            explicitAgentSandbox: params.explicitAgentSandbox,
            retainedNativeProfile: params.retainedNativeProfile,
        });
    }, [accountDefaults, params.agentType, params.agentTarget, params.backendTarget, params.explicitAgentSandbox, params.inheritedPermissionMode, params.machineIsolation, params.machineIsolationPolicy, params.managedDefaults, params.nativeSandboxAvailable, params.retainedNativeProfile, params.sandboxTypeSupportsNativeSandbox, params.sessionModeDescriptor, params.startSettings]);
    const decision = React.useMemo(
        () => resolvePermissionModeDecision(explicitPermissionMode),
        [explicitPermissionMode, resolvePermissionModeDecision],
    );
    const permissionMode = decision.permissionMode;

    const permissionModeRef = React.useRef(permissionMode);
    React.useEffect(() => {
        permissionModeRef.current = permissionMode;
    }, [permissionMode]);

    const applyPermissionMode = React.useCallback((mode: PermissionMode, source: 'user' | 'auto') => {
        const next = resolvePermissionModeDecision(mode);
        if (next.lock) return;
        if (source === 'user' || hasUserSelectedPermissionModeRef.current) {
            hasUserSelectedPermissionModeRef.current = true;
            setAuthoredPermissionMode(next.permissionMode);
        }
    }, [resolvePermissionModeDecision]);

    const handlePermissionModeChange = React.useCallback((mode: PermissionMode) => {
        applyPermissionMode(mode, 'user');
    }, [applyPermissionMode]);

    return {
        permissionMode,
        nativeSandbox: decision.nativeSandbox,
        permissionModeForPersistence: explicitPermissionMode ?? 'default',
        permissionModeExplicit: explicitPermissionMode !== undefined,
        permissionModeLock: decision.lock,
        allowedPermissionModes,
        permissionModeSource: decision.source,
        permissionStartSource: decision.source === 'explicit' ? 'composer' : decision.source,
        hasUserSelectedPermissionModeRef,
        permissionModeRef,
        applyPermissionMode,
        handlePermissionModeChange,
    };
}
