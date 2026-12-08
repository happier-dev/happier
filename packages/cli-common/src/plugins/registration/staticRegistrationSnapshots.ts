import type { PluginWorkItemsResolveRequestV1, PluginWorkItemsFindLinkedRequestV1, PluginWorkItemsWatchRequestV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';

type WorkItemsProtocolModule = typeof import('@happier-dev/protocol/plugins/contributions/workItems');

let workItemsProtocolPromise: Promise<WorkItemsProtocolModule> | undefined;
function loadWorkItemsProtocol(): Promise<WorkItemsProtocolModule> {
    return (workItemsProtocolPromise ??= import('@happier-dev/protocol/plugins/contributions/workItems').catch(error => {
        workItemsProtocolPromise = undefined;
        throw error;
    }));
}

let watchRequestSchema: z.ZodMiniType<PluginWorkItemsWatchRequestV1> | undefined;
function getWorkItemsWatchRequestSchema(): z.ZodMiniType<PluginWorkItemsWatchRequestV1> {
    if (!watchRequestSchema) {
        const itemId = z.string().check(z.minLength(1));
        watchRequestSchema = z.readonly(z.strictObject({
            serverId: itemId,
            itemIds: z.readonly(z.array(itemId)),
            sessionIds: z.optional(z.readonly(z.array(itemId))),
        })) as z.ZodMiniType<PluginWorkItemsWatchRequestV1>;
    }
    return watchRequestSchema;
}

/** Trusted executable callbacks keep their receiver; Protocol owns result identities. */
export function normalizeWorkItemsRuntime(value: unknown) {
    // Registration accepts trusted plugin code; restore its executable shape
    // here while validating the data crossing the WorkItems protocol boundary.
    const receiver = value as {
        resolve(request: PluginWorkItemsResolveRequestV1, context: unknown): unknown;
        findLinked?(request: PluginWorkItemsFindLinkedRequestV1, context: unknown): unknown;
        watch?(request: PluginWorkItemsWatchRequestV1, onChange: () => void, context: unknown): unknown;
    };
    return {
        async resolve(request: unknown, context: unknown) {
            const { PluginWorkItemsResolveRequestV1Schema, PluginWorkItemsResolveResultV1Schema } = await loadWorkItemsProtocol();
            const input = PluginWorkItemsResolveRequestV1Schema.parse(request);
            const result = PluginWorkItemsResolveResultV1Schema.parse(await receiver.resolve(input, context));
            const ids = new Set(input.itemIds);
            if (Object.keys(result).some(id => !ids.has(id))) {
                throw new TypeError('Work item resolver returned an unrequested item');
            }
            return Object.freeze(Object.fromEntries(input.itemIds.map(id => [id, Object.hasOwn(result, id) ? result[id]! : null])));
        },
        ...(receiver.findLinked ? { async findLinked(request: unknown, context: unknown) {
            const { PluginWorkItemsFindLinkedRequestV1Schema, PluginWorkItemsFindLinkedResultV1Schema } = await loadWorkItemsProtocol();
            return PluginWorkItemsFindLinkedResultV1Schema.parse(await receiver.findLinked!(PluginWorkItemsFindLinkedRequestV1Schema.parse(request), context));
        } } : {}),
        ...(receiver.watch ? { watch(request: unknown, onChange: () => void, context: unknown) {
            const cleanup = receiver.watch!(getWorkItemsWatchRequestSchema().parse(request), onChange, context);
            if (typeof cleanup !== 'function') throw new TypeError('Work items runtime.watch must return cleanup');
            return cleanup;
        } } : {}),
    };
}
