import { deriveHomeQrRendezvousVerifierV2, parseHomeQrPairingStatusV2, verifyHomeQrRequesterProofV2, type HomeQrConsumeIntent } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { PAIRING_CONTENT_RELINK_REQUIRED, PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import type { FeaturesResponse, HomeConnectionDescriptorV1, HomeQrInviteV2, HomeQrPairingStatusV2 } from '@happier-dev/protocol';

import { ENROLLMENT_POLL_IDLE_DELAY_MS, enrollmentPollingBackoffMs } from './enrollmentPollingBackoff.js';
import { PresentUserApprovalRequiredError } from './presentUserApproval.js';
import { CredentialRequestRedirectError } from '../homeTarget/credentialRequestRedirectPolicy.js';

const DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS = 5_000;

function timeoutSignal(timeoutMs: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return controller.signal;
}

function handleCleanupFailure(error: unknown): Readonly<{ ok: false }> {
  if (error instanceof CredentialRequestRedirectError) throw error;
  return { ok: false };
}

export type DirectHomeQrPairingStatus = HomeQrPairingStatusV2;

export type DirectHomeQrCancellationResult =
  | Readonly<{ ok: true; outcome: 'cancelled' | 'completion_won' }>
  | Readonly<{ ok: false }>;

export class DirectHomeQrCompletionError extends Error {
  constructor(readonly classification: 'invalid' | 'retryable' | 'failed', options?: ErrorOptions) {
    super(`Direct Home QR completion ${classification}`, options);
    this.name = 'DirectHomeQrCompletionError';
  }
}

export type DirectHomeQrLifecycleAdapters = Readonly<{
  randomBytes(length: number): Uint8Array | Promise<Uint8Array>;
  now(): number;
  start(input: Readonly<{
    direction: 'trusted_home_displays';
    secretHash: string;
    signal: AbortSignal;
  }>): Promise<
    | Readonly<{ ok: true; pairId: string; expiresAt: string }>
    | Readonly<{ ok: false; status: number }>
  >;
  /** Yields only when foreground polling is suspended. */
  waitForPollVisibility?(signal: AbortSignal): Promise<void> | undefined;
  /** Null means the read was interrupted by the host lifecycle. */
  poll(input: Readonly<{ pairId: string; signal: AbortSignal; timeoutMs: number }>): Promise<
    | null
    | Readonly<{ ok: true; status: unknown }>
    | Readonly<{ ok: false; reason: 'not_found' | 'invalid' | 'transient'; status: number }>
  >;
  consume(input: Readonly<{ pairId: string; intent: HomeQrConsumeIntent; signal: AbortSignal; timeoutMs: number }>): Promise<DirectHomeQrCancellationResult>;
  complete(input: Readonly<{
    context: Readonly<{
      direction: HomeQrInviteV2['direction'];
      pairId: string;
      /** The Home identity the requester proof was verified against. */
      homeServerIdentityId: string;
      qrSecret: Uint8Array;
      issuedAtMs: number;
      expiresAtMs: number;
    }>;
    requesterPublicKey: Uint8Array;
    requestedDeviceLabel: string | null;
    signal: AbortSignal;
  }>): Promise<'completed' | 'already_completed'>;
  buildRenderableInvite(invite: HomeQrInviteV2):
    | Readonly<{ ok: true; link: string; invite: HomeQrInviteV2 }>
    | Readonly<{ ok: false; reason: 'qr_unavailable'; link: string }>
    | Readonly<{ ok: false; reason: 'invalid_invite' }>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}>;

/** The adapters the approver completion loop needs once a pairing row exists. */
export type DirectHomeQrCompletionAdapters = Pick<
  DirectHomeQrLifecycleAdapters,
  'now' | 'waitForPollVisibility' | 'poll' | 'consume' | 'complete' | 'sleep' | 'close'
>;

export type DirectHomeQrCompletionRun = Readonly<{
  completion: Promise<DirectHomeQrCompletionOutcome>;
  cancel(): Promise<DirectHomeQrCancellationResult>;
}>;

type DirectHomeQrGeneratedOutcome =
  | Readonly<{ kind: 'completed'; requestedDeviceLabel: string | null }>
  | Readonly<{ kind: 'cancelled' | 'expired' | 'invalid_request' }>
  | Readonly<{ kind: 'failed'; status: number }>;

export type DirectHomeQrCompletionOutcome = DirectHomeQrGeneratedOutcome
  | Readonly<{ kind: 'already_completed'; requestedDeviceLabel: string | null }>;

export type DirectHomeQrStartResult =
  | Readonly<{ kind: 'update_required' }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'failed'; status: number; reason: 'invalid_invite' | 'start_failed' }>
  | Readonly<{
      kind: 'started';
      invite: HomeQrInviteV2;
      link: string;
      qrAvailable: boolean;
      completion: Promise<DirectHomeQrGeneratedOutcome>;
      cancel(): Promise<DirectHomeQrCancellationResult>;
    }>;

export function admitDirectHomeQrV2(features: FeaturesResponse): Readonly<{ kind: 'admitted' | 'update_required' }> {
  return readServerEnabledBit(features, 'auth.pairing.boundQrV2') === true
    ? { kind: 'admitted' }
    : { kind: 'update_required' };
}

export async function startDirectHomeQrLifecycle(input: Readonly<{
  features: FeaturesResponse;
  descriptor: HomeConnectionDescriptorV1;
  adapters: DirectHomeQrLifecycleAdapters;
  signal?: AbortSignal;
}>): Promise<DirectHomeQrStartResult> {
  if (input.signal?.aborted) {
    await input.adapters.close().catch(() => undefined);
    return { kind: 'cancelled' };
  }
  if (admitDirectHomeQrV2(input.features).kind !== 'admitted') {
    await input.adapters.close().catch(() => undefined);
    return { kind: 'update_required' };
  }

  let qrSecret: Uint8Array;
  try {
    qrSecret = await input.adapters.randomBytes(32);
  } catch {
    await input.adapters.close().catch(() => undefined);
    return input.signal?.aborted
      ? { kind: 'cancelled' }
      : { kind: 'failed', status: 500, reason: 'start_failed' };
  }
  if (input.signal?.aborted) {
    await input.adapters.close().catch(() => undefined);
    return { kind: 'cancelled' };
  }
  if (qrSecret.byteLength !== 32) {
    await input.adapters.close().catch(() => undefined);
    return { kind: 'failed', status: 500, reason: 'start_failed' };
  }
  const secretHash = encodeBase64(deriveHomeQrRendezvousVerifierV2(qrSecret), 'base64url');
  let started: Awaited<ReturnType<DirectHomeQrLifecycleAdapters['start']>>;
  try {
    started = await input.adapters.start({
      direction: 'trusted_home_displays',
      secretHash,
      signal: input.signal ?? new AbortController().signal,
    });
  } catch (error) {
    await input.adapters.close().catch(() => undefined);
    if (error instanceof CredentialRequestRedirectError) throw error;
    return input.signal?.aborted
      ? { kind: 'cancelled' }
      : { kind: 'failed', status: error instanceof PresentUserApprovalRequiredError ? 403 : 0, reason: 'start_failed' };
  }
  if (input.signal?.aborted) {
    try {
      if (started.ok) {
        await input.adapters.consume({
          pairId: started.pairId,
          intent: 'cancel',
          signal: timeoutSignal(DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS),
          timeoutMs: DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS,
        }).catch(handleCleanupFailure);
      }
    } finally {
      await input.adapters.close().catch(() => undefined);
    }
    return { kind: 'cancelled' };
  }
  if (!started.ok) {
    await input.adapters.close().catch(() => undefined);
    return { kind: 'failed', status: started.status, reason: 'start_failed' };
  }
  const issuedAtMs = input.adapters.now();
  const expiresAtMs = Date.parse(started.expiresAt);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= issuedAtMs) {
    const timeoutMs = Math.min(DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS, Math.max(1, expiresAtMs - input.adapters.now()));
    try {
      await input.adapters.consume({ pairId: started.pairId, intent: 'cancel', signal: timeoutSignal(timeoutMs), timeoutMs }).catch(handleCleanupFailure);
    } finally {
      await input.adapters.close().catch(() => undefined);
    }
    return { kind: 'failed', status: 502, reason: 'start_failed' };
  }

  const invite: HomeQrInviteV2 = {
    v: 2,
    intent: 'home_device',
    direction: 'trusted_home_displays',
    pairId: started.pairId,
    home: input.descriptor,
    qrSecretBase64Url: encodeBase64(qrSecret, 'base64url'),
    issuedAtMs,
    expiresAtMs,
  };
  const rendered = input.adapters.buildRenderableInvite(invite);
  if (!rendered.ok && rendered.reason === 'invalid_invite') {
    const timeoutMs = Math.min(DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS, Math.max(1, expiresAtMs - input.adapters.now()));
    try {
      await input.adapters.consume({ pairId: started.pairId, intent: 'cancel', signal: timeoutSignal(timeoutMs), timeoutMs }).catch(handleCleanupFailure);
    } finally {
      await input.adapters.close().catch(() => undefined);
    }
    return { kind: 'failed', status: 422, reason: 'invalid_invite' };
  }

  const run = runDirectHomeQrCompletion({
    direction: 'trusted_home_displays',
    pairId: started.pairId,
    homeServerIdentityId: input.descriptor.homeServerIdentityId,
    qrSecret,
    issuedAtMs,
    expiresAtMs,
    adapters: input.adapters,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  return {
    kind: 'started',
    invite,
    link: rendered.link,
    qrAvailable: rendered.ok,
    // This device generated the invitation, so a completion already recorded
    // on its row is the successful end of its pairing session.
    completion: run.completion.then((outcome) => outcome.kind === 'already_completed'
      ? { kind: 'completed', requestedDeviceLabel: outcome.requestedDeviceLabel }
      : outcome),
    cancel: run.cancel,
  };
}

/**
 * The one approver completion loop for a direct Home QR pairing row: poll the
 * row, verify the requester's proof for the row's direction, complete it on the
 * Home, and settle on exactly one outcome. It owns cancellation (a `cancel`
 * consume, or adopting a completion that already won) and closes the adapters.
 *
 * The scanned requester key or commitment pins requester-displayed QR approval.
 */
export function runDirectHomeQrCompletion(input: Readonly<{
  direction: HomeQrInviteV2['direction'];
  pairId: string;
  homeServerIdentityId: string;
  qrSecret: Uint8Array;
  issuedAtMs: number;
  expiresAtMs: number;
  expectedRequesterKeyCommitment?: Uint8Array;
  expectedRequesterPublicKey?: Uint8Array;
  adapters: DirectHomeQrCompletionAdapters;
  signal?: AbortSignal;
}>): DirectHomeQrCompletionRun {
  const { adapters, pairId, qrSecret, issuedAtMs, expiresAtMs } = input;
  const cleanupTimeoutMs = () => Math.min(DIRECT_HOME_QR_CLEANUP_TIMEOUT_MS, Math.max(1, expiresAtMs - adapters.now()));
  const reject = async (intent: Exclude<HomeQrConsumeIntent, 'cancel'> = 'reject'): Promise<void> => {
    const timeoutMs = cleanupTimeoutMs();
    await adapters.consume({ pairId, intent, signal: timeoutSignal(timeoutMs), timeoutMs }).catch(handleCleanupFailure);
  };

  let controller = new AbortController();
  let cancelled = false;
  let cancellationRequested = false;
  let cancelStarted: Promise<DirectHomeQrCancellationResult> | null = null;
  // Keep reads behind a function boundary because cancellation is initiated by
  // callbacks that TypeScript's flow analysis cannot observe synchronously.
  const readPendingCancellation = (): Promise<DirectHomeQrCancellationResult> | null => cancelStarted;
  const cancel = (): Promise<DirectHomeQrCancellationResult> => {
    cancellationRequested = true;
    cancelStarted ??= (async () => {
      const interruptedController = controller;
      interruptedController.abort();
      const timeoutMs = cleanupTimeoutMs();
      const outcome = await adapters.consume({
        pairId,
        intent: 'cancel',
        signal: timeoutSignal(timeoutMs),
        timeoutMs,
      }).catch(handleCleanupFailure);
      if (outcome.ok && outcome.outcome === 'cancelled') {
        cancelled = true;
      } else if (outcome.ok && outcome.outcome === 'completion_won' && controller === interruptedController) {
        controller = new AbortController();
      }
      return outcome;
    })();
    return cancelStarted;
  };
  const onExternalAbort = () => { void cancel().catch(() => undefined); };
  input.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const completion = (async (): Promise<DirectHomeQrCompletionOutcome> => {
    let transientFailures = 0;
    let completionMayHaveWon = false;
    try {
      if (input.signal?.aborted) await cancel();
      while (!cancelled) {
        if (adapters.now() >= expiresAtMs) return { kind: 'expired' };
        let result: Awaited<ReturnType<DirectHomeQrCompletionAdapters['poll']>>;
        try {
          const foreground = adapters.waitForPollVisibility?.(controller.signal);
          if (foreground) {
            await foreground;
            transientFailures = 0;
            if (!controller.signal.aborted && adapters.now() >= expiresAtMs) return { kind: 'expired' };
          }
          result = controller.signal.aborted ? null : await adapters.poll({
            pairId,
            signal: controller.signal,
            timeoutMs: Math.max(1, expiresAtMs - adapters.now()),
          });
        } catch (error) {
          if (error instanceof CredentialRequestRedirectError || error instanceof PresentUserApprovalRequiredError) throw error;
          result = { ok: false, reason: 'transient', status: 0 };
        }
        const pendingCancellation = cancellationRequested ? readPendingCancellation() : null;
        if (pendingCancellation) {
          const cancellation = await pendingCancellation;
          if (cancellation.ok && cancellation.outcome === 'cancelled') return { kind: 'cancelled' };
          if (!cancellation.ok) return { kind: 'failed', status: 0 };
        }
        if (cancelled || controller.signal.aborted) return { kind: 'cancelled' };
        if (result === null) continue;
        if (!result.ok) {
          if (result.reason === 'not_found') return { kind: 'expired' };
          if (result.reason !== 'transient') {
            await reject();
            return { kind: 'invalid_request' };
          }
          transientFailures += 1;
        } else {
          const parsedStatus = parseHomeQrPairingStatusV2(result.status);
          const statusMatchesLifecycle = parsedStatus !== null
            && parsedStatus.pairId === pairId
            && Date.parse(parsedStatus.expiresAt) === expiresAtMs;
          if (!statusMatchesLifecycle) {
            await reject();
            return { kind: 'invalid_request' };
          }
          if (parsedStatus.state === 'pending') {
            transientFailures = 0;
          } else {
            const pendingCancellation = cancellationRequested ? readPendingCancellation() : null;
            if (pendingCancellation) {
              const cancellation = await pendingCancellation;
              if (cancellation.ok && cancellation.outcome === 'cancelled') return { kind: 'cancelled' };
              if (!cancellation.ok) return { kind: 'failed', status: 0 };
              // The server's immutable completion decision won. Continue with
              // the same exact completion input so the local lifecycle adopts it.
            }
            const requesterPublicKey = verifyHomeQrRequesterProofV2({
              direction: input.direction,
              qrSecret,
              pairId,
              homeServerIdentityId: input.homeServerIdentityId,
              expiresAtMs,
              issuedAtMs,
              nowMs: adapters.now(),
              status: parsedStatus,
              expectedRequesterKeyCommitment: input.expectedRequesterKeyCommitment,
              expectedRequesterPublicKey: input.expectedRequesterPublicKey,
            });
            if (!requesterPublicKey) {
              await reject();
              return { kind: 'invalid_request' };
            }
            try {
              const settled = await adapters.complete({
                context: {
                  direction: input.direction,
                  pairId,
                  homeServerIdentityId: input.homeServerIdentityId,
                  qrSecret,
                  issuedAtMs,
                  expiresAtMs,
                },
                requesterPublicKey,
                requestedDeviceLabel: parsedStatus.requestedDeviceLabel,
                signal: controller.signal,
              });
              if (cancelled) return { kind: 'cancelled' };
              return {
                kind: completionMayHaveWon ? 'completed' : settled,
                requestedDeviceLabel: parsedStatus.requestedDeviceLabel,
              };
            } catch (error) {
              if (error instanceof CredentialRequestRedirectError) throw error;
              const pendingCancellation = cancellationRequested ? readPendingCancellation() : null;
              if (pendingCancellation) {
                const cancellation = await pendingCancellation;
                if (cancellation.ok && cancellation.outcome === 'cancelled') return { kind: 'cancelled' };
                if (!cancellation.ok) return { kind: 'failed', status: 0 };
                completionMayHaveWon = true;
                transientFailures += 1;
                continue;
              }
              if (cancelled) return { kind: 'cancelled' };
              if (error instanceof PresentUserApprovalRequiredError) throw error;
              if (error instanceof DirectHomeQrCompletionError && error.classification === 'retryable') {
                // An answer lost after this device submitted may have committed here.
                completionMayHaveWon = true;
                transientFailures += 1;
              } else if (error instanceof DirectHomeQrCompletionError && error.classification === 'invalid') {
                await reject(error.cause instanceof PairingContentRelinkRequiredError ? PAIRING_CONTENT_RELINK_REQUIRED : 'reject');
                if (error.cause !== undefined) throw error.cause;
                return { kind: 'invalid_request' };
              } else {
                return { kind: 'failed', status: 500 };
              }
            }
          }
        }
        const remainingMs = expiresAtMs - adapters.now();
        if (remainingMs <= 0) return { kind: 'expired' };
        const delayMs = Math.min(
          transientFailures === 0 ? ENROLLMENT_POLL_IDLE_DELAY_MS : enrollmentPollingBackoffMs(transientFailures),
          remainingMs,
        );
        try {
          await adapters.sleep(delayMs, controller.signal);
        } catch {
          const pendingCancellation = cancellationRequested ? readPendingCancellation() : null;
          if (pendingCancellation) {
            const cancellation = await pendingCancellation;
            if (cancellation.ok && cancellation.outcome === 'cancelled') return { kind: 'cancelled' };
            if (!cancellation.ok) return { kind: 'failed', status: 0 };
            // A completed server decision replaced the interrupted controller;
            // resume the owner loop and adopt that immutable result.
            continue;
          }
          if (cancelled || controller.signal.aborted) return { kind: 'cancelled' };
        }
      }
      return { kind: 'cancelled' };
    } finally {
      input.signal?.removeEventListener('abort', onExternalAbort);
      await adapters.close().catch(() => undefined);
    }
  })();

  return { completion, cancel };
}
