import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1'
import type { HappyMcpSessionClient, HappyMcpServerStartupPhase } from '@/mcp/startHappyServer'
import { resolveAgentSessionHolderExecutablePath } from '@/subprocess/supervision/sessionHolder'
import { readSessionTargetPlacement, resolveSessionAgentMcpContextFile } from '@/subprocess/supervision/sessionTargetRelay'
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope'
import { agentSessionMcpStreamableHttp } from '@happier-dev/plugin-sdk/agents/runtime'
import type { McpServerConfig } from '@/agent'
import { configuration } from '@/configuration'
import type { StoredCredentials } from '@/persistence'
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider'
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller'
import { SESSION_MCP_CONTEXT_FILE_ENV, SessionMcpUnavailableError, supportsSessionMcpLocalTransport, type SessionMcpLocalContext, type SessionMcpLocalTransportOptions } from '@/mcp/runtime/sessionMcpLocalTransport'
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_REGISTRATION_ENV, sessionMcpRegistrationId } from '@/mcp/runtime/sessionMcpLocalContext'
import type { SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge'
import type { SessionMcpStreamableHttpContext } from '@/mcp/runtime/sessionMcpHostEndpoint'
import type { startHappyServer } from '@/mcp/startHappyServer'
import type {
  AccountSettings,
  ActionId,
  ActionExecutorDeps,
  SessionRunPromptReadActionIdV1,
} from '@happier-dev/protocol'

/**
 * Stdio clients launch the shipped holder's native relay to the Session's endpoint.
 * HTTP-capable clients can use an existing authenticated loopback registration directly.
 */
export function resolveHappierMcpServerConfig(
  server: Readonly<{
    localContext?: SessionMcpLocalContext
    contextFilePath?: string
    streamableHttpContext?: SessionMcpStreamableHttpContext
  }>,
  managedHappierBinaryPath?: string,
): McpServerConfig {
  if (!server.localContext) throw new SessionMcpUnavailableError()
  // An isolated Agent's context file is placed by its launch materialization (`resolveRunnerMcpServers`).
  // The relay's bearer selects its registration when a Session and its Runs share a Unix socket;
  // Windows loopback also requires it. It rides only this MCP client config (never the context file or the Agent env).
  // In a placed Session the relay uses the context of the holder it runs under in the target, which
  // admits by that holder's own Agent-tree proof; this Machine's bearer never crosses.
  const contextFilePath = resolveSessionAgentMcpContextFile(server.contextFilePath)
  const placed = readSessionTargetPlacement(sessionProcessEnvironment()) !== null
  const relayEnvironment: Readonly<Record<string, string>> = placed ? {
    [SESSION_MCP_REGISTRATION_ENV]: sessionMcpRegistrationId(server.localContext),
  } : {
    ...(contextFilePath ? { [SESSION_MCP_CONTEXT_FILE_ENV]: contextFilePath } : {}),
    [SESSION_MCP_BEARER_ENV]: server.localContext.bearerToken,
  }
  const endpoint = placed ? undefined : server.streamableHttpContext
  return { command: resolveAgentSessionHolderExecutablePath(managedHappierBinaryPath), args: ['mcp-relay'],
    env: relayEnvironment,
    ...(endpoint ? { [agentSessionMcpStreamableHttp]: {
      url: endpoint.url, authorization: `Bearer ${endpoint.bearerToken}`,
    } } : {}),
  }
}

type HappierMcpBridgeOptions = {
  localTransport?: SessionMcpLocalTransportOptions
  managedNativeMcp?: boolean
  managedNativeOnly?: boolean
  managedHappierBinaryPath?: string
  sessionMetadata?: unknown
  sessionToolsBridge?: SessionMcpCustomToolsBridge
  commandMode?: 'direct-script' | 'current-process'
  mcpToolCallIdMetaKey?: string
  sessionCredentials?: StoredCredentials | null
  credentials?: StoredCredentials | null
  isCredentialCurrent?: () => boolean | Promise<boolean>
  authorityScope?: 'account' | 'session'
  sessionList?: ActionExecutorDeps['sessionList']
  sessionRead?: ActionExecutorDeps['sessionRead']
  accountSettings?: AccountSettings | null
  getAccountSettings?: (() => AccountSettings | null) | null
  actionsSettingsProvider?: RuntimeActionSettingsProvider
  savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1
  requiredDirectActionIds?: readonly ActionId[]
  pluginRuntimeRegistryLease?: PluginRuntimeRegistryLease
  onStartupPhase?: (phase: 'module_load' | HappyMcpServerStartupPhase, startedAt: number) => void
}

type ManagedRelayRegistration = Awaited<ReturnType<typeof startHappyServer>>['registerManagedRelay'];

export async function createHappierMcpBridge(
  session: HappyMcpSessionClient,
  opts: HappierMcpBridgeOptions = {},
): Promise<{
  happierMcpServer: {
    url: string
    localContext?: SessionMcpLocalContext
    contextFilePath?: string
    supportedSessionReadActions: readonly SessionRunPromptReadActionIdV1[]
    readToolNames: (signal?: AbortSignal) => Promise<readonly string[]>
    registerManagedRelay?: ManagedRelayRegistration
    stop: () => Promise<void>
  }
  mcpServers: Record<string, McpServerConfig>
}> {
  return createHappierMcpBridgeWithOptions(session, opts)
}

export async function createHappierMcpBridgeWithOptions(
  session: HappyMcpSessionClient,
  opts: HappierMcpBridgeOptions = {},
): Promise<{
  happierMcpServer: {
    url: string
    localContext?: SessionMcpLocalContext
    contextFilePath?: string
    supportedSessionReadActions: readonly SessionRunPromptReadActionIdV1[]
    readToolNames: (signal?: AbortSignal) => Promise<readonly string[]>
    registerManagedRelay?: ManagedRelayRegistration
    stop: () => Promise<void>
  }
  mcpServers: Record<string, McpServerConfig>
}> {
  const happierToolsEnabled = !opts.managedNativeOnly && isSessionHappierToolsEnabled(opts.sessionMetadata ?? session.getMetadataSnapshot?.())
  if (!happierToolsEnabled && !opts.localTransport && !opts.managedNativeMcp) {
    return { happierMcpServer: { url: '', supportedSessionReadActions: [],
      readToolNames: async () => [], stop: async () => {} }, mcpServers: {} }
  }
  const moduleLoadStartedAt = performance.now()
  const { startHappyServer } = await import('@/mcp/startHappyServer').finally(() => {
    opts.onStartupPhase?.('module_load', moduleLoadStartedAt)
  })
  const happierMcpServer = await startHappyServer(session, {
    happierToolsEnabled,
    managedNativeOnly: opts.managedNativeMcp && !happierToolsEnabled && !opts.localTransport,
    onStartupPhase: opts.onStartupPhase,
    ...(opts.sessionToolsBridge ? { sessionToolsBridge: opts.sessionToolsBridge } : {}),
    ...(opts.localTransport ? { localTransport: opts.localTransport }
      : supportsSessionMcpLocalTransport() && process.getuid ? { localTransport: { agentUid: process.getuid() } } : {}),
    // Another Agent user on this computer keeps to its own socket.
    ...(configuration.claudeMcpDirectHttpEnabled && !opts.localTransport ? { offerAddress: true } : {}),
    mcpToolCallIdMetaKey: opts.mcpToolCallIdMetaKey,
    sessionCredentials: opts.sessionCredentials ?? opts.credentials ?? null,
    credentials: opts.credentials ?? null,
    isCredentialCurrent: opts.isCredentialCurrent,
    savedSecretOperationContext: opts.savedSecretOperationContext,
    authorityScope: opts.authorityScope ?? 'account',
    ...(opts.sessionList ? { sessionList: opts.sessionList } : {}),
    ...(opts.sessionRead ? { sessionRead: opts.sessionRead } : {}),
    accountSettings: opts.accountSettings ?? null,
    getAccountSettings: opts.getAccountSettings ?? null,
    ...(opts.actionsSettingsProvider
      ? { actionsSettingsProvider: opts.actionsSettingsProvider }
      : {}),
    ...(opts.requiredDirectActionIds
      ? { requiredDirectActionIds: opts.requiredDirectActionIds }
      : {}),
    ...(opts.pluginRuntimeRegistryLease
      ? { pluginRuntimeRegistryLease: opts.pluginRuntimeRegistryLease }
      : {}),
  })
  let mcpServers: Record<string, McpServerConfig>
  try {
    mcpServers = happierToolsEnabled ? { happier: resolveHappierMcpServerConfig(happierMcpServer, opts.managedHappierBinaryPath) } : {}
  } catch (error) {
    await happierMcpServer.stop()
    throw error
  }

  return {
    happierMcpServer,
    mcpServers,
  }
}
