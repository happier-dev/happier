import type { AcpBackend, AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { createAcpRuntime } from '@/agent/acp/runtime/createAcpRuntime';
import type { McpServerConfig } from '@/agent';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { PermissionMode } from '@/api/types';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import { createAgentSessionMediaPersister } from '@/session/sessionMedia/createAgentSessionMediaPersister';
import { createSessionMediaAccessPolicy } from '@/session/sessionMedia/createSessionMediaAccessPolicy';
import { isAgentMediaCapabilitySupported } from '@happier-dev/agents';
import { readSessionTranscriptStorage } from '@/agent/runtime/readSessionTranscriptStorage';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';

import { createConfiguredAcpBackend } from './createConfiguredAcpBackend';
import type { ResolvedConfiguredAcpBackend } from './resolveConfiguredAcpBackendFromAccountSettings';

type CreateConfiguredAcpRuntimeParams = Readonly<{
  backend: ResolvedConfiguredAcpBackend;
  loggerLabel: string;
  directory: string;
  session: ApiSessionClient;
  messageBuffer: MessageBuffer;
  mcpServers: Record<string, McpServerConfig>;
  permissionHandler: AcpPermissionHandler;
  launchEnv: Readonly<Record<string, string>>;
  processEnv?: NodeJS.ProcessEnv;
  onThinkingChange: (thinking: boolean) => void;
  getPermissionMode?: () => PermissionMode | null | undefined;
  onSessionIdChange?: (nextSessionId: string | null) => void;
  memoryRecallGuidance?: Parameters<typeof createAcpRuntime>[0]['memoryRecallGuidance'];
  providerInputConsumer: SessionProviderInputConsumer<unknown, unknown>;
}>;

export function createConfiguredAcpRuntime(params: CreateConfiguredAcpRuntimeParams) {
  let activeBackend: AcpBackend | null = null;
  const supportsInFlightSteer = params.backend.capabilities.supportsInFlightSteer === true;
  const shouldPersistSessionMedia =
    readSessionTranscriptStorage() !== 'direct' &&
    isAgentMediaCapabilitySupported('customAcp', 'emitsSessionMedia');

  return createAcpRuntime({
    provider: `acp:${params.backend.backendId}`,
    directory: params.directory,
    happierSessionId: params.session.sessionId,
    processEnv: params.processEnv,
    session: params.session,
    messageBuffer: params.messageBuffer,
    mcpServers: params.mcpServers,
    permissionHandler: params.permissionHandler,
    onThinkingChange: params.onThinkingChange,
    sessionIdentity: params.backend.capabilities.supportsLoadSession
      ? {
          kind: 'persist-bound',
          persistBound: async (event) => {
            if (activeBackend?.getNegotiatedSessionLoadSupport() !== true) return;
            await Promise.resolve(params.session.updateMetadata((metadata) => ({
              ...metadata,
              customAcpSessionId: event.vendorSessionId,
            })));
          },
        }
      : {
          kind: 'runtime-only',
          reason: 'vendor-resume-unsupported',
        },
    inFlightSteer: { enabled: supportsInFlightSteer },
    memoryRecallGuidance: params.memoryRecallGuidance,
    pendingQueue: {
      drainAfterStartOrLoad: true,
      drainDuringTurn: supportsInFlightSteer,
      inputConsumer: params.providerInputConsumer,
    },
    ...(shouldPersistSessionMedia
      ? {
          sessionMedia: createAgentSessionMediaPersister({
            workingDirectory: params.directory,
            sessionId: params.session.sessionId,
            accessPolicy: createSessionMediaAccessPolicy({ workingDirectory: params.directory }),
          }),
        }
      : {}),
    ensureBackend: async () => {
      const permissionMode = params.getPermissionMode?.() ?? undefined;
      const backend = createConfiguredAcpBackend({
        cwd: params.directory,
        backend: params.backend,
        launchEnv: params.launchEnv,
        env: params.processEnv,
        happierSessionId: params.session.sessionId,
        mcpServers: params.mcpServers,
        permissionHandler: params.permissionHandler,
        ...(permissionMode ? { permissionMode } : {}),
      });
      activeBackend = backend;
      logger.debug(`[${params.loggerLabel}] Backend created`);
      return backend;
    },
    createReplayBackend: async () => {
      return createConfiguredAcpBackend({
        cwd: params.directory,
        backend: params.backend,
        launchEnv: params.launchEnv,
        env: params.processEnv,
        happierSessionId: params.session.sessionId,
        mcpServers: params.mcpServers,
        permissionHandler: params.permissionHandler,
      });
    },
  });
}
