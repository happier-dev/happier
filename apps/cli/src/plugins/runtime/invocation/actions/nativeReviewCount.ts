import { join } from 'node:path';
import { z } from 'zod/mini';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { isOwnSessionReviewCountActionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { loadAdmittedPluginProcessRegistrations } from '@/plugins/runtime/lifecycle/activation/admittedProcessPlugins';
import { createPluginAgentCliReadinessService } from '@/plugins/runtime/context/agents';
import { createPluginExecSystemToolResolver } from '@/plugins/runtime/exec/system/tools/resolveGrant';
import { projectPluginSystemToolContributions } from '@/plugins/runtime/exec/system/tools/definitions';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginInvocationServiceBinding, createPluginInvocationServicesFromDescriptors } from '../services/unavailable';

const requestSchema = z.strictObject({
    input: z.unknown(),
    managedTool: z.optional(z.strictObject({ command: z.string(), args: z.optional(z.array(z.string())) })),
});

// The plugin record comes from the admitted plugin-process loader's private pipe.
export const NativeReviewCountConfigurationSchema = z.strictObject({
    generation: z.number(),
    plugin: z.custom<AdmittedBackgroundServicePlugin>(),
    localId: z.string(),
    requesterAccountId: z.string(),
    correlationId: z.string(),
}).check(z.refine(({ plugin, localId }) => !!plugin?.target?.pluginId
    && isOwnSessionReviewCountActionV1({ pluginId: plugin.target.pluginId, localId })));

export type NativeReviewCountConfiguration = z.infer<typeof NativeReviewCountConfigurationSchema>;

export const NativeReviewCountResultSchema = z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value: z.unknown() }),
    z.strictObject({ ok: z.literal(false), code: z.string(), message: z.string() }),
]);

export async function settleNativeReviewCount(admitted: NativeReviewCountConfiguration, request: unknown, signal: AbortSignal) {
    try { return { ok: true, value: await executeNativeReviewCount(admitted, request, signal) }; }
    catch (error) {
        signal.throwIfAborted();
        if (isPluginError(error)) {
            const message = error.code === 'plugin_exec_system_tool_unavailable'
                ? 'Ask someone with Manage access to install the review tool on this Machine.' : error.message;
            return { ok: false, code: error.code, message };
        }
        return { ok: false, code: 'action_failed', message: 'Review Count failed on this Machine.' };
    }
}

/** Re-enters the captured bundled Count in the process that owns the review's
 * files. The existing handlers own retained reads, temp files and cleanup. */
async function executeNativeReviewCount(
    admitted: NativeReviewCountConfiguration,
    request: unknown,
    signal: AbortSignal,
) {
    const { input, managedTool } = requestSchema.parse(request);
    const { plugin, localId, correlationId, requesterAccountId } = admitted;
    const pluginId = plugin.target.pluginId;
    const loaded = await loadAdmittedPluginProcessRegistrations([plugin], admitted.generation,
        () => { throw new Error('Review Count cannot start an Agent'); });
    try {
        const registration = loaded.targetRegistrations.find(entry => entry.pluginId === pluginId
            && entry.occurrenceId === plugin.occurrenceId
            && entry.registration.family === 'actions' && entry.registration.localId === localId)?.registration;
        if (registration?.family !== 'actions') throw new PluginError({ code: 'action_unavailable' });
        const pluginData = join(resolvePluginStorePaths().storageDir, pluginId, 'fs');
        const seed = {
            plugin: { id: pluginId, version: plugin.target.manifest.version },
            contribution: { id: localId, qualifiedId: `${pluginId}/actions/${localId}` },
            occurrenceId: plugin.occurrenceId, correlationId, signal,
            surface: 'ui' as const, isOccurrenceCurrent: () => !signal.aborted,
            admittedRequesterAccountId: requesterAccountId,
        };
        const declaredTools = createPluginExecSystemToolResolver({
            definitions: projectPluginSystemToolContributions(plugin.target.manifest.contributes.systemTools),
            registerGrant() {},
        });
        const services = createPluginInvocationServicesFromDescriptors(
            seed, createPluginInvocationServiceBinding(plugin.occurrenceId, correlationId), {
                loggerSink: { write(record) { process.stderr.write(`${record.message}\n`); } },
                filesystemRoots: { pluginData, projects: new Map() },
                exec: {
                    executionKind: 'machine_native',
                    agentCli: createPluginAgentCliReadinessService(),
                    systemTools: declaredTools,
                    async resolveExecutable(executable) {
                        if (executable.kind === 'managedDependency' && managedTool) return managedTool;
                        throw new PluginError({ code: 'plugin_managed_dependency_executable_unavailable',
                            message: 'Ask someone with Manage access to install the review tool on this Machine.' });
                    },
                    async resolvePath() { throw new PluginError({ code: 'plugin_fs_unavailable' }); },
                },
            });
        const context: PluginInvocationContext = {
            plugin: seed.plugin, contribution: seed.contribution, surface: seed.surface,
            invocationId: correlationId, invokedAtMs: Date.now(), signal, services,
            requesterAccount: { accountId: requesterAccountId },
        };
        signal.throwIfAborted();
        return await Reflect.apply(registration.value, undefined, [input, context]);
    } finally {
        try { await loaded.dispose(); }
        catch { process.stderr.write('Review Count handler cleanup failed.\n'); }
    }
}
