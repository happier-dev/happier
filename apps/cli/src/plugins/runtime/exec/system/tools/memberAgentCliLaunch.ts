import { PluginError } from '@happier-dev/plugin-sdk';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import type { PluginAgentCliAuthMetadata } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { z } from 'zod';

import type { AgentLaunchMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import {
    isHostAgentIsolationPolicyUnread,
    refuseIsolationNotReady,
    resolveHostRequesterExecutionIdentityForLaunch,
    type HostAgentIsolationLaunchContext,
    type HostAgentIsolationLaunchSnapshot,
    type HostRequesterExecutionIdentity,
} from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readSettledMachineIsolationPolicy } from '@/daemon/agentIsolation/sessionPreparation';
import type { AgentIsolationMemberNativeIdentity } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { runMemberAgentEffect } from '@/daemon/agentIsolation/runMemberNativeOperation';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { readMemberAgentSharedManagedToolsRoot } from '@/capabilities/installJobs/memberResolveEffect';
import type { AcpLaunchDefinition, AcpLaunchResolution } from '@/agent/acp/catalog/configured/resolveAcpLaunch';
import { configuredAgentCommandUnavailable } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import type { AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

export type MemberAgentCliLaunchContext = Readonly<{
    memberIdentity: AgentIsolationMemberNativeIdentity;
    managedHappierBinaryPath: string;
    runtimeHome: string;
    signal?: AbortSignal;
}>;

export function createMemberAgentCliLaunchContext(input: Readonly<{
    material?: Pick<AgentLaunchMaterialization, 'runtimeHome' | 'memberIdentity'>;
    managedHappierBinaryPath?: string;
    signal?: AbortSignal;
}>): MemberAgentCliLaunchContext | undefined {
    if (!input.material?.memberIdentity) return undefined;
    if (!input.managedHappierBinaryPath) throw new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
        message: 'Current member launch material is unavailable (member_launch_preparation: installed_cli_absent)',
        details: { phase: 'member_launch_preparation', reason: 'installed_cli_absent' } });
    return { memberIdentity: input.material.memberIdentity, runtimeHome: input.material.runtimeHome,
        managedHappierBinaryPath: input.managedHappierBinaryPath, signal: input.signal };
}

/** Which Agent services were being built when a member launch was unavailable. */
export type MemberAgentCliLaunchSite = 'agent_invocation_services' | 'retained_runner_agent_services' | 'managed_server_supervision' | 'terminal_launch' | 'agent_sign_in_status';

/** Consume the operation/Session owner's admitted native selection. */
export function readMemberAgentCliLaunchContext(context: HostAgentIsolationLaunchContext | undefined,
    site: MemberAgentCliLaunchSite): MemberAgentCliLaunchContext | undefined {
    const snapshot = context?.read();
    if (!snapshot || resolveMachineAgentExecutionPlacementV1({ policy: snapshot, platform: process.platform }) !== 'member') return undefined;
    return requirePreparedMemberAgentCliLaunch(snapshot, site);
}

function requirePreparedMemberAgentCliLaunch(snapshot: HostAgentIsolationLaunchSnapshot | undefined,
    site: MemberAgentCliLaunchSite, signal?: AbortSignal): MemberAgentCliLaunchContext | undefined {
    if (!snapshot?.memberIdentity || !snapshot.launch) {
        // Content-free cause: the services family and whether no Session member
        // reached this context or its launch was not yet prepared (R126U3).
        const reason = snapshot?.memberIdentity ? 'member_launch_not_prepared' : 'member_identity_absent';
        throw new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
            message: `Current member launch material is unavailable (${site}: ${reason})`,
            details: { phase: site, reason } });
    }
    return createMemberAgentCliLaunchContext({ material: { ...snapshot.launch, memberIdentity: snapshot.memberIdentity },
        managedHappierBinaryPath: snapshot.launch.managedHappierBinaryPath, signal });
}

export type AgentCliInvocationNativeContext = Readonly<{
    agentIsolation: HostAgentIsolationLaunchContext;
    prepareNativeOperation?(signal: AbortSignal): Promise<Readonly<{ agentIsolation: HostAgentIsolationLaunchContext }> | undefined>;
}>;

/** Resolve CLI variants using the same prepared native placement as other invocation effects. */
export async function readInvocationMemberAgentCliLaunch(
    invocation: AgentCliInvocationNativeContext,
    signal: AbortSignal,
    site: MemberAgentCliLaunchSite,
    admission?: Readonly<{ snapshot: HostAgentIsolationLaunchSnapshot | undefined; identity: HostRequesterExecutionIdentity }>,
): Promise<MemberAgentCliLaunchContext | undefined> {
    signal.throwIfAborted();
    const isolation = invocation.agentIsolation;
    const snapshot = admission ? admission.snapshot : await readSettledMachineIsolationPolicy({
        read: isolation.read, isUnread: isHostAgentIsolationPolicyUnread, awaitReadable: isolation.awaitReadable, signal,
    });
    signal.throwIfAborted();
    if (snapshot && isHostAgentIsolationPolicyUnread(snapshot)) {
        refuseIsolationNotReady(snapshot.status, 'agent_isolation_unavailable', 'exec');
    }
    if (!snapshot || resolveMachineAgentExecutionPlacementV1({ policy: snapshot, platform: process.platform }) !== 'member') return;

    const operation = await invocation.prepareNativeOperation?.(signal);
    const prepared = operation ? operation.agentIsolation : await isolation.prepareLaunch?.({
        requesterIdentity: admission?.identity ?? await resolveHostRequesterExecutionIdentityForLaunch({ context: isolation, signal }),
        signal,
    });
    signal.throwIfAborted();
    return requirePreparedMemberAgentCliLaunch(prepared?.read(), site, signal);
}

const memberLaunchSpecSchema = z.strictObject({
    source: z.enum(['override', 'system', 'managed']), resolvedPath: z.string(), command: z.string(),
    args: z.array(z.string()), providerExitOwnership: z.literal('direct').optional(),
    memberGithubCliExecutable: z.string().optional(),
});
const resolvedRecord = z.strictObject({ t: z.literal('resolved'), launch: memberLaunchSpecSchema.nullable() });
const configuredAcpResolvedRecord = z.strictObject({ t: z.literal('configuredAcpResolved'),
    launch: z.strictObject({ spec: memberLaunchSpecSchema, env: z.record(z.string(), z.string()),
        runtimeEnv: z.record(z.string(), z.string()).optional() }).nullable(),
    commandMissing: z.literal(true).optional(),
});

const authRecord = z.object({ t: z.literal('auth'), installed: z.boolean(),
    state: z.enum(['logged_in', 'logged_out', 'unknown']),
}).strict();

async function runNativeAgentCliEffect<T>(member: MemberAgentCliLaunchContext,
    request: Readonly<Record<string, unknown>>, readRecord: (record: unknown) => T): Promise<T> {
    const signal = member.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const environment = buildMemberAgentInstallEnvironment(member.memberIdentity.home);
    const dispatch = createUnixAgentIdentityLaunch({ managedHappierBinaryPath: member.managedHappierBinaryPath,
        executable: member.managedHappierBinaryPath, args: ['agent-install-effect'], cwd: member.memberIdentity.home,
        runtimeHome: member.runtimeHome, environment, selectedEnvironmentKeys: Object.keys(environment),
        selectedMaterials: [], memberIdentity: member.memberIdentity });
    return await runMemberAgentEffect({ launch: { ...dispatch, release() {} }, signal, request, readRecord });
}

/** Filesystem resolution happens after the incumbent RunAs switch, never as the daemon. */
export async function resolveMemberRunnableAgentCliLaunch(params: Readonly<{
    agentId: string;
    runtimeSpec: AgentCliRuntimeDescriptor;
    processEnv: NodeJS.ProcessEnv;
    memberLaunch: MemberAgentCliLaunchContext;
}>): Promise<AgentCliLaunchSpec> {
    const result = await runNativeAgentCliEffect(params.memberLaunch, {
        kind: 'resolve', runtimeSpec: params.runtimeSpec,
        sharedManagedToolsRoot: readMemberAgentSharedManagedToolsRoot(params.processEnv),
    }, (record) => resolvedRecord.parse(record));
    return requireRunnableMemberLaunch(result.launch, params.agentId, params.runtimeSpec.title);
}

function requireRunnableMemberLaunch<T>(launch: T | null, agentId: string, title: string): T {
    if (launch === null) throw new PluginError({ code: 'agent_cli_not_runnable', retryable: false,
        message: `Agent '${title}' cannot run as this member. Install its Happier-managed runtime.`,
        details: { agentId, remedy: 'install_managed_runtime' } });
    return launch;
}

/** Only launch operands cross the private member pipe. Account and Saved Secret material stays with admission. */
export async function resolveMemberConfiguredAcpLaunch(params: Readonly<{
    agentId: string;
    accountId?: string;
    definition: AcpLaunchDefinition;
    cwd: string;
    processEnv: NodeJS.ProcessEnv;
    memberLaunch: MemberAgentCliLaunchContext;
}>): Promise<Readonly<{ spec: AgentCliLaunchSpec; resolved: Extract<AcpLaunchResolution, { kind: 'ready' }> }>> {
    const { definition, accountId, cwd } = params;
    const result = await runNativeAgentCliEffect(params.memberLaunch, {
        kind: 'resolveConfiguredAcp', definition, accountId, cwd,
        sharedManagedToolsRoot: readMemberAgentSharedManagedToolsRoot(params.processEnv),
    }, record => configuredAcpResolvedRecord.parse(record));
    if (result.launch === null && result.commandMissing) throw configuredAgentCommandUnavailable(params.agentId, definition.title);
    const { spec, ...env } = requireRunnableMemberLaunch(result.launch, params.agentId, definition.title);
    return { spec, resolved: { kind: 'ready', command: spec.command, args: spec.args, ...env } };
}

/** The native member process uses the same probe as local CLI inventory. */
export async function probeMemberAgentCliAuth(params: Readonly<{
    runtimeSpec: AgentCliRuntimeDescriptor;
    auth: PluginAgentCliAuthMetadata;
    processEnv: NodeJS.ProcessEnv;
    memberLaunch: MemberAgentCliLaunchContext;
}>): Promise<z.infer<typeof authRecord>> {
    return await runNativeAgentCliEffect(params.memberLaunch, {
        kind: 'probeAuth', runtimeSpec: params.runtimeSpec, auth: params.auth,
        sharedManagedToolsRoot: readMemberAgentSharedManagedToolsRoot(params.processEnv),
    }, (record) => authRecord.parse(record));
}
