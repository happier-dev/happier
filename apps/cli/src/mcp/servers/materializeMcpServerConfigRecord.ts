import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { logger } from '@/ui/logger';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseConnectedAccountRequestAuthCapabilityDocument } from '@happier-dev/agents/request-auth';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readProtectedLocalStateFile } from '@/utils/fs/protectedLocalState';

/**
 * MCP server materialization (CLI/runtime)
 *
 * Converts protocol-level MCP server settings (value refs + bindings already resolved)
 * into runtime `McpServerConfig` records with plaintext env/header values.
 *
 * - `stdio` env values stay in a private launcher configuration file.
 * - `http`/`sse` servers are materialized as stdio servers by spawning a local bridge.
 *
 * Strict mode:
 * - when enabled, any missing/invalid materialization for an enabled server throws.
 * - when disabled, invalid servers are skipped and surfaced as warnings.
 *
 * An explicitly selected Saved Secret is not an optional invalid server: its
 * canonical catalog failure is always thrown as `SavedSecretResolutionError`,
 * including in non-strict mode, so callers cannot silently drop the server.
 */

import { absolutePathFromWorkingDirectory } from '@happier-dev/cli-common/path';

import type { McpServerConfig } from '@/agent';
import type { AgentLaunchSelectedMaterial } from '@/daemon/agentIsolation/agentLaunchFrame';
import type { AgentLaunchMaterializationTarget } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { resolveNodeBackedMcpServerCommand } from '@/mcp/runtime/resolveNodeBackedMcpServerCommand';
import { removeWrittenMcpRuntimeConfigFile, writeSecureMcpRuntimeConfigFile } from '@/mcp/runtime/writeSecureMcpRuntimeConfigFile';
import { listValueRefSecretIdsV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';
import type { McpServerCatalogEntryV1, McpServerMaterializationV1 } from '@happier-dev/protocol';
import {
  SavedSecretResolutionError,
} from '@/settings/secrets/savedSecretCatalog';

import { isPackageRunnerCommand, normalizePackageRunnerInvocation } from '@/packagedRuntime/packageRunner/normalizePackageRunnerInvocation';
import { resolveValueRefPlaintext, type SavedSecretValueReader } from '@/settings/valueRefs/resolveValueRefPlaintext';
import { isSharedSavedSecretReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { SavedSecretOperationReferenceV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { RemoteMcpAuthenticationRequiredError } from '@/mcp/bridges/remoteMcpAuthenticationFailure';
import { readMcpRequestAuthFailureCode, type McpRequestAuthCapability, type McpRequestAuthFailureCode } from '@/mcp/runtime/mcpRequestAuth';
import { canonicalMcpOAuthResourceUrlV1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1';
import { createProviderRedactionLease, type ProviderStreamingSanitizer } from '@/providers/spawn/redaction';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import type { SessionCustomMcpConnection } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import type { RemoteBridgeConfig } from '@/mcp/bridges/connectRemoteMcpClient';

export function listSelectedMcpSharedSecretReferences(
  serversByName: McpServerMaterializationV1['serversByName'],
): readonly SavedSecretOperationReferenceV1[] {
  const references = new Map<string, SavedSecretOperationReferenceV1>();
  for (const item of Object.values(serversByName)) {
    if (item.enabled !== true) continue;
    for (const valueRef of [...Object.values(item.config.env), ...Object.values(item.config.remote?.headers ?? {}),
      ...(item.config.remote?.urlTemplate ? [item.config.remote.urlTemplate] : [])]) {
      for (const secretId of listValueRefSecretIdsV1(valueRef)) {
        if (isSharedSavedSecretReferenceV1(secretId)) references.set(secretId, { ref: secretId });
      }
    }
  }
  return [...references.values()];
}

export type MaterializeMcpServerConfigRecordWarning = Readonly<{
  serverName: string;
  code: 'missing_value_ref' | 'invalid_server';
  detail: string;
}>;

export type MaterializeMcpServerConfigRecordResult = Readonly<{
  mcpServers: Record<string, McpServerConfig>;
  warnings: ReadonlyArray<MaterializeMcpServerConfigRecordWarning>;
  cleanup: () => void;
  sanitizeDiagnosticText: (value: string) => string;
  createDiagnosticStreamingSanitizer: () => ProviderStreamingSanitizer;
  selectedMaterials?: readonly AgentLaunchSelectedMaterial[];
  sessionConnections?: Readonly<Record<string, SessionCustomMcpConnection>>;
}>;

type Deps = Readonly<{
  resolveRemoteBridgeCommand?: () => Readonly<{ command: string; args: string[]; env?: Record<string, string> }> | Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>>;
  resolveStdioLauncherCommand?: () => Readonly<{ command: string; args: string[]; env?: Record<string, string> }> | Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>>;
}>;

async function resolveDefaultRemoteBridgeCommand(): Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>> {
  return resolveNodeBackedMcpServerCommand({
    distEntrypointSegments: ['mcp', 'bridges', 'remoteMcpStdioBridge.mjs'],
    sourceEntrypointSegments: ['mcp', 'bridges', 'remoteMcpStdioBridge.ts'],
  });
}

async function resolveDefaultStdioLauncherCommand(): Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>> {
  return resolveNodeBackedMcpServerCommand({
    distEntrypointSegments: ['mcp', 'launchers', 'stdioMcpServerLauncher.mjs'],
    sourceEntrypointSegments: ['mcp', 'launchers', 'stdioMcpServerLauncher.ts'],
  });
}

type PrivateConfigMaterialization = Readonly<{
  target: AgentLaunchMaterializationTarget;
  selectedMaterials: AgentLaunchSelectedMaterial[];
}>;

async function materializePrivateRuntimeConfig(params: Readonly<{
  prefix: string;
  payload: unknown;
  tmpDir: string | null;
  writtenPaths: string[];
  allWrittenPaths?: string[];
  agentLaunchMaterials?: PrivateConfigMaterialization;
}>): Promise<string> {
  if (params.agentLaunchMaterials) {
    const relativePath = `files/${params.prefix}.${randomUUID()}.json`;
    params.agentLaunchMaterials.selectedMaterials.push(Object.freeze({
      relativePath,
      contentBase64: Buffer.from(JSON.stringify(params.payload), 'utf8').toString('base64'),
    }));
    return join(params.agentLaunchMaterials.target.runtimeHome, relativePath);
  }
  const configPath = await writeSecureMcpRuntimeConfigFile({
    prefix: params.prefix,
    tmpDir: params.tmpDir,
    payload: params.payload,
  });
  params.allWrittenPaths?.push(configPath);
  params.writtenPaths.push(configPath);
  return configPath;
}

async function materializePrivateStdioLaunch(params: Readonly<{
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  tmpDir: string | null;
  deps: Deps;
  writtenPaths: string[];
  allWrittenPaths?: string[];
  agentLaunchMaterials?: PrivateConfigMaterialization;
}>): Promise<McpServerConfig> {
  const launcherCommand = await (params.deps.resolveStdioLauncherCommand?.() ?? resolveDefaultStdioLauncherCommand());
  const configPath = await materializePrivateRuntimeConfig({
    prefix: 'happier-mcp-stdio-launcher',
    tmpDir: params.tmpDir,
    writtenPaths: params.writtenPaths,
    allWrittenPaths: params.allWrittenPaths,
    agentLaunchMaterials: params.agentLaunchMaterials,
    payload: { command: params.command, args: params.args, env: params.env,
      ...(params.cwd === undefined ? {} : { cwd: params.cwd }) },
  });
  return {
    command: launcherCommand.command,
    args: launcherCommand.args,
    env: { ...(launcherCommand.env ?? {}), HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE: configPath },
  };
}

async function materializeStdioServer(params: Readonly<{
  server: McpServerCatalogEntryV1;
  directory: string;
  resolvedEnv: Record<string, string>;
  processEnv: ProcessEnvInput;
  tmpDir: string | null;
  deps: Deps;
  writtenPaths: string[];
  allWrittenPaths?: string[];
  agentLaunchMaterials?: PrivateConfigMaterialization;
}>): Promise<
  | null
  | Readonly<{ ok: true; config: McpServerConfig }>
  | Readonly<{ ok: false; detail: string }>
> {
  if (params.server.transport !== 'stdio' || !params.server.stdio) return null;

  let command = params.server.stdio.command;
  let args = params.server.stdio.args;
  const launchEnv = params.resolvedEnv;
  const configuredCwd = params.server.stdio.cwd;
  let cwd = configuredCwd?.t === 'session' ? params.directory
    : configuredCwd?.t === 'path' ? absolutePathFromWorkingDirectory(expandHomeDirPath(configuredCwd.path, params.processEnv), params.directory)
      : undefined;
  if (isPackageRunnerCommand(params.server.stdio.command)) {
    cwd ??= params.directory;
    const normalizedInvocation = await normalizePackageRunnerInvocation({
      command: params.server.stdio.command,
      args: params.server.stdio.args,
      processEnv: params.processEnv,
      launchEnv: params.resolvedEnv,
      cwd,
    });
    if (!normalizedInvocation) {
      return { ok: false, detail: `Configured MCP command ${command} was not found or is not executable. Install it on this machine or update the server command and PATH.` };
    }
    command = normalizedInvocation.command;
    args = normalizedInvocation.args;
  } else if (Object.keys(params.resolvedEnv).length === 0 && cwd === undefined && !params.agentLaunchMaterials) {
    return { ok: true, config: { command, args } };
  }

  return {
    ok: true,
    config: await materializePrivateStdioLaunch({ command, args, env: launchEnv, cwd,
      tmpDir: params.tmpDir, deps: params.deps, writtenPaths: params.writtenPaths, allWrittenPaths: params.allWrittenPaths,
      agentLaunchMaterials: params.agentLaunchMaterials }),
  };
}

async function materializeRemoteServer(params: Readonly<{
  remote: RemoteBridgeConfig;
  resolvedEnv: Record<string, string>;
  tmpDir: string | null;
  deps: Deps;
  writtenPaths: string[];
  allWrittenPaths?: string[];
  agentLaunchMaterials?: PrivateConfigMaterialization;
}>): Promise<McpServerConfig> {
  const bridgeCommand = await (params.deps.resolveRemoteBridgeCommand?.() ?? resolveDefaultRemoteBridgeCommand());

  const payload = params.remote.redactionValues.length > 0
    ? params.remote
    : {
      transport: params.remote.transport,
      url: params.remote.url,
      headers: params.remote.headers,
      ...(params.remote.auth ? { auth: params.remote.auth } : {}),
    };
  const configPath = await materializePrivateRuntimeConfig({
    prefix: 'happier-mcp-remote-bridge',
    tmpDir: params.tmpDir,
    writtenPaths: params.writtenPaths,
    allWrittenPaths: params.allWrittenPaths,
    agentLaunchMaterials: params.agentLaunchMaterials,
    payload,
  });

  const env = {
    ...(bridgeCommand.env ?? {}),
    HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE: configPath,
  };

  if (Object.keys(params.resolvedEnv).length > 0) {
    return materializePrivateStdioLaunch({
      command: bridgeCommand.command,
      args: bridgeCommand.args,
      env: { ...env, ...params.resolvedEnv, HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE: configPath },
      tmpDir: params.tmpDir,
      deps: params.deps,
      writtenPaths: params.writtenPaths,
      allWrittenPaths: params.allWrittenPaths,
      agentLaunchMaterials: params.agentLaunchMaterials,
    });
  }
  return {
    command: bridgeCommand.command,
    args: bridgeCommand.args,
    env,
  };
}

export type OpenLazyMcpRequestAuth = (input: Readonly<{
  serverId: string;
  serverName: string;
  resolvedUrl: string;
  signal: AbortSignal;
}>) => Promise<Readonly<{ capability: McpRequestAuthCapability; dispose: () => Promise<void> }>>;

type PerServerMaterializationOutcome = Readonly<{
  serverName: string;
  mcpServer?: McpServerConfig;
  sessionConnection?: SessionCustomMcpConnection;
  warning?: MaterializeMcpServerConfigRecordWarning;
  writtenPaths: readonly string[];
  selectedMaterials: readonly AgentLaunchSelectedMaterial[];
}>;

export async function materializeMcpServerConfigRecord(params: Readonly<{
  resolved: McpServerMaterializationV1;
  savedSecretMaterializer?: SavedSecretValueReader;
  session?: Parameters<typeof resolveValueRefPlaintext>[0]['session'];
  processEnv?: ProcessEnvInput;
  /** What `${NAME}` in a definition may read; defaults to `processEnv`. Never the Machine's for another person. */
  expansionEnv?: ProcessEnvInput;
  expandLiteralValues?: boolean;
  tmpDir: string | null;
  strictMode?: boolean;
  signal?: AbortSignal;
  assertCurrent?: () => Promise<void>;
  deps?: Deps;
  requestAuthByServerId?: Readonly<Record<string, McpRequestAuthCapability>>;
  requestAuthFailuresByServerId?: Readonly<Record<string, McpRequestAuthFailureCode>>;
  agentLaunchTarget?: AgentLaunchMaterializationTarget;
  /** Capture the requested connections for the host. */
  sessionConnections?: Readonly<{
    hostOnlyNames: ReadonlySet<string>;
    /** A remote probe needs a child process when the saved server has a launch environment. */
    bridgeRemoteLaunchEnvironment?: boolean;
    /** Non-strict host-only servers whose stdio launcher / OAuth capability open lazily on first pool use. */
    lazyNames?: ReadonlySet<string>;
    openLazyRequestAuth?: OpenLazyMcpRequestAuth;
    /** The Run owns eagerly opened auth. The pool owns auth opened on demand. */
    runRequestAuth?: Readonly<{
      open: OpenLazyMcpRequestAuth;
      retain: (opened: Awaited<ReturnType<OpenLazyMcpRequestAuth>>) => void;
    }>;
  }>;
}>): Promise<MaterializeMcpServerConfigRecordResult> {
  const strictMode = params.strictMode ?? params.resolved.strictMode;
  const processEnv = params.processEnv ?? process.env;
  const valueRefContext = {
    savedSecretMaterializer: params.savedSecretMaterializer,
    processEnv: params.expansionEnv ?? processEnv,
    expandLiteralValues: params.expandLiteralValues,
  };
  const rawDeps: Deps = params.deps ?? {};
  let stdioLauncherCommandPromise: Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>> | undefined;
  let remoteBridgeCommandPromise: Promise<Readonly<{ command: string; args: string[]; env?: Record<string, string> }>> | undefined;
  const deps: Deps = {
    resolveStdioLauncherCommand: () => {
      stdioLauncherCommandPromise ??= Promise.resolve(rawDeps.resolveStdioLauncherCommand?.() ?? resolveDefaultStdioLauncherCommand());
      return stdioLauncherCommandPromise;
    },
    resolveRemoteBridgeCommand: () => {
      remoteBridgeCommandPromise ??= Promise.resolve(rawDeps.resolveRemoteBridgeCommand?.() ?? resolveDefaultRemoteBridgeCommand());
      return remoteBridgeCommandPromise;
    },
  };
  const assertCurrent = async () => {
    params.signal?.throwIfAborted();
    await params.assertCurrent?.();
    params.signal?.throwIfAborted();
  };

  const mcpServers: Record<string, McpServerConfig> = {};
  const sessionConnections = params.sessionConnections
    ? Object.create(null) as Record<string, SessionCustomMcpConnection> : undefined;
  const warnings: MaterializeMcpServerConfigRecordWarning[] = [];
  const writtenPaths: string[] = [];
  const allWrittenPaths: string[] = [];
  const selectedMaterialsOut: AgentLaunchSelectedMaterial[] = [];
  const diagnosticRedaction = createProviderRedactionLease({ values: [] });
  const cleanup = () => {
    diagnosticRedaction.close();
    const pathsToRemove = writtenPaths.length > 0 ? writtenPaths.splice(0) : allWrittenPaths.splice(0);
    allWrittenPaths.length = 0;
    let firstError: unknown = null;
    for (const path of pathsToRemove) {
      try {
        removeWrittenMcpRuntimeConfigFile(path, params.tmpDir === null);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  };

  const materializeOneServer = async (
    serverName: string,
    item: McpServerMaterializationV1['serversByName'][string],
  ): Promise<PerServerMaterializationOutcome | null> => {
    if (item.enabled !== true) return null;
    const server = item.config;
    const localWrittenPaths: string[] = [];
    const localAgentLaunchMaterials: PrivateConfigMaterialization | undefined = params.agentLaunchTarget
      ? { target: params.agentLaunchTarget, selectedMaterials: [] }
      : undefined;
    const isHostOnly = params.sessionConnections?.hostOnlyNames.has(serverName) === true;
    const isOnDemandHostOnly = isHostOnly && params.sessionConnections?.lazyNames?.has(serverName) === true;

    const resolvedEnv: Record<string, string> = {};
    let missingDetail: string | null = null;

    for (const [envKey, valueRef] of Object.entries(server.env)) {
      const resolved = resolveValueRefPlaintext({
        ...valueRefContext,
        valueRef,
        onResolvedValue: value => { if (value) diagnosticRedaction.add([value]); },
      });
      if (
        resolved.status !== 'ready'
        && resolved.status !== 'literal_unavailable'
        && resolved.status !== 'session_attested_unavailable'
      ) {
        throw new SavedSecretResolutionError({
          status: resolved.status,
          reference: resolved.reference,
          consumer: 'mcp',
          field: `env:${envKey}`,
        });
      }
      if (resolved.status !== 'ready') {
        missingDetail = `env:${envKey}`;
        break;
      }
      resolvedEnv[envKey] = resolved.value;
    }

    if (missingDetail) {
      const warning: MaterializeMcpServerConfigRecordWarning = {
        serverName,
        code: 'missing_value_ref',
        detail: missingDetail,
      };
      if (strictMode) {
        throw new Error(`Failed to materialize MCP server ${serverName}: missing ${missingDetail}`);
      }
      return { serverName, warning, writtenPaths: localWrittenPaths, selectedMaterials: [] };
    }

    if (server.transport === 'stdio') {
      if (isOnDemandHostOnly && !strictMode && !localAgentLaunchMaterials) {
        if (!server.stdio) {
          return {
            serverName,
            warning: { serverName, code: 'invalid_server', detail: 'missing stdio config' },
            writtenPaths: localWrittenPaths,
            selectedMaterials: [],
          };
        }
        return {
          serverName,
          sessionConnection: {
            kind: 'lazy',
            resolve: async (signal) => {
              signal.throwIfAborted();
              const lazyWrittenPaths: string[] = [];
              const cleanupLazy = () => {
                for (const path of lazyWrittenPaths.splice(0)) {
                  try { removeWrittenMcpRuntimeConfigFile(path, params.tmpDir === null); }
                  catch { /* cleanup never replaces primary result */ }
                }
              };
              try {
                const cfg = await materializeStdioServer({
                  server,
                  directory: params.resolved.directory,
                  resolvedEnv,
                  processEnv,
                  tmpDir: params.tmpDir,
                  deps,
                  writtenPaths: lazyWrittenPaths,
                });
                if (!cfg || cfg.ok !== true) {
                  cleanupLazy();
                  throw new Error(`Failed to materialize MCP server ${serverName}: ${cfg?.detail ?? 'missing stdio config'}`);
                }
                return { kind: 'stdio', config: cfg.config, dispose: cleanupLazy };
              } catch (error) {
                cleanupLazy();
                throw error;
              }
            },
          },
          writtenPaths: localWrittenPaths,
          selectedMaterials: [],
        };
      }

      const cfg = await materializeStdioServer({
        server,
        directory: params.resolved.directory,
        resolvedEnv,
        processEnv,
        tmpDir: params.tmpDir,
        deps,
        writtenPaths: localWrittenPaths,
        allWrittenPaths,
        agentLaunchMaterials: localAgentLaunchMaterials,
      });
      if (!cfg || cfg.ok !== true) {
        const warning: MaterializeMcpServerConfigRecordWarning = {
          serverName,
          code: 'invalid_server',
          detail: cfg?.detail ?? 'missing stdio config',
        };
        if (strictMode) {
          throw new Error(`Failed to materialize MCP server ${serverName}: ${warning.detail}`);
        }
        return { serverName, warning, writtenPaths: localWrittenPaths, selectedMaterials: localAgentLaunchMaterials?.selectedMaterials ?? [] };
      }
      return {
        serverName,
        ...(sessionConnections ? { sessionConnection: { kind: 'stdio' as const, config: cfg.config } } : {}),
        ...(!isHostOnly ? { mcpServer: cfg.config } : {}),
        writtenPaths: localWrittenPaths,
        selectedMaterials: localAgentLaunchMaterials?.selectedMaterials ?? [],
      };
    }

    if (!server.remote) {
      const warning: MaterializeMcpServerConfigRecordWarning = {
        serverName,
        code: 'invalid_server',
        detail: 'missing remote config',
      };
      if (strictMode) throw new Error(`Failed to materialize MCP server ${serverName}: ${warning.detail}`);
      return { serverName, warning, writtenPaths: localWrittenPaths, selectedMaterials: [] };
    }

    let resolvedUrl = server.remote.url;
    const urlRedactionValues: string[] = [];
    if (server.remote.urlTemplate) {
      const resolved = resolveValueRefPlaintext({
        ...valueRefContext,
        valueRef: server.remote.urlTemplate,
        onResolvedValue: value => {
          if (value) { diagnosticRedaction.add([value]); urlRedactionValues.push(value); }
        },
      });
      if (resolved.status !== 'ready' && resolved.status !== 'literal_unavailable'
        && resolved.status !== 'session_attested_unavailable') {
        throw new SavedSecretResolutionError({ status: resolved.status, reference: resolved.reference,
          consumer: 'mcp', field: 'url' });
      }
      if (resolved.status !== 'ready') {
        if (strictMode) throw new Error(`Failed to materialize MCP server ${serverName}: missing url`);
        return {
          serverName,
          warning: { serverName, code: 'missing_value_ref', detail: 'url' },
          writtenPaths: localWrittenPaths,
          selectedMaterials: [],
        };
      }
      resolvedUrl = resolved.value;
    }

    const resolvedHeaders: Record<string, string> = {};
    for (const [headerKey, valueRef] of Object.entries(server.remote.headers)) {
      const resolved = resolveValueRefPlaintext({
        ...valueRefContext,
        valueRef,
        session: params.session,
        onResolvedValue: value => { if (value) diagnosticRedaction.add([value]); },
      });
      // An unattested Session still has a usable MCP server. The integrator
      // decides whether its operation permits the omitted assertion.
      if (resolved.status === 'session_attested_unavailable') continue;
      if (
        resolved.status !== 'ready'
        && resolved.status !== 'literal_unavailable'
      ) {
        throw new SavedSecretResolutionError({
          status: resolved.status,
          reference: resolved.reference,
          consumer: 'mcp',
          field: `header:${headerKey}`,
        });
      }
      if (resolved.status !== 'ready') {
        missingDetail = `header:${headerKey}`;
        break;
      }
      resolvedHeaders[headerKey] = resolved.value;
    }

    if (missingDetail) {
      const warning: MaterializeMcpServerConfigRecordWarning = {
        serverName,
        code: 'missing_value_ref',
        detail: missingDetail,
      };
      if (strictMode) {
        throw new Error(`Failed to materialize MCP server ${serverName}: missing ${missingDetail}`);
      }
      return { serverName, warning, writtenPaths: localWrittenPaths, selectedMaterials: [] };
    }

    const runRequestAuth = params.sessionConnections?.runRequestAuth;
    const openRequestAuth = runRequestAuth?.open
      ?? (isOnDemandHostOnly ? params.sessionConnections?.openLazyRequestAuth : undefined);
    if (server.remote.auth?.kind === 'oauth' && isHostOnly && openRequestAuth) {
      const remote: RemoteBridgeConfig = {
        transport: server.transport, url: resolvedUrl, headers: resolvedHeaders, redactionValues: urlRedactionValues,
      };
      const openRemote = async (signal: AbortSignal, retain?: NonNullable<typeof runRequestAuth>['retain']) => {
        signal.throwIfAborted();
        const opened = await openRequestAuth({ serverId: server.id, serverName, resolvedUrl, signal });
        let resourceMatches = false;
        try {
          resourceMatches = canonicalMcpOAuthResourceUrlV1(opened.capability.resource) === canonicalMcpOAuthResourceUrlV1(resolvedUrl);
        } catch { /* Invalid private URLs refuse auth without disclosing resolved values in parser errors. */ }
        if (!resourceMatches) {
          await opened.dispose().catch(() => undefined);
          throw Object.assign(new Error('mcp_resource_mismatch'), { code: 'mcp_resource_mismatch' });
        }
        const config = { ...remote, auth: opened.capability };
        if (retain) {
          retain(opened);
          return { kind: 'remote' as const, config };
        }
        return { kind: 'remote' as const, config, dispose: opened.dispose };
      };
      const resolve = (signal: AbortSignal) => openRemote(signal);
      const outcome = (sessionConnection: SessionCustomMcpConnection): PerServerMaterializationOutcome =>
        ({ serverName, sessionConnection, writtenPaths: localWrittenPaths, selectedMaterials: [] });
      if (isOnDemandHostOnly) return outcome({ kind: 'lazy', resolve });
      try {
        return outcome(await openRemote(params.signal ?? new AbortController().signal, runRequestAuth?.retain));
      } catch (error) {
        if (strictMode || params.signal?.aborted) throw error;
        const failureCode = readMcpRequestAuthFailureCode(error);
        if (error instanceof RemoteMcpAuthenticationRequiredError || failureCode === 'mcp_request_auth_unavailable') {
          return outcome({ kind: 'lazy', resolve });
        }
        return { serverName, warning: { serverName, code: 'invalid_server', detail: failureCode },
          writtenPaths: localWrittenPaths, selectedMaterials: [] };
      }
    }

    let requestAuth = server.remote.auth?.kind === 'oauth' ? params.requestAuthByServerId?.[server.id] : undefined;
    let resourceMatches = false;
    if (requestAuth) {
      try {
        resourceMatches = canonicalMcpOAuthResourceUrlV1(requestAuth.resource) === canonicalMcpOAuthResourceUrlV1(resolvedUrl);
      } catch { /* Invalid private URLs refuse auth without disclosing resolved values in parser errors. */ }
    }
    if (server.remote.auth?.kind === 'oauth' && !resourceMatches) {
      const warning: MaterializeMcpServerConfigRecordWarning = { serverName, code: 'invalid_server',
        detail: requestAuth ? 'mcp_resource_mismatch' : params.requestAuthFailuresByServerId?.[server.id] ?? 'mcp_sign_in_required' };
      if (strictMode) throw new Error(warning.detail);
      return { serverName, warning, writtenPaths: localWrittenPaths, selectedMaterials: [] };
    }
    const hostRemote: RemoteBridgeConfig = {
      transport: server.transport,
      url: resolvedUrl,
      headers: resolvedHeaders,
      redactionValues: urlRedactionValues,
      ...(requestAuth ? { auth: requestAuth } : {}),
    };
    if (isHostOnly && (!params.sessionConnections?.bridgeRemoteLaunchEnvironment || Object.keys(resolvedEnv).length === 0)) {
      return {
        serverName,
        ...(sessionConnections ? { sessionConnection: { kind: 'remote' as const, config: hostRemote } } : {}),
        writtenPaths: localWrittenPaths,
        selectedMaterials: [],
      };
    }
    if (requestAuth && localAgentLaunchMaterials) {
      let document: ReturnType<typeof parseConnectedAccountRequestAuthCapabilityDocument> = null;
      try {
        document = parseConnectedAccountRequestAuthCapabilityDocument(JSON.parse(
          await readProtectedLocalStateFile(requestAuth.capabilityFile)));
      } catch { /* A private path or malformed document is never diagnostic text. */ }
      if (!document) throw new PluginError({ code: 'agent_isolation_unavailable',
        message: 'Selected MCP request authentication is unavailable', retryable: false,
        details: { phase: 'native_execution_preparation' } });
      const capabilityFile = await materializePrivateRuntimeConfig({
        prefix: 'happier-mcp-request-auth', payload: document, tmpDir: params.tmpDir,
        writtenPaths: localWrittenPaths, allWrittenPaths, agentLaunchMaterials: localAgentLaunchMaterials,
      });
      requestAuth = { ...requestAuth, capabilityFile };
    }
    const remoteCfg = await materializeRemoteServer({
      remote: { ...hostRemote, ...(requestAuth ? { auth: requestAuth } : {}) },
      resolvedEnv,
      tmpDir: params.tmpDir,
      deps,
      writtenPaths: localWrittenPaths,
      allWrittenPaths,
      agentLaunchMaterials: localAgentLaunchMaterials,
    });

    return {
      serverName,
      mcpServer: remoteCfg,
      ...(sessionConnections && !isHostOnly ? { sessionConnection: { kind: 'remote' as const, config: hostRemote } } : {}),
      writtenPaths: localWrittenPaths,
      selectedMaterials: localAgentLaunchMaterials?.selectedMaterials ?? [],
    };
  };

  try {
    await assertCurrent();
    const entries = Object.entries(params.resolved.serversByName);
    const settled = await Promise.allSettled(entries.map(([serverName, item]) => materializeOneServer(serverName, item)));
    for (const outcome of settled) {
      if (outcome.status === 'rejected') throw outcome.reason;
    }
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue;
      const value = outcome.value;
      if (value.warning) warnings.push(value.warning);
      if (value.sessionConnection && sessionConnections) sessionConnections[value.serverName] = value.sessionConnection;
      if (value.mcpServer) mcpServers[value.serverName] = value.mcpServer;
      if (value.writtenPaths.length > 0) writtenPaths.push(...value.writtenPaths);
      if (value.selectedMaterials.length > 0) selectedMaterialsOut.push(...value.selectedMaterials);
    }

    await assertCurrent();
    return { mcpServers, warnings, cleanup, sanitizeDiagnosticText: diagnosticRedaction.redact,
      ...(sessionConnections ? { sessionConnections } : {}),
      ...(params.agentLaunchTarget ? { selectedMaterials: Object.freeze([...selectedMaterialsOut]) } : {}),
      createDiagnosticStreamingSanitizer: diagnosticRedaction.createStreamingSanitizer };
  } catch (error) {
    try { cleanup(); }
    catch { logger.debug('[mcp] Refused MCP material cleanup failed'); }
    throw error;
  }
}
