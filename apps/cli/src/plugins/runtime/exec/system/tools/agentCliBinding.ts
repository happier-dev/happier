import { readAgentCliOverrideForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

import type {
  ExecSystemToolServiceV1,
  SystemToolLaunchGrantV1,
  SystemToolResolveRequestV1,
} from '@/plugins/runtime/exec/privateContract';
import { collectAgentCliSystemCandidatesForRuntime } from '@happier-dev/cli-common/agents/runtimeResolution';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { PluginError } from '@happier-dev/plugin-sdk';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import {
  buildAgentCliLaunchSpecFromResolution,
  resolveAgentCliLaunchSpecForRuntime,
  type AgentCliLaunchSpec,
  type BoundAgentCliLaunchSpec,
} from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

import { AGENT_CLI_MISSING_PREVIEW } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import { readMissingChosenAgentProgramMessage } from '@/packagedRuntime/managedTools/requireAgentCliCommand';

import type { PluginExecSystemToolDefinition } from './definitions';
import { createSystemToolDiagnostic } from './diagnostics';
import { issueAdmittedPluginExecSystemToolGrant, resolveReadySystemToolLaunch } from './resolveGrant';
import { resolveMemberRunnableAgentCliLaunch, type MemberAgentCliLaunchContext } from './memberAgentCliLaunch';
export { createMemberAgentCliLaunchContext, readMemberAgentCliLaunchContext, resolveMemberRunnableAgentCliLaunch,
    type MemberAgentCliLaunchContext } from './memberAgentCliLaunch';

/** Shared composition for current and retained Agent CLI system-tool consumers. */
export function createDeclaredAgentCliSystemToolService<T extends ExecSystemToolServiceV1 | undefined>(params: Readonly<{
    agentId: string;
    localAgentId: string;
    binding?: AgentCliSystemToolBinding;
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliLaunch?: BoundAgentCliLaunchSpec;
    definitions: readonly PluginExecSystemToolDefinition[];
    processEnv: NodeJS.ProcessEnv;
    /** Read at the Agent CLI launch, never at services construction: settings-only
     * daemon reads on a member Machine have no Session member to launch as. */
    readMemberLaunch?: () => MemberAgentCliLaunchContext | undefined;
    delegate: T;
}>): ExecSystemToolServiceV1 | T {
    if (params.agentCliLaunch && params.agentCliLaunch.localAgentId !== params.localAgentId) {
        throw new PluginError({
            code: 'plugin_agent_cli_system_tool_unavailable',
            message: `Agent '${params.agentId}' CLI launch binding does not match its declared identity`,
        });
    }
    const binding = params.binding;
    if (!binding) return params.delegate;
    const definition = params.definitions.find(candidate => candidate.toolId === binding.toolId);
    if (!definition || !params.delegate) {
        throw new PluginError({
            code: 'plugin_agent_cli_system_tool_unavailable',
            message: `Agent '${params.agentId}' CLI system tool is unavailable`,
        });
    }
    if (params.agentCliLaunch) {
        return createRetainedAgentCliSystemToolService({
            agentId: params.agentId, binding, definition,
            launch: params.agentCliLaunch.spec, usesGithubCliFallback: params.runtimeSpec?.usesGithubCliFallback,
            delegate: params.delegate,
        });
    }
    if (!params.runtimeSpec) {
        throw new PluginError({
            code: 'plugin_agent_cli_runtime_metadata_unavailable',
            message: `Agent '${params.agentId}' CLI runtime metadata is unavailable`,
        });
    }
    const runtimeSpec = params.runtimeSpec;
    const delegate = params.delegate;
    const readMemberLaunch = params.readMemberLaunch;
    const createService = (memberLaunch?: MemberAgentCliLaunchContext) => createAgentCliSystemToolService({
        agentId: params.agentId, binding, definition, runtimeSpec, processEnv: params.processEnv, delegate,
        ...(memberLaunch ? { memberLaunch } : {}),
    });
    if (!readMemberLaunch) return createService();
    return Object.freeze({
        async resolve(request: SystemToolResolveRequestV1): Promise<SystemToolLaunchGrantV1> {
            if (request.toolId !== binding.toolId) return await delegate.resolve(request);
            return await createService(readMemberLaunch()).resolve(request);
        },
    });
}

export type AgentCliSystemToolBinding = Readonly<{
    toolId: string;
}>;

export function createAgentCliHostResolutionEnvironment(params: Readonly<{
    processEnv?: NodeJS.ProcessEnv;
    happyHomeDir?: string;
}> = {}): NodeJS.ProcessEnv {
    const baseEnv = params.processEnv ?? sessionProcessEnvironment();
    if (!params.happyHomeDir || baseEnv.HAPPIER_HOME_DIR === params.happyHomeDir) {
        return baseEnv;
    }
    return {
        ...baseEnv,
        HAPPIER_HOME_DIR: params.happyHomeDir,
    };
}

function failUnavailable(agentId: string, detail: string): never {
    throw new PluginError({
        code: 'plugin_exec_system_tool_unavailable',
        message: `Agent CLI system tool for '${agentId}' is unavailable: ${detail}`,
    });
}

function createBoundAgentCliSystemToolService(params: Readonly<{
    agentId: string;
    binding: AgentCliSystemToolBinding;
    definition: PluginExecSystemToolDefinition;
    usesGithubCliFallback?: true;
    resolveLaunch(request: SystemToolResolveRequestV1): AgentCliLaunchSpec | null | Promise<AgentCliLaunchSpec | null>;
    describeMissing?(): string | null;
    delegate: ExecSystemToolServiceV1;
}>): ExecSystemToolServiceV1 {
    if (params.binding.toolId !== params.definition.toolId) {
        throw new Error(
            `Agent CLI system-tool binding '${params.binding.toolId}' does not match definition '${params.definition.toolId}'`,
        );
    }

    return Object.freeze({
        async resolve(request: SystemToolResolveRequestV1): Promise<SystemToolLaunchGrantV1> {
            if (request.toolId !== params.binding.toolId) {
                return await params.delegate.resolve(request);
            }

            const launch = await params.resolveLaunch(request);
            if (!launch) {
                throw new PluginError({
                    code: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
                    message: params.describeMissing?.() ?? AGENT_CLI_MISSING_PREVIEW,
                    retryable: false,
                });
            }
            if (!isAbsolute(launch.resolvedPath) || !isAbsolute(launch.command)) {
                return failUnavailable(params.agentId, 'canonical Agent CLI resolution was not absolute');
            }

            const resolved = issueAdmittedPluginExecSystemToolGrant({ definition: params.definition,
                request: { ...request, preferredPath: launch.resolvedPath }, executablePath: launch.resolvedPath,
                launch: { executablePath: launch.command, args: Object.freeze([...launch.args]) } });
            return Object.freeze({
                ...resolved,
                diagnostics: Object.freeze([
                    ...(resolved.diagnostics ?? []),
                    createSystemToolDiagnostic({
                        code: 'agent_cli_resolved',
                        severity: 'info',
                        messageKey: 'plugins.exec.systemTools.agentCliResolved',
                        detail: { source: launch.source },
                    }),
                ]),
                ...(params.usesGithubCliFallback || launch.memberGithubCliExecutable
                    ? { githubCliFallback: Object.freeze({ memberExecutable: launch.memberGithubCliExecutable }) } : {}),
                ...(launch.providerExitOwnership === 'direct' ? { providerExitOwnership: 'direct' as const } : {}),
            });
        },
    });
}

/** Selects a new launch through the Agent's declared tool when it requires readiness. */
export async function resolveDeclaredAgentCliLaunch(params: Readonly<{
    runtimeSpec: AgentCliRuntimeDescriptor;
    definition?: PluginExecSystemToolDefinition;
    processEnv?: NodeJS.ProcessEnv;
    preferredPath?: string | null;
    cwd?: string;
    signal?: AbortSignal;
}>): Promise<AgentCliLaunchSpec | null> {
    const baseEnv = params.processEnv ?? sessionProcessEnvironment();
    const processEnv = params.preferredPath ? {
        ...baseEnv, [resolveAgentCliOverrideEnvKey(params.runtimeSpec.id)]: params.preferredPath,
    } : baseEnv;
    const cwd = params.cwd ?? sessionWorkingDirectory();
    const launch = resolveAgentCliLaunchSpecForRuntime(params.runtimeSpec, { processEnv, cwd });
    const definition = params.definition;
    if (!definition?.readiness) return launch;

    const explicit = Boolean(readAgentCliOverrideForRuntime(params.runtimeSpec, processEnv));
    // Missing chosen programs use the existing Agent program diagnostics.
    if (explicit && !launch) return null;
    const selected = await resolveReadySystemToolLaunch({
        definition: { ...definition, readiness: definition.readiness },
        request: { toolId: definition.toolId, purpose: 'agent-cli-launch', cwd, signal: params.signal,
            ...(explicit && launch ? { preferredPath: launch.resolvedPath } : {}) },
        processEnv,
        firstCandidate: launch?.resolvedPath,
        fallbackCandidates: explicit ? undefined : collectAgentCliSystemCandidatesForRuntime(
            params.runtimeSpec, processEnv, { cwd, currentExecPath: process.execPath },
        ),
        async resolveRunnableLaunch(candidate) {
            if (candidate === launch?.resolvedPath) return launch;
            try {
                if (!(await stat(candidate)).isFile()) return null;
                await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
            } catch {
                return null;
            }
            return buildAgentCliLaunchSpecFromResolution({ command: candidate, source: 'system' }, { processEnv, cwd });
        },
    });
    if (selected) return selected.launch;
    throw new PluginError({
        code: 'plugin_exec_system_tool_unavailable',
        message: definition.readiness.unidentifiedGuidance,
    });
}

/**
 * Binds one explicitly declared system tool to the canonical Agent CLI
 * resolver without exposing the host-resolved path through the public SDK.
 */
export function createAgentCliSystemToolService(params: Readonly<{
    agentId: string;
    runtimeSpec: AgentCliRuntimeDescriptor;
    binding: AgentCliSystemToolBinding;
    definition: PluginExecSystemToolDefinition;
    processEnv: NodeJS.ProcessEnv;
    memberLaunch?: MemberAgentCliLaunchContext;
    delegate: ExecSystemToolServiceV1;
}>): ExecSystemToolServiceV1 {
    return createBoundAgentCliSystemToolService({
        agentId: params.agentId,
        binding: params.binding,
        definition: params.definition,
        usesGithubCliFallback: params.runtimeSpec.usesGithubCliFallback,
        resolveLaunch: (request) => params.memberLaunch ? resolveMemberRunnableAgentCliLaunch({
            agentId: params.agentId, runtimeSpec: params.runtimeSpec, processEnv: params.processEnv,
            memberLaunch: { ...params.memberLaunch, signal: request.signal ?? params.memberLaunch.signal },
        }) : resolveDeclaredAgentCliLaunch({
            runtimeSpec: params.runtimeSpec, definition: params.definition, processEnv: params.processEnv,
            preferredPath: request.preferredPath, cwd: params.definition.readiness ? request.cwd : undefined, signal: request.signal,
        }),
        // A separated member of this computer never uses the program its owner chose.
        describeMissing: () => params.memberLaunch ? null : readMissingChosenAgentProgramMessage(params.runtimeSpec, params.processEnv),
        delegate: params.delegate,
    });
}

/**
 * Uses the daemon-admitted launch exactly as captured, without consulting the
 * current daemon environment or exposing that launch spec through plugin APIs.
 */
export function createRetainedAgentCliSystemToolService(params: Readonly<{
    agentId: string;
    binding: AgentCliSystemToolBinding;
    definition: PluginExecSystemToolDefinition;
    launch: AgentCliLaunchSpec;
    usesGithubCliFallback?: true;
    delegate: ExecSystemToolServiceV1;
}>): ExecSystemToolServiceV1 {
    return createBoundAgentCliSystemToolService({
        agentId: params.agentId,
        binding: params.binding,
        definition: params.definition,
        resolveLaunch: () => params.launch,
        usesGithubCliFallback: params.usesGithubCliFallback,
        delegate: params.delegate,
    });
}
