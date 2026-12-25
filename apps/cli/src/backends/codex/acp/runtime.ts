import type { McpServerConfig } from '@/agent';
import type { AgentBackend } from '@/agent/core';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { createAcpRuntime } from '@/agent/acp/runtime/createAcpRuntime';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';

import { createCodexAcpBackend, type CodexAcpBackendOptions, type CodexAcpBackendResult } from '@/backends/codex/acp/backend';
import { publishCodexSessionIdMetadata } from '@/backends/codex/utils/codexSessionIdMetadata';
import type { PermissionMode } from '@/api/types';
import { buildCodexAcpEnvOverrides } from '@/backends/codex/acp/env';
import { createAgentSessionMediaPersister } from '@/session/sessionMedia/createAgentSessionMediaPersister';
import { createSessionMediaAccessPolicy } from '@/session/sessionMedia/createSessionMediaAccessPolicy';
import { resolveConfiguredCodexHome } from '@/backends/codex/utils/resolveConfiguredCodexHome';

export function createCodexAcpRuntime(params: {
  directory: string;
  processEnv?: NodeJS.ProcessEnv;
  reasoningSummary?: 'auto' | 'none';
  session: ApiSessionClient;
  messageBuffer: MessageBuffer;
  mcpServers: Record<string, McpServerConfig>;
  permissionHandler: AcpPermissionHandler;
  permissionMode: PermissionMode;
  getPermissionMode?: () => PermissionMode | null | undefined;
  onThinkingChange: (thinking: boolean) => void;
  onTurnFailure?: NonNullable<Parameters<typeof createAcpRuntime>[0]['hooks']>['onTurnFailure'];
  providerInputConsumer: SessionProviderInputConsumer<unknown, unknown>;
}) {
  const lastCodexAcpThreadIdPublished: { value: string | null; fingerprint?: string | null } = { value: null };
  let lastCodexIdentityGeneration: number | null = null;
  const runtime = createAcpRuntime({
    provider: 'codex',
    directory: params.directory,
    happierSessionId: params.session.sessionId,
    session: params.session,
    messageBuffer: params.messageBuffer,
    mcpServers: params.mcpServers,
    permissionHandler: params.permissionHandler,
    sessionIdentity: {
      kind: 'persist-bound',
      persistBound: async (event) => {
        if (lastCodexIdentityGeneration !== event.generation) {
          lastCodexAcpThreadIdPublished.value = null;
          lastCodexAcpThreadIdPublished.fingerprint = null;
          lastCodexIdentityGeneration = event.generation;
        }
        await publishCodexSessionIdMetadata({
          session: params.session,
          operation: event.operation,
          getCodexThreadId: () => event.vendorSessionId,
          backendMode: 'acp',
          transcriptStorage: process.env.HAPPIER_TRANSCRIPT_STORAGE === 'direct' ? 'direct' : 'persisted',
          codexHome: process.env.CODEX_HOME ?? null,
          activeServerDir: configuration.activeServerDir,
          processEnv: process.env,
          lastPublished: lastCodexAcpThreadIdPublished,
        });
      },
    },
    onThinkingChange: params.onThinkingChange,
    changeTitleInstruction: { enabled: false },
    hooks: {
      onTurnFailure: params.onTurnFailure,
    },
    // Codex ACP supports in-flight steering via the ACP backend's dedicated steer entrypoint.
    inFlightSteer: { enabled: true },
    pendingQueue: {
      drainAfterStartOrLoad: true,
      // The server releases only explicit actions (steer now, send now) while a turn is in flight.
      // Ordinary waiting messages stay queued for review.
      drainDuringTurn: true,
      inputConsumer: params.providerInputConsumer,
    },
    ...(process.env.HAPPIER_TRANSCRIPT_STORAGE === 'direct'
      ? {}
      : {
          sessionMedia: createAgentSessionMediaPersister({
            workingDirectory: params.directory,
            sessionId: params.session.sessionId,
            accessPolicy: createSessionMediaAccessPolicy({
              workingDirectory: params.directory,
              providerMediaRoots: [resolveConfiguredCodexHome(process.env)],
            }),
          }),
        }),
    ensureBackend: async () => {
      const permissionModeRaw = params.getPermissionMode?.() ?? params.permissionMode;
      const permissionMode = typeof permissionModeRaw === 'string' ? permissionModeRaw : undefined;
      const created = createCodexAcpBackend({
        cwd: params.directory,
        env: buildCodexAcpEnvOverrides({ baseEnv: params.processEnv }),
        mcpServers: params.mcpServers,
        permissionHandler: params.permissionHandler,
        permissionMode,
        reasoningSummary: params.reasoningSummary,
      });
      logger.debug(`[CodexACP] Backend created (command=${created.spawn.command})`);
      return created.backend as unknown as AgentBackend;
    },
  });

  return {
    ...runtime,
    rollbackConversation: async () => ({
      ok: false as const,
      errorCode: 'unsupported_action',
      errorMessage: 'Session rollback is unavailable for Codex ACP sessions',
    }),
  };
}
