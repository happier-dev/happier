import type { AcpBackend } from '@/agent/acp/AcpBackend';
import { importAcpReplaySidechainV1 } from '@/agent/acp/history/importAcpReplaySidechain';
import type { AcpReplaySidechainSessionClient } from '@/agent/acp/sessionClient';
import { logger } from '@/utils/logger';

export function importToolSidechain(params: Readonly<{
  agentId: string;
  sidechainId: string;
  remoteSessionId: string;
  fallbackText: string;
  session: AcpReplaySidechainSessionClient;
  isCurrent(): boolean;
}> & (
  | Readonly<{ createReplayBackend(): AcpBackend; readReplay?: never }>
  | Readonly<{ readReplay(): Promise<readonly unknown[]>; createReplayBackend?: never }>
)): Promise<void> | null {
  if (!params.isCurrent()) return null;
  const { remoteSessionId, fallbackText } = params;
  return (async () => {
    const backend = params.createReplayBackend?.();
    try {
      let replay: ReadonlyArray<unknown> = [];
      try {
        if (backend) {
          const loaded = await backend.loadSessionWithReplayCapture(remoteSessionId, { kind: 'detached' });
          if (loaded.sessionId !== remoteSessionId) throw new Error('ACP child replay returned a different provider session');
          replay = loaded.replay;
        } else if (params.readReplay) {
          replay = await params.readReplay();
        }
      } catch (error) {
        logger.warn(`[${params.agentId}] Child replay unavailable; using its launch result`, error);
      }
      if (!params.isCurrent()) return;
      await importAcpReplaySidechainV1({
        session: params.session,
        provider: params.agentId,
        remoteSessionId,
        sidechainId: params.sidechainId,
        replay: replay.length > 0 ? replay : fallbackText ? [{ type: 'message', role: 'agent', text: fallbackText }] : [],
      });
    } finally {
      await backend?.dispose({ preserveProviderSession: true }).catch(error => {
        logger.warn(`[${params.agentId}] Child replay transport cleanup failed`, error);
      });
    }
  })();
}
