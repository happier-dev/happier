import type { DaemonMcpServersPreviewRequest, DaemonMcpServersPreviewResponse } from '@happier-dev/protocol';

import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { readMcpServersSettingsFromAccountSettings } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { normalizeSpawnSessionDirectory } from '@/rpc/handlers/spawnSessionOptionsContract';

import { resolveSessionMcpPreview } from './resolveSessionMcpPreview';

export async function loadSessionMcpPreview(params: Readonly<{
  accountSettings: unknown;
  request: DaemonMcpServersPreviewRequest;
  env?: NodeJS.ProcessEnv;
  detect?: typeof detectProviderMcpServers;
}>): Promise<DaemonMcpServersPreviewResponse> {
  const env = params.env ?? process.env;
  const directory = normalizeSpawnSessionDirectory(params.request.directory, env);
  if (!directory) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };

  const detected = await (params.detect ?? detectProviderMcpServers)({ directory, env, providers: undefined });
  return resolveSessionMcpPreview({
    settings: readMcpServersSettingsFromAccountSettings(params.accountSettings),
    machineId: params.request.machineId,
    directory,
    agentId: params.request.agentId,
    selection: params.request.selection,
    detectedServers: detected.servers,
    detectedWarnings: detected.warnings,
  });
}
