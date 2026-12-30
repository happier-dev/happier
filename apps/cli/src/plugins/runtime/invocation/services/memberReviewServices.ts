import { join } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginAgentCliReadinessService } from '@/plugins/runtime/context/agents';
import { projectPluginSystemToolContributions } from '@/plugins/runtime/exec/system/tools/definitions';
import { createPluginExecSystemToolResolver } from '@/plugins/runtime/exec/system/tools/resolveGrant';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginInvocationServiceBinding, createPluginInvocationServicesFromDescriptors } from './unavailable';
import type { ResolvedPluginExecutable } from './exec';

export type MemberReviewTool = Pick<ResolvedPluginExecutable, 'command' | 'args' | 'env'>;

/** Both review entry points use the store and process of the executing UID. */
export function createMemberReviewServices(input: Readonly<{
    plugin: AdmittedBackgroundServicePlugin;
    contribution: { id: string; qualifiedId: string };
    requesterAccountId: string;
    correlationId: string;
    signal: AbortSignal;
    workspace?: string;
    managedTool?: MemberReviewTool;
}>) {
    const { plugin, contribution, signal } = input;
    const { pluginId, manifest } = plugin.target;
    const seed = {
        plugin: { id: pluginId, version: manifest.version },
        contribution,
        occurrenceId: plugin.occurrenceId,
        correlationId: input.correlationId,
        surface: input.workspace === undefined ? 'ui' as const : 'agent' as const,
        signal,
        isOccurrenceCurrent: () => !signal.aborted,
        admittedRequesterAccountId: input.requesterAccountId,
    };
    const services = createPluginInvocationServicesFromDescriptors(
        seed, createPluginInvocationServiceBinding(plugin.occurrenceId, input.correlationId), {
            loggerSink: { write(record) { process.stderr.write(`${record.message}\n`); } },
            filesystemRoots: {
                pluginData: join(resolvePluginStorePaths().storageDir, pluginId, 'fs'),
                workspace: input.workspace,
                projects: new Map(),
            },
            exec: {
                executionKind: 'machine_native',
                agentCli: createPluginAgentCliReadinessService(),
                systemTools: createPluginExecSystemToolResolver({
                    definitions: projectPluginSystemToolContributions(manifest.contributes.systemTools),
                    registerGrant() {},
                }),
                async resolveExecutable(executable) {
                    if (executable.kind === 'managedDependency' && input.managedTool
                        && manifest.contributes.managedDependencies.some(dependency => dependency.id === executable.id)) {
                        return input.managedTool;
                    }
                    throw new PluginError({ code: 'plugin_managed_dependency_executable_unavailable',
                        message: 'Ask someone with Manage access to install the review tool on this Machine.' });
                },
                async resolvePath() { throw new PluginError({ code: 'plugin_fs_unavailable' }); },
            },
        });
    return { seed, services };
}
