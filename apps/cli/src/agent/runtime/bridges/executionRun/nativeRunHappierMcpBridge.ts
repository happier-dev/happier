import type { McpServer } from "@/mcp/sdk/server";
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { parsePluginHostActionInvocation } from '@happier-dev/plugin-sdk/actions';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isSessionToolsBootstrapAction } from '@/agent/tools/happierTools/actionToolCatalog';
import { bindSessionToolActions } from '@/mcp/runtime/sessionToolActions';
import { SESSION_MCP_CODE_MODE_CAPABILITY } from '@/mcp/runtime/sessionMcpLocalContext';
import { SKILL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { PluginInvocableActionIdSchema } from '@happier-dev/protocol/actions/pluginActionSurface';
import { actionInputIssueFailure, actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { z } from 'zod/mini';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createHappierActionIngressExecutor } from '@/agent/permissions/happierActionPermission';
import { logger } from '@/ui/logger';
import { resolveHappierMcpServerConfig } from '@/agent/runtime/createHappierMcpBridge';
import { sessionMcpAgentLaunchContextFile } from '@/daemon/agentIsolation/agentLaunchMaterials';
import type { ManagedSessionMcpToolsBridge, SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';
import { createSessionActionSettingsView, createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import type { HostAgentNativeMcpPlacement } from '@/plugins/runtime/invocation/services/exec';

/** Present the Run's existing invocation Actions; the endpoint never grants authority. */
export async function createNativeRunHappierMcpBridge(input: Readonly<{
    services: PluginServices;
    placement: HostAgentNativeMcpPlacement;
    signal: AbortSignal;
    directory: string;
    machineId: string;
    /** The Run these tools belong to, as its host named it. */
    runId: string;
    sessionWorkspace?: WorkspaceAddressV1 | null;
    mcpToolCallIdMetaKey?: string;
    readCodeModeBridge?: () => SessionMcpCustomToolsBridge | undefined;
    executeSkillRead?: (input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    readPermission: Parameters<typeof createHappierActionIngressExecutor>[0]['readPermission'];
    /** The Account settings this Run was admitted with; without them only the Action executor decides. */
    settingsOperation?: SavedSecretOperationContextV1 | null;
    readApprovalProfileSelection?: CreateCliExecutionRunBackendParams['readApprovalProfileSelection'];
}>) {
    const requiredDirectActionIds: readonly ActionId[] | undefined = input.executeSkillRead ? [SKILL_READ_ACTION_ID_V1] : undefined;
    // A Run lists its tools as a Session does: the Account's settings, with the Run's approval profile over them.
    const settingsOperation = input.settingsOperation;
    const readSettingsSnapshot = () => {
        try {
            return settingsOperation?.readSnapshot() ?? null;
        } catch (error) {
            if (!settingsOperation?.settingsWithheld) throw error;
            return null;
        }
    };
    const accountSettings = settingsOperation
        ? createSnapshotActionSettingsProvider(readSettingsSnapshot, settingsOperation) : null;
    const runSettings = accountSettings
        && createSessionActionSettingsView(accountSettings, () => input.readApprovalProfileSelection?.(), 'agent');
    const getActionsSettings = () => readSettingsSnapshot() ? runSettings?.getActionsSettings() ?? null : null;
    if (readSettingsSnapshot() && input.readApprovalProfileSelection?.().approvalProfileId) {
        // Without the person's own profiles the list shows the Account's rows; the executor still reads the profile itself.
        await accountSettings?.prepareApprovalProfiles?.(input.signal).catch(() => {
            input.signal.throwIfAborted();
            logger.debug('[happierMCP] A Run lists its tools without its approval profile');
        });
    }
    const bridge = createActionToolExecutorBridge({
        getActionsSettings,
        executor: createHappierActionIngressExecutor({
          readPermission: input.readPermission,
          callerRunId: input.runId,
          executor: {
            async execute(actionId, rawInput, context) {
                try {
                    if (actionId === SKILL_READ_ACTION_ID_V1 && input.executeSkillRead) {
                        return await input.executeSkillRead(rawInput, context);
                    }
                    if (isSessionToolsBootstrapAction(actionId)) {
                        const tools = input.readCodeModeBridge?.();
                        if (tools) {
                            const deps = bindSessionToolActions({ bridge: tools, execute: bridge.executeActionByToolName });
                            return await createActionExecutor(deps).execute(actionId, rawInput, context);
                        }
                    }
                    // Input refusals use the Action executor's content-free repair envelope,
                    // the answer a Session's Agent gets for the same input; never rejected values.
                    const contribution = parseQualifiedPluginActionId(actionId);
                    if (contribution) {
                        const json = StrictJsonValueSchema.safeParse(rawInput);
                        if (!json.success) return actionInputValidationFailure(json.error);
                        return { ok: true, result: await input.services.actions.execute(contribution,
                            json.data, { signal: context?.signal ?? input.signal }) };
                    }
                    if (!PluginInvocableActionIdSchema.safeParse(actionId).success) {
                        return actionInputIssueFailure({ code: 'unknown_action', path: ['actionId'] });
                    }
                    let request: ReturnType<typeof parsePluginHostActionInvocation>;
                    try {
                        request = parsePluginHostActionInvocation(actionId, rawInput);
                    } catch (error) {
                        if (error instanceof z.core.$ZodError) return actionInputValidationFailure(error);
                        throw error;
                    }
                    return { ok: true, result: await input.services.actions.execute(request.actionId, request.input,
                        { signal: context?.signal ?? input.signal }) };
                } catch (error) {
                    if (!isPluginError(error)) throw error;
                    return { ok: false, errorCode: error.code, error: error.message, details: error.data.details };
                }
            },
          },
        }),
        requiredDirectActionIds, surface: 'agent', defaultSessionMachineId: input.machineId, defaultSessionRootPath: input.directory,
        defaultSessionWorkspace: input.sessionWorkspace,
    });
    const [
        { McpServer: McpServerCtor },
        { registerHappierMcpBuiltInTools },
        { cacheMcpToolList },
        { createManagedMcpNativeRequestServer },
        { createStatelessMcpRequestHandler },
        { registerSessionMcpEndpointSession },
        { serveSessionMcpRelayUpgrade },
    ] = await Promise.all([
        import('@/mcp/sdk/server'),
        import('@/mcp/server/registerHappierMcpBuiltInTools'),
        import('@/mcp/server/cacheMcpToolList'),
        import('@/mcp/runtime/sessionMcpToolsBridge'),
        import('@/mcp/runtime/statelessMcpRequestHandler'),
        import('@/mcp/runtime/sessionMcpHostEndpoint'),
        import('@/mcp/runtime/sessionMcpRelayEndpoint'),
    ]);
    const createServer = (signal: AbortSignal) => {
        const tools = input.readCodeModeBridge?.();
        const codeMode = tools?.codeMode;
        const mcp = new McpServerCtor({ name: 'Happier', version: '1.0.0' }, codeMode ? {
            capabilities: { experimental: { [SESSION_MCP_CODE_MODE_CAPABILITY]: { scriptRunner: codeMode.scriptRunner } } },
        } : undefined);
        if (tools) cacheMcpToolList(mcp, { sessionToolsBridge: tools, executionSignal: signal,
            toolCallIdMetaKey: input.mcpToolCallIdMetaKey });
        registerHappierMcpBuiltInTools(mcp, {
            sessionToolsBootstrap: codeMode?.bootstrap,
            surface: 'agent', getActionsSettings, workingDirectory: input.directory, sessionMachineId: input.machineId,
            sessionWorkspace: input.sessionWorkspace, requiredDirectActionIds,
            deps: {
                ...bridge,
                resolveActionOptions: args => bridge.resolveActionOptions(args, undefined),
                changeTitle: async () => ({ success: false, errorCode: 'session_not_selected' }),
                executeActionByToolName: (name, args, sessionId, options) => bridge.executeActionByToolName(name, args, sessionId,
                    { ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal }),
            },
        });
        return mcp;
    };
    const requests = createStatelessMcpRequestHandler({ signal: input.signal, createServer });
    const prepared = input.placement.kind === 'prepared' ? input.placement : undefined;
    const holderScope = Object.freeze({});
    const retirements: (() => Promise<void>)[] = [];
    const registerRelay = async (createRequestServer: () => McpServer, handleRequest?: typeof requests.handleRequest) => {
        input.signal.throwIfAborted();
        const registration = await registerSessionMcpEndpointSession(prepared?.localTransport, {
            // This Run admits by its registration bearer. It has no Session Agent tree.
            holderScope,
            handleRequest,
            handleUpgrade: (request, socket, head) => serveSessionMcpRelayUpgrade(request, socket, head, {
                // The canonical endpoint already selected this exact registration.
                admit: async () => !input.signal.aborted,
                createRequestServer: async () => createRequestServer(),
                forwardResources: handleRequest ? true : 'read',
                lifetimeSignal: input.signal,
            }),
        });
        retirements.push(registration.retire);
        input.signal.throwIfAborted();
        // A cross-UID endpoint has no daemon context file. Use the context path
        // published by this Run's native launch. The bearer selects the source.
        const relay = prepared ? { localContext: registration.localContext,
            contextFilePath: sessionMcpAgentLaunchContextFile(prepared.runtimeHome) } : registration;
        return { registration, config: resolveHappierMcpServerConfig(relay, prepared?.managedHappierBinaryPath) };
    };
    const dispose = async () => {
        try { await Promise.all(retirements.map(retire => retire())); }
        finally { await requests.dispose(); }
    };
    try {
        const { registration, config } = await registerRelay(() => createServer(input.signal), requests.handleRequest);
        return {
            readContext: () => registration.localContext,
            mcpServer: config,
            async registerManagedRelay(source: string, bridge: ManagedSessionMcpToolsBridge) {
                const relay = await registerRelay(() => createManagedMcpNativeRequestServer({ source, bridge,
                    executionSignal: input.signal, toolCallIdMetaKey: input.mcpToolCallIdMetaKey }));
                return relay.config;
            },
            dispose,
        };
    } catch (error) {
        await dispose().catch(() => undefined);
        throw error;
    }
}
