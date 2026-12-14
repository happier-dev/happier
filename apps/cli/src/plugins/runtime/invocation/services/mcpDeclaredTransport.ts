import { randomUUID } from 'node:crypto';

import type {
    GetPromptResult,
    ListPromptsResult,
    ListResourcesResult,
    ListResourceTemplatesResult,
    PromptMessage,
    ReadResourceResult,
    Resource,
    ResourceTemplate,
} from '@modelcontextprotocol/sdk/types.js';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type {
    McpAnnotations as PluginMcpAnnotations,
    McpClient as PluginMcpClient,
    McpGetPromptResult as PluginMcpGetPromptResult,
    McpIcon as PluginMcpIcon,
    McpPrompt as PluginMcpPrompt,
    McpPromptContent as PluginMcpPromptContent,
    McpPromptPage as PluginMcpPromptPage,
    McpReadResourceResult as PluginMcpReadResourceResult,
    McpResource as PluginMcpResource,
    McpResourcePage as PluginMcpResourcePage,
    McpResourceTemplate as PluginMcpResourceTemplate,
    McpResourceTemplatePage as PluginMcpResourceTemplatePage,
    McpTool as PluginMcpTool,
} from '@happier-dev/plugin-sdk/mcp';
import { PluginError } from '@happier-dev/plugin-sdk';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { logger } from '@/ui/logger';
import {
    createInteractionTransientRequesterForInvocation,
    createPluginInteractionsService,
} from './interactions';
import type { DeclaredTransportConnector } from './mcp';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import { prepareHostMcpStdioTransport, type PreparedMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';

type ResolvedMcpExecutable = Readonly<{
    command: string;
    args?: readonly string[];
    env?: Readonly<Record<string, string>>;
    release?: () => void;
}>;

type McpResourceSubscriptionRecord = {
    readonly listener: (event: Readonly<{ uri: string }>) => void | Promise<void>;
    chain: Promise<void>;
    disposed: boolean;
    disposePromise: Promise<void> | null;
    dispose(): Promise<void>;
};

function toJsonValue(value: unknown): JsonValue {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) {
        throw new PluginError({ code: 'plugin_mcp_result_invalid', message: 'MCP result is not JSON serializable' });
    }
    return JSON.parse(encoded) as JsonValue;
}

function optionalJson(value: unknown): JsonValue | undefined {
    return value === undefined ? undefined : toJsonValue(value);
}

function projectAnnotations(value: Resource['annotations']): PluginMcpAnnotations | undefined {
    if (value === undefined) return undefined;
    return Object.freeze({
        ...(value.audience === undefined ? {} : { audience: Object.freeze([...value.audience]) }),
        ...(value.priority === undefined ? {} : { priority: value.priority }),
        ...(value.lastModified === undefined ? {} : { lastModified: value.lastModified }),
    });
}

function projectIcons(value: Resource['icons']): readonly PluginMcpIcon[] | undefined {
    return value === undefined ? undefined : Object.freeze(value.map((icon) => Object.freeze({
        src: icon.src,
        ...(icon.mimeType === undefined ? {} : { mimeType: icon.mimeType }),
        ...(icon.sizes === undefined ? {} : { sizes: Object.freeze([...icon.sizes]) }),
        ...(icon.theme === undefined ? {} : { theme: icon.theme }),
    })));
}

function projectResource(value: Resource): PluginMcpResource {
    const meta = optionalJson(value._meta);
    const annotations = projectAnnotations(value.annotations);
    const icons = projectIcons(value.icons);
    return Object.freeze({
        uri: value.uri,
        name: value.name,
        ...(value.title === undefined ? {} : { title: value.title }),
        ...(value.description === undefined ? {} : { description: value.description }),
        ...(value.mimeType === undefined ? {} : { mimeType: value.mimeType }),
        ...(annotations === undefined ? {} : { annotations }),
        ...(icons === undefined ? {} : { icons }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectResourceTemplate(value: ResourceTemplate): PluginMcpResourceTemplate {
    const meta = optionalJson(value._meta);
    const annotations = projectAnnotations(value.annotations);
    const icons = projectIcons(value.icons);
    return Object.freeze({
        uriTemplate: value.uriTemplate,
        name: value.name,
        ...(value.title === undefined ? {} : { title: value.title }),
        ...(value.description === undefined ? {} : { description: value.description }),
        ...(value.mimeType === undefined ? {} : { mimeType: value.mimeType }),
        ...(annotations === undefined ? {} : { annotations }),
        ...(icons === undefined ? {} : { icons }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectResourceContents(value: ReadResourceResult['contents'][number]): PluginMcpReadResourceResult['contents'][number] {
    const meta = optionalJson(value._meta);
    const common = {
        uri: value.uri,
        ...(value.mimeType === undefined ? {} : { mimeType: value.mimeType }),
        ...(meta === undefined ? {} : { _meta: meta }),
    };
    return 'text' in value
        ? Object.freeze({ ...common, text: value.text })
        : Object.freeze({ ...common, blob: value.blob });
}

function projectResourcePage(value: ListResourcesResult): PluginMcpResourcePage {
    const meta = optionalJson(value._meta);
    return Object.freeze({
        items: Object.freeze(value.resources.map(projectResource)),
        ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectResourceTemplatePage(value: ListResourceTemplatesResult): PluginMcpResourceTemplatePage {
    const meta = optionalJson(value._meta);
    return Object.freeze({
        items: Object.freeze(value.resourceTemplates.map(projectResourceTemplate)),
        ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectReadResourceResult(value: ReadResourceResult): PluginMcpReadResourceResult {
    const meta = optionalJson(value._meta);
    return Object.freeze({
        contents: Object.freeze(value.contents.map(projectResourceContents)),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectPrompt(value: ListPromptsResult['prompts'][number]): PluginMcpPrompt {
    const meta = optionalJson(value._meta);
    const icons = projectIcons(value.icons);
    return Object.freeze({
        name: value.name,
        ...(value.title === undefined ? {} : { title: value.title }),
        ...(value.description === undefined ? {} : { description: value.description }),
        ...(value.arguments === undefined ? {} : {
            arguments: Object.freeze(value.arguments.map((argument) => Object.freeze({
                name: argument.name,
                ...(argument.description === undefined ? {} : { description: argument.description }),
                ...(argument.required === undefined ? {} : { required: argument.required }),
            }))),
        }),
        ...(icons === undefined ? {} : { icons }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectPromptContent(value: PromptMessage['content']): PluginMcpPromptContent {
    if (value.type === 'resource_link') {
        return Object.freeze({ type: 'resource_link', ...projectResource(value) });
    }
    const meta = optionalJson(value._meta);
    const annotations = projectAnnotations(value.annotations);
    if (value.type === 'text') {
        return Object.freeze({
            type: 'text', text: value.text,
            ...(annotations === undefined ? {} : { annotations }),
            ...(meta === undefined ? {} : { _meta: meta }),
        });
    }
    if (value.type === 'image' || value.type === 'audio') {
        return Object.freeze({
            type: value.type, data: value.data, mimeType: value.mimeType,
            ...(annotations === undefined ? {} : { annotations }),
            ...(meta === undefined ? {} : { _meta: meta }),
        });
    }
    return Object.freeze({
        type: 'resource', resource: projectResourceContents(value.resource),
        ...(annotations === undefined ? {} : { annotations }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectPromptPage(value: ListPromptsResult): PluginMcpPromptPage {
    const meta = optionalJson(value._meta);
    return Object.freeze({
        items: Object.freeze(value.prompts.map(projectPrompt)),
        ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function projectGetPromptResult(value: GetPromptResult): PluginMcpGetPromptResult {
    const meta = optionalJson(value._meta);
    return Object.freeze({
        ...(value.description === undefined ? {} : { description: value.description }),
        messages: Object.freeze(value.messages.map((message) => Object.freeze({
            role: message.role,
            content: projectPromptContent(message.content),
        }))),
        ...(meta === undefined ? {} : { _meta: meta }),
    });
}

function composeSignals(...signals: readonly (AbortSignal | undefined)[]): AbortSignal | undefined {
    const distinct = [...new Set(signals.filter((value): value is AbortSignal => value !== undefined))];
    if (distinct.length === 0) return undefined;
    if (distinct.length === 1) return distinct[0];
    return AbortSignal.any(distinct);
}

export function createStableDeclaredMcpTransportConnector(params?: Readonly<{
    resolveExecutable(
        executable: ManagedExecutableRef,
        pluginId: string,
    ): Promise<ResolvedMcpExecutable>;
}>): DeclaredTransportConnector {
    return async ({ declaration, elicitation, seed, signal }): Promise<PluginMcpClient> => {
        if (declaration.definition.kind !== 'static') {
            throw new PluginError({ code: 'plugin_mcp_transport_unavailable', message: 'Declared MCP transport is unavailable' });
        }
        const assertCurrent = () => {
            seed.signal.throwIfAborted();
            signal?.throwIfAborted();
            if (!seed.isOccurrenceCurrent()) {
                throw new PluginError({ code: 'plugin_mcp_generation_retired', message: 'Plugin occurrenceId is no longer current' });
            }
        };
        assertCurrent();
        const [
            { Client }, { createOutboundMcpHttpTransport }, { createOutboundMcpStdioTransport },
            { ElicitRequestSchema, ResourceUpdatedNotificationSchema },
            { McpSubscriptionUpdatedNotificationSchema },
            { mcpElicitationFormContent, mcpElicitationFormRequest },
        ] = await Promise.all([
            import('@modelcontextprotocol/sdk/client/index.js'),
            import('@/mcp/bridges/outboundMcpHttpTransport'),
            import('@/mcp/bridges/outboundMcpTransport'),
            import('@modelcontextprotocol/sdk/types.js'),
            import('@happier-dev/protocol/mcp/protocol2026V1'),
            import('./mcpElicitationForm'),
        ]);
        assertCurrent();
        const transportDefinition = declaration.definition.transport;
        const lifetimeSignal = composeSignals(seed.signal, signal);
        const clientInfo = { name: 'happier-plugin-mcp', version: '1.0.0' };
        const capabilities = elicitation.mode === 'hostMediated' ? { elicitation: { form: {} } } : {};
        const peer = { clientInfo, capabilities, signal: lifetimeSignal };
        let preparedStdio: PreparedMcpStdioTransport | undefined;
        let releaseExecutable: (() => void) | null = null;
        const release = () => {
            const current = releaseExecutable;
            releaseExecutable = null;
            current?.();
        };
        const transport = await (async () => {
            if (transportDefinition.kind === 'http') {
                return createOutboundMcpHttpTransport(new URL(transportDefinition.url), peer);
            }
            if (transportDefinition.kind !== 'stdio' || !params?.resolveExecutable || !declaration.pluginId) {
                throw new PluginError({ code: 'plugin_mcp_transport_unavailable', message: 'Declared MCP transport is unavailable' });
            }
            const executable = await params.resolveExecutable(
                transportDefinition.executable,
                declaration.pluginId,
            );
            releaseExecutable = executable.release ?? null;
            try {
                preparedStdio = await prepareHostMcpStdioTransport({
                    command: executable.command,
                    args: [...(executable.args ?? []), ...(transportDefinition.args ?? [])],
                    environment: executable.env ?? {}, signal: lifetimeSignal,
                });
                preparedStdio.stderr?.resume();
                return createOutboundMcpStdioTransport(preparedStdio.transport, peer);
            } catch (error) {
                release();
                throw error;
            }
        })();
        const client = new Client(clientInfo, { capabilities });
        const close = async () => {
            try { await client.close(); }
            finally {
                try { await preparedStdio?.transport.close(); }
                finally { release(); }
            }
        };
        const subscriptions = new Map<string, {
            ready: Promise<void>;
            listeners: Set<McpResourceSubscriptionRecord>;
        }>();
        client.onclose = () => {
            for (const watch of subscriptions.values()) {
                for (const subscription of watch.listeners) {
                    subscription.disposed = true;
                    subscription.disposePromise ??= Promise.resolve();
                }
            }
            subscriptions.clear();
        };
        const dispatchSubscriptionUpdate = async (uri: string) => {
            await Promise.all([...(subscriptions.get(uri)?.listeners ?? [])].flatMap((subscription) => {
                if (subscription.disposed) return [];
                subscription.chain = subscription.chain.then(async () => {
                    if (!subscription.disposed) {
                        await subscription.listener(Object.freeze({ uri }));
                    }
                }).catch(() => {
                    process.emitWarning('MCP resource subscription listener failed', {
                        code: 'HAPPIER_MCP_RESOURCE_LISTENER_FAILED',
                    });
                });
                return [subscription.chain];
            }));
        };
        client.setNotificationHandler(ResourceUpdatedNotificationSchema, async (notification) => {
            await dispatchSubscriptionUpdate(notification.params.uri);
        });
        client.setNotificationHandler(McpSubscriptionUpdatedNotificationSchema, async (notification) => {
            await dispatchSubscriptionUpdate(notification.params.uri);
        });
        if (elicitation.mode === 'hostMediated') {
            const interactions = createPluginInteractionsService({
                currentSession: seed.currentSession ?? null,
                signal: lifetimeSignal ?? seed.signal,
                isOccurrenceCurrent: seed.isOccurrenceCurrent,
                ...(seed.readActiveTurnAdmissionWitness
                    ? { readActiveTurnAdmissionWitness: seed.readActiveTurnAdmissionWitness }
                    : {}),
                ...(seed.currentSession
                    ? { requester: createInteractionTransientRequesterForInvocation(seed) }
                    : {}),
                permissionOwner: Object.freeze({
                    kind: 'plugin',
                    pluginId: seed.plugin.id,
                    runtimeId: seed.contribution.qualifiedId,
                }),
            });
            client.setRequestHandler(ElicitRequestSchema, async (request, extra) => {
                if (request.params.mode === 'url') return { action: 'decline' as const };
                const requestSignal = composeSignals(lifetimeSignal, extra?.signal);
                if (requestSignal?.aborted || !seed.isOccurrenceCurrent()) return { action: 'cancel' as const };
                try {
                    const interaction = mcpElicitationFormRequest(request.params.requestedSchema, request.params.message);
                    if (interaction.kind === 'confirmation') {
                        const result = await interactions.confirm(interaction, {
                            ...(requestSignal ? { signal: requestSignal } : {}),
                        });
                        if (requestSignal?.aborted || !seed.isOccurrenceCurrent()) return { action: 'cancel' as const };
                        return result.status === 'approved'
                            ? { action: 'accept' as const, content: {} }
                            : result.status === 'declined'
                                ? { action: 'decline' as const }
                                : { action: 'cancel' as const };
                    }
                    const result = await interactions.askQuestions(interaction, {
                        ...(requestSignal ? { signal: requestSignal } : {}),
                    });
                    if (
                        result.status !== 'answered'
                        || requestSignal?.aborted
                        || !seed.isOccurrenceCurrent()
                    ) return { action: 'cancel' as const };
                    return {
                        action: 'accept' as const,
                        content: mcpElicitationFormContent(request.params.requestedSchema, result.answers),
                    };
                } catch (error) {
                    if (requestSignal?.aborted || lifetimeSignal?.aborted || !seed.isOccurrenceCurrent()) {
                        return { action: 'cancel' as const };
                    }
                    throw error;
                }
            });
        }
        try {
            assertCurrent();
            await client.connect(transport, lifetimeSignal ? { signal: lifetimeSignal } : undefined);
        } catch (error) {
            await close().catch(() => {});
            throw error;
        }
        let connectionDisposePromise: Promise<void> | null = null;
        return Object.freeze({
            async listTools(options: Readonly<{
                cursor?: string;
                limit?: number;
                signal?: AbortSignal;
            }> = {}) {
                const result = await client.listTools(
                    options.cursor === undefined ? undefined : { cursor: options.cursor },
                    options.signal ? { signal: options.signal } : undefined,
                );
                return Object.freeze({
                    items: Object.freeze(result.tools.map((tool): PluginMcpTool => Object.freeze({
                        name: tool.name,
                        ...(tool.description === undefined ? {} : { description: tool.description }),
                        inputSchema: toJsonValue(tool.inputSchema) as PluginMcpTool['inputSchema'],
                        ...(tool.outputSchema === undefined ? {} : {
                            outputSchema: toJsonValue(tool.outputSchema) as PluginMcpTool['outputSchema'],
                        }),
                    }))),
                    ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
                });
            },
            async callTool(
                name: string,
                input: JsonValue,
                options: Readonly<{ signal?: AbortSignal }> = {},
            ) {
                return toJsonValue(await client.callTool(
                    { name, arguments: input as Readonly<Record<string, unknown>> },
                    undefined,
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            async listResources(options: Readonly<{ cursor?: string; signal?: AbortSignal }> = {}) {
                return projectResourcePage(await client.listResources(
                    options.cursor === undefined ? undefined : { cursor: options.cursor },
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            async listResourceTemplates(options: Readonly<{ cursor?: string; signal?: AbortSignal }> = {}) {
                return projectResourceTemplatePage(await client.listResourceTemplates(
                    options.cursor === undefined ? undefined : { cursor: options.cursor },
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            async readResource(uri: string, options: Readonly<{ signal?: AbortSignal }> = {}) {
                return projectReadResourceResult(await client.readResource(
                    { uri },
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            async subscribeResource(
                uri: string,
                listener: (event: Readonly<{ uri: string }>) => void | Promise<void>,
                options: Readonly<{ signal?: AbortSignal }> = {},
            ) {
                let watch = subscriptions.get(uri);
                if (!watch) {
                    watch = {
                        ready: client.subscribeResource({ uri }).then(() => {}),
                        listeners: new Set(),
                    };
                    subscriptions.set(uri, watch);
                }
                const currentWatch = watch;
                const subscription: McpResourceSubscriptionRecord = {
                    listener,
                    chain: Promise.resolve(),
                    disposed: false,
                    disposePromise: null,
                    dispose() {
                        if (subscription.disposePromise !== null) return subscription.disposePromise;
                        subscription.disposed = true;
                        options.signal?.removeEventListener('abort', onAbort);
                        currentWatch.listeners.delete(subscription);
                        if (currentWatch.listeners.size === 0) {
                            subscriptions.delete(uri);
                            subscription.disposePromise = client.unsubscribeResource({ uri }).then(() => {});
                        } else {
                            subscription.disposePromise = Promise.resolve();
                        }
                        return subscription.disposePromise;
                    },
                };
                const onAbort = () => {
                    void subscription.dispose().catch((error: unknown) => {
                        logger.debug('[MCP] Failed to release resource listener', error);
                    });
                };
                currentWatch.listeners.add(subscription);
                options.signal?.addEventListener('abort', onAbort, { once: true });
                try {
                    await raceWithAbort(currentWatch.ready, options.signal);
                } catch (error) {
                    // Report cleanup separately; a peer acknowledgement cannot hold the caller's abort open.
                    if (!subscription.disposed) onAbort();
                    throw error;
                }
                return Object.freeze({ dispose: subscription.dispose });
            },
            async listPrompts(options: Readonly<{ cursor?: string; signal?: AbortSignal }> = {}) {
                return projectPromptPage(await client.listPrompts(
                    options.cursor === undefined ? undefined : { cursor: options.cursor },
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            async getPrompt(
                name: string,
                args?: Readonly<Record<string, string>>,
                options: Readonly<{ signal?: AbortSignal }> = {},
            ) {
                return projectGetPromptResult(await client.getPrompt(
                    { name, ...(args === undefined ? {} : { arguments: args }) },
                    options.signal ? { signal: options.signal } : undefined,
                ));
            },
            dispose() {
                if (connectionDisposePromise !== null) return connectionDisposePromise;
                connectionDisposePromise = (async () => {
                    try {
                        await Promise.allSettled([...subscriptions.values()].flatMap((watch) =>
                            [...watch.listeners].map((subscription) => subscription.dispose())));
                    } finally {
                        await close();
                    }
                })();
                return connectionDisposePromise;
            },
        });
    };
}
