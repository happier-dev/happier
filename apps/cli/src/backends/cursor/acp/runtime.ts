import type { McpServerConfig } from '@/agent';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { createCatalogProviderAcpRuntime } from '@/agent/acp/runtime/createCatalogProviderAcpRuntime';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { PermissionMode } from '@/api/types';
import type { CursorBackendOptions } from '@/backends/cursor/acp/backend';
import { cursorAcpRuntimeSessionModelAdapter } from '@/backends/cursor/acp/cursorModelConfig';
import { buildCursorRuntimeEnv, type CursorRuntimeEnvOptions } from '@/backends/cursor/utils/cursorRuntimeEnv';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';

import { resolveCursorGeneratedMediaRoot } from './resolveCursorGeneratedMediaRoot';

export function createCursorAcpRuntime(params: {
  directory: string;
  machineId: string;
  session: ApiSessionClient;
  messageBuffer: MessageBuffer;
  mcpServers: Record<string, McpServerConfig>;
  permissionHandler: AcpPermissionHandler;
  onThinkingChange: (thinking: boolean) => void;
  memoryRecallGuidanceEnabled?: boolean;
  getPermissionMode?: () => PermissionMode | null | undefined;
  env?: NodeJS.ProcessEnv;
  cursorSettings?: CursorRuntimeEnvOptions;
  startupOverrides?: Parameters<typeof createCatalogProviderAcpRuntime>[0]['startupOverrides'];
  providerInputConsumer: SessionProviderInputConsumer<unknown, unknown>;
}) {
  const overrides = params.cursorSettings ? buildCursorRuntimeEnv(params.cursorSettings) : {};
  const env = Object.keys(overrides).length > 0 ? { ...params.env, ...overrides } : params.env;
  return createCatalogProviderAcpRuntime<CursorBackendOptions>({
    provider: 'cursor',
    loggerLabel: 'CursorACP',
    directory: params.directory,
    session: params.session,
    messageBuffer: params.messageBuffer,
    mcpServers: params.mcpServers,
    permissionHandler: params.permissionHandler,
    sessionIdentity: { kind: 'manifest-metadata' },
    processEnv: env,
    onThinkingChange: params.onThinkingChange,
    memoryRecallGuidance: {
      enabled: params.memoryRecallGuidanceEnabled === true,
      machineId: params.machineId,
    },
    startupOverrides: params.startupOverrides,
    getPermissionMode: params.getPermissionMode,
    providerInputConsumer: params.providerInputConsumer,
    ...cursorAcpRuntimeSessionModelAdapter,
    sessionMediaProviderRoots: [resolveCursorGeneratedMediaRoot({
      directory: params.directory,
      env,
    })],
  });
}
