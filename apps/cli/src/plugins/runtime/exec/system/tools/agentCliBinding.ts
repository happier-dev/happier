import { readAgentCliOverrideForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { resolveExecutableCommand, resolveExecutableSearchPath } from '@happier-dev/cli-common/process';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { mergeProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';

import type {
  ExecSystemToolServiceV1,
  SystemToolLaunchGrantV1,
  SystemToolResolveRequestV1,
} from '@/plugins/runtime/exec/privateContract';
import { collectAgentCliSystemCandidatesForRuntime } from '@happier-dev/cli-common/agents/runtimeResolution';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { PluginError } from '@happier-dev/plugin-sdk';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import {
  buildAgentCliLaunchSpecFromResolution,
  resolveAgentCliLaunchSpecForRuntime,
  type AgentCliLaunchSpec,
  type BoundAgentCliLaunchSpec,
} from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

import { AGENT_CLI_MISSING_PREVIEW } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import { describeMissingChosenAgentProgram } from '@/packagedRuntime/managedTools/describeMissingAgentCli';
import { readMissingChosenAgentProgramMessage } from '@/packagedRuntime/managedTools/requireAgentCliCommand';

import type { PluginExecSystemToolDefinition } from './definitions';
import { createSystemToolDiagnostic } from './diagnostics';
import { createUnavailableSystemToolError, issueAdmittedPluginExecSystemToolGrant, resolveReadySystemToolLaunch } from './resolveGrant';
import { resolveMemberRunnableAgentCliLaunch, type MemberAgentCliLaunchContext } from './memberAgentCliLaunch';
export { createMemberAgentCliLaunchContext, readMemberAgentCliLaunchContext, resolveMemberRunnableAgentCliLaunch,
    type MemberAgentCliLaunchContext } from './memberAgentCliLaunch';

export type PresetAgentCliLaunchInput = Readonly<{
    environment: Readonly<Record<string, string>>;
    cwd: string;
}>;

type DeclaredAgentCliSystemToolParams<T> = Readonly<{
    agentId: string;
    localAgentId: string;
    binding?: AgentCliSystemToolBinding;
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliLaunch?: BoundAgentCliLaunchSpec;
    preset?: PresetAgentCliLaunchInput;
    definitions: readonly PluginExecSystemToolDefinition[];
    processEnv: NodeJS.ProcessEnv;
    /** Machine environment before a host-owned probe applied the launch environment. */
    hostProcessEnv?: NodeJS.ProcessEnv;
    /** Read on CLI use or at preparation of a Run Preset from the admitted invocation. */
    readMemberLaunch?: (signal?: AbortSignal) => MemberAgentCliLaunchContext | undefined | Promise<MemberAgentCliLaunchContext | undefined>;
    delegate: T;
}>;

export function createDeclaredAgentCliSystemToolService<T extends ExecSystemToolServiceV1 | undefined>(
    params: DeclaredAgentCliSystemToolParams<T>,
): ExecSystemToolServiceV1 | T {
    return composeDeclaredAgentCliSystemToolService(params).create();
}

/** Resolve an admitted Run Preset before opening the vendor adapter so a refusal reaches the Run unchanged. */
export async function prepareDeclaredAgentCliSystemToolService<T extends ExecSystemToolServiceV1 | undefined>(
    params: DeclaredAgentCliSystemToolParams<T>,
    signal: AbortSignal,
): Promise<ExecSystemToolServiceV1 | T> {
    const { create, preparePreset } = composeDeclaredAgentCliSystemToolService(params);
    return preparePreset ? await preparePreset(signal) : create();
}

function composeDeclaredAgentCliSystemToolService<T extends ExecSystemToolServiceV1 | undefined>(
    params: DeclaredAgentCliSystemToolParams<T>,
): Readonly<{
    create(): ExecSystemToolServiceV1 | T;
    preparePreset?(signal: AbortSignal): Promise<ExecSystemToolServiceV1 | T>;
}> {
    if (params.agentCliLaunch && params.agentCliLaunch.localAgentId !== params.localAgentId) {
        throw new PluginError({
            code: 'plugin_agent_cli_system_tool_unavailable',
            message: `Agent '${params.agentId}' CLI launch binding does not match its declared identity`,
        });
    }
    const binding = params.binding;
    if (!binding) return { create: () => params.delegate };
    const definition = params.definitions.find(candidate => candidate.toolId === binding.toolId);
    if (!definition || !params.delegate) {
        throw new PluginError({
            code: 'plugin_agent_cli_system_tool_unavailable',
            message: `Agent '${params.agentId}' CLI system tool is unavailable`,
        });
    }
    const delegate = params.delegate;
    const runtimeSpec = params.runtimeSpec;
    const fallbackEnv = runtimeSpec?.alternativeBinaryFallbackEnabledEnvVar;
    const primaryOnly = runtimeSpec && fallbackEnv && runtimeSpec.alternativeBinaryNames?.length
        ? params.definitions.find(candidate => candidate !== definition
            && candidate.lookupNames?.length === 1 && candidate.lookupNames[0] === runtimeSpec.binaryName)
        : undefined;
    const readMemberLaunch = params.readMemberLaunch;
    const retained = params.agentCliLaunch?.spec;
    const createService = (
        selected: PluginExecSystemToolDefinition,
        admitted?: AgentCliLaunchSpec,
        memberLaunch?: MemberAgentCliLaunchContext,
    ) => {
        const selectedBinding = { toolId: selected.toolId };
        const restrict = selected === primaryOnly && runtimeSpec && fallbackEnv;
        if (admitted) {
            return createRetainedAgentCliSystemToolService({
                agentId: params.agentId, binding: selectedBinding, definition: selected,
                launch: restrict ? keepPrimaryAgentCliLaunch(admitted, runtimeSpec.binaryName) : admitted,
                usesGithubCliFallback: runtimeSpec?.usesGithubCliFallback, delegate,
            });
        }
        if (!runtimeSpec) {
            throw new PluginError({
                code: 'plugin_agent_cli_runtime_metadata_unavailable',
                message: `Agent '${params.agentId}' CLI runtime metadata is unavailable`,
            });
        }
        return createAgentCliSystemToolService({
            agentId: params.agentId, binding: selectedBinding, definition: selected, runtimeSpec,
            processEnv: restrict ? { ...params.processEnv, [fallbackEnv]: '0' } : params.processEnv, delegate,
            ...(memberLaunch ? { memberLaunch } : {}),
            ...(restrict ? { primaryOnly: true } : {}),
        });
    };
    const resolveLaunch = async (signal?: AbortSignal) => {
        const memberLaunch = await readMemberLaunch?.(signal);
        if (memberLaunch) return { memberLaunch, admitted: undefined };
        const preset = runtimeSpec && params.preset
            ? await resolvePresetAgentCliLaunch({
                runtimeSpec, definition, preset: params.preset, hostProcessEnv: params.processEnv, signal,
            }) : undefined;
        return { memberLaunch, admitted: preset ?? retained };
    };
    const create = (preparedPreset?: Awaited<ReturnType<typeof resolveLaunch>>) => {
        const readsLaunchAtInvocation = readMemberLaunch || params.preset;
        const primaryService = readsLaunchAtInvocation ? undefined : createService(definition, retained);
        const primaryOnlyService = !readsLaunchAtInvocation && primaryOnly ? createService(primaryOnly, retained) : undefined;
        const primaryNames = definition.lookupNames;
        const variants = params.definitions.filter(candidate => candidate !== definition
            && !candidate.readiness && !candidate.executablePath && candidate.lookupNames?.length
            && candidate.lookupNames.every(name => primaryNames?.includes(name)));
        const reorderedVariants = variants.filter(({ lookupNames }) => lookupNames?.length === primaryNames?.length
            && primaryNames?.every(name => lookupNames?.includes(name))
            && lookupNames?.some((name, index) => name !== primaryNames?.[index]));
        if (primaryService && !primaryOnly && !reorderedVariants.length
            && !retained?.selectedByLaunchEnvironment && (retained || !params.hostProcessEnv)) return primaryService;
        const resolveForAgent = async (request: SystemToolResolveRequestV1): Promise<SystemToolLaunchGrantV1> => {
            const selected = request.toolId === binding.toolId ? definition
                : request.toolId === primaryOnly?.toolId ? primaryOnly : undefined;
            const variant = selected ? undefined : variants.find(candidate => candidate.toolId === request.toolId);
            if (!selected && !variant) return await delegate.resolve(request);

            const { memberLaunch, admitted } = preparedPreset ?? await resolveLaunch(request.signal);
            if (selected) {
                const service = selected === definition ? primaryService : primaryOnlyService;
                return await (service ?? createService(selected, admitted, memberLaunch)).resolve(request);
            }

            if (variant) {
                // An explicit choice already made by a launch environment applies to
                // every declared alias of the Agent CLI.
                const host = params.hostProcessEnv;
                const canSelectFromLaunchEnvironment = runtimeSpec && host && !admitted && !memberLaunch
                    && agentCliLaunchEnvironmentDiffers(runtimeSpec, params.processEnv, host);
                if (admitted?.selectedByLaunchEnvironment || canSelectFromLaunchEnvironment) {
                    const launch = admitted ?? (runtimeSpec && await resolveDeclaredAgentCliLaunch({
                        runtimeSpec, definition, processEnv: params.processEnv, hostProcessEnv: host,
                        cwd: request.cwd, signal: request.signal,
                    }));
                    if (launch?.selectedByLaunchEnvironment) return await createService(variant, launch).resolve(request);
                }

                // Member variants use the requester's native resolver. On the daemon,
                // reordering preserves Agent override and install lookup for V2.
                if (runtimeSpec && variant.lookupNames && (memberLaunch || reorderedVariants.includes(variant)
                    && !request.preferredPath?.trim() && !request.preferredCommand?.trim())) {
                    return await createAgentCliSystemToolService({
                        agentId: params.agentId, binding: { toolId: variant.toolId }, definition: variant,
                        runtimeSpec: { ...runtimeSpec, systemBinaryNames: variant.lookupNames },
                        processEnv: params.processEnv, memberLaunch, delegate,
                    }).resolve(request);
                }
            }
            return await delegate.resolve(request);
        };
        return Object.freeze({ resolve: resolveForAgent });
    };
    return {
        create,
        ...(params.preset && runtimeSpec
            ? { preparePreset: async (signal: AbortSignal) => create(await resolveLaunch(signal)) }
            : {}),
    };
}

/** An admitted system search records the executable name used, including a symlink alias. */
function keepPrimaryAgentCliLaunch(launch: AgentCliLaunchSpec, binaryName: string): AgentCliLaunchSpec | null {
    if (launch.source !== 'system') return launch;
    const name = basename(launch.resolvedPath);
    return (process.platform === 'win32' ? name.toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, '') : name)
        === binaryName ? launch : null;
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

function missingAgentCliError(detail?: string | null): PluginError {
    return new PluginError({
        code: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
        message: detail ?? AGENT_CLI_MISSING_PREVIEW,
        retryable: false,
    });
}

/** The retained daemon needs only the Preset values used for executable lookup. */
export function projectPresetAgentCliEnvironment(
    agentId: string, environment: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
    if (!environment) return undefined;
    const overrideKey = resolveAgentCliOverrideEnvKey(agentId);
    const entries = Object.entries(environment).filter(([key]) => {
        const name = process.platform === 'win32' ? key.toUpperCase() : key;
        return name === overrideKey || name === 'PATH' || name === 'HOME' || name === 'USERPROFILE'
            || (process.platform === 'win32' && name === 'PATHEXT');
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
}

function agentCliLaunchEnvironmentDiffers(
    runtimeSpec: AgentCliRuntimeDescriptor,
    environment: NodeJS.ProcessEnv,
    host: NodeJS.ProcessEnv,
): boolean {
    return readAgentCliOverrideForRuntime(runtimeSpec, environment) !== readAgentCliOverrideForRuntime(runtimeSpec, host)
        || resolveExecutableSearchPath(environment) !== resolveExecutableSearchPath(host);
}

/** Resolve the executable selected in an installed Account's Run Preset. */
async function resolvePresetAgentCliLaunch(params: Readonly<{
    runtimeSpec: AgentCliRuntimeDescriptor;
    definition: PluginExecSystemToolDefinition;
    preset: PresetAgentCliLaunchInput;
    hostProcessEnv: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}>): Promise<AgentCliLaunchSpec | undefined> {
    const processEnv = mergeProcessEnv({ baseEnv: params.hostProcessEnv, explicitEnv: params.preset.environment });
    if (!agentCliLaunchEnvironmentDiffers(params.runtimeSpec, processEnv, params.hostProcessEnv)) return undefined;

    const spec = await resolveDeclaredAgentCliLaunch({ ...params, processEnv, cwd: params.preset.cwd });
    if (!spec) {
        const chosen = readAgentCliOverrideForRuntime(params.runtimeSpec, processEnv);
        if (!chosen) throw missingAgentCliError();
        const code = SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING;
        const message = projectPluginFailureMessage(describeMissingChosenAgentProgram(params.runtimeSpec.id, chosen));
        throw new PluginError({
            code, message, retryable: false,
            failureCause: {
                phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null,
                nativeErrorReason: 'profile_program_path_missing',
            },
        });
    }
    return spec;
}

function createBoundAgentCliSystemToolService(params: Readonly<{
    agentId: string;
    binding: AgentCliSystemToolBinding;
    definition: PluginExecSystemToolDefinition;
    usesGithubCliFallback?: true;
    resolveLaunch(request: SystemToolResolveRequestV1): AgentCliLaunchSpec | null | Promise<AgentCliLaunchSpec | null>;
    missingError?(request: SystemToolResolveRequestV1): PluginError;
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
                throw params.missingError?.(request) ?? missingAgentCliError();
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

function selectedByLaunchEnvironment(
    runtimeSpec: AgentCliRuntimeDescriptor,
    launch: AgentCliLaunchSpec,
    environment: NodeJS.ProcessEnv,
    hostEnvironment: NodeJS.ProcessEnv,
    cwd: string,
): boolean {
    if (launch.source === 'override') {
        return readAgentCliOverrideForRuntime(runtimeSpec, environment) !== readAgentCliOverrideForRuntime(runtimeSpec, hostEnvironment);
    }
    if (launch.source !== 'system' || resolveExecutableSearchPath(environment) === resolveExecutableSearchPath(hostEnvironment)) {
        return false;
    }
    const name = basename(launch.resolvedPath);
    return resolveExecutableCommand(name, { env: environment, cwd }) === launch.resolvedPath
        && resolveExecutableCommand(name, { env: hostEnvironment, cwd }) !== launch.resolvedPath;
}

/** Selects a new launch through the Agent's declared tool, honoring any required readiness. */
export async function resolveDeclaredAgentCliLaunch(params: Readonly<{
    runtimeSpec: AgentCliRuntimeDescriptor;
    definition?: PluginExecSystemToolDefinition;
    processEnv?: NodeJS.ProcessEnv;
    hostProcessEnv?: NodeJS.ProcessEnv;
    preferredPath?: string | null;
    cwd?: string;
    signal?: AbortSignal;
}>): Promise<AgentCliLaunchSpec | null> {
    const baseEnv = params.processEnv ?? sessionProcessEnvironment();
    const processEnv = params.preferredPath ? {
        ...baseEnv, [resolveAgentCliOverrideEnvKey(params.runtimeSpec.id)]: params.preferredPath,
    } : baseEnv;
    const cwd = params.cwd ?? sessionWorkingDirectory();
    const resolved = resolveAgentCliLaunchSpecForRuntime(params.runtimeSpec, { processEnv, cwd });
    const launch = resolved && params.hostProcessEnv && selectedByLaunchEnvironment(
        params.runtimeSpec, resolved, processEnv, params.hostProcessEnv, cwd,
    ) ? { ...resolved, selectedByLaunchEnvironment: true as const } : resolved;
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
    primaryOnly?: true;
    delegate: ExecSystemToolServiceV1;
}>): ExecSystemToolServiceV1 {
    const orderedVariant = params.runtimeSpec.systemBinaryNames !== undefined;
    return createBoundAgentCliSystemToolService({
        agentId: params.agentId,
        binding: params.binding,
        definition: params.definition,
        usesGithubCliFallback: params.runtimeSpec.usesGithubCliFallback,
        async resolveLaunch(request) {
            if (!params.memberLaunch) return await resolveDeclaredAgentCliLaunch({
                runtimeSpec: params.runtimeSpec, definition: params.definition, processEnv: params.processEnv,
                preferredPath: request.preferredPath, cwd: params.definition.readiness || orderedVariant ? request.cwd : undefined, signal: request.signal,
            });
            const invocationSignal = params.memberLaunch.signal;
            const launch = await resolveMemberRunnableAgentCliLaunch({
                agentId: params.agentId, runtimeSpec: params.runtimeSpec, processEnv: params.processEnv,
                memberLaunch: { ...params.memberLaunch, signal: request.signal && invocationSignal
                    ? AbortSignal.any([request.signal, invocationSignal]) : request.signal ?? invocationSignal },
            });
            return params.primaryOnly ? keepPrimaryAgentCliLaunch(launch, params.runtimeSpec.binaryName) : launch;
        },
        missingError: request => orderedVariant
            ? createUnavailableSystemToolError(params.definition, request)
            : missingAgentCliError(params.memberLaunch ? null : readMissingChosenAgentProgramMessage(params.runtimeSpec, params.processEnv)),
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
    launch: AgentCliLaunchSpec | null;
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
