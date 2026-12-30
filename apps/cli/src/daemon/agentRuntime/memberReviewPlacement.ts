import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readExecutionRunAgentDefinition } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { MemberReviewRegistration } from '@/agent/runtime/bridges/executionRun/memberReviewEffect';
import type { MemberReviewPreparationInput, PreparedMemberReviewLaunch } from '@/agent/runtime/bridges/executionRun/memberReviewLaunch';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { isHostAgentIsolationPolicyUnread, refuseIsolationNotReady, resolveHostRequesterAgentPlacementForHost,
    resolveHostRequesterExecutionIdentityForLaunch, type HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { resolveNestedRunnerExecutable } from '@/packagedRuntime/managedTools/nestedRunnerExecutable';
import { readMemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/memberAgentCliLaunch';
import type { ResolvedPluginExecutable } from '@/plugins/runtime/invocation/services/exec';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ExecutionRunNativeOperation } from './executionRunNativeOperation';

/** Read the Machine’s placement decision for the admitted Run requester. */
export async function resolveMemberReviewRequester(isolation: HostAgentIsolationLaunchContext | undefined, signal: AbortSignal) {
    const requester = await resolveHostRequesterExecutionIdentityForLaunch({ context: isolation, signal });
    if (!requester || requester.kind === 'owner_person') return;
    const snapshot = isolation?.read();
    if (snapshot && isHostAgentIsolationPolicyUnread(snapshot)) refuseIsolationNotReady(snapshot.status, 'agent_isolation_unavailable');
    if (requester.kind === 'unknown') throw new PluginError({ code: 'agent_isolation_unavailable',
        message: 'Run native execution identity is unavailable' });
    if (resolveHostRequesterAgentPlacementForHost({ identity: requester, snapshot }) !== 'member') return;
    return requester;
}

/** Place the finite Review using the admitted Run requester, for either entry point. */
export async function prepareMemberReviewLaunch(input: Readonly<{
    isolation?: HostAgentIsolationLaunchContext;
    request: MemberReviewPreparationInput;
    signal: AbortSignal;
    prepareNativeOperation?(): Promise<ExecutionRunNativeOperation | undefined>;
    readRegistration(): MemberReviewRegistration;
    readManagedTool(registration: MemberReviewRegistration): Promise<ResolvedPluginExecutable | undefined>;
}>): Promise<PreparedMemberReviewLaunch | undefined> {
    const { isolation, request, signal } = input;
    const requester = await resolveMemberReviewRequester(isolation, signal);
    if (!requester) return;
    const operation = await input.prepareNativeOperation?.();
    const prepared = operation?.agentIsolation ?? await isolation?.prepareLaunch?.({ requesterIdentity: requester, signal });
    const member = readMemberAgentCliLaunchContext(prepared, 'agent_invocation_services');
    const material = prepared?.read()?.launch;
    if (!member || !material) throw new PluginError({ code: 'agent_isolation_unavailable',
        message: 'Current member launch material is unavailable' });
    const registration = input.readRegistration();
    const runner = request.runnerAgentTarget ? await resolveNestedRunnerExecutable({
        runtimeSpec: readExecutionRunAgentDefinition(request.runnerAgentTarget)?.runtimeSpec,
        cwd: request.cwd, hostEnvironment: process.env, childEnvironment: {}, unsetEnvKeys: [], member,
    }) : undefined;
    const tool = await input.readManagedTool(registration);
    const providerEnvironment = {
        ...operation?.admittedProviderEnvironment,
        ...Object.fromEntries((material.providerEnvironmentKeys ?? []).flatMap(key => {
            const value = material.environment?.[key];
            return typeof value === 'string' ? [[key, value]] : [];
        })),
    };
    const secretRedactionLease = createProviderRedactionLease({ values: Object.values(providerEnvironment).filter(Boolean) });
    const release = () => {
        secretRedactionLease.close();
        try { tool?.release?.(); }
        catch { process.stderr.write('Review tool release failed.\n'); }
    };
    try {
        signal.throwIfAborted();
        const environment = { ...buildMemberAgentInstallEnvironment(member.memberIdentity.home), ...operation?.admittedProviderEnvironment,
            ...material.environment,
            TMPDIR: member.runtimeHome, TMP: member.runtimeHome, TEMP: member.runtimeHome };
        const launch = createUnixAgentIdentityLaunch({
            managedHappierBinaryPath: member.managedHappierBinaryPath, executable: member.managedHappierBinaryPath,
            args: ['member-review-effect'], cwd: operation?.workingDirectory ?? request.cwd,
            runtimeHome: member.runtimeHome, memberIdentity: member.memberIdentity,
            environment, selectedEnvironmentKeys: Object.keys(environment),
            providerEnvironmentKeys: material.providerEnvironmentKeys, selectedMaterials: material.selectedMaterials,
        });
        return { launch: { ...launch, launcherCwd: process.cwd(), secretRedactionLease, release },
            memberIdentity: member.memberIdentity,
            operation: { registration, runner, requesterAccountId: requester.requester.accountId,
                ...(tool ? { managedTool: { command: tool.command, args: tool.args, ...(tool.env?.PATH ? { env: { PATH: tool.env.PATH } } : {}) } } : {}),
                environmentKeys: Object.keys(environment) } };
    } catch (error) {
        release();
        throw error;
    }
}
