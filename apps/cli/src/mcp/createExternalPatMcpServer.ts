import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { getActionSpec, PublicActionIdSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionExecutableFromStandaloneMcp } from '@happier-dev/protocol/actions/actionToolExposure';
import { FilesystemLocalCopyInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { resolveFilesystemTransferCustodyFailure } from '@/session/actions/filesystemTransferCustody';
import { createPatPublicActionMcpExecutor } from '@/session/actions/patPublicActionExecutor';
import type { ReviewCommentAgentActorResolver } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createChangeTitleToolHandler } from '@/agent/tools/happierTools/createChangeTitleToolHandler';
import { listHappierMcpToolNames, registerHappierMcpResources } from '@/mcp/resources/registerHappierMcpResources';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';
import { cacheMcpToolList } from '@/mcp/server/cacheMcpToolList';
import {
  createMcpActionEnablementCoreWithServerFeatureAvailability,
  createMcpActionSettingsProvider,
} from '@/mcp/server/createMcpActionEnablementCore';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function readSessionIdFromToolArgs(args: unknown): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const sessionId = normalizeId((args as Record<string, unknown>).sessionId);
  return sessionId || null;
}

export type ExternalMcpServerParams = Readonly<{
  credentials: StoredCredentials;
  defaultSessionId?: string | null;
  /** Current device Machine identity used by the existing durable approval replay owner. */
  machineId?: string | null;
  defaultSessionWorkspace?: WorkspaceAddressV1 | null;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  /** Exact authenticated Home feature projection captured by the command owner. */
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>;

export function assembleExternalMcpServer(params: Readonly<{
  credentials: StoredCredentials;
  machineId?: string | null;
  defaultSessionWorkspace?: WorkspaceAddressV1 | null;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  actionsSettingsProvider: ReturnType<typeof createMcpActionSettingsProvider>;
  usesApiToken: boolean;
  executor: Readonly<{
    execute: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
  }>;
  getDefaultSessionAddress: () => Readonly<{ serverId: string; sessionId: string }> | null;
  /** The bound Session's admitted Agent identity; absent where this ingress cannot sign one. */
  resolveReviewCommentActor?: ReviewCommentAgentActorResolver;
  onClose?: () => Promise<void>;
}>): Readonly<{ mcp: McpServer; toolNames: string[] }> {
  const toolSurface = 'mcp' as const;
  const actionsSettings = params.actionsSettingsProvider.getActionsSettings();
  const isServerFeatureAvailable = createMcpActionEnablementCoreWithServerFeatureAvailability({
    actionSettingsProvider: params.actionsSettingsProvider,
    surface: toolSurface,
    hasAuthenticatedRuntime: true,
    readServerFeaturesSnapshot: () => params.serverFeaturesSnapshot,
  });
  const readDecision = (id: ActionId) => {
    if (
      (params.usesApiToken && !PublicActionIdSchema.safeParse(id).success)
      || !isActionExecutableFromStandaloneMcp(getActionSpec(id))
    ) {
      return { enabled: false };
    }
    return isServerFeatureAvailable.readDecision?.(id) ?? { enabled: isServerFeatureAvailable(id) };
  };
  const isActionEnabled = Object.assign((id: ActionId) => readDecision(id).enabled, { readDecision });

  const mcp = new McpServer({
    name: 'Happier MCP',
    version: '1.0.0',
  }, { capabilities: { resources: { subscribe: true } } });
  attachDualMcpProtocolBoundary(mcp, {
    serverInfo: { name: 'Happier MCP', version: '1.0.0' },
  });
  cacheMcpToolList(mcp);

  const actionToolBridge = createActionToolExecutorBridge({
    prepareContributedToolInputAtExecution: true,
    executor: params.executor,
    isActionEnabled,
    surface: toolSurface,
    actionsSettings,
    pluginToolCatalog: params.pluginToolCatalog,
    defaultSessionMachineId: params.machineId,
    defaultSessionWorkspace: params.defaultSessionWorkspace,
    resolveSessionListAccess: (defaultSessionId) => (
      params.getDefaultSessionAddress()?.sessionId === defaultSessionId ? 'current_session' : undefined
    ),
    ...(params.resolveReviewCommentActor ? { resolveReviewCommentActor: params.resolveReviewCommentActor } : {}),
  });

  registerHappierMcpResources(mcp, {
    surface: toolSurface,
    isActionEnabled,
    watch: {
      server: mcp,
      execute: actionToolBridge.executeActionByToolName,
      defaultSessionId: params.getDefaultSessionAddress()?.sessionId ?? 'cli-global',
      isEnabled: () => isActionEnabled('wait'),
    },
  });

  const { toolNames } = registerHappierMcpBuiltInTools(mcp, {
    sessionId: 'cli-global',
    sessionWorkspace: params.defaultSessionWorkspace,
    surface: toolSurface,
    actionsSettings,
    pluginToolCatalog: params.pluginToolCatalog,
    resolveSessionId: (toolArgs) => (
      readSessionIdFromToolArgs(toolArgs) ?? params.getDefaultSessionAddress()?.sessionId ?? 'cli-global'
    ),
    deps: {
      changeTitle: createChangeTitleToolHandler({
        executor: params.executor,
        surface: toolSurface,
      }),
      executeActionByToolName: actionToolBridge.executeActionByToolName,
      resolveActionOptions: async (resolverArgs) =>
        await actionToolBridge.resolveActionOptions(
          resolverArgs,
          readSessionIdFromToolArgs(resolverArgs) ?? params.getDefaultSessionAddress()?.sessionId ?? 'cli-global',
        ),
      isActionEnabled: actionToolBridge.isActionEnabled,
    },
  });

  if (params.onClose) {
    const onClose = params.onClose;
    const previousOnClose = mcp.server.onclose;
    mcp.server.onclose = () => {
      void onClose().catch(() => undefined);
      previousOnClose?.();
    };
    const originalClose = mcp.close.bind(mcp);
    mcp.close = async () => {
      try {
        await originalClose();
      } finally {
        await onClose().catch(() => undefined);
      }
    };
  }

  return { mcp, toolNames: listHappierMcpToolNames(toolNames) };
}

/**
 * Lightweight standalone MCP server for API Token (PAT) credentials.
 * Avoids importing the stored-session E2EE/daemon Action executor graph and
 * reuses one `@happier-dev/sdk` client for the lifetime of the server.
 */
export function createExternalPatMcpServer(
  params: ExternalMcpServerParams,
): Readonly<{ mcp: McpServer; toolNames: string[] }> {
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const serverId = configuration.activeServerId;
  const serverIdentityId = params.serverFeaturesSnapshot?.status === 'ready'
    ? normalizeServerIdentityIdCapability(
        params.serverFeaturesSnapshot.features.capabilities.serverIdentity?.serverIdentityId,
      ) ?? null
    : null;
  const actionsSettingsProvider = createMcpActionSettingsProvider({ credentials: params.credentials });
  const normalizedDefaultSessionId = normalizeId(params.defaultSessionId);
  const defaultSessionAddress = normalizedDefaultSessionId
    ? { serverId, sessionId: normalizedDefaultSessionId }
    : null;
  const executorOptions = {
    credentials: params.credentials,
    actionsSettingsProvider,
    serverId,
    serverApiUrl: serverHttpBaseUrl,
    ...(params.machineId ? { machineId: params.machineId } : {}),
    ...(serverIdentityId ? { serverIdentityId } : {}),
  };
  const patExecutor = createPatPublicActionMcpExecutor(executorOptions);

  return assembleExternalMcpServer({
    credentials: params.credentials,
    machineId: params.machineId,
    defaultSessionWorkspace: params.defaultSessionWorkspace,
    pluginToolCatalog: Object.freeze([]),
    serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    actionsSettingsProvider,
    usesApiToken: true,
    executor: {
      execute: async (actionId, input, context) => {
        const custodyFailure = resolveFilesystemTransferCustodyFailure(actionId, context ?? { surface: 'mcp' });
        if (custodyFailure) return custodyFailure;
        if (actionId === 'daemon.filesystem.copy' && !FilesystemLocalCopyInputSchema.safeParse(input).success) {
          // Qualified copy needs the transfer driver to establish concrete custody before dispatch.
          const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
          return await createCliActionExecutorFromCredentials({
            ...executorOptions,
            resolveServerFeaturesSnapshot: async () => {
              if (params.serverFeaturesSnapshot?.status === 'ready') return params.serverFeaturesSnapshot;
              const { fetchServerFeaturesSnapshot } = await import('@/features/serverFeaturesClient');
              return await fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, token: params.credentials.token });
            },
          }).execute(actionId, input, context);
        }
        return await patExecutor.execute(actionId, input, context);
      },
    },
    getDefaultSessionAddress: () => defaultSessionAddress,
    onClose: patExecutor.close,
  });
}
