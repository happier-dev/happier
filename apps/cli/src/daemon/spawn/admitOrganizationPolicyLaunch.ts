import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { AgentSessionModeDescriptor } from '@happier-dev/agents';
import type { BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    evaluateOrganizationPolicyLaunchCeiling, getOrganizationPolicyLimits, type OrganizationPolicyLoadResult,
} from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';

import { resolvePermissionModeForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import type { PermissionMode } from '@/api/types';
import { describeInvalidOrganizationPolicy } from '@/configuration/organizationPolicy';
import { resolvePermissionModeSeedForAgentStart } from '@/settings/permissions/permissionModeSeed';

/** Both native launch entries converge here after choosing the Account, Agent and effective launch inputs. */
export function admitOrganizationPolicyLaunch(input: Readonly<{
    policy: OrganizationPolicyLoadResult;
    agentId: string | null;
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    backendTarget: BackendTargetRefV2Input;
    permissionMode: unknown;
    permissionModeUpdatedAt?: number;
    /** Existing Session metadata from the admitted owner read. Null means the evidence is unavailable. */
    readExistingSessionMetadata?: () => Parameters<typeof resolvePermissionModeForStartup>[0]['current'] | null;
    accountSettings: unknown;
}>) {
    const agentId = input.agentId;
    let permissionMode: PermissionMode | undefined;
    let permissionModeUpdatedAt: number | undefined;
    if (agentId && getOrganizationPolicyLimits(input.policy)?.permissionCeiling !== undefined) {
        const current = input.readExistingSessionMetadata?.();
        if (current !== null) {
            const { mode, source } = resolvePermissionModeSeedForAgentStart({
                agentId, backendTarget: input.backendTarget, sessionModeDescriptor: input.sessionModeDescriptor,
                explicitPermissionMode: input.permissionMode, accountSettings: input.accountSettings,
            });
            const requested = { mode, updatedAt: input.permissionModeUpdatedAt };
            // A start that names no mode keeps the saved one. A default is only for a Session without any.
            const permission = current === undefined ? requested
                : resolvePermissionModeForStartup({ current, next: {}, mode: 'attach', nowMs: Date.now(),
                    override: source === 'explicit' ? requested : null }) ?? requested;
            permissionMode = permission.mode;
            // Legacy metadata can carry a mode before its first timestamped edit.
            permissionModeUpdatedAt = permission.updatedAt === null ? 0 : permission.updatedAt;
        }
    }
    const decision = evaluateOrganizationPolicyLaunchCeiling(input.policy,
        agentId ? { matchesRoutingId: configured => areSameAgentRoutingIdentity(agentId, configured) } : null,
        permissionMode === undefined ? null : parseAgentPermissionIntentV1Alias(permissionMode));
    if (decision.ok) return { ok: true as const, permissionMode, permissionModeUpdatedAt };
    return { ok: false as const, error: {
        kind: 'launch_error' as const, code: decision.code, policyPath: decision.path,
        message: decision.issueCode ? describeInvalidOrganizationPolicy(decision.path, decision.issueCode)
            : `Machine policy refused this launch at ${decision.path}.`,
    } };
}
