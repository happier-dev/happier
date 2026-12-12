import axios from '@/api/client/credentialAxios';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';
import { isPresentUserApprovalRefusal } from '@happier-dev/cli-common/homeEnrollment';
import { AccountEncryptionCurrentnessResponseSchema, AccountEncryptionCurrentnessErrorResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountEncryptionCurrentnessResponse, AccountEncryptionCurrentnessErrorResponse } from '@happier-dev/protocol/account/encryptionMode';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readStoredCredentials, type AccountE2eeCustodyHolder } from '@/persistence';
import { resolveConnectedServicesServerApiTimeoutMs } from './connectedServicesServerApiTimeout';
import { createHttpStatusError } from './httpStatusError';
import { SignedHomeAuthorizationHttpError } from './homeAuthorizationHttpFailure';
import { resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { classifyServerEndpointError } from './classifyServerEndpointError';
import { admitCliReportedAccountMode } from './accountModeAdmission';
import { requestOriginHeaders } from './requestOrigin';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';

const CURRENTNESS_ORIGIN = {
  owner: 'account-encryption', purpose: 'read-currentness',
  callSite: 'api/client/accountEncryptionCurrentness.ts#fetchAccountEncryptionCurrentnessFromServer',
} satisfies RequestOriginDeclaration;

export class AccountEncryptionCurrentnessUnavailableError extends Error {
  readonly code = 'account_encryption_currentness_unavailable' as const;
  readonly presentUserApprovalRequired?: true;

  constructor(
    message = 'Account encryption currentness is unavailable',
    readonly recipientEnvelopeReadiness?: AccountEncryptionCurrentnessErrorResponse['recipientEnvelopeReadiness'],
    options?: ErrorOptions & Readonly<{ presentUserApprovalRequired?: true }>,
  ) {
    // Keep the observation phase and original transport cause together.
    // A failed read does not establish that the Home is offline.
    super(message, options);
    this.name = 'AccountEncryptionCurrentnessUnavailableError';
    if (options?.presentUserApprovalRequired) this.presentUserApprovalRequired = true;
  }
}

/** A failed Home observation does not establish missing or mismatched Account material. */
export function isRetryableAccountEncryptionCurrentnessError(error: unknown): boolean {
  return error instanceof AccountEncryptionCurrentnessUnavailableError
    && classifyServerEndpointError(error).retryable;
}

type AccountEncryptionCurrentnessRead = Readonly<{
  token: string;
  /** The in-hand credential behind `token`; without it custody is read for the bearer. */
  credentials?: AccountE2eeCustodyHolder;
  authorizationHeaders?: Readonly<Record<string, string>>;
  requestOrigin?: RequestOriginDeclaration;
  /** Provisioning checks readiness without binding retained historical material. */
  allowCredentialRecovery?: boolean;
  request?: () => Promise<Readonly<{ status: number; data: unknown }>>;
  serverBaseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

export async function fetchAccountEncryptionCurrentness(params: AccountEncryptionCurrentnessRead): Promise<AccountEncryptionCurrentnessResponse> {
  // Writes and seals: exact witnesses include the Account-wide cursor. Identity
  // observations cannot supply it: a claim advances that cursor before its
  // socket wake. Read-only consumers use `readAccountEncryptionCurrentnessForRead`.
  return await fetchAccountEncryptionCurrentnessFromServer(params);
}

type InFlightCurrentnessEntry = {
  promise: Promise<AccountEncryptionCurrentnessResponse>;
  controller: AbortController;
  waiters: number;
};

const inFlightCurrentnessReads = new Map<string, InFlightCurrentnessEntry>();

function awaitWithAbortSignal<T>(
  entry: { promise: Promise<T>; controller: AbortController; waiters: number },
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    entry.waiters += 1;
    return entry.promise.finally(() => {
      entry.waiters = Math.max(0, entry.waiters - 1);
    });
  }
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  entry.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      return true;
    };
    const onAbort = () => {
      if (!finish()) return;
      if (entry.waiters === 0) entry.controller.abort(signal.reason);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      value => { if (finish()) resolve(value); },
      error => { if (finish()) reject(error); },
    );
  });
}

/** The observation's initial/unknown/reconnect read; never consult its own pending fact. */
export async function fetchAccountEncryptionCurrentnessFromServer(params: AccountEncryptionCurrentnessRead): Promise<AccountEncryptionCurrentnessResponse> {
  const serverBaseUrl = (params.serverBaseUrl ?? resolveServerHttpBaseUrl())
    .replace(/\/+$/, '');
  const canCoalesce = !params.request && !params.authorizationHeaders && params.timeoutMs === undefined;
  const admit = async (parsed: AccountEncryptionCurrentnessResponse) => {
    await admitCliReportedAccountMode(parsed.mode, params.credentials ?? { token: params.token });
    return parsed;
  };
  if (canCoalesce) {
    params.signal?.throwIfAborted();
    const key = `${serverBaseUrl}\0${params.token}\0${params.allowCredentialRecovery === false ? '0' : '1'}`;
    let entry = inFlightCurrentnessReads.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = fetchAccountEncryptionCurrentnessFromServerUncoalesced({
        token: params.token,
        allowCredentialRecovery: params.allowCredentialRecovery,
        requestOrigin: params.requestOrigin,
        serverBaseUrl,
        signal: controller.signal,
      }).finally(() => {
        if (inFlightCurrentnessReads.get(key) === entry) {
          inFlightCurrentnessReads.delete(key);
        }
      });
      entry = { promise, controller, waiters: 0 };
      inFlightCurrentnessReads.set(key, entry);
    }
    return await admit(await awaitWithAbortSignal(entry, params.signal));
  }
  return await admit(await fetchAccountEncryptionCurrentnessFromServerUncoalesced({ ...params, serverBaseUrl }));
}

async function fetchAccountEncryptionCurrentnessFromServerUncoalesced(
  params: AccountEncryptionCurrentnessRead & Readonly<{ serverBaseUrl: string }>,
): Promise<AccountEncryptionCurrentnessResponse> {
  const { serverBaseUrl } = params;
  const readCurrentness = params.request ?? (async () => await axios.get(
    `${serverBaseUrl}/v1/account/encryption/currentness`,
    {
      headers: {
        ...(params.authorizationHeaders ?? {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          Authorization: `Bearer ${params.token}`,
        }),
        ...requestOriginHeaders(params.requestOrigin ?? CURRENTNESS_ORIGIN),
      },
      timeout: params.timeoutMs ?? resolveConnectedServicesServerApiTimeoutMs(),
      validateStatus: () => true,
      ...(params.signal ? { signal: params.signal } : {}),
    },
  ));
  let response;
  try {
    response = await readCurrentness();
  } catch (error) {
    // Home's typed refusal of a signed read is its result, not unavailability.
    if (error instanceof CredentialRequestRedirectError || error instanceof SignedHomeAuthorizationHttpError) throw error;
    if (params.signal?.aborted) throw error;
    throw new AccountEncryptionCurrentnessUnavailableError(undefined, undefined, { cause: error });
  }
  const legacyReadiness = response.status === 400
    ? AccountEncryptionCurrentnessErrorResponseSchema.safeParse(response.data)
    : null;
  const suppliedAuthorization = params.authorizationHeaders
    ? Object.entries(params.authorizationHeaders).find(([key]) => key.toLowerCase() === 'authorization')?.[1]
    : null;
  if (
    params.allowCredentialRecovery !== false
    && legacyReadiness?.success
    && legacyReadiness.data.recipientEnvelopeReadiness.reason === 'encryption_setup_required'
    && (!params.authorizationHeaders || suppliedAuthorization === `Bearer ${params.token}`)
  ) {
    const stored = await readStoredCredentials().catch(() => null);
    const expectedAccountId = readAccountIdFromToken(params.token);
    if (
      stored?.token === params.token
      && stored.credentialProvenance === 'stored_session'
      && stored.encryption?.type === 'legacy'
      && expectedAccountId
    ) {
      try {
        const snapshot = await fetchServerFeaturesSnapshot({
          serverUrl: serverBaseUrl,
          token: params.token,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        const serverIdentityId = snapshot.status === 'ready'
          ? snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim()
          : null;
        if (serverIdentityId) {
          const { authenticateExistingAccountWithLegacySecret } = await import('@/cli/commands/auth/nativeEmail');
          // The Home's expectedAccountId branch requires an already-bound key;
          // this existing-Account proof repairs the missing binding, then we
          // compare its issued Account with the stored bearer's subject.
          const repairedToken = await authenticateExistingAccountWithLegacySecret({
            secret: stored.encryption.secret,
            serverApiUrl: serverBaseUrl,
            serverIdentityId,
            ...(params.signal ? { signal: params.signal } : {}),
          });
          if (readAccountIdFromToken(repairedToken) !== expectedAccountId) {
            throw new Error('Recovered Account does not match the stored bearer');
          }
          response = await readCurrentness();
        }
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        params.signal?.throwIfAborted();
        // Preserve the original typed recovery result when proof cannot be completed.
      }
    }
  }
  return parseAccountEncryptionCurrentnessResponse(response);
}

/** Decode the Home response for readers that already carry write admission and their own transport. */
export function parseAccountEncryptionCurrentnessResponse(response: Readonly<{ status: number; data: unknown }>): AccountEncryptionCurrentnessResponse {
  if (response.status !== 200) {
    const parsedError = response.status === 400
      ? AccountEncryptionCurrentnessErrorResponseSchema.safeParse(response.data)
      : null;
    const message = `Account encryption currentness is unavailable (${response.status})`;
    throw new AccountEncryptionCurrentnessUnavailableError(
      message,
      parsedError?.success ? parsedError.data.recipientEnvelopeReadiness : undefined,
      // `validateStatus` suppresses Axios' own rejection, so carry the status
      // on the canonical minimal Axios-like error the status policies read.
      { cause: createHttpStatusError(response.status, message),
        ...(isPresentUserApprovalRefusal(response.status, response.data) ? { presentUserApprovalRequired: true as const } : {}) },
    );
  }
  const parsed = AccountEncryptionCurrentnessResponseSchema.safeParse(
    response.data,
  );
  if (!parsed.success) {
    throw new AccountEncryptionCurrentnessUnavailableError(
      'Account encryption currentness response is invalid',
    );
  }
  return parsed.data;
}
