import { isDeepStrictEqual } from 'node:util';
import { createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { AgentIsolationMemberNativeIdentity } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import { agentLaunchOperationRuntimeHome } from '@/daemon/agentIsolation/agentLaunchRuntime';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { runMemberAgentEffect } from '@/daemon/agentIsolation/runMemberNativeOperation';

export async function expireMemberReviewWork(
    machine: HostAgentIsolationLaunchContext | undefined,
    key: string,
    retained: AgentIsolationMemberNativeIdentity,
    signal: AbortSignal,
): Promise<void> {
    const binary = machine?.memberManagedHappierBinaryPath ?? machine?.managedHappierBinaryPath;
    const bindingResult = await machine?.readMember?.({
        requesterIdentity: {
            kind: 'isolated',
            separationRequired: true,
            requester: retained.requester,
            homeServerIdentityId: retained.homeServerIdentityId,
        },
        signal,
    }).then(binding => ({ binding }), (cause: unknown) => ({ cause }));
    signal.throwIfAborted();
    const binding = bindingResult && 'binding' in bindingResult ? bindingResult.binding : undefined;
    if (!binary || !isDeepStrictEqual(binding?.identity, retained)) {
        if (!binding && await isMemberAccountAbsent(retained, signal)) return;
        throw new Error('Member Review work identity is unavailable', { cause: bindingResult && 'cause' in bindingResult ? bindingResult.cause : undefined });
    }
    signal.throwIfAborted();
    const environment = buildMemberAgentInstallEnvironment(retained.home);
    const launch = createUnixAgentIdentityLaunch({ managedHappierBinaryPath: binary, executable: binary,
        args: ['member-review-effect'], cwd: retained.home,
        runtimeHome: agentLaunchOperationRuntimeHome(retained.home, 'review-work-expiry'), memberIdentity: retained,
        environment, selectedEnvironmentKeys: Object.keys(environment), selectedMaterials: [] });
    await runMemberAgentEffect({ launch: { ...launch, launcherCwd: process.cwd(), release() {} },
        request: { expireWorkKey: key }, signal,
        readRecord(record) {
            if (record && typeof record === 'object' && 'kind' in record && record.kind === 'review-work-expired') return true;
            throw new Error('Unexpected member Review work expiry record');
        } });
}

async function isMemberAccountAbsent(member: AgentIsolationMemberNativeIdentity, signal: AbortSignal): Promise<boolean> {
    if (process.platform !== 'linux') return false;
    const observed = await createMachineSetupNativeBackend({ signal }).observe({
        id: 'member-review-account', kind: 'user', username: member.username,
        state: 'absent', ownershipMarker: member.ownershipMarker,
    });
    signal.throwIfAborted();
    return observed.status === 'satisfied' && observed.facts.present === false;
}
