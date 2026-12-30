import { PAIRING_CONTENT_RELINK_REQUIRED, PairingContentRelinkRequiredError, type HomeQrProvisioningMaterial } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { randomBytes } from 'node:crypto';

import {
  admitDirectHomeQrV2,
  AccountCompletionError,
  completeHomeQrRequest,
  DirectHomeQrCompletionError,
  inspectHomeQrPairLink,
  parseDirectHomeQrResult,
  isPresentUserApprovalRefusal,
  PresentUserApprovalRequiredError,
  runDirectHomeQrCompletion,
  startDirectHomeQrLifecycle,
  type DirectHomeQrLifecycleAdapters,
  type DirectHomeQrResult,
} from '@happier-dev/cli-common/homeEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveHomeQrRendezvousVerifierV2, encodeHomeQrInviteV2Payload, type HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { CredentialRequestRedirectError, HomeTargetResolutionError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { presentPhoneApprovalInTerminal } from '@/auth/presentUserApproval';
import { acquireTerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentRuntime';
import { certificateGatewayNeeded } from '@/auth/resolveCliHomeCertificateTarget';
import {
  CLI_HOME_UNREACHABLE_MESSAGE,
  KeptHomeEnrollmentDestinationError,
  createTerminalAuthHomeFeaturesError,
  resolveAuthenticatedExactHomeConnectionDescriptorObservation,
  verifyTerminalAuthEnrollmentRuntime,
} from '@/auth/terminalAuthEnrollmentClient';
import { observeServerFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/connectedServiceCredentialApi';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { readStoredCredentialsForServerId } from '@/persistence';
import { TerminalProvisioningMaterialInvalidError } from '@/auth/terminalAuthApproval';
import { validateStoredAuthTokenAgainstServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import {
  adoptServerProfileHomeConnectionDescriptor,
  getActiveServerProfile,
  getServerProfile,
  type ServerProfile,
} from '@/server/serverProfiles';
import { resolveTerminalProvisioningMaterial } from '@/auth/terminalProvisioningMaterial';
import { configuration } from '@/configuration';
import { readSavedCliHomeProfile, resolveCurrentCliHomeTargetWithProfile, resolveSavedCliHomeEnrollmentSelection } from '@/server/homeTarget';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { printTerminalQRCode, renderTerminalQRCode } from '@/ui/qrcode';

export type CliDirectHomeQrResult = DirectHomeQrResult;

type CliHomeQrAcquisitionFailure = Extract<CliDirectHomeQrResult, { kind: 'carrier_failed' | 'features_failed' }>;

export function describeCliHomeQrAcquisitionFailure(failure: CliHomeQrAcquisitionFailure): string {
  if (failure.kind === 'carrier_failed' && failure.gatewayUrl) return certificateGatewayNeeded(failure.gatewayUrl);
  const cause = failure.cause;
  if (cause) {
    return cause.reason === 'network' && !cause.transportCategory
      ? CLI_HOME_UNREACHABLE_MESSAGE
      : createTerminalAuthHomeFeaturesError(cause).message;
  }
  return failure.kind === 'carrier_failed' && failure.reason === 'fail_closed'
    ? 'Unable to verify the selected signed-in Home.'
    : CLI_HOME_UNREACHABLE_MESSAGE;
}

function projectFeaturesFailure(snapshot: Extract<CliServerFeaturesSnapshot, { status: 'error' }>) {
  const { status, reason, httpStatus, transportCategory } = snapshot;
  return {
    status,
    reason,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(transportCategory ? { transportCategory } : {}),
  };
}

export const CLI_HOME_QR_RELINK_REQUIRED_MESSAGE =
  "This CLI hasn't finished the security upgrade. Open the Happier app to complete it, or sign this CLI in with the recovery key.";

export type CliDirectHomeQrTaskStreamEvent =
  | Readonly<{ v: 1; kind: 'home_pair_device.invite'; link: string }>
  | Readonly<{ v: 1; kind: 'home_pair_device.result'; result: CliDirectHomeQrResult }>;

function normalizeOrigin(value: string): string {
  return value.replace(/\/+$/u, '');
}

async function readJson(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return null; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return keys.length === sorted.length && keys.every((key, index) => key === sorted[index]);
}

function buildCliHomeQrPairLink(invite: HomeQrInviteV2): string {
  return `happier:///pair?v=2&payload=${encodeURIComponent(encodeHomeQrInviteV2Payload(invite))}`;
}

export function presentCliDirectHomeQrInvite(input: Readonly<{ link: string; copyLink: boolean; qrOutput?: string | null }>): void {
  if (input.copyLink) {
    console.log(input.link);
    return;
  }
  const qrOutput = input.qrOutput === undefined ? renderTerminalQRCode(input.link) : input.qrOutput;
  if (!printTerminalQRCode(qrOutput, { title: 'Scan this QR code with the phone or browser you want to add:' })) {
    console.log(input.link);
  }
}

export function encodeCliDirectHomeQrTaskStreamEvent(event: CliDirectHomeQrTaskStreamEvent): string {
  return JSON.stringify(event);
}

export function parseCliDirectHomeQrTaskStreamEvent(
  line: string,
  nowMs = Date.now(),
  expectedHomeServerIdentityId?: string,
): CliDirectHomeQrTaskStreamEvent | null {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (!isRecord(value) || value.v !== 1 || typeof value.kind !== 'string') return null;
  if (value.kind === 'home_pair_device.invite') {
    if (!exactKeys(value, ['v', 'kind', 'link']) || typeof value.link !== 'string') return null;
    const result = inspectHomeQrPairLink(value.link, (protocol) => protocol === 'happier:', nowMs);
    if (result?.kind !== 'valid'
      || (expectedHomeServerIdentityId !== undefined
        && result.invite.home.homeServerIdentityId !== expectedHomeServerIdentityId)) return null;
    return { v: 1, kind: 'home_pair_device.invite', link: value.link };
  }
  if (value.kind !== 'home_pair_device.result' || !exactKeys(value, ['v', 'kind', 'result'])) return null;
  const result = parseDirectHomeQrResult(value.result);
  return result ? { v: 1, kind: 'home_pair_device.result', result } : null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      signal.removeEventListener('abort', abort);
      resolve();
    }
    function abort(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function acquireCliHomeQrTarget(
  profile: ServerProfile | null,
  signal?: AbortSignal,
  approval?: Pick<HomeQrInviteV2, 'home' | 'expiresAtMs'>,
) {
  if (signal?.aborted) return { kind: 'cancelled' as const };
  const storedDescriptor = profile?.homeConnectionDescriptor;
  if (storedDescriptor && profile?.homeConnectionDescriptorAuthority !== 'exact') return { kind: 'failed' as const, status: 412 };
  const credentials = await readStoredCredentialsForServerId(profile?.id ?? configuration.activeServerId);
  if (!credentials?.token) return { kind: 'failed' as const, status: 401 };

  let selection: Awaited<ReturnType<typeof resolveSavedCliHomeEnrollmentSelection>>;
  try {
    selection = profile
      ? await resolveSavedCliHomeEnrollmentSelection(profile)
      : await resolveCurrentCliHomeTargetWithProfile();
  } catch {
    return { kind: 'failed' as const, status: 412 };
  }
  const { target, keptEnrollment } = selection;
  const acquired = await acquireTerminalAuthEnrollmentRuntime(
    { target, keptEnrollment }, target.preferredTransport, signal,
  );
  if (!acquired.ok) return signal?.aborted
    ? { kind: 'cancelled' as const }
    : {
        kind: 'carrier_failed' as const,
        reason: acquired.reason,
        carrierFailure: acquired.carrierFailure,
        ...(acquired.error instanceof KeptHomeEnrollmentDestinationError && acquired.error.gatewayUrl
          ? { gatewayUrl: acquired.error.gatewayUrl } : {}),
        ...(acquired.publicFeaturesFailure ? { cause: projectFeaturesFailure(acquired.publicFeaturesFailure) } : {}),
      };
  const origin = normalizeOrigin(acquired.runtime.runtimeOrigin);
  let observed: Awaited<ReturnType<typeof observeServerFeaturesSnapshot>>;
  try {
    if (approval) {
      const homeServerIdentityId = storedDescriptor?.homeServerIdentityId ?? verifyTerminalAuthEnrollmentRuntime({
        target, runtime: acquired.runtime, snapshot: acquired.publicFeaturesSnapshot ?? await observeServerFeaturesSnapshot({
          serverUrl: origin, signal, redirect: acquired.runtime.featuresRedirect, timeoutMs: approval.expiresAtMs - Date.now(),
        }),
      }).homeServerIdentityId;
      if (homeServerIdentityId !== approval.home.homeServerIdentityId) {
        throw new CliHomeQrApprovalError('HOME_AUTHORITY_MISMATCH', 'The device code belongs to a different Home.');
      }
    }
    observed = await observeServerFeaturesSnapshot({
      serverUrl: origin, token: credentials.token, signal, redirect: acquired.runtime.featuresRedirect,
      ...(approval ? { readPresentUserApprovalRefusal: true as const, timeoutMs: approval.expiresAtMs - Date.now() } : {}),
    });
  } catch (error) {
    await acquired.close().catch(() => undefined);
    if (signal?.aborted) return { kind: 'cancelled' as const };
    throw error;
  }
  if (observed.status === 'unsupported') {
    await acquired.close().catch(() => undefined);
    return { kind: 'update_required' as const };
  }
  if (observed.status === 'error') {
    await acquired.close().catch(() => undefined);
    return observed.presentUserApprovalRequired && approval
      ? { kind: 'approval_refused' as const }
      : { kind: 'features_failed' as const, cause: projectFeaturesFailure(observed) };
  }
  let exactObservation;
  try {
    // URL-only profiles use the same exact-origin verification as terminal
    // login. Only the authenticated Home projection can establish the descriptor;
    // the public predecessor fallback remains advisory and cannot start pairing.
    const expectedHomeServerIdentityId = storedDescriptor?.homeServerIdentityId
      ?? verifyTerminalAuthEnrollmentRuntime({ target, runtime: acquired.runtime, snapshot: observed }).homeServerIdentityId;
    exactObservation = resolveAuthenticatedExactHomeConnectionDescriptorObservation({
      snapshot: observed,
      expectedHomeServerIdentityId,
    });
  } catch {
    await acquired.close().catch(() => undefined);
    return { kind: 'failed' as const, status: 412 };
  }
  if (exactObservation.kind === 'unavailable') {
    await acquired.close().catch(() => undefined);
    return { kind: 'update_required' as const };
  }
  const observedDescriptor = exactObservation.descriptor;
  // Admission owns whether this flow may mutate state at all. The lifecycle
  // repeats the same canonical check immediately before starting the pairing.
  if (admitDirectHomeQrV2(observed.features).kind !== 'admitted') {
    await acquired.close().catch(() => undefined);
    return { kind: 'update_required' as const };
  }
  return { kind: 'ready' as const, credentials, acquired, origin, observedDescriptor, features: observed.features };
}

type CliHomeQrTarget = Extract<Awaited<ReturnType<typeof acquireCliHomeQrTarget>>, { kind: 'ready' }>;
type CliHomeQrStartInput = Parameters<DirectHomeQrLifecycleAdapters['start']>[0]
  | Readonly<{ direction: 'requester_displays'; secretHash: string; pairId: string; expiresAtMs: number; signal: AbortSignal }>;

function cliHomeQrRequest({ credentials, origin, acquired }: CliHomeQrTarget) {
  return (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(buildCurrentAccountStoredContentCompatibilityHttpHeaders())) {
      headers.set(key, value);
    }
    headers.set('Authorization', `Bearer ${credentials.token}`);
    return fetchWithCredentialRedirectRefusal(`${origin}${path}`, {
      ...init, headers, redirect: acquired.runtime.featuresRedirect,
    }, fetchWithConfiguredHomeTransport);
  };
}

async function readCliHomeQrMaterial(
  runtime: CliHomeQrTarget,
  request: ReturnType<typeof cliHomeQrRequest>,
  signal?: AbortSignal,
): Promise<HomeQrProvisioningMaterial> {
  let currentness: Awaited<ReturnType<typeof fetchAccountEncryptionCurrentnessFromServer>>;
  try {
    currentness = await fetchAccountEncryptionCurrentnessFromServer({
      credentials: runtime.credentials, token: runtime.credentials.token,
      serverBaseUrl: runtime.origin, signal, allowCredentialRecovery: false,
      request: async () => {
        const response = await request('/v1/account/encryption/currentness', { signal });
        return { status: response.status, data: await readJson(response) };
      },
    });
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    signal?.throwIfAborted();
    if (error instanceof AccountEncryptionCurrentnessUnavailableError && error.presentUserApprovalRequired) {
      throw new PresentUserApprovalRequiredError();
    }
    const status = readHttpStatus(error) ?? (error instanceof AccountEncryptionCurrentnessUnavailableError ? readHttpStatus(error.cause) : null);
    const retryable = status !== null ? status === 408 || status === 429 || status >= 500
      : error instanceof AccountEncryptionCurrentnessUnavailableError && error.cause !== undefined;
    throw new DirectHomeQrCompletionError(retryable ? 'retryable' : 'invalid');
  }
  try {
    return await resolveTerminalProvisioningMaterial(runtime.credentials, currentness);
  } catch (error) {
    if (error instanceof PairingContentRelinkRequiredError) throw error;
    throw new TerminalProvisioningMaterialInvalidError();
  }
}

function createCliHomeQrAdapters(runtime: CliHomeQrTarget):
  Pick<DirectHomeQrLifecycleAdapters, 'now' | 'poll' | 'consume' | 'complete' | 'sleep'>
  & Readonly<{ start(input: CliHomeQrStartInput): ReturnType<DirectHomeQrLifecycleAdapters['start']> }> {
  const request = cliHomeQrRequest(runtime);
  return {
    now: Date.now,
    start: async ({ signal, ...body }) => {
      const response = await request('/v1/auth/pairing/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (response.status === 403 && isPresentUserApprovalRefusal(response.status, await readJson(response))) {
        throw new PresentUserApprovalRequiredError();
      }
      if (!response.ok) return { ok: false, status: response.status };
      const payload = await readJson(response);
      if (!isRecord(payload) || !exactKeys(payload, ['pairId', 'expiresAt']) || typeof payload.pairId !== 'string' || typeof payload.expiresAt !== 'string') {
        return { ok: false, status: 502 };
      }
      return { ok: true, pairId: payload.pairId, expiresAt: payload.expiresAt };
    },
    poll: async ({ pairId, signal, timeoutMs }) => {
      let response: Response;
      try {
        response = await request(`/v1/auth/pairing/status?pairId=${encodeURIComponent(pairId)}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        return { ok: false, reason: 'transient', status: 0 };
      }
      if (response.status === 403 && isPresentUserApprovalRefusal(response.status, await readJson(response))) {
        throw new PresentUserApprovalRequiredError();
      }
      if (response.status === 404) return { ok: false, reason: 'not_found', status: 404 };
      if (!response.ok) {
        return {
          ok: false,
          reason: response.status === 408 || response.status === 429 || response.status >= 500 ? 'transient' : 'invalid',
          status: response.status,
        };
      }
      return { ok: true, status: await readJson(response) };
    },
    consume: async ({ pairId, intent, signal, timeoutMs }) => {
      try {
        const response = await request('/v1/auth/pairing/consume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pairId, intent }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
        if (response.ok) return { ok: true, outcome: 'cancelled' };
        if (response.status === 409) {
          const payload = await readJson(response);
          if (isRecord(payload) && exactKeys(payload, ['error']) && payload.error === 'already_decided') {
            return { ok: true, outcome: 'completion_won' };
          }
        }
        return { ok: false };
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        return { ok: false };
      }
    },
    complete: async ({ context, requesterPublicKey, signal }) => {
      try {
        return await completeHomeQrRequest({
          context, requesterPublicKey,
          target: { homeServerIdentityId: runtime.observedDescriptor.homeServerIdentityId, request },
          material: await readCliHomeQrMaterial(runtime, request, signal),
          randomBytes,
          signal,
        });
      } catch (error) {
        if (error instanceof AccountCompletionError) {
          throw new DirectHomeQrCompletionError(error.retryable ? 'retryable' : 'failed');
        }
        if (error instanceof TerminalProvisioningMaterialInvalidError || error instanceof PairingContentRelinkRequiredError) {
          throw new DirectHomeQrCompletionError('invalid', { cause: error });
        }
        throw error;
      }
    },
    sleep,
  };
}

export class CliHomeQrApprovalError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CliHomeQrApprovalError';
  }
}

export async function approveCliDirectHomeQr(input: Readonly<{
  invite: Extract<HomeQrInviteV2, { direction: 'requester_displays' }>;
  confirm: (facts: Readonly<{ deviceLabel: string | null; homeUrl: string; accountLabel: string; accountId: string }>) => Promise<boolean>;
  signal?: AbortSignal;
  allowPhoneHandoff?: boolean;
}>): Promise<Readonly<{ kind: 'completed' | 'handed_off' }>> {
  const { invite, signal } = input;
  const handOffToPhone = () => {
    signal?.throwIfAborted();
    if (input.allowPhoneHandoff === false) throw new PresentUserApprovalRequiredError();
    presentPhoneApprovalInTerminal(buildCliHomeQrPairLink(invite));
    return { kind: 'handed_off' as const };
  };
  const profile = await readSavedCliHomeProfile(configuration.activeServerId);
  const runtime = await acquireCliHomeQrTarget(profile, signal, invite);
  if (runtime.kind === 'approval_refused') return handOffToPhone();
  if (runtime.kind !== 'ready') {
    signal?.throwIfAborted();
    if (runtime.kind === 'carrier_failed' && runtime.gatewayUrl) {
      throw new KeptHomeEnrollmentDestinationError(runtime.gatewayUrl);
    }
    switch (runtime.kind) {
      case 'update_required': throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_UPDATE_REQUIRED', 'Update the selected Home and CLI to use device-code pairing.');
      case 'cancelled': throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_CANCELLED', 'Device-code approval was cancelled.');
      case 'carrier_failed':
      case 'features_failed':
        throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_HOME_UNAVAILABLE', describeCliHomeQrAcquisitionFailure(runtime), { cause: runtime });
      case 'failed': throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_HOME_UNAVAILABLE', 'Unable to verify the selected signed-in Home.');
    }
  }
  try {
    if (runtime.observedDescriptor.homeServerIdentityId !== invite.home.homeServerIdentityId) {
      throw new CliHomeQrApprovalError('HOME_AUTHORITY_MISMATCH', 'The device code belongs to a different Home.');
    }
    const account = await validateStoredAuthTokenAgainstServer({
      token: runtime.credentials.token, baseUrl: runtime.origin, signal,
    });
    if (account.state !== 'valid') {
      if (account.reasonCode === 'present_user_required') throw new PresentUserApprovalRequiredError();
      throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_ACCOUNT_UNAVAILABLE', 'Unable to verify the selected Account.');
    }
    const confirmed = await input.confirm({
      deviceLabel: invite.requestedDeviceLabel ?? null,
      homeUrl: runtime.observedDescriptor.canonicalServerUrl,
      accountId: account.accountId,
      accountLabel: account.accountLabel ?? account.accountId,
    });
    if (!confirmed) throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_DECLINED', 'Device-code approval declined.');
    signal?.throwIfAborted();

    const adapters = createCliHomeQrAdapters(runtime);
    const qrSecret = decodeBase64(invite.qrSecretBase64Url, 'base64url');
    const started = await adapters.start({
      direction: invite.direction, pairId: invite.pairId, expiresAtMs: invite.expiresAtMs,
      secretHash: encodeBase64(deriveHomeQrRendezvousVerifierV2(qrSecret), 'base64url'),
      signal: signal ?? new AbortController().signal,
    });
    if (!started.ok) {
      if (started.status === 409) {
        throw new CliHomeQrApprovalError('pair_id_conflict', 'The Home could not bind this code to the selected Account. Request a new device code.');
      }
      throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_START_FAILED', `The Home did not accept the device code (HTTP ${started.status}).`);
    }
    if (started.pairId !== invite.pairId || Date.parse(started.expiresAt) !== invite.expiresAtMs) {
      throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_ACKNOWLEDGMENT_MISMATCH', 'The Home did not acknowledge the exact device code.');
    }
    const outcome = await runDirectHomeQrCompletion({
      direction: invite.direction,
      pairId: invite.pairId,
      homeServerIdentityId: invite.home.homeServerIdentityId,
      qrSecret,
      issuedAtMs: invite.issuedAtMs,
      expiresAtMs: invite.expiresAtMs,
      ...('requesterKeyCommitmentBase64Url' in invite
          ? { expectedRequesterKeyCommitment: decodeBase64(invite.requesterKeyCommitmentBase64Url, 'base64url') }
          : { expectedRequesterPublicKey: decodeBase64(invite.requesterPublicKeyBase64Url, 'base64url') }),
      adapters: { ...adapters, close: async () => {} },
      signal,
    }).completion;
    if (outcome.kind !== 'completed' && outcome.kind !== 'already_completed') {
      throw new CliHomeQrApprovalError('HOME_QR_APPROVAL_INCOMPLETE', `Device-code pairing did not complete (${outcome.kind}).`);
    }
    return { kind: 'completed' };
  } catch (error) {
    if (error instanceof PresentUserApprovalRequiredError) return handOffToPhone();
    if (error instanceof PairingContentRelinkRequiredError) {
      throw new CliHomeQrApprovalError(PAIRING_CONTENT_RELINK_REQUIRED, CLI_HOME_QR_RELINK_REQUIRED_MESSAGE);
    }
    throw error;
  } finally {
    await runtime.acquired.close().catch(() => undefined);
  }
}

type RunCliDirectHomeQrInput = Readonly<{
  profileRef?: string;
  copyLink: boolean;
  signal?: AbortSignal;
  onInvite?: (input: Readonly<{ link: string }>) => void;
}>;

export async function runCliDirectHomeQr(input: RunCliDirectHomeQrInput): Promise<CliDirectHomeQrResult> {
  if (input.signal?.aborted) return { kind: 'cancelled' };
  let profile: ServerProfile;
  try {
    profile = input.profileRef ? await getServerProfile(input.profileRef) : await getActiveServerProfile();
  } catch {
    return { kind: 'failed', status: 404 };
  }
  if (input.profileRef && profile.id !== configuration.activeServerId) {
    try {
      return await runWithServerProfileSelection(profile.id, () => runCliDirectHomeQrForProfile(profile, input));
    } catch (error) {
      if (error instanceof HomeTargetResolutionError) return { kind: 'failed', status: 412 };
      throw error;
    }
  }
  return await runCliDirectHomeQrForProfile(profile, input);
}

async function runCliDirectHomeQrForProfile(
  profile: ServerProfile,
  input: RunCliDirectHomeQrInput,
): Promise<CliDirectHomeQrResult> {
  const runtime = await acquireCliHomeQrTarget(profile, input.signal);
  if (runtime.kind === 'approval_refused') return { kind: 'failed', status: 403 };
  if (runtime.kind !== 'ready') return runtime;
  const { acquired, features, observedDescriptor } = runtime;
  let descriptor: typeof observedDescriptor;
  try {
    const reconciled = await adoptServerProfileHomeConnectionDescriptor({
      descriptor: observedDescriptor,
      expectedProfileId: profile.id,
      observation: 'exact',
    });
    const currentDescriptor = reconciled.profile.homeConnectionDescriptor;
    if (!currentDescriptor || reconciled.profile.homeConnectionDescriptorAuthority !== 'exact') {
      await acquired.close().catch(() => undefined);
      return { kind: 'failed', status: 412 };
    }
    descriptor = currentDescriptor;
  } catch {
    await acquired.close().catch(() => undefined);
    return { kind: 'failed', status: 412 };
  }

  let qrOutput: string | null = null;
  const adapters: DirectHomeQrLifecycleAdapters = {
    ...createCliHomeQrAdapters(runtime),
    randomBytes,
    buildRenderableInvite: (invite) => {
      let link: string;
      try {
        link = buildCliHomeQrPairLink(invite);
      } catch {
        return { ok: false, reason: 'invalid_invite' };
      }
      qrOutput = renderTerminalQRCode(link);
      return qrOutput === null
        ? { ok: false, reason: 'qr_unavailable', link }
        : { ok: true, link, invite };
    },
    close: acquired.close,
  };

  const started = await startDirectHomeQrLifecycle({
    features,
    descriptor,
    adapters,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (started.kind === 'update_required') return started;
  if (started.kind === 'cancelled') return started;
  if (started.kind === 'failed') return { kind: 'failed', status: started.status };
  if (input.onInvite) {
    input.onInvite({ link: started.link });
  } else {
    presentCliDirectHomeQrInvite({ link: started.link, copyLink: input.copyLink, qrOutput });
  }
  try {
    return await started.completion;
  } catch (error) {
    if (error instanceof TerminalProvisioningMaterialInvalidError) return { kind: 'invalid_request' };
    if (error instanceof PresentUserApprovalRequiredError) return { kind: 'failed', status: 403 };
    if (error instanceof PairingContentRelinkRequiredError) return { kind: PAIRING_CONTENT_RELINK_REQUIRED };
    throw error;
  }
}
