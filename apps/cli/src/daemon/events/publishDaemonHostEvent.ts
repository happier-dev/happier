import type { HostEventEnvelopeV1 } from '@happier-dev/protocol/plugins/events/hostV1';
import type { HostEventAccountAudience } from '@/plugins/runtime/invocation/services/events';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { logger } from '@/ui/logger';

export function publishDaemonHostEvent(event: HostEventEnvelopeV1, isShuttingDown: () => boolean, accountAudience?: HostEventAccountAudience): void {
  if (isShuttingDown()) return;
  const registryLease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
  if (!registryLease) return;
  try {
    const broker = registryLease.registry.stableEventsBroker;
    if (accountAudience) broker?.publishHostEventEnvelope(event, { accountAudience });
    else broker?.publishHostEventEnvelope(event);
  } catch (error) {
    logger.warn('[DAEMON RUN] Host Event projection failed (ignored)', {
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    void registryLease.release().catch((error) => {
      logger.warn('[DAEMON RUN] Host Event registry release failed (ignored)', {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }
}
