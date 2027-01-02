import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { readExplicitServerTlsOrigin } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { createNodeIrohHomeTunnelSession, readIrohRelayConfigFromEnv, type NodeIrohHomeTunnelSession } from '@happier-dev/iroh-native/node';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { endSavedHttpHomeComparisons, HOME_STAYED_SILENT } from '@/api/client/savedHttpHomeAnswer';
import { acceptAdmissionSilentHome, beginSessionStartHomeWaits, recordSilentHome, resolveHomeAnswerTimeoutMs, waitOnceForSilentHomes } from '@/api/client/silentHomeWait';
import { readServerHttpRuntimeHomeRecovery, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { matchesServerProfileAddress } from '@/configuration/serverSelection';
import type { DaemonHomeReadinessError } from '@/daemon/peer/iroh/failureClassification';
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
  const connection = await openRunnerHomeConnection(signal, { holdRunnerOrigin: true });
  if (!connection) return await run();
  try {
    return await run();
  } finally {
    await connection.close();
  }
}

export async function runWithTypedCommandHomeTransport<T>(run: () => Promise<T>, options: Readonly<{
  signal?: AbortSignal;
  namedSavedHome?: boolean;
  isDaemonForegroundStart?: () => Promise<boolean>;
  onUnavailable?: (error: unknown) => never;
  /** Names the Home in the terminal while the person waits for the connection. */
  waitingLine?: boolean;
}> = {}): Promise<T> {
  const endHomeWaits = waitOnceForSilentHomes();
  let connection: RunnerHomeConnection | null = null;
  try {
    connection = await openTypedCommandHomeConnection(options).catch((error: unknown) => {
      logger.warnLocalFile('[CLI] No private connection to the Home for this command', {
        message: error instanceof Error ? error.message : 'unavailable' });
      options.onUnavailable?.(error);
      return null;
    });
    return await run();
  } finally {
    endHomeWaits();
    endSavedHttpHomeComparisons();
    await connection?.close();
  }
}

const WAITING_LINE_AFTER_MS = 2_000;

async function openTypedCommandHomeConnection({ signal, waitingLine, namedSavedHome, isDaemonForegroundStart }: Readonly<{
  signal?: AbortSignal;
  waitingLine?: boolean;
  namedSavedHome?: boolean;
  isDaemonForegroundStart?: () => Promise<boolean>;
}>): Promise<RunnerHomeConnection | null> {
  // An added Session inherits the connection of its Session Host.
  if (!configuration.serverUrl || readHostedSessionScope()?.end) return null;
  const { profile } = await resolveCurrentCliHomeTargetWithProfile();
  const descriptor = profile?.homeConnectionDescriptor;
  if (!descriptor?.endpoints.some(endpoint => endpoint.kind === 'iroh')) return null;
  const serverUrl = resolveServerHttpBaseUrl();
  let knownSilent = false;
  if (await isDaemonForegroundStart?.()) {
    const { readDaemonForegroundSilentHome } = await import('@/daemon/controlClient');
    knownSilent = await readDaemonForegroundSilentHome(signal) === serverUrl;
    if (knownSilent) {
      beginSessionStartHomeWaits();
      acceptAdmissionSilentHome(serverUrl);
    }
  }
  const line = waitingLine && process.stdout.isTTY && process.stderr.isTTY
    ? setTimeout(() => process.stderr.write(`Connecting to ${profile?.name ?? 'your Home'}…\n`), WAITING_LINE_AFTER_MS) : undefined;
  // Something can accept the connection and never answer. The private connection doesn't wait longer than a read would.
  const selectHttps = readExplicitServerTlsOrigin(serverUrl);
  try {
    const patience = knownSilent ? undefined : AbortSignal.timeout((selectHttps ? resolveHomeAnswerTimeoutMs() : undefined)
      ?? ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS);
    const nearby = patience
      ? await (await import('./createLoopbackReadinessProbe')).createLoopbackHomeIdentityProbe({
        serverUrl, expectedServerIdentityId: descriptor.homeServerIdentityId,
        signal: signal ? AbortSignal.any([signal, patience]) : patience,
      })()
      : HOME_STAYED_SILENT;
    if (nearby.status === 'ready') return null;
    if (!selectHttps) {
      if (patience?.aborted) recordSilentHome(serverUrl);
      return await openRunnerHomeConnection(signal);
    }
    if (nearby.status !== 'server_unreachable') return null;

    const { classifyDaemonHomeCarrierFailure, DaemonHomeReadinessError } =
      await import('@/daemon/peer/iroh/failureClassification');
    const failure = new DaemonHomeReadinessError(nearby);
    const matchesAddress = (url: string | null | undefined) => Boolean(url && matchesServerProfileAddress({ serverUrl }, url));
    const announcedOrigin = resolveDescriptorApplicationOrigin(descriptor);
    if ((!namedSavedHome && (matchesAddress(process.env.HAPPIER_SERVER_URL) || matchesAddress(process.env.HAPPIER_LOCAL_SERVER_URL)))
      || (!matchesAddress(announcedOrigin) && !matchesAddress(descriptor.canonicalServerUrl))) return null;

    if (!classifyDaemonHomeCarrierFailure(failure).fallbackAllowed) return null;
    return await openRunnerHomeConnection(signal, { firstHttpsAnswer: { serverUrl, failure } });
  } finally {
    clearTimeout(line);
  }
}

type RunnerHomeConnection = Readonly<{ close(): Promise<void> }>;

async function openRunnerHomeConnection(
  signal?: AbortSignal,
  options: Readonly<{
    firstHttpsAnswer?: Readonly<{ serverUrl: string; failure: DaemonHomeReadinessError }>;
    holdRunnerOrigin?: true;
  }> = {},
): Promise<RunnerHomeConnection | null> {
  const { target, profile, applicationUrl } = await resolveCurrentCliHomeTargetWithProfile();
  // Released URL-only Homes retain the configured invocation route.
  if (!profile || !target.descriptor) return null;
  // A daemon-owned child inherits routing hints alongside the saved Home.
  const explicitHttps = options.holdRunnerOrigin && readExplicitServerTlsOrigin(applicationUrl)
    && !process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID?.trim()
    && [process.env.HAPPIER_SERVER_URL, process.env.HAPPIER_LOCAL_SERVER_URL].some(
      url => url && matchesServerProfileAddress({ serverUrl: applicationUrl }, url),
    );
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
      ...options,
      ...(explicitHttps ? { applicationCarrierEligibility: 'standard_only' } : {}),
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
