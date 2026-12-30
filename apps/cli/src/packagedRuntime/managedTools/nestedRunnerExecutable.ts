import { basename, delimiter, dirname, isAbsolute, relative } from 'node:path';

import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents/resolution';
import { resolveExecutableCommand, resolveExecutableSearchPath } from '@happier-dev/cli-common/process';
import { PluginError } from '@happier-dev/plugin-sdk';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';

import { buildMemberAgentExecutionPath } from '@/capabilities/installJobs/memberAgentExecutionPath';
import { resolveMemberRunnableAgentCliLaunch, type MemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/memberAgentCliLaunch';
import { buildScopedProcessEnv, mergeProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';

import { resolveAgentCliLaunchSpecForRuntime } from './agentCliLaunchSpec';
import { AGENT_CLI_MISSING_PREVIEW } from './agentCliNotFoundError';
import { readMissingChosenAgentProgramMessage } from './requireAgentCliCommand';

function unavailable(message: string, reason?: string): never {
    const code = SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING;
    throw new PluginError({ code, message, retryable: false, ...(reason ? {
        failureCause: readActionFailureCauseV1({
            phase: 'agent.nested_launch', errorClass: 'PluginError', errorCode: code,
            nativeErrorReason: reason, httpStatus: null,
        }),
    } : {}) });
}

export async function resolveNestedRunnerExecutable(params: Readonly<{
    runtimeSpec: AgentCliRuntimeDescriptor | null | undefined;
    cwd: string;
    hostEnvironment: NodeJS.ProcessEnv;
    childEnvironment: Readonly<Record<string, string>>;
    unsetEnvKeys: readonly string[];
    pathCommand?: string;
    member?: MemberAgentCliLaunchContext;
}>): Promise<Readonly<{ command: string; environment?: Readonly<Record<string, string>> }>> {
    const runtimeSpec = params.runtimeSpec;
    if (!runtimeSpec) return unavailable(AGENT_CLI_MISSING_PREVIEW);
    const launch = params.member
        ? await resolveMemberRunnableAgentCliLaunch({
            agentId: runtimeSpec.id, runtimeSpec, processEnv: params.hostEnvironment, memberLaunch: params.member,
        })
        : resolveAgentCliLaunchSpecForRuntime(runtimeSpec, { processEnv: params.hostEnvironment, cwd: params.cwd });
    if (!launch || !isAbsolute(launch.command)) {
        return unavailable((params.member ? null : readMissingChosenAgentProgramMessage(runtimeSpec, params.hostEnvironment))
            ?? AGENT_CLI_MISSING_PREVIEW);
    }
    if (launch.args.length !== 0) {
        return unavailable('The selected Agent CLI requires launch arguments that this native reviewer cannot pass.',
            'runner_launch_arguments_required');
    }
    if (!params.pathCommand) return { command: launch.command };

    const baseEnv = params.member
        ? { PATH: buildMemberAgentExecutionPath({ HOME: params.member.memberIdentity.home }) }
        : params.hostEnvironment;
    return projectNestedRunnerExecutable(launch.command, params.pathCommand, params.cwd, buildScopedProcessEnv({
        baseEnv, explicitEnv: params.childEnvironment, unsetEnvKeys: params.unsetEnvKeys,
    }));
}

/** Project a command-name lookup for an executable already selected by the host. */
export function projectNestedRunnerExecutable(command: string, pathCommand: string, cwd: string,
    child: NodeJS.ProcessEnv): Readonly<{ command: string; environment: Readonly<Record<string, string>> }> {
    const pathKey = process.platform === 'win32'
        ? Object.keys(child).find(key => key.toLowerCase() === 'path') ?? 'Path'
        : 'PATH';
    const directory = dirname(command);
    // A vendor command name can only represent the exact executable already selected by the host.
    const found = process.platform === 'win32' ? resolveExecutableCommand(pathCommand, {
        cwd, env: mergeProcessEnv({ baseEnv: child, explicitEnv: { [pathKey]: directory } }),
    }) : basename(command) === pathCommand ? command : null;
    if (directory.includes(delimiter) || !found || relative(found, command) !== '') {
        return unavailable('The selected Agent CLI cannot be launched by the command name required by this native reviewer.',
            'runner_command_name_mismatch');
    }
    const path = resolveExecutableSearchPath(child);
    return { command, environment: { [pathKey]: path ? `${directory}${delimiter}${path}` : directory } };
}
