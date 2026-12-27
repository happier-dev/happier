import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { z } from 'zod/mini';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import type { HappyMcpSessionClient, HappySessionToolRuntimeOptions } from './startHappyServer';
import type { createNativeToolContext } from './nativeSessionToolContext';
import { DaemonPluginToolCatalogUnavailableError } from './pluginToolCatalogError';
import { readCurrentPluginToolCatalog, readMcpToolExecutionSignal } from './sessionMcpToolContext';

const NativeAgentToolCallRequestV1Schema = z.strictObject({
    toolName: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    args: z.unknown(),
    toolCallId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
});

export function registerHappierSessionAgentToolRpc(
    client: HappyMcpSessionClient,
    opts?: HappySessionToolRuntimeOptions,
): void {
    let toolContext: ReturnType<typeof createNativeToolContext> | undefined;
    let cachedExecutor: Readonly<{
        toolInventory: ReturnType<ReturnType<typeof createNativeToolContext>['readToolInventory']>;
        executor: ReturnType<typeof import('./createHappierMcpServer').createHappierMcpToolExecutor>;
    }> | undefined;
    client.rpcHandlerManager.registerHandler(
        SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
        async (raw, requestContext) => {
            const toolExecutionSignal = readMcpToolExecutionSignal(client, requestContext?.signal);
            if (toolExecutionSignal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
            const parsed = NativeAgentToolCallRequestV1Schema.safeParse(raw);
            if (!parsed.success) {
                return {
                    ok: false as const,
                    errorCode: 'invalid_action_input',
                    error: 'invalid_action_input',
                };
            }
            if (!toolContext) {
                const { createNativeToolContext } = await import('./nativeSessionToolContext');
                if (toolExecutionSignal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
                toolContext ??= createNativeToolContext(client, opts);
            }
            const { readToolInventory, actionSettingsProvider, createHappierMcpToolExecutor, requiredDirectActionIds } = toolContext;
            let pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[];
            try {
                pluginToolCatalog = await readCurrentPluginToolCatalog(client, readToolInventory, toolExecutionSignal);
            } catch (error) {
                if (toolExecutionSignal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
                if (!(error instanceof DaemonPluginToolCatalogUnavailableError)) throw error;
                return { ok: false as const, errorCode: error.code, error: error.message };
            }
            const toolInventory = readToolInventory(pluginToolCatalog);
            if (!cachedExecutor || cachedExecutor.toolInventory !== toolInventory) {
                cachedExecutor = {
                    toolInventory,
                    executor: createHappierMcpToolExecutor(client, {
                        ...(opts?.sessionToolsBridge ? { sessionToolsBridge: opts.sessionToolsBridge } : {}),
                        mcpToolCallIdMetaKey: opts?.mcpToolCallIdMetaKey,
                        happierToolsEnabled: opts?.happierToolsEnabled,
                        sessionCredentials: opts?.sessionCredentials ?? opts?.credentials ?? null,
                        credentials: opts?.credentials ?? null,
                        isCredentialCurrent: opts?.isCredentialCurrent,
                        authorityScope: opts?.authorityScope ?? 'account',
                        ...(opts?.sessionList ? { sessionList: opts.sessionList } : {}),
                        ...(opts?.sessionRead ? { sessionRead: opts.sessionRead } : {}),
                        actionsSettingsProvider: actionSettingsProvider,
                        accountSettings: opts?.accountSettings ?? null,
                        getAccountSettings: opts?.getAccountSettings ?? null,
                        pluginToolCatalog,
                        toolInventory,
                        ...(opts?.pluginRuntimeRegistryLease
                            ? { pluginRuntimeRegistryLease: opts.pluginRuntimeRegistryLease }
                            : {}),
                        requiredDirectActionIds,
                        sessionInputVia: 'action',
                    }),
                };
            }
            return await cachedExecutor.executor.executeTool({
                toolName: parsed.data.toolName,
                args: parsed.data.args,
                ...(parsed.data.toolCallId ? { toolCallId: parsed.data.toolCallId } : {}),
                ...(toolExecutionSignal ? { signal: toolExecutionSignal } : {}),
            });
        },
    );
}
