import { z } from 'zod/mini';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { isOwnSessionReviewCountActionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { loadAdmittedPluginProcessRegistrations } from '@/plugins/runtime/lifecycle/activation/admittedProcessPlugins';
import { createMemberReviewServices } from '../services/memberReviewServices';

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
        const { seed, services } = createMemberReviewServices({
            plugin, requesterAccountId, correlationId, signal, managedTool,
            contribution: { id: localId, qualifiedId: `${pluginId}/actions/${localId}` },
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
