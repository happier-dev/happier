import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountModeDowngradeUnverifiedError, admitMachineRowPlainMode, admitReportedAccountMode } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { readAccountEncryptionOffAtMsV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountE2eeCustody, readAccountE2eeCustodyForToken, readSignedInHomeIdentityId, readStoredSignInForToken, writeAccountE2eeCustodyForServerId,
  sameStartedSignIn, type AccountE2eeCustodyHolder, type StoredCredentials, type StoredSignIn } from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** The shared refusal with recovery guidance for the credential’s scope. */
export class CliAccountModeDowngradeUnverifiedError extends AccountModeDowngradeUnverifiedError {
  constructor(scope?: 'account_service') {
    super(scope === 'account_service'
      ? 'The sign-in service reports this Account as unencrypted, but this computer still holds its active encryption keys. '
        + 'Ask whoever runs this sign-in service to verify the encryption change.'
      : 'The Home reports this Account as unencrypted, but this computer still holds its active encryption keys. '
        + `Run \`${readCliToolName()} auth keep-encryption-keys\` to keep them for older encrypted history and continue.`);
    this.cause = createActionExecuteFailureError({ ok: false, errorCode: this.code, error: this.message,
      details: { canTryAgain: this.canTryAgain, retryable: this.retryable },
      failureCause: { ...projectActionFailureCauseV1(this, 'account.content.currentness'), errorCode: this.code } });
  }
}

/** A start or Agent change this refusal stopped: the person reads its sentence, and trying again can't help. */
export function projectAccountModeRefusalLaunchError(refusal: CliAccountModeDowngradeUnverifiedError) {
  return { kind: 'launch_error' as const, code: refusal.code, message: refusal.message, failureCause: {
    code: refusal.code, phase: 'authentication' as const, failureReason: 'unknown' as const, retryable: refusal.retryable } };
}

/**
 * The credential that made the request. An in-hand credential supplies its own
 * custody; a caller holding only a bearer reads the stored credential for it.
 */
export type AccountModeRequestCredential = (AccountE2eeCustodyHolder | Readonly<{ token: string }>)
  & Readonly<{ scope?: 'account_service' }>;

/** The bearer that read the mode, and the person's sealed choice the Home returned beside it. */
type ReportedAccountModeSource = Readonly<{ token: string; serverBaseUrl: string; encryptionOffStatement?: string }>;

async function readCliAccountModeCustody(credential: AccountModeRequestCredential, token = credential.token) {
  // A guest's device sealed the Run, so only its mode is known here.
  const guestRun = 'encryption' in credential && credential.heldWorkflowRun !== undefined;
  const stored = !guestRun && token ? await readStoredSignInForToken(token) : null;
  const saved = stored ? readAccountE2eeCustody(stored.credentials) : 'absent';
  const custody = guestRun ? 'active' : saved !== 'absent' ? saved
    : 'encryption' in credential ? readAccountE2eeCustody(credential) : await readAccountE2eeCustodyForToken(credential.token);
  return { stored, saved, custody, guestRun };
}

/** The installed credential that currently holds active Account keys. */
export async function readCliInstalledActiveAccountKeys(started: StoredCredentials): Promise<StoredCredentials | undefined> {
  const { stored, saved, custody, guestRun } = await readCliAccountModeCustody(started);
  return custody === 'active' && !guestRun ? stored && saved === 'active' ? stored.credentials : started : undefined;
}

/**
 * Applies the shared Account mode admission decision to a Home-reported mode.
 * Custody is read only for a reported `plain`. This computer's saved sign-in decides, because a running process can
 * hold one from before its keys became history or counted again.
 */
export async function admitCliReportedAccountMode<Mode extends 'plain' | 'e2ee'>(
  reported: Mode,
  credential: AccountModeRequestCredential,
  source?: ReportedAccountModeSource,
): Promise<Mode> {
  if (reported !== 'plain') return reported;
  const { stored, saved, custody } = await readCliAccountModeCustody(credential, source?.token);
  const followed = stored && saved !== 'absent' && source?.encryptionOffStatement
    ? await followEncryptionOff(stored, source.encryptionOffStatement, source.serverBaseUrl) : false;
  try {
    return admitReportedAccountMode({ reported, custody: followed ? 'historical' : custody });
  } catch {
    throw new CliAccountModeDowngradeUnverifiedError(credential.scope);
  }
}

/**
 * Moves this computer's keys to history by the person's own statement, or only saves its time when they are history already. Only the Account's keys can seal one, so the
 * Home can neither make it nor change its Account, Home or time.
 */
async function followEncryptionOff(
  { serverId, credentials }: StoredSignIn, encryptionOffStatement: string, serverBaseUrl: string,
): Promise<boolean> {
  const accountId = readAccountIdFromToken(credentials.token);
  const material = resolveCliAccountScopedCryptoMaterial(credentials);
  // The statement concerns this sign-in only, so its own Home counts even when another saved entry names the same one.
  const homeId = await resolveServerProfileHomeIdentityId(serverId) ?? readSignedInHomeIdentityId(serverId, serverBaseUrl);
  if (!accountId || !material || !homeId) return false;
  const offAtMs = readAccountEncryptionOffAtMsV1({ ciphertext: encryptionOffStatement, accountId, homeId, material });
  if (offAtMs === null || offAtMs <= (credentials.encryptionOffAtMs ?? -1)) return false;
  return await writeAccountE2eeCustodyForServerId(serverId, credentials.token, 'historical', offAtMs);
}

/** Encryption is on again with the keys this computer kept: they count again. Other keys stay history. */
export async function reactivateKeptAccountKeys(currentness: AccountEncryptionCurrentnessResponse, token: string): Promise<void> {
  if (currentness.mode !== 'e2ee' || !(currentness.contentKeyFingerprint || currentness.rotatedContentKeyFingerprint)) return;
  const stored = await readStoredSignInForToken(token);
  if (!stored || readAccountE2eeCustody(stored.credentials) !== 'historical') return;
  const { holdsCurrentAccountKeys } = await import('@/daemon/sessionEncryption/ownMachineAccountKeys');
  if (await holdsCurrentAccountKeys(currentness, { ...stored.credentials, accountE2eeCustody: undefined })) {
    const nextStatementAtMs = Math.max(Date.now(), (stored.credentials.encryptionOffAtMs ?? -1) + 1);
    await writeAccountE2eeCustodyForServerId(stored.serverId, stored.credentials.token, 'active', nextStatementAtMs);
  }
}

/**
 * The sign-in a daemon answers its own person's requests with. After encryption came on again it still holds the keys as
 * history until a fresh daemon takes over; the saved sign-in counts, so a message sent meanwhile is queued, not refused.
 */
export async function readOwnSignInForEncryptedRequest(started: StoredCredentials, serverBaseUrl: string): Promise<StoredCredentials> {
  if (readAccountE2eeCustody(started) !== 'historical') return started;
  const { fetchAccountEncryptionCurrentnessFromServer } = await import('./accountEncryptionCurrentness');
  await fetchAccountEncryptionCurrentnessFromServer({ token: started.token, credentials: started, serverBaseUrl });
  const stored = (await readStoredSignInForToken(started.token))?.credentials;
  return stored && sameStartedSignIn(started, stored) ? stored : started;
}

/** An own-Account Machine row the Home reports plain, admitted with the in-hand credential's custody. */
export function admitCliMachineRowPlainMode(input: Readonly<{
  access: unknown;
  credentials: AccountE2eeCustodyHolder;
  viewerAccountId: string | undefined;
}>): void {
  try {
    admitMachineRowPlainMode({ access: input.access, viewerAccountId: input.viewerAccountId,
      custody: readAccountE2eeCustody(input.credentials) });
  } catch {
    throw new CliAccountModeDowngradeUnverifiedError();
  }
}
