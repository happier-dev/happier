import {
  acquireHomeCarrierByPolicy,
  resolveDescriptorApplicationOrigin,
  HomeCarrierPolicyError,
  resolveHomeCarrierPreferredTransport,
  readHomeApplicationCarrierEligibilityFromEnv,
  type HomeApplicationCarrierEligibility,
  type HomeCarrierPreferredTransport,
} from '@happier-dev/cli-common/homeEnrollment';
import {
  classifyIrohHomeCarrierFailure,
  createNodeIrohHomeTunnelSession,
  readIrohRelayConfigFromEnv,
  type NodeIrohHomeTunnelSession,
} from '@happier-dev/iroh-native/node';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { readHomeEnrollmentCarrierFailure, type HomeEnrollmentCarrierFailure } from '@happier-dev/protocol/ssh/commandFailure';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { borrowServerHttpRuntimeHomeTunnel } from '@/api/client/serverHttpBaseUrl';
import { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { logger } from '@/ui/logger';
import { requireCliIrohNative } from '@/packagedRuntime/installables/resolveCliIrohNative';
import type { TerminalAuthEnrollmentRuntime } from './terminalAuthEnrollmentClient';

type HomeFeaturesFailure = Extract<CliServerFeaturesSnapshot, { status: 'error' }>;
type HomeApplicationObservationError = HomeCarrierPolicyError & Readonly<{ featuresFailure?: HomeFeaturesFailure }>;

export type AcquiredTerminalAuthEnrollmentRuntime =
  | Readonly<{
      ok: true;
      runtime: TerminalAuthEnrollmentRuntime;
      publicFeaturesSnapshot?: CliServerFeaturesSnapshot;
      close(): Promise<void>;
    }>
  | Readonly<{
      ok: false;
      reason: 'unavailable' | 'fail_closed';
      error: unknown;
      carrierFailure: HomeEnrollmentCarrierFailure;
      publicFeaturesFailure?: HomeFeaturesFailure;
    }>;

export async function closeTerminalAuthEnrollmentRuntime(
  acquired: Extract<AcquiredTerminalAuthEnrollmentRuntime, { ok: true }>,
  operation: string,
): Promise<void> {
  await acquired.close().catch(() => {
    logger.warn(`Failed to release the Home connection after ${operation}.`);
  });
}

type TerminalAuthEnrollmentRuntimeDeps = Readonly<{
  createSession(input: Readonly<{ keylessEndpoint: 'account_client'; relayPolicy?: 'automatic' | 'disabled'; relayUrls?: readonly string[] }>): Promise<NodeIrohHomeTunnelSession>;
  classifyFailure(error: unknown): Readonly<{ fallbackAllowed: boolean }>;
}>;

const DEFAULT_DEPS: TerminalAuthEnrollmentRuntimeDeps = {
  createSession: async (input) => await createNodeIrohHomeTunnelSession({ ...input, native: await requireCliIrohNative() }),
  classifyFailure: classifyIrohHomeCarrierFailure,
};

/**
 * Every credential-bearing caller receives its origin here, so an application
 * origin proves the descriptor's Home from public features before one can be sent.
 * An Iroh carrier needs no such read: its pinned EndpointId already proved the Home.
 */
async function observeHttpsHome(
  runtimeOrigin: string,
  descriptor: HomeConnectionDescriptorV1,
  signal?: AbortSignal,
): Promise<HomeApplicationObservationError | CliServerFeaturesSnapshot> {
  if (!HomeApplicationOriginV1Schema.safeParse(runtimeOrigin).success) {
    return new HomeCarrierPolicyError('unavailable', 'Selected Home application origin is unavailable');
  }
  const snapshot = await observeServerFeaturesSnapshot({
    serverUrl: runtimeOrigin,
    ...(signal ? { signal } : {}),
  });
  const identity = readServerIdentityIdFromFeaturesSnapshot(snapshot);
  if (identity === undefined) return Object.assign(new HomeCarrierPolicyError('unavailable', 'Declared HTTPS Home features are unavailable'),
    snapshot.status === 'error' ? { featuresFailure: snapshot, status: snapshot.httpStatus, authCategory: snapshot.reason === 'response_status' ? 'http_error'
      : snapshot.reason === 'timeout' ? 'deadline_elapsed' : snapshot.transportCategory ?? 'network_error' } : {});
  return identity === descriptor.homeServerIdentityId
    ? snapshot
    : new HomeCarrierPolicyError('identity_mismatch', 'Declared HTTPS origin does not report the selected Home');
}

export async function acquireTerminalAuthEnrollmentRuntime(
  descriptorOrTarget: HomeConnectionDescriptorV1 | ResolvedHomeTarget,
  preferredTransportOrDeps: HomeCarrierPreferredTransport | TerminalAuthEnrollmentRuntimeDeps = DEFAULT_DEPS,
  signal?: AbortSignal,
  applicationCarrierEligibility?: HomeApplicationCarrierEligibility,
): Promise<AcquiredTerminalAuthEnrollmentRuntime> {
  if ('descriptor' in descriptorOrTarget && !descriptorOrTarget.descriptor) {
    // Released URL-only profiles retain their explicitly selected HTTPS or
    // loopback destination. They gain no descriptor authority from this carrier.
    const target = descriptorOrTarget;
    return {
      ok: true,
      runtime: {
        runtimeOrigin: target.applicationUrl,
        carrier: 'https',
        authenticatedCredentialDestination: { kind: 'https', applicationUrl: target.applicationUrl },
      },
      close: async () => {},
    };
  }
  const descriptor = 'descriptor' in descriptorOrTarget
    ? descriptorOrTarget.descriptor!
    : descriptorOrTarget;
  const preferredTransport = typeof preferredTransportOrDeps === 'string'
    ? preferredTransportOrDeps
    : resolveHomeCarrierPreferredTransport(descriptor);
  const deps = typeof preferredTransportOrDeps === 'string' ? DEFAULT_DEPS : preferredTransportOrDeps;
  let session: NodeIrohHomeTunnelSession | null = null;
  let attemptedCarrier: HomeEnrollmentCarrierFailure['attemptedCarrier'] = 'none';
  let irohFailureReason: HomeEnrollmentCarrierFailure['reason'] | undefined;
  let observedHome: Awaited<ReturnType<typeof observeHttpsHome>> | undefined;
  const selectApplicationOrigin = (declared: string) => 'descriptor' in descriptorOrTarget ? descriptorOrTarget.applicationUrl : declared;
  const declaredOrigin = resolveDescriptorApplicationOrigin(descriptor);
  // A loopback address names whatever listens on this computer, and the identity it would answer with is public.
  const probesDeclaredOrigin = declaredOrigin !== null
    && !isLoopbackHostname(new URL(selectApplicationOrigin(declaredOrigin)).hostname);
  const shutdownCreatedSession = async (): Promise<void> => {
    const current = session;
    if (current) await current.shutdown();
  };
  const result = await acquireHomeCarrierByPolicy({
    applicationCarrierEligibility: applicationCarrierEligibility ?? readHomeApplicationCarrierEligibilityFromEnv(process.env),
    descriptor,
    preferredTransport,
    // As for the daemon and the browser, a verified declared origin serves at once: a native dial that can't reach the
    // Home takes QUIC's whole handshake limit. This read carries no sign-in, so even another Home's answer leaves Iroh open.
    ...(probesDeclaredOrigin ? { probeApplicationOrigin: async (applicationOrigin: string) => {
      observedHome = await observeHttpsHome(selectApplicationOrigin(applicationOrigin), descriptor, signal);
      if (observedHome instanceof HomeCarrierPolicyError) throw observedHome;
    } } : {}),
    acquireIroh: async ({ descriptor: requestedDescriptor, endpoint }) => {
      attemptedCarrier = 'iroh';
      const borrowed = await borrowServerHttpRuntimeHomeTunnel(requestedDescriptor, signal);
      if (borrowed) return { ...borrowed, value: borrowed.runtimeOrigin };
      if (!session) {
        // A finite Account-client helper must never register the Machine's
        // persisted EndpointId, even when it runs in an independent process.
        const relayConfig = readIrohRelayConfigFromEnv(process.env);
        const createdSession = await deps.createSession({ keylessEndpoint: 'account_client', relayPolicy: relayConfig.relayPolicy,
          ...(relayConfig.relayPolicy !== 'disabled' && endpoint.relayUrls ? { relayUrls: endpoint.relayUrls } : {}) });
        session = createdSession;
      }
      // A pending native dial settles when its dedicated endpoint shuts down.
      const onAbort = () => { void shutdownCreatedSession().catch(() => undefined); };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const lease = await session.ensureHomeTunnel({
          descriptor: requestedDescriptor,
          ...(signal ? { signal } : {}),
        });
        return { ...lease, value: lease.runtimeOrigin };
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
    classifyFailure: (error, stage) => {
      if (stage === 'application_origin_probe') return { fallbackAllowed: !signal?.aborted };
      const code = error && typeof error === 'object' && 'code' in error ? error.code : 'unknown';
      irohFailureReason = readHomeEnrollmentCarrierFailure({ attemptedCarrier: 'iroh', reason: code })?.reason ?? 'unknown';
      return deps.classifyFailure(error);
    },
  });

  const refuseDeclaredOrigin = (error: HomeApplicationObservationError) => ({
    ok: false as const,
    reason: error.code === 'unavailable' ? 'unavailable' as const : 'fail_closed' as const,
    error,
    ...(error.featuresFailure ? { publicFeaturesFailure: error.featuresFailure } : {}),
    carrierFailure: { attemptedCarrier: 'https' as const, reason: error.code,
      ...(irohFailureReason ? { irohAttempt: { outcome: 'unavailable' as const, reason: irohFailureReason } } : {}) },
  });
  if (result.kind === 'unavailable' || result.kind === 'fail_closed') {
    await shutdownCreatedSession().catch(() => undefined);
    if (result.kind === 'unavailable' && observedHome instanceof HomeCarrierPolicyError) return refuseDeclaredOrigin(observedHome);
    const code = result.error && typeof result.error === 'object' && 'code' in result.error
      ? result.error.code : 'unknown';
    const carrierFailure: HomeEnrollmentCarrierFailure = readHomeEnrollmentCarrierFailure({ attemptedCarrier, reason: code })
      ?? { attemptedCarrier, reason: 'unknown' };
    return { ok: false, reason: result.kind, error: result.error, carrierFailure };
  }

  if (result.kind === 'https') {
    await shutdownCreatedSession().catch(() => undefined);
    const runtimeOrigin = selectApplicationOrigin(result.runtimeOrigin);
    const observation = observedHome ?? await observeHttpsHome(runtimeOrigin, descriptor, signal);
    if (observation instanceof HomeCarrierPolicyError) return refuseDeclaredOrigin(observation);
    return {
      ok: true,
      publicFeaturesSnapshot: observation,
      runtime: {
        runtimeOrigin,
        carrier: 'https',
        authenticatedCredentialDestination: {
          kind: 'https',
          applicationUrl: runtimeOrigin,
        },
      },
      close: async () => {},
    };
  }

  return {
    ok: true,
    runtime: {
      runtimeOrigin: result.carrier.value,
      carrier: 'iroh',
      authenticatedCredentialDestination: {
        kind: 'iroh',
        endpointId: result.carrier.endpointId,
      },
    },
    close: async () => {
      const outcomes = await Promise.allSettled([
        result.release(),
        shutdownCreatedSession(),
      ]);
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === 'rejected' ? [outcome.reason] : [],
      );
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, 'Failed to release the Home tunnel and shut down its native session.');
      }
    },
  };
}
