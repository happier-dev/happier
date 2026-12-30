import { createNodeIrohHomeTunnelSession, readIrohRelayConfigFromEnv, type NodeIrohHomeTunnelSession } from '@happier-dev/iroh-native/node';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { endSavedHttpHomeComparisons } from '@/api/client/savedHttpHomeAnswer';
import { recordSilentHome, waitOnceForSilentHomes } from '@/api/client/silentHomeWait';
import { readServerHttpRuntimeHomeRecovery, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { requireCliIrohNative } from '@/packagedRuntime/installables/resolveCliIrohNative';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from '@/settings/accountSettings/accountSettingsRequestTimeout';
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
  const connection = await openRunnerHomeConnection(signal);
  if (!connection) return await run();
  try {
    return await run();
  } finally {
    await connection.close();
  }
}

/**
 * A command a person typed. A plain http address names the Home only near it: on a second computer nothing, or another
 * Home, answers there. Such a command holds the same connection as a runner until it ends. Where that fails as well,
 * the command runs as before and reports the outage in its own words, unless `onUnavailable` ends it: one that keeps
 * running would never get the connection back.
 */
export async function runWithTypedCommandHomeTransport<T>(run: () => Promise<T>, options: Readonly<{
  signal?: AbortSignal;
  onUnavailable?: (error: unknown) => never;
  /** Names the Home in the terminal while the person waits for the connection. */
  waitingLine?: boolean;
}> = {}): Promise<T> {
  const endHomeWaits = waitOnceForSilentHomes();
  const connection = await openTypedCommandHomeConnection(options).catch((error: unknown) => {
    logger.warnLocalFile('[CLI] No private connection to the Home for this command', {
      message: error instanceof Error ? error.message : 'unavailable' });
    options.onUnavailable?.(error);
    return null;
  });
  try {
    return await run();
  } finally {
    endHomeWaits();
    endSavedHttpHomeComparisons();
    await connection?.close();
  }
}

const WAITING_LINE_AFTER_MS = 2_000;

async function openTypedCommandHomeConnection({ signal, waitingLine }: Readonly<{
  signal?: AbortSignal; waitingLine?: boolean }>): Promise<RunnerHomeConnection | null> {
  // An added Session inherits the connection of its Session Host.
  if (!configuration.serverUrl || readHostedSessionScope()?.end) return null;
  const { profile } = await resolveCurrentCliHomeTargetWithProfile();
  const descriptor = profile?.homeConnectionDescriptor;
  if (!descriptor?.endpoints.some(endpoint => endpoint.kind === 'iroh')) return null;
  const { createLoopbackHomeIdentityProbe } = await import('./createLoopbackReadinessProbe');
  const line = waitingLine && process.stdout.isTTY && process.stderr.isTTY
    ? setTimeout(() => process.stderr.write(`Connecting to ${profile?.name ?? 'your Home'}…\n`), WAITING_LINE_AFTER_MS) : undefined;
  // Something can accept the connection and never answer. The private connection doesn't wait longer than a read would.
  const patience = AbortSignal.timeout(ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS);
  try {
    const nearby = await createLoopbackHomeIdentityProbe({ serverUrl: resolveServerHttpBaseUrl(),
      expectedServerIdentityId: descriptor.homeServerIdentityId, signal: signal ? AbortSignal.any([signal, patience]) : patience })();
    if (nearby.status === 'ready') return null;
    if (patience.aborted) recordSilentHome(resolveServerHttpBaseUrl());
    return await openRunnerHomeConnection(signal);
  } finally {
    clearTimeout(line);
  }
}

type RunnerHomeConnection = Readonly<{ close(): Promise<void> }>;

async function openRunnerHomeConnection(signal?: AbortSignal): Promise<RunnerHomeConnection | null> {
  const { target, profile } = await resolveCurrentCliHomeTargetWithProfile();
  // Released URL-only Homes retain the configured invocation route.
  if (!profile || !target.descriptor) return null;
  const { prepareDaemonHomeIrohTransport } = await import('@/daemon/peer/iroh/daemonHomeIrohTransport');
  let session: NodeIrohHomeTunnelSession | undefined;
  let relayUrls: string[] | undefined;
  const closeSession = async () => {
    await session?.shutdown().catch(() => logger.warnLocalFile('[Session] Failed to close the Iroh Account endpoint'));
  };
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
    return { async close() {
      await transport.release().catch(() => logger.warnLocalFile('[Session] Failed to release Home transport'));
      await closeSession();
    } };
  } catch (error) {
    await closeSession();
    throw error;
  }
}
