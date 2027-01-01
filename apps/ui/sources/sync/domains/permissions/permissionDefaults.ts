import type { BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PermissionMode } from './permissionTypes';
import type { AgentId } from '@/agents/catalog/catalog';
import { parsePermissionIntentAlias, type AgentSessionModeDescriptor } from '@happier-dev/agents';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { normalizePermissionModeForAgentType } from './permissionModeOptions';
import { readSessionStartPermissionChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { resolveManagedSessionDefaults, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { OrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';

export type AccountPermissionDefaults = Readonly<{
    byTargetKey: Record<string, PermissionMode>;
}>;

export type NewSessionNativeSandboxInput = Pick<Parameters<typeof resolveManagedSessionDefaults>[0],
    'machineIsolation' | 'machineIsolationPolicy' | 'sandboxTypeSupportsNativeSandbox' | 'nativeSandboxAvailable' | 'explicitAgentSandbox' | 'retainedNativeProfile'>;

export function readAccountPermissionDefaults(
    raw: unknown,
    enabledAgentIds: readonly AgentId[],
): AccountPermissionDefaults {
    const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const byTargetKey: Record<string, PermissionMode> = {};

    for (const [targetKey, value] of Object.entries(input)) {
        if (typeof value !== 'string') continue;
        const normalized = parsePermissionIntentAlias(value);
        if (!normalized) continue;
        byTargetKey[targetKey] = normalized as PermissionMode;
    }

    void enabledAgentIds;
    return { byTargetKey };
}

type NewSessionPermissionModeInput = Readonly<{
    agentType: string;
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    backendTarget?: BackendTargetRefV2Input | null;
    /** The Agent already chosen by the Session authoring owner. */
    agentTarget?: AgentExecutionTargetV1;
    accountDefaults: AccountPermissionDefaults;
    /** What the chosen Preset or Crew lead starts with, from the Session start owner. */
    inheritedPermissionMode?: PermissionMode;
    explicitPermissionMode?: PermissionMode;
    /** The choices made for this one start. */
    startSettings?: LeveledSettingChoicesV1;
    managedDefaults?: ManagedSessionDefaultsContext;
}> & NewSessionNativeSandboxInput;

export function resolveNewSessionDefaultPermissionModeDecision(params: NewSessionPermissionModeInput): Readonly<{
    permissionMode: PermissionMode;
    lock: OrganizationPolicyLock | null;
    source: import('@happier-dev/protocol/teams/managedDefaults').ResolvedManagedSessionDefaults['permissionMode']['source'];
    nativeSandbox: import('@happier-dev/protocol/teams/managedDefaults').ResolvedManagedSessionDefaults['agentSandbox'];
}> {
    const { agentType, backendTarget, accountDefaults } = params;
    const effectiveTarget = params.agentTarget ?? backendTarget ?? { kind: 'backend', backendId: agentType };
    const targetKey = resolveBackendTargetKeyV2(effectiveTarget);

    const permission = readSessionStartPermissionChoiceV1({
        composer: params.explicitPermissionMode,
        preset: params.inheritedPermissionMode,
    });
    const decision = resolveManagedSessionDefaults({
        ...params.managedDefaults,
        agentTargetKey: targetKey,
        machineIsolation: params.machineIsolation,
        machineIsolationPolicy: params.machineIsolationPolicy,
        sandboxTypeSupportsNativeSandbox: params.sandboxTypeSupportsNativeSandbox,
        nativeSandboxAvailable: params.nativeSandboxAvailable,
        explicitAgentSandbox: params.explicitAgentSandbox,
        retainedNativeProfile: params.retainedNativeProfile,
        explicitChoices: {
            ...(params.startSettings ? { settings: params.startSettings } : {}),
            ...(params.agentTarget ? { defaultAgentTarget: params.agentTarget } : {}),
            ...(permission ? { permissionModeByAgentTargetKey: { [targetKey]: permission.value } } : {}),
        },
    });
    const mode = decision.permissionMode.value ?? accountDefaults.byTargetKey[targetKey] ?? 'default';
    return {
        permissionMode: normalizePermissionModeForAgentType(mode, agentType, params.sessionModeDescriptor),
        lock: decision.permissionMode.lock,
        source: decision.permissionMode.value === undefined && accountDefaults.byTargetKey[targetKey] !== undefined
            ? 'member' : decision.permissionMode.source,
        nativeSandbox: decision.agentSandbox,
    };
}
