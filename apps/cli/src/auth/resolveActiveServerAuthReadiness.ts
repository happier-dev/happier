/**
 * Whether this computer's stored sign-in is usable against the active relay.
 *
 * Stored bytes are not readiness: the relay may reject them, and a usable
 * account still needs a registered machine identity. Auth login, auth status,
 * setup, and the installers all consume this same decision.
 *
 * An unreachable relay is not treated as a rejection and never deletes the
 * stored sign-in. It is also not reported as authenticated: callers receive
 * the explicit `unknown` validation state and decide whether they can proceed
 * without a current server fact.
 */

import { configuration } from '@/configuration';
import {
  CliReloginRequiredError,
  readStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';

import {
  validateStoredAuthTokenAgainstActiveServer,
  type ActiveServerStoredTokenValidationResult,
  type StoredTokenValidationReason,
} from './validateStoredAuthTokenAgainstActiveServer';
import type { KeptHomeEnrollmentDestinationError } from './terminalAuthEnrollmentClient';

export type ActiveServerAuthUnusableReason = 'no-credentials' | 'credentials-rejected';
export type CredentialReadinessState = 'missing' | 'valid' | 'invalid' | 'unknown';
export type MachineRegistrationState = 'no-local-id' | 'local-only' | 'server-confirmed';

export type ActiveServerAuthReadiness = Readonly<{
  credentials: StoredCredentials | null;
  credentialState: CredentialReadinessState;
  authenticated: boolean;
  unusableReason: ActiveServerAuthUnusableReason | null;
  /** Closed, content-free reason when the credential is missing-by-refusal or not valid (for example `identity_mismatch`). */
  credentialReason: StoredTokenValidationReason | CliReloginRequiredError['code'] | null;
  credentialRefusal?: KeptHomeEnrollmentDestinationError;
  /** Readable label of the account the relay validated (from the same profile read); null when unknown. */
  accountLabel: string | null;
  machineId: string | null;
  machineRegistrationState: MachineRegistrationState;
  machineRegistered: boolean;
  /** The Home's typed reason for refusing this Machine for the stored sign-in; null when it has none. */
  machineRegistrationReason: string | null;
}>;

type ActiveServerAuthReadinessDeps = Readonly<{
  readCredentialsFn?: typeof readStoredCredentials;
  readMachineRegistrationFn?: typeof readMachineRegistration;
  validateTokenFn?: typeof validateStoredAuthTokenAgainstActiveServer;
  signal?: AbortSignal;
  /** Reads the facts only: the saved sign-in is neither renewed nor reconciled with the Home. */
  preview?: boolean;
  forSignIn?: true;
}>;

export async function resolveActiveServerAuthReadiness(
  deps: ActiveServerAuthReadinessDeps = {},
): Promise<ActiveServerAuthReadiness> {
  deps.signal?.throwIfAborted();
  const readCredentialsFn = deps.readCredentialsFn ?? readStoredCredentials;
  const readMachineRegistrationFn = deps.readMachineRegistrationFn ?? readMachineRegistration;
  const validateTokenFn = deps.validateTokenFn ?? validateStoredAuthTokenAgainstActiveServer;
  // An obsolete stored bearer reads as signed out with its typed reason, so
  // status reports it and login proceeds to replace the file.
  let credentialReadReason: CliReloginRequiredError['code'] | null = null;
  const handleCredentialReadError = (error: unknown): null => {
    if (!(error instanceof CliReloginRequiredError)) throw error;
    credentialReadReason = error.code;
    return null;
  };
  const serverId = configuration.activeServerId;
  const [stored, registration] = await Promise.all([
    readCredentialsFn(deps.forSignIn ? { forSignIn: true } : undefined).catch(handleCredentialReadError),
    readMachineRegistrationFn(),
  ]);
  deps.signal?.throwIfAborted();

  const machineId = resolveRegisteredMachineId(registration);
  // `machineId` is only a locally allocated identity. The scoped confirmation
  // bit is written by the canonical registration owner after the Home accepts
  // that identity, and is cleared when credentials/account identity changes.
  const machineRegistrationState: MachineRegistrationState = machineId === null
    ? 'no-local-id'
    : registration.confirmedByServer === true
      ? 'server-confirmed'
      : 'local-only';
  const machineRegistered = machineRegistrationState === 'server-confirmed';
  const machineRegistrationReason = registration.signInRefusal ?? null;

  let signIn: { credentials: StoredCredentials; validation: ActiveServerStoredTokenValidationResult } | null = null;
  if (stored) {
    let credentials: StoredCredentials | null = stored;
    const validation = await validateTokenFn(stored.token, deps.signal, deps.preview ? undefined : async (serverHttpBaseUrl) => {
      const { renewStoredProfileCredential } = await import('./refreshStoredCredentials');
      credentials = await renewStoredProfileCredential(serverId, stored, { serverHttpBaseUrl, signal: deps.signal })
        .catch(handleCredentialReadError);
      return credentials?.token ?? '';
    }, deps.preview ? undefined : async (serverHttpBaseUrl, refusedToken) => {
      const { renewRefusedStoredSignIn } = await import('./refreshStoredCredentials');
      const renewed = await renewRefusedStoredSignIn(serverId, refusedToken, serverHttpBaseUrl).catch(handleCredentialReadError);
      if (renewed) credentials = renewed;
      return renewed?.token;
    });
    deps.signal?.throwIfAborted();
    if (credentials) signIn = { credentials, validation };
  }

  if (!signIn) {
    return {
      credentials: null,
      credentialState: 'missing',
      authenticated: false,
      unusableReason: 'no-credentials',
      credentialReason: credentialReadReason,
      accountLabel: null,
      machineId,
      machineRegistrationState,
      machineRegistered,
      machineRegistrationReason,
    };
  }

  const { credentials, validation } = signIn;
  let credentialState: CredentialReadinessState = validation.state;
  if (deps.preview && credentialState === 'invalid' && credentials.refreshCredential) {
    // A real run renews this sign-in before the Home sees it, so its ended token is no refusal.
    const { storedSignInNeedsRenewal } = await import('./refreshStoredCredentials');
    if (storedSignInNeedsRenewal(credentials)) credentialState = 'valid';
  }
  if (
    !deps.preview
    && credentialState === 'valid'
    && credentials.credentialProvenance === 'stored_session'
    && credentials.encryption?.type === 'legacy'
  ) {
    const { fetchAccountEncryptionCurrentness } = await import('@/api/client/connectedServiceCredentialApi');
    await fetchAccountEncryptionCurrentness({
      credentials, token: credentials.token,
      ...(validation.state === 'valid' && validation.keptApplicationUrl ? { serverBaseUrl: validation.keptApplicationUrl } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    }).catch(() => {
      deps.signal?.throwIfAborted();
      // Profile validation remains an auth fact; currentness owns its typed recovery result.
    });
  }
  const rejected = credentialState === 'invalid';
  return {
    credentials,
    credentialState,
    authenticated: credentialState === 'valid',
    unusableReason: rejected ? 'credentials-rejected' : null,
    credentialReason: credentialState === 'valid' || validation.state === 'valid' ? null : validation.reasonCode,
    ...(validation.state === 'unknown' && validation.credentialRefusal ? { credentialRefusal: validation.credentialRefusal } : {}),
    accountLabel: validation.state === 'valid' ? validation.accountLabel ?? null : null,
    machineId,
    machineRegistrationState,
    machineRegistered,
    machineRegistrationReason,
  };
}
