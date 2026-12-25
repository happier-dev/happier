import { createNodeIrohHomeTunnelSession, readIrohRelayConfigFromEnv, type NodeIrohHomeTunnelSession } from '@happier-dev/iroh-native/node';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { readServerHttpRuntimeHomeRecovery, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { requireCliIrohNative } from '@/packagedRuntime/installables/resolveCliIrohNative';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { logger } from '@/ui/logger';

/** A primary runner holds its own Account-client carrier until its command ends.
 * It never registers or borrows the daemon's persisted Machine EndpointId. */
export async function runWithRunnerHomeTransport<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  // An added Session inherits the Account carrier held by its Session Host.
  if (readHostedSessionScope()?.end) {
    const readiness = await readServerHttpRuntimeHomeRecovery(resolveServerHttpBaseUrl())?.recover('closed');
    if (readiness && readiness.status !== 'ready') {
      const { DaemonHomeReadinessError } = await import('@/daemon/peer/iroh/failureClassification');
      throw new DaemonHomeReadinessError(readiness);
    }
    return await run();
  }
  const { target, profile } = await resolveCurrentCliHomeTargetWithProfile();
  // Released URL-only Homes retain the configured invocation route.
  if (!profile || !target.descriptor) return await run();
  const { prepareDaemonHomeIrohTransport } = await import('@/daemon/peer/iroh/daemonHomeIrohTransport');
  let session: NodeIrohHomeTunnelSession | undefined;
  let relayUrls: string[] | undefined;
  try {
    const transport = await prepareDaemonHomeIrohTransport({
      profile,
      runner: true,
      signal,
      runtime: {
        get endpoint() { return { relayUrls }; },
        async ensureHomeTunnel(input) {
          if (!session) {
            const endpoint = input.descriptor.endpoints.find(endpoint => endpoint.kind === 'iroh');
            const { relayPolicy } = readIrohRelayConfigFromEnv(process.env);
            relayUrls = relayPolicy === 'disabled' ? undefined : endpoint?.relayUrls;
            session = await createNodeIrohHomeTunnelSession({
              native: await requireCliIrohNative(),
              keylessEndpoint: 'account_client',
              relayPolicy,
              relayUrls,
            });
          }
          return await session.ensureHomeTunnel(input);
        },
      },
    });
    try {
      return await run();
    } finally {
      await transport.release().catch(() => logger.warnLocalFile('[Session] Failed to release Home transport'));
    }
  } finally {
    await session?.shutdown().catch(() => logger.warnLocalFile('[Session] Failed to close the Iroh Account endpoint'));
  }
}
