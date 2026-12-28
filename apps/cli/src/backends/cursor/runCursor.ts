import { createCursorAcpRuntime } from '@/backends/cursor/acp/runtime';
import { buildCursorRuntimeEnv } from '@/backends/cursor/utils/cursorRuntimeEnv';
import type { PermissionMode } from '@/api/types';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { formatProviderPromptErrorMessage } from '@/agent/runtime/formatProviderPromptErrorMessage';
import { runStandardAcpProvider, type StandardAcpProviderRunOptions } from '@/agent/runtime/runStandardAcpProvider';
import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';

export async function runCursor(opts: StandardAcpProviderRunOptions & {
  credentials: Credentials;
  permissionMode?: PermissionMode;
  cursorBinaryPath?: string;
  cursorAgentFallbackEnabled?: boolean;
  cursorApiEndpoint?: string;
}): Promise<void> {
  const runtimeEnv = buildCursorRuntimeEnv(opts);
  const hasRuntimeEnv = Object.keys(runtimeEnv).length > 0;

  await runStandardAcpProvider(opts, {
    flavor: 'cursor',
    backendDisplayName: 'Cursor',
    uiLogPrefix: '[Cursor]',
    providerName: 'Cursor',
    waitingForCommandLabel: 'Cursor',
    agentMessageType: 'cursor',
    // `CursorAcpBackend` implements `session/load`, so an explicit resume must not silently
    // fork a fresh Cursor session when the load fails.
    declaredSessionLoadSupport: true,
    machineMetadata: initialMachineMetadata,
    loadTerminalDisplay: async () => (await import('@/backends/cursor/ui/CursorTerminalDisplay')).CursorTerminalDisplay,
    resolveRuntimeDirectory: ({ session, metadata }) => session.getMetadataSnapshot()?.path ?? metadata.path,
    createRuntime: ({ directory, machineId, session, messageBuffer, mcpServers, permissionHandler, setThinking, getPermissionMode, memoryRecallGuidanceEnabled, processEnv, startupOverrides, providerInputConsumer }) => createCursorAcpRuntime({
      directory,
      machineId,
      session,
      messageBuffer,
      mcpServers,
      permissionHandler,
      onThinkingChange: setThinking,
      memoryRecallGuidanceEnabled,
      getPermissionMode,
      env: hasRuntimeEnv ? { ...processEnv, ...runtimeEnv } : processEnv,
      startupOverrides,
      providerInputConsumer,
    }),
    onAttachMetadataSnapshotMissing: (error) => {
      logger.debug(
        '[cursor] Failed to fetch session metadata snapshot before attach startup update; continuing without metadata write (non-fatal)',
        error ?? undefined,
      );
    },
    formatPromptErrorMessage: formatProviderPromptErrorMessage,
  });
}
