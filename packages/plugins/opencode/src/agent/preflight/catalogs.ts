import type { AgentPreflightSessionControlsProbeContextV1, AgentPreflightSessionControlsProbeInputV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPEN_CODE_BACKEND_MODE_ENV_KEY, resolveOpenCodeAccountCliGeneration, resolveOpenCodeStart } from '../runtime/mode.js';
import { buildOpenCodeManagedServerAttachSpec } from '../runtime/server/attachSpec.js';
import {
  detectOpenCodeServerDialect,
  HAPPIER_OPENCODE_SERVER_DIALECT_ENV_KEY,
  resolveRequestedOpenCodeServerDialect,
} from '../runtime/server/dialect.js';
import { resolveOpenCodeManagedServerDialect } from '../runtime/server/managedServerDialect.js';
import { buildOpenCodeManagedServerSpawnSpec } from '../runtime/server/spawnSpec.js';
import { startOpenCodeServer } from '../runtime/server/startOpenCodeServer.js';
import { createOpenCodeServerTransport } from '../runtime/server/transport.js';
import { createOpenCodeServerClient, type OpenCodeServerClient } from '../runtime/server/openCodeServerClient.js';
import { normalizeOpenCodeSkills } from '../runtime/server/skills.js';
import { resolveOpenCodeSystemToolId } from '../systemTool.js';

export function resolveOpenCodePreflightSelection(input: AgentPreflightSessionControlsProbeInputV1) {
  const accountSettings = { ...input.accountSettings, ...input.pluginSettings?.account };
  const envMode = (['server', 'acp'] as const).find(mode => input.matchesEnvironment?.(OPEN_CODE_BACKEND_MODE_ENV_KEY, mode));
  const endpointInput = {
    runtimeDescriptorV1: input.runtimeDescriptorV1,
    configuration: { options: { opencodeServerBaseUrl: { value: input.configOptionOverrides?.opencodeServerBaseUrl } } },
  };
  const { backendMode, serverBaseUrl } = resolveOpenCodeStart({
    ...endpointInput,
    configuredBackendMode: input.configOptionOverrides?.opencodeBackendMode ?? input.runtimeKindOverride,
    env: { [OPEN_CODE_BACKEND_MODE_ENV_KEY]: envMode },
    accountSettings,
  }, { homeServerIds: input.homeServerIds });
  const generation = input.configOptionOverrides?.opencodeCliGeneration
    ?? resolveOpenCodeAccountCliGeneration(accountSettings.opencodeCliGeneration,
      serverBaseUrl !== undefined);
  if (backendMode === 'acp') return { backendMode, toolId: resolveOpenCodeSystemToolId(generation) } as const;
  if (!serverBaseUrl) return { backendMode, mode: 'managed-spawn', toolId: resolveOpenCodeSystemToolId(generation) } as const;
  const requestedDialect = resolveRequestedOpenCodeServerDialect({
    configuredGeneration: generation,
    values: input.matchesEnvironment?.(HAPPIER_OPENCODE_SERVER_DIALECT_ENV_KEY, 'v2')
      ? { [HAPPIER_OPENCODE_SERVER_DIALECT_ENV_KEY]: 'v2' } : undefined,
    managedServerDialect: null,
  });
  return { backendMode, mode: 'external-attach', baseUrl: serverBaseUrl, requestedDialect } as const;
}

export function resolveOpenCodePreflightProbeVariant(input: AgentPreflightSessionControlsProbeInputV1): string {
  const selection = resolveOpenCodePreflightSelection(input);
  if (selection.backendMode === 'server' && selection.mode === 'external-attach') {
    return JSON.stringify([selection.backendMode, selection.requestedDialect, selection.baseUrl]);
  }
  return `${selection.backendMode}|${selection.toolId}`;
}

export async function probeOpenCodePreflightCatalogs(context: AgentPreflightSessionControlsProbeContextV1): Promise<unknown> {
  const selection = resolveOpenCodePreflightSelection(context);
  if (selection.backendMode === 'acp') return await context.probeDeclaredAcpCatalogs({ toolId: selection.toolId, args: ['acp'] });
  return await withOpenCodePreflightServer(context, selection, async client => {
    const [commands, skills] = await Promise.all([
      client.appCommands({ directory: context.cwd }), client.appSkills({ directory: context.cwd }),
    ]);
    return { commands, skills: normalizeOpenCodeSkills(skills) };
  });
}

export async function withOpenCodePreflightServer<T>(
  context: AgentPreflightSessionControlsProbeContextV1,
  selection: Extract<ReturnType<typeof resolveOpenCodePreflightSelection>, { backendMode: 'server' }>,
  inspect: (client: OpenCodeServerClient) => Promise<T>,
): Promise<T> {
  if (selection.mode === 'external-attach') {
    const requested = selection.requestedDialect;
    const spec = buildOpenCodeManagedServerAttachSpec({
      id: 'opencode-preflight-catalogs', baseUrl: selection.baseUrl, requestedDialect: requested,
    });
    return await context.withDeclaredManagedService(spec, async (service, signal) => {
      const transport = createOpenCodeServerTransport({ managedService: service, signal });
      const { dialect } = await detectOpenCodeServerDialect({ fetch: transport.request, requested });
      return await inspect(createOpenCodeServerClient({ transport, directory: context.cwd, dialect, signal }));
    });
  }
  const { toolId } = selection;
  const resolution = await resolveOpenCodeManagedServerDialect({
    exec: { systemTools: { resolve: ({ toolId }) => context.resolveDeclaredSystemTool({ toolId }) } },
    cwd: context.cwd, signal: context.signal, systemToolId: toolId, requireKnownGeneration: true,
    readVersion: () => context.runDeclaredSystemToolCommand({ toolId, args: ['--version'] }),
  });
  const spec = buildOpenCodeManagedServerSpawnSpec({
    id: 'opencode-preflight-catalogs', systemToolId: toolId,
    dialect: resolution.dialect, healthPath: resolution.healthPath,
    additionalEnv: { OPENCODE_DISABLE_PRUNE: '1' }, durableLog: false,
  });
  return await startOpenCodeServer(context.signal, ready => context.withDeclaredManagedService(spec, async (service, signal) => {
    ready();
    const transport = createOpenCodeServerTransport({ managedService: service, signal });
    const client = createOpenCodeServerClient({ transport, directory: context.cwd, dialect: resolution.dialect, signal });
    return await inspect(client);
  }));
}
