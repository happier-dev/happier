import { classifyIrohHomeCarrierFailure, IrohError } from '@happier-dev/iroh-native/node';
import {
  createManagedEndpointSupervisor,
  DEFAULT_MANAGED_CONNECTION_POLICY,
  type ReadinessProbeResult,
} from '@happier-dev/connection-supervisor';
import type { FeaturesResponse, HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { getOrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { createServerAddressComparableKey, readExplicitServerTlsOrigin } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import {
  acquireHomeCarrierByPolicy,
  HomeCarrierPolicyError,
  readHomeApplicationCarrierEligibilityFromEnv,
  resolveDescriptorApplicationOrigin,
  type HomeApplicationCarrierEligibility,
} from '@happier-dev/cli-common/homeEnrollment';
import { assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeTarget, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';

import {
  createLoopbackHomeIdentityProbe,
  createLoopbackReadinessProbe,
  HOME_IDENTITY_MISMATCH_FAILURE_CODE,
} from '@/api/connection/createLoopbackReadinessProbe';
import { classifyTransportErrorToProbeResult } from '@/api/connection/classifyTransportErrorToProbeResult';
import { publishServerHttpRuntimeOrigin, readPublishedDirectHomeOrigin } from '@/api/client/serverHttpBaseUrl';
import { matchesServerProfileAddress, readActiveServerFromSettingsFile, resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { logger } from '@/ui/logger';
import { resolveCurrentCliHomeTarget, resolveCurrentCliHomeTargetWithProfile, withCliInvocationHomeEndpoints } from '@/server/homeTarget';
import { configuration } from '@/configuration';
import { tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { assertSavedHttpHomeAnswering, forgetSavedHttpHomeAnswer, readSavedHttpHomeIdentityIds, SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { HttpStatusError } from '@/api/client/httpStatusError';
import { isStoredSignInBearerRefusal, renewRefusedStoredSignIn, StoredSignInRenewalUnavailable } from '@/auth/refreshStoredCredentials';
import { assertDaemonHomeCertificateProcessAccess, fetchHomeConnectionObservation, hasConfiguredHomeCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import {
  getServerProfile,
  setServerProfileEndpointsById,
  adoptServerProfileHomeConnectionDescriptor,
  ServerProfileDescriptorRevisionError,
  ServerProfileIdentityMismatchError,
  type ServerProfile,
} from '@/server/serverProfiles';

import type { DaemonMachineIrohRuntime } from './daemonMachineIrohRuntime';
import { classifyDaemonHomeCarrierFailure, DaemonHomeReadinessError, isMissingDaemonHomeCertificate } from './failureClassification';
import { createHomeCarrierOrigin } from './homeCarrierOrigin';

type ProbeInput = Readonly<{
  serverUrl: string;
  token: string;
  expectedServerIdentityId: string;
  signInServerId?: string;
  signal?: AbortSignal;
}>;

type IdentityProbeInput = Readonly<{
  serverUrl: string;
  expectedServerIdentityId: string;
  signal?: AbortSignal;
}>;

export type DaemonHomeTransport = Readonly<{
  carrier: 'standard' | 'iroh';
  observedPath: 'direct' | 'relay' | 'unknown';
  authenticatedHomeServerIdentityId: string | null;
  selectionReason?: 'client_certificate_missing';
  release(): Promise<void>;
  reacquire(mode?: 'closed'): Promise<ReadinessProbeResult>;
  verifyAuthenticated(token: string, options?: { reuseStartupVerification?: true }): Promise<ReadinessProbeResult>;
}>;

/** A plain http Home that published no descriptor and was reached before. */
function isSavedHttpHome(profile: DaemonHomeProfile): boolean {
  return Boolean(profile.id && readSavedHttpHomeIdentityIds(profile.id, resolveServerProfileApiUrl(profile)).length > 0);
}

const noRelease = async (): Promise<void> => undefined;

type DaemonHomeProfile = Pick<ServerProfile, 'serverUrl' | 'localServerUrl' | 'homeConnectionDescriptor' | 'homeConnectionDescriptorAuthority'> & Readonly<{ id?: string }>;

/**
 * Returns the Home's advertised `machineRelayUrls` only when the saved profile
 * holds an exact (authenticated/verified) descriptor. Advisory descriptors are
 * never trusted for Machine relay configuration.
 */
export function readExactProfileHomeMachineRelayUrls(
  profile: Pick<ServerProfile, 'homeConnectionDescriptor' | 'homeConnectionDescriptorAuthority'> | null | undefined,
): readonly string[] | undefined {
  if (!profile || profile.homeConnectionDescriptorAuthority !== 'exact') return undefined;
  const urls = profile.homeConnectionDescriptor?.machineRelayUrls;
  return urls && urls.length > 0 ? urls : undefined;
}

/** Retain the invocation's URL-only metadata before transport starts reading it.
 * Only authenticated publication may subsequently establish Home authority. */
export async function resolveCurrentDaemonHomeProfile(): Promise<ServerProfile> {
  const { target, profile } = await resolveCurrentCliHomeTargetWithProfile();
  if (profile) return profile;
  return await setServerProfileEndpointsById({
    id: configuration.activeServerId,
    serverUrl: target.canonicalAuthUrl,
    localServerUrl: configuration.apiServerUrl,
    webappUrl: configuration.webappUrl,
  });
}

type PrepareDaemonHomeIrohTransportInput = Readonly<{
  runtime: (Pick<DaemonMachineIrohRuntime, 'ensureHomeTunnel'> & Readonly<{
    endpoint?: Pick<DaemonMachineIrohRuntime['endpoint'], 'relayUrls'>;
  }>) | null;
  profile: DaemonHomeProfile;
  runner?: true;
  /** The Session Host captures its application URL before the first reconnect. */
  holdRunnerOrigin?: true;
  /** The typed HTTPS command already attempted this direct address. Only initial selection uses that answer. */
  firstHttpsAnswer?: Readonly<{ serverUrl: string; failure: DaemonHomeReadinessError }>;
  applicationCarrierEligibility?: HomeApplicationCarrierEligibility;
  token?: string;
  readProfile?: () => Promise<DaemonHomeProfile>;
  identityProbe?: (input: IdentityProbeInput) => Promise<ReadinessProbeResult>;
  probe?: (input: ProbeInput) => Promise<ReadinessProbeResult>;
  observeUnavailable?: (readiness: ReadinessProbeResult) => void;
  publishRuntimeOrigin?: (...args: Parameters<typeof publishServerHttpRuntimeOrigin>) => (() => void) | Promise<() => void>;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
}>;

type SelectedMissingCertificatePeer = Readonly<{ homeServerIdentityId: string; endpointId: string }>;

type ActiveDaemonHomeTransport = Omit<DaemonHomeTransport, 'reacquire'> & Readonly<{
  isConnectionActive?(): Promise<boolean>;
  verifyIdentity?(): Promise<ReadinessProbeResult>;
  selectedMissingCertificatePeer?: SelectedMissingCertificatePeer;
}>;

function homeTransportFailureReadiness(error: unknown): ReadinessProbeResult {
  if (error instanceof DaemonHomeReadinessError) return error.probe;
  const probe = classifyTransportErrorToProbeResult(error);
  if (probe) return probe;
  const classification = classifyIrohHomeCarrierFailure(error);
  return {
    status: classification.failureClass === 'identity-auth' || classification.failureClass === 'descriptor-integrity'
      ? 'auth_failed' : 'server_unreachable',
    errorMessage: error instanceof Error ? error.message : 'Home transport acquisition failed closed',
  };
}

async function waitForDaemonHomeReadiness(
  probe: () => Promise<ReadinessProbeResult>,
  signal?: AbortSignal,
  observeUnavailable?: PrepareDaemonHomeIrohTransportInput['observeUnavailable'],
): Promise<ReadinessProbeResult> {
  // Startup waits before publishing a verified origin or successor control state.
  // The existing endpoint owner supplies retry/backoff; reconnect already has
  // its own supervisor and continues to consume one-attempt probes below.
  const supervisor = createManagedEndpointSupervisor({
    ...DEFAULT_MANAGED_CONNECTION_POLICY,
    probeReadiness: probe,
    onStateChange: (state) => {
      if (state.phase === 'offline') {
        if (state.lastProbe) observeUnavailable?.(state.lastProbe);
        logger.warnLocalFile('[DAEMON RUN] Waiting for verified Home transport', {
          status: state.lastProbe?.status,
          nextRetryAt: state.nextRetryAt,
        });
      }
    },
  });
  let unsubscribe = () => {};
  let onAbort = () => {};
  try {
    return await new Promise<ReadinessProbeResult>((resolve, reject) => {
      onAbort = () => resolve({ status: 'server_unreachable', errorMessage: 'Home transport is released' });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      unsubscribe = supervisor.subscribe((state) => {
        if (state.phase === 'online') resolve({ status: 'ready' });
        if (state.phase === 'auth_failed' && state.lastProbe) resolve(state.lastProbe);
        if (state.failure?.retryable === false && state.lastProbe) resolve(state.lastProbe);
      });
      void supervisor.start().catch(reject);
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    unsubscribe();
    await supervisor.stop();
  }
}

function withReacquisition(
  input: PrepareDaemonHomeIrohTransportInput,
  initial: ActiveDaemonHomeTransport,
  releaseOrigin: () => Promise<void>,
): DaemonHomeTransport {
  let active = initial;
  let activeRelease = initial.release;
  const pendingReleases = new Set([releaseOrigin, initial.release]);
  let released = false;
  let closing = false;
  let releaseInFlight: Promise<void> | null = null;
  let reacquireInFlight: Promise<ReadinessProbeResult> | null = null;
  let authenticatedToken = input.token;
  const startupAuthenticatedIdentity = initial.authenticatedHomeServerIdentityId;
  let acceptedDescriptorRevision = input.profile.homeConnectionDescriptor?.revision ?? null;
  // Later tries of a long outage keep to the connection owner's pauses alone.
  let lastAttemptReady = true;
  const readinessCancellation = new AbortController();
  const readinessSignal = input.signal
    ? AbortSignal.any([input.signal, readinessCancellation.signal])
    : readinessCancellation.signal;
  async function reacquire(token = authenticatedToken, mode?: 'closed'): Promise<ReadinessProbeResult> {
    if (released || closing) return { status: 'server_unreachable', errorMessage: 'Home transport is released' };
    if (reacquireInFlight) return await reacquireInFlight;
    reacquireInFlight = (async (): Promise<ReadinessProbeResult> => {
      try {
        // Reconnect can verify a bridge over HTTP when its native status is
        // unknown. A hosted Session's shortcut needs a positive native status.
        const connectionActive = await active.isConnectionActive?.().catch(() => mode === 'closed' ? false : undefined);
        // An already verified standard route has no native status to read.
        if (mode === 'closed' && connectionActive !== false) return { status: 'ready' };
        const currentProfile = await (input.readProfile ?? (async () => input.profile.id
          ? withCliInvocationHomeEndpoints(await getServerProfile(input.profile.id))
          : input.profile))().catch((error: unknown) => {
          // A removed saved profile retires the target, rather than representing
          // an optional carrier outage that the reconnect supervisor can retry.
          throw new DaemonHomeReadinessError({ status: 'auth_failed',
            errorMessage: error instanceof Error ? error.message : 'Home profile is unavailable' });
        });
        if (input.runner && currentProfile.homeConnectionDescriptor?.homeServerIdentityId
          !== input.profile.homeConnectionDescriptor?.homeServerIdentityId) {
          return { status: 'auth_failed', errorMessage: 'Home identity did not match the running Session Host' };
        }
        if (active.carrier === 'iroh' && !currentProfile.homeConnectionDescriptor) {
          return {
            status: 'server_unreachable',
            errorMessage: 'Selected Iroh Home transport cannot be replaced without a current connection descriptor',
          };
        }
        const currentDescriptor = currentProfile.homeConnectionDescriptor;
        // A socket reconnect does not itself retire a healthy Home bridge.
        // Keep its publication while the same descriptor still serves it;
        // only a failed probe or a descriptor change needs a replacement.
        const sameIrohDescriptor = active.carrier === 'iroh'
          && currentDescriptor?.revision === acceptedDescriptorRevision;
        const relayOnlyRecovery = sameIrohDescriptor
          && Boolean(input.runtime?.endpoint?.relayUrls?.length)
          && currentDescriptor.endpoints.some((endpoint) => endpoint.kind === 'iroh'
            && Boolean(endpoint.relayUrls?.length && endpoint.directAddresses?.length));
        // Once QUIC has ended, verifying its old listener can block on a
        // redial of the old address. Select a verified route directly.
        if (sameIrohDescriptor && connectionActive !== false) {
          const currentReadiness = token
            ? await active.verifyAuthenticated(token)
            : await active.verifyIdentity?.();
          if (currentReadiness?.status === 'ready' || currentReadiness?.status === 'auth_failed') return currentReadiness;
        }
        const replacement = await prepareDaemonHomeIrohTransportOnce(
          {
            ...input,
            ...(token ? { token } : {}),
            ...(input.runner ? { signal: readinessSignal } : {}),
            isCancelled: () => closing || released,
          },
          currentProfile,
          { relayOnlyRecovery, selectedMissingCertificatePeer: active.selectedMissingCertificatePeer,
            awaitDeclaredOrigin: lastAttemptReady },
        );
        if (closing || released) {
          pendingReleases.add(replacement.release);
          await replacement.release();
          pendingReleases.delete(replacement.release);
          return { status: 'server_unreachable', errorMessage: 'Home transport is released' };
        }
        const predecessorRelease = activeRelease;
        active = replacement;
        activeRelease = replacement.release;
        acceptedDescriptorRevision = currentDescriptor?.revision ?? null;
        pendingReleases.add(activeRelease);
        try {
          await predecessorRelease();
          pendingReleases.delete(predecessorRelease);
        } catch {
          // Keep custody of a failed predecessor release for final teardown.
        }
        return { status: 'ready' };
      } catch (error) {
        if (closing || released) {
          return { status: 'server_unreachable', errorMessage: 'Home transport is released' };
        }
        return homeTransportFailureReadiness(error);
      }
    })().then(readiness => {
      lastAttemptReady = readiness.status === 'ready';
      return readiness;
    }).finally(() => {
      reacquireInFlight = null;
    });
    return await reacquireInFlight;
  }
  return {
    get carrier() {
      return active.carrier;
    },
    get observedPath() {
      return active.observedPath;
    },
    get selectionReason() {
      return active.selectionReason;
    },
    get authenticatedHomeServerIdentityId() {
      return closing || input.signal?.aborted ? null : active.authenticatedHomeServerIdentityId;
    },
    async release() {
      if (released) return;
      closing = true;
      readinessCancellation.abort();
      releaseInFlight ??= (async () => {
        await reacquireInFlight?.catch(() => undefined);
        const errors: unknown[] = [];
        for (const release of [...pendingReleases]) {
          try {
            await release();
            pendingReleases.delete(release);
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, 'Failed to release every daemon Home transport.');
        released = true;
      })().finally(() => {
        releaseInFlight = null;
      });
      return await releaseInFlight;
    },
    reacquire: mode => reacquire(undefined, mode),
    async verifyAuthenticated(token, options) {
      if (released || closing) return { status: 'server_unreachable', errorMessage: 'Home transport is released' };
      if (isSavedHttpHome(input.profile)) {
        // Startup continues without this Home; the connection owner keeps asking who answers.
        authenticatedToken = token;
        return await reacquire(token);
      }
      // Carrier selection already checked identity and authenticated this sign-in
      // unless startup had to wait for renewal or establish a new sign-in.
      if (options?.reuseStartupVerification && active === initial && !readinessSignal.aborted
        && token === input.token && startupAuthenticatedIdentity
        && startupAuthenticatedIdentity === input.profile.homeConnectionDescriptor?.homeServerIdentityId) {
        return { status: 'ready' };
      }
      const readiness = await waitForDaemonHomeReadiness(() => reacquire(token), readinessSignal, input.observeUnavailable);
      if (readiness.status === 'ready') authenticatedToken = token;
      return readiness;
    },
  };
}

async function defaultIdentityProbe(input: IdentityProbeInput): Promise<ReadinessProbeResult> {
  return await createLoopbackHomeIdentityProbe(input)();
}

async function defaultProbe(input: ProbeInput): Promise<ReadinessProbeResult> {
  return await createLoopbackReadinessProbe(input)();
}

async function prepareDaemonHomeIrohTransportOnce(
  input: PrepareDaemonHomeIrohTransportInput,
  profile: DaemonHomeProfile,
  options: Readonly<{
    initialSelection?: boolean;
    selectedMissingCertificatePeer?: SelectedMissingCertificatePeer;
    relayOnlyRecovery?: boolean;
    superviseReadiness?: boolean;
    /** The first try of an outage: a restarting Home is usually back before an Iroh dial gives up. */
    awaitDeclaredOrigin?: boolean;
  }> = {},
): Promise<ActiveDaemonHomeTransport> {
  assertDaemonHomeCertificateProcessAccess(resolveServerProfileApiUrl(profile));
  const descriptor = profile.homeConnectionDescriptor;
  let authenticatedHomeServerIdentityId: string | null = null;
  let needsHomeBinding = !descriptor || profile.homeConnectionDescriptorAuthority === 'advisory';
  const observeHomeBinding = async (serverUrl: string, token: string) => {
    if (profile.id && needsHomeBinding) {
      const { observeServerProfileHomeConnection } = await import('@/server/profileObservation');
      const observation = {
        profileId: profile.id, serverUrl, token, signal: input.signal,
        ...(!descriptor ? { fetchImpl: fetchHomeConnectionObservation, readGatewayRefusal: true as const } : {}),
      };
      const observed = await observeServerProfileHomeConnection(observation).catch(async (error: unknown) => {
        if (!(error instanceof HttpStatusError) || !('code' in error)
          || !isStoredSignInBearerRefusal(error.response.status, { error: error.code })) throw error;
        const next = await renewRefusedStoredSignIn(observation.profileId, token, serverUrl);
        input.signal?.throwIfAborted();
        if (!next) throw error;
        return await observeServerProfileHomeConnection({ ...observation, token: next.token });
      });
      authenticatedHomeServerIdentityId = observed.serverIdentityId ?? authenticatedHomeServerIdentityId;
      if (observed.descriptorOutcome !== 'unavailable') needsHomeBinding = false;
    }
  };
  // Startup renews a sign-in that is due over this route, so its first selection only identifies the Home then;
  // `verifyAuthenticated` answers for the renewed one. Read per try: a sign-in can become due while the Home is away.
  const isStartup = options.initialSelection || options.superviseReadiness;
  const readToken = () => isStartup && input.token && tokenExpiresSoon(input.token) ? undefined : input.token;
  if (!descriptor) {
    if (input.token) {
      const serverUrl = resolveServerProfileApiUrl(profile);
      // Every start and reconnect is a new connection.
      forgetSavedHttpHomeAnswer(serverUrl);
      // The observation reads any failure as an unreadable Home, so ask the gate for the reason first.
      try {
        await assertSavedHttpHomeAnswering(serverUrl, { signal: input.signal, serverId: profile.id, token: input.token });
        const token = readToken();
        if (token) await observeHomeBinding(serverUrl, token);
      } catch (error) {
        if (!(error instanceof SavedHttpHomeUnavailableError || error instanceof StoredSignInRenewalUnavailable)) throw error;
        const away: ReadinessProbeResult = error instanceof SavedHttpHomeUnavailableError
          ? error.readiness
          : { status: 'server_unreachable', errorMessage: error.message };
        // Local control stays available while this Home is away. A connection to it still needs the right answer.
        if (options.superviseReadiness) input.observeUnavailable?.(away);
        else throw new DaemonHomeReadinessError(away);
      }
    }
    return {
      carrier: 'standard',
      observedPath: 'unknown',
      get authenticatedHomeServerIdentityId() { return authenticatedHomeServerIdentityId; },
      release: noRelease,
      verifyAuthenticated: async token => {
        await observeHomeBinding(resolveServerProfileApiUrl(profile), token);
        return { status: 'ready' };
      },
    };
  }
  const resolvedTarget = await resolveHomeTarget({
    input: { kind: 'descriptor', descriptor, authority: 'current_connection' },
    readSavedProfile: async () => null,
  });
  const expectedHomeServerIdentityId = resolvedTarget.homeServerIdentityId;
  if (!expectedHomeServerIdentityId) throw new Error('Resolved daemon Home target has no stable identity');

  const probe = input.probe ?? (async (probeInput: ProbeInput) => await defaultProbe({
    ...probeInput, signInServerId: profile.id, signal: input.signal,
  }));
  const identityProbe = input.identityProbe ?? (
    input.probe
      ? async ({ serverUrl, expectedServerIdentityId }: IdentityProbeInput) => await input.probe!({
        serverUrl,
        token: input.token ?? '',
        expectedServerIdentityId,
      })
      : async (probeInput: IdentityProbeInput) => await defaultIdentityProbe({ ...probeInput, signal: input.signal })
  );
  // A Home without an alternate carrier keeps its existing readiness wait.
  const checkIrohReadiness = async (check: () => Promise<ReadinessProbeResult>) => options.superviseReadiness
    ? await waitForDaemonHomeReadiness(check, input.signal, input.observeUnavailable)
    : await check();
  const publish = input.publishRuntimeOrigin ?? publishServerHttpRuntimeOrigin;
  const verifyAuthenticatedConnection = async (serverUrl: string, token: string) => {
    const readiness = await probe({ serverUrl, token, expectedServerIdentityId: expectedHomeServerIdentityId });
    if (readiness.status === 'ready') {
      authenticatedHomeServerIdentityId = expectedHomeServerIdentityId;
      await observeHomeBinding(serverUrl, token);
    }
    return readiness;
  };
  const activateTrustedFallback = async (serverUrl: string): Promise<ActiveDaemonHomeTransport> => {
    if (input.signal?.aborted || input.isCancelled?.()) {
      throw new DaemonHomeReadinessError({ status: 'server_unreachable', errorMessage: 'Home transport is released' });
    }
    const unpublish = await publish(serverUrl, 'https', undefined, profile.id ?? configuration.activeServerId);
    return {
      carrier: 'standard',
      observedPath: 'unknown',
      get authenticatedHomeServerIdentityId() { return authenticatedHomeServerIdentityId; },
      release: async () => unpublish(),
      verifyAuthenticated: async (token) => await verifyAuthenticatedConnection(serverUrl, token),
    };
  };
  const acquireNativeLease = async (signal?: AbortSignal) => {
    const ensureHomeTunnel = input.runtime?.ensureHomeTunnel;
    if (!ensureHomeTunnel) {
      throw new IrohError('unavailable', 'Native Iroh Home transport is unavailable');
    }
    return await ensureHomeTunnel({ descriptor, ...(signal ? { signal } : {}),
      ...(options.relayOnlyRecovery ? { relayOnly: true } : {}) });
  };
  const selectedPeer = options.selectedMissingCertificatePeer;
  const recoversSelectedPeer = selectedPeer !== undefined
    && descriptor.homeServerIdentityId === selectedPeer.homeServerIdentityId
    && descriptor.endpoints.find(endpoint => endpoint.kind === 'iroh')?.endpointId === selectedPeer.endpointId;
  const savedPairingOrigin = profile.id && profile.homeConnectionDescriptorAuthority === 'exact'
    && !getOrganizationPolicyLock(configuration.organizationPolicy, 'home')
    ? HomeApplicationOriginV1Schema.safeParse(
      readActiveServerFromSettingsFile(configuration.settingsFile)?.servers[profile.id]?.pairingServerUrl,
    ).data : undefined;

  const firstHttpsAnswer = options.initialSelection ? input.firstHttpsAnswer : undefined;
  let verifiedApplicationOrigin: string | undefined;
  let missingCertificate: DaemonHomeReadinessError | undefined;
  const verifyDirectOrigin = async (runtimeOrigin: string): Promise<void> => {
    if (input.runner && !HomeApplicationOriginV1Schema.safeParse(runtimeOrigin).success) {
      throw new HomeCarrierPolicyError('unavailable', 'Selected Home application origin is unavailable');
    }
    if (firstHttpsAnswer && matchesServerProfileAddress(firstHttpsAnswer, runtimeOrigin)) throw firstHttpsAnswer.failure;
    const token = readToken();
    const readiness = token
      ? await verifyAuthenticatedConnection(runtimeOrigin, token)
      : await identityProbe({ serverUrl: runtimeOrigin, expectedServerIdentityId: expectedHomeServerIdentityId });
    if (readiness.status !== 'ready') {
      throw new DaemonHomeReadinessError({
        ...readiness,
        errorMessage: `Trusted HTTPS Home verification failed: ${readiness.errorMessage ?? readiness.status}`,
      });
    }
  };

  const verifySavedOrigin = async (savedOrigin: string, named: boolean, certificateConfigured: boolean): Promise<boolean> => {
    try {
      await verifyDirectOrigin(savedOrigin);
      return true;
    } catch (error) {
      if ((firstHttpsAnswer || (input.runner && !options.initialSelection))
        && error instanceof DaemonHomeReadinessError && error.code === 'client_certificate_unavailable') throw error;
      if (classifyDaemonHomeCarrierFailure(error, { named, certificateConfigured }).fallbackAllowed) return false;
      throw error;
    }
  };

  const verifyApplicationOrigin = async (applicationOrigin: string): Promise<string> => {
    const target = { canonicalAuthUrl: descriptor.canonicalServerUrl, applicationUrl: applicationOrigin };
    const runtimeOrigin = resolveServerProfileApiUrl(profile, target);
    const declaredRoute = resolveServerProfileApiUrl({ serverUrl: profile.serverUrl }, target);
    const originKey = createServerAddressComparableKey(applicationOrigin);
    const runtimeKey = createServerAddressComparableKey(runtimeOrigin);
    const savedKey = savedPairingOrigin ? createServerAddressComparableKey(savedPairingOrigin) : undefined;
    const usesSavedOrigin = runtimeKey === savedKey && savedKey !== originKey && runtimeOrigin !== declaredRoute;
    const isAnnounced = usesSavedOrigin || runtimeKey === originKey;
    // A handover of the saved route keeps the announced route available on reconnect.
    const savedOrigin = isAnnounced && savedKey !== originKey ? savedPairingOrigin : undefined;
    const namesSavedOrigin = Boolean(savedOrigin
      && matchesServerProfileAddress({ serverUrl: savedOrigin }, process.env.HAPPIER_SERVER_URL ?? ''));
    const namesCanonicalOrigin = namesSavedOrigin && savedKey === createServerAddressComparableKey(descriptor.canonicalServerUrl);
    const named = usesSavedOrigin || (namesSavedOrigin && !namesCanonicalOrigin);
    const savedCertificateConfigured = savedOrigin !== undefined && hasConfiguredHomeCertificateForUrl(savedOrigin);
    const preferSavedOrigin = named || Boolean(savedOrigin && (
      savedCertificateConfigured
        || (!namesCanonicalOrigin && readExplicitServerTlsOrigin(savedOrigin))
    ));
    const directOrigin = usesSavedOrigin ? declaredRoute : runtimeOrigin;
    if (savedOrigin && preferSavedOrigin && await verifySavedOrigin(savedOrigin, named, savedCertificateConfigured)) return savedOrigin;
    try {
      await verifyDirectOrigin(directOrigin);
    } catch (error) {
      if (!(error instanceof DaemonHomeReadinessError)) throw error;
      if (input.runner && (error.probe.status === 'auth_failed' || error.code === HOME_IDENTITY_MISMATCH_FAILURE_CODE)) {
        throw new IrohError('identity_mismatch', error.probe.errorMessage ?? 'Declared HTTPS origin does not report the selected Home');
      }
      if (((options.initialSelection && !input.runner) || recoversSelectedPeer) && input.runtime?.ensureHomeTunnel
        && createServerAddressComparableKey(profile.serverUrl) === createServerAddressComparableKey(descriptor.canonicalServerUrl)
        && readExplicitServerTlsOrigin(directOrigin) === readExplicitServerTlsOrigin(applicationOrigin)
        && isAnnounced && isMissingDaemonHomeCertificate(error)) {
        missingCertificate = error;
      } else if (savedOrigin && !preferSavedOrigin && classifyDaemonHomeCarrierFailure(error).fallbackAllowed
        && await verifySavedOrigin(savedOrigin, named, savedCertificateConfigured)) {
        return savedOrigin;
      }
      throw error;
    }
    return directOrigin;
  };
  const probeApplicationOrigin = async (applicationOrigin: string): Promise<void> => {
    verifiedApplicationOrigin = await verifyApplicationOrigin(applicationOrigin);
  };
  const classifyFailure = (error: unknown, stage: 'application_origin_probe' | 'iroh_acquisition') =>
    stage === 'application_origin_probe' && missingCertificate && error === missingCertificate
      ? { fallbackAllowed: true }
      : classifyDaemonHomeCarrierFailure(error);
  const selection = await acquireHomeCarrierByPolicy({
    applicationCarrierEligibility: input.applicationCarrierEligibility
      ?? readHomeApplicationCarrierEligibilityFromEnv(process.env),
    descriptor,
    preferredTransport: resolvedTarget.preferredTransport,
    classifyFailure,
    // A verified declared origin serves ordinary readiness immediately. Native
    // acquisition is needed only when that route is unavailable, as in the
    // shared browser policy; an optional QUIC dial must not serialize startup.
    probeApplicationOrigin,
    ...(options.awaitDeclaredOrigin ? { waitForApplicationOrigin: async (applicationOrigin, failure, signal) => {
      // The refusal just read is the first answer, so its announced wait counts before the next one.
      let answered: ReadinessProbeResult | undefined = homeTransportFailureReadiness(failure);
      let refusal: { error: unknown } | undefined;
      const readiness = await waitForDaemonHomeReadiness(async () => {
        const first = answered;
        answered = undefined;
        if (first) return first;
        try {
          await probeApplicationOrigin(applicationOrigin);
          return { status: 'ready' };
        } catch (error) {
          const result = homeTransportFailureReadiness(error);
          if (classifyFailure(error, 'application_origin_probe').fallbackAllowed) return result;
          refusal = { error };
          return { status: 'auth_failed' };
        }
      }, input.signal ? AbortSignal.any([input.signal, signal]) : signal);
      if (refusal) throw refusal.error;
      return readiness.status === 'ready' ? 'verified' : 'unavailable';
    } } : {}),
    acquireIroh: async ({ endpoint, signal }) => {
      const callerSignal = input.runner ? input.signal : undefined;
      const dialSignal = callerSignal && signal ? AbortSignal.any([callerSignal, signal]) : signal ?? callerSignal;
      const nativeLease = await acquireNativeLease(dialSignal);
      try {
        dialSignal?.throwIfAborted();
        const identityReadiness = await checkIrohReadiness(async () => await identityProbe({
          serverUrl: nativeLease.runtimeOrigin,
          expectedServerIdentityId: expectedHomeServerIdentityId,
        }));
        if (identityReadiness.status !== 'ready') {
          throw new DaemonHomeReadinessError({
            ...identityReadiness,
            errorMessage: `Iroh Home verification failed: ${identityReadiness.errorMessage ?? identityReadiness.status}`,
          });
        }
        dialSignal?.throwIfAborted();
        if (readToken()) {
          const authenticatedReadiness = await checkIrohReadiness(async () => {
            const token = readToken();
            return token ? await verifyAuthenticatedConnection(nativeLease.runtimeOrigin, token) : identityReadiness;
          });
          if (authenticatedReadiness.status !== 'ready') {
            throw new DaemonHomeReadinessError({
              ...authenticatedReadiness,
              errorMessage: `Iroh Home verification failed: ${authenticatedReadiness.errorMessage ?? authenticatedReadiness.status}`,
            });
          }
        }
        dialSignal?.throwIfAborted();
        if (input.signal?.aborted || input.isCancelled?.()) {
          throw new IrohError('cancelled', 'Home transport is released');
        }
        return {
          homeServerIdentityId: expectedHomeServerIdentityId,
          endpointId: endpoint.endpointId,
          status: 'ready' as const,
          value: nativeLease,
          release: nativeLease.release,
        };
      } catch (error) {
        await nativeLease.release().catch(() => undefined);
        throw error;
      }
    },
  });

  if (selection.kind === 'unavailable') throw missingCertificate ?? selection.error;
  if (selection.kind === 'fail_closed') throw selection.error;
  if (selection.kind === 'https') {
    return await activateTrustedFallback(verifiedApplicationOrigin ?? await verifyApplicationOrigin(selection.runtimeOrigin));
  }

  const nativeLease = selection.carrier.value;
  if (input.signal?.aborted || input.isCancelled?.()) {
    await selection.release();
    throw new DaemonHomeReadinessError({ status: 'server_unreachable', errorMessage: 'Home transport is released' });
  }
  let unpublish: () => void;
  try {
    unpublish = await publish(nativeLease.runtimeOrigin, 'iroh', input.runner ? undefined : {
      descriptor,
      acquire: async () => ({
        ...await acquireNativeLease(),
        homeServerIdentityId: selection.carrier.homeServerIdentityId,
        endpointId: selection.carrier.endpointId,
        status: 'ready',
      }),
    }, profile.id ?? configuration.activeServerId);
  } catch (error) {
    await selection.release();
    throw error;
  }
  let released = false;
  return {
    carrier: 'iroh',
    observedPath: nativeLease.observedPath,
    isConnectionActive: nativeLease.isConnectionActive,
    ...(input.runner ? { verifyIdentity: () => identityProbe({
      serverUrl: nativeLease.runtimeOrigin,
      expectedServerIdentityId: expectedHomeServerIdentityId,
      signal: input.signal,
    }) } : {}),
    ...(missingCertificate ? {
      selectionReason: 'client_certificate_missing' as const,
      selectedMissingCertificatePeer: {
        homeServerIdentityId: selection.carrier.homeServerIdentityId,
        endpointId: selection.carrier.endpointId,
      },
    } : {}),
    get authenticatedHomeServerIdentityId() { return authenticatedHomeServerIdentityId; },
    async release() {
      if (released) return;
      unpublish();
      await selection.release();
      released = true;
    },
    verifyAuthenticated: async (token) => await verifyAuthenticatedConnection(nativeLease.runtimeOrigin, token),
  };
}

export async function prepareDaemonHomeIrohTransport(
  input: PrepareDaemonHomeIrohTransportInput,
): Promise<DaemonHomeTransport> {
  let origin: Awaited<ReturnType<typeof createHomeCarrierOrigin>> | undefined;
  let transport: DaemonHomeTransport;
  const releaseOrigin = async () => { await origin?.release(); };
  const publish = input.publishRuntimeOrigin ?? publishServerHttpRuntimeOrigin;
  const applicationCarrierEligibility = input.applicationCarrierEligibility
    ?? (input.holdRunnerOrigin ? readHomeApplicationCarrierEligibilityFromEnv(process.env) : undefined);
  const holdHttpsOrigin = input.holdRunnerOrigin && applicationCarrierEligibility === 'automatic'
    && input.profile.homeConnectionDescriptor?.endpoints.some(endpoint => endpoint.kind === 'iroh');
  const routedInput: PrepareDaemonHomeIrohTransportInput = {
    ...input,
    applicationCarrierEligibility,
    publishRuntimeOrigin: async (upstream, carrier, homeTunnelOwner, serverId) => {
      // Native leases each own an ephemeral listener. A Session Host that can
      // switch carriers publishes the stable origin before its clients capture it.
      if (carrier === 'iroh' || (holdHttpsOrigin && readExplicitServerTlsOrigin(upstream))) {
        origin ??= await createHomeCarrierOrigin(upstream);
      }
      origin?.setVerifiedUpstream(upstream);
      const runtimeOrigin = origin?.origin ?? upstream;
      const identityId = input.profile.homeConnectionDescriptor?.homeServerIdentityId;
      const verifiedHome = input.runner && identityId ? {
        identityId,
        ...(origin ? { recover: (mode?: 'closed') => transport.reacquire(mode) } : {}),
      } : undefined;
      const owner = input.runner ? undefined : homeTunnelOwner;
      const directUpstream = origin && carrier === 'https' ? upstream : undefined;
      if (verifiedHome || directUpstream) {
        return await publish(runtimeOrigin, carrier, owner, serverId, verifiedHome, directUpstream);
      }
      return await publish(runtimeOrigin, carrier, owner, serverId);
    },
  };
  try {
    let initial!: ActiveDaemonHomeTransport;
    // Supervise acquisition, not one failed carrier: after a boot-time Iroh
    // outage, an unreachable declared origin must not strand startup on HTTPS.
    // The existing connection supervisor owns the only retry/backoff lifecycle.
    if (input.runner) {
      initial = await prepareDaemonHomeIrohTransportOnce(routedInput, input.profile, {
        initialSelection: true, awaitDeclaredOrigin: !input.firstHttpsAnswer,
      });
    } else if ((input.profile.homeConnectionDescriptor && resolveDescriptorApplicationOrigin(input.profile.homeConnectionDescriptor))
      || hasConfiguredHomeCertificateForUrl(resolveServerProfileApiUrl(input.profile))) {
      let lastError: unknown;
      const readiness = await waitForDaemonHomeReadiness(async () => {
        try {
          initial = await prepareDaemonHomeIrohTransportOnce(routedInput, input.profile, {
            initialSelection: true, awaitDeclaredOrigin: lastError === undefined,
          });
          return { status: 'ready' };
        } catch (error) {
          lastError = error;
          return homeTransportFailureReadiness(error);
        }
      }, input.signal, input.observeUnavailable);
      if (readiness.status !== 'ready') {
        if (readiness.status === 'auth_failed' && lastError) throw lastError;
        throw new DaemonHomeReadinessError(readiness);
      }
    } else {
      initial = await prepareDaemonHomeIrohTransportOnce(routedInput, input.profile, { superviseReadiness: true });
    }
    transport = withReacquisition(
      routedInput,
      initial,
      releaseOrigin,
    );
    return transport;
  } catch (error) {
    await releaseOrigin();
    input.observeUnavailable?.(homeTransportFailureReadiness(error));
    throw error;
  }
}

export async function applyDaemonHomeDescriptorRefresh(input: Readonly<{
  features: FeaturesResponse;
  homeTarget?: ResolvedHomeTarget;
  reconcileDescriptor?: (descriptor: HomeConnectionDescriptorV1) => Promise<Readonly<{
    outcome: 'updated' | 'unchanged' | 'stale';
    keepsRoute?: boolean;
  }>>;
  onExactDescriptorAdopted?: (descriptor: HomeConnectionDescriptorV1) => Promise<void> | void;
  requestReconnect: () => Promise<void> | void;
}>): Promise<'ignored' | 'updated' | 'unchanged' | 'stale'> {
  const descriptor = input.features.homeConnectionDescriptor;
  if (!descriptor) return 'ignored';
  try {
    const observedIdentity = input.features.capabilities.serverIdentity.serverIdentityId;
    const resolvedTarget = await resolveHomeTarget({
      input: { kind: 'descriptor', descriptor, authority: 'current_connection' },
      readSavedProfile: async () => null,
    });
    assertResolvedHomeTargetIdentity(resolvedTarget, observedIdentity ?? '');
    // A daemon may start from its explicit URL before Stack materializes the
    // stable invocation profile. Keep an already bound profile fixed, but let a
    // captured manual target adopt that exact configured profile once it exists.
    const target = input.reconcileDescriptor
      ? null
      : input.homeTarget?.profileId
        ? input.homeTarget
        : await resolveCurrentCliHomeTarget();
    // An env-only invocation has no saved profile to mutate. In particular,
    // its descriptor must never be assigned to the user's focused Home.
    if (!input.reconcileDescriptor && !target?.profileId) return 'ignored';
    if (target) assertResolvedHomeTargetIdentity(target, observedIdentity ?? '');
    const reconciliation = await (
      input.reconcileDescriptor
      ?? (async (nextDescriptor) => await adoptServerProfileHomeConnectionDescriptor({
        descriptor: nextDescriptor,
        expectedProfileId: target!.profileId!,
        observation: 'exact',
        reachedApplicationOrigin: readPublishedDirectHomeOrigin(target!.profileId!),
      }))
    )(descriptor);
    if (reconciliation.outcome === 'updated' || reconciliation.outcome === 'unchanged') {
      await input.onExactDescriptorAdopted?.(descriptor);
    }
    // The next dial reads the saved addresses, so new ones alone don't end a working connection.
    if (reconciliation.outcome === 'updated' && !reconciliation.keepsRoute) await input.requestReconnect();
    return reconciliation.outcome;
  } catch (error) {
    if (error instanceof HomeTargetResolutionError || error instanceof ServerProfileIdentityMismatchError
      || error instanceof ServerProfileDescriptorRevisionError) {
      logger.warnLocalFile('[DAEMON RUN] Authenticated Home descriptor refresh refused', {
        status: 'unavailable',
        code: error.code,
        ...(error instanceof ServerProfileDescriptorRevisionError ? {
          storedRevision: error.storedRevision,
          observedRevision: error.observedRevision,
        } : {}),
      });
    }
    throw error;
  }
}
