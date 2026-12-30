import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { AccountRefreshCredentialRequestV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';
import { assertOrganizationPolicyEndpointAllowed, getOrganizationPolicyLock, OrganizationPolicyActionError, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { configuration } from '@/configuration';

import {
  readProtectedLocalStateFile,
  removeProtectedLocalStateFile,
  verifyProtectedLocalStatePath,
  writeProtectedLocalStateFileAtomic,
  type ProtectedLocalStateOptions,
} from '@/utils/fs/protectedLocalState';

export type CliAccountServiceAdvertisedMethods = Readonly<{
  keyLoginAvailable: boolean;
  oauthProviderIds: readonly string[];
  preferredProvisionProviderId: string | null;
}>;

export type CliAccountServiceSelection = Readonly<{
  endpoint: string;
  serverIdentityId: string;
  canonicalServerUrl: string;
  advertisedMethods: CliAccountServiceAdvertisedMethods;
}>;

export type CliAccountServiceSelectionAuthority = Pick<
  CliAccountServiceSelection,
  'endpoint' | 'serverIdentityId' | 'canonicalServerUrl'
>;

export type CliAccountServiceRestrictedCredential = Readonly<{
  token: string;
  refreshCredential?: string;
  /** Present only after a keyed Account authentication; Plain Accounts retain no key. */
  accountContentPrivateKey?: Uint8Array;
  /** Current Account root for purpose-bound Directory recipient envelopes. */
  accountContentRoot?: Uint8Array;
}>;

export type CliAccountServiceAuthenticationOutcome =
  | Readonly<{ kind: 'authenticated'; credential: CliAccountServiceRestrictedCredential }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'timed_out' }>
  | Readonly<{ kind: 'failed'; error: unknown }>;

export type CliAccountServiceSessionErrorCode =
  | 'account_service_invalid_selection'
  | 'account_service_invalid_credential'
  | 'account_service_selection_mismatch'
  | 'account_service_storage_corrupt'
  | 'account_service_storage_unsafe';

export class CliAccountServiceSessionError extends Error {
  readonly code: CliAccountServiceSessionErrorCode;

  constructor(code: CliAccountServiceSessionErrorCode) {
    super(code === 'account_service_invalid_selection'
      ? 'Use an HTTPS address or an HTTP address on this computer for the sign-in service. '
        + `If this is your Home, sign in directly with \`${readCliToolName()} setup --home-url <home-address>\`.`
      : code);
    this.name = 'CliAccountServiceSessionError';
    this.code = code;
  }
}

export type CliAccountServiceSessionOwner = Readonly<{
  readSelection(): Promise<CliAccountServiceSelectionAuthority | null>;
  readCredential(service: CliAccountServiceSelectionAuthority): Promise<CliAccountServiceRestrictedCredential | null>;
  hasDeliberateSignOut(service: CliAccountServiceSelectionAuthority): Promise<boolean>;
  selectService(service: CliAccountServiceSelection): Promise<CliAccountServiceSelection>;
  replaceCredential(input: Readonly<{
    service: CliAccountServiceSelectionAuthority;
    credential: CliAccountServiceRestrictedCredential;
  }>): Promise<void>;
  rejectCredential(service: CliAccountServiceSelectionAuthority): Promise<void>;
  settleCredentialRefresh(input: Readonly<{
    service: CliAccountServiceSelectionAuthority;
    previous: CliAccountServiceRestrictedCredential;
    credential: CliAccountServiceRestrictedCredential | null;
  }>): Promise<boolean>;
  authenticate(input: Readonly<{
    service: CliAccountServiceSelection;
    timeoutMs: number;
    signal?: AbortSignal;
    credentialCustody?: 'selected_service' | 'transient';
    acquireCredential(signal: AbortSignal): Promise<CliAccountServiceRestrictedCredential>;
  }>): Promise<CliAccountServiceAuthenticationOutcome>;
  logout(): Promise<void>;
  clear(): Promise<void>;
}>;

type StoredCliAccountServiceSessionV1 = Readonly<{
  v: 1;
  selectedService: CliAccountServiceSelectionAuthority;
  restrictedCredential: CliAccountServiceRestrictedCredential | null;
  deliberateSignOut?: true;
}>;

type PersistedCliAccountServiceRestrictedCredentialV1 = Readonly<{
  token: string;
  refreshCredential?: string;
  accountContentPrivateKey?: string;
  accountContentRoot?: string;
}>;

type PersistedCliAccountServiceSessionV1 = Readonly<{
  v: 1;
  selectedService: CliAccountServiceSelectionAuthority;
  restrictedCredential: PersistedCliAccountServiceRestrictedCredentialV1 | null;
  deliberateSignOut?: true;
}>;

type PendingAuthentication = {
  readonly service: CliAccountServiceSelection;
  readonly credentialCustody: 'selected_service' | 'transient';
  readonly replaceHiddenSelection: boolean;
  readonly controller: AbortController;
  readonly outcome: Promise<CliAccountServiceAuthenticationOutcome>;
  readonly resolve: (outcome: CliAccountServiceAuthenticationOutcome) => void;
  detachExternalAbort: () => void;
  timer: ReturnType<typeof setTimeout> | null;
};

const STORAGE_OPTIONS: ProtectedLocalStateOptions = Object.freeze({ authority: 'admitted' });
const SESSION_NAMESPACE = 'account-service';
const SESSION_FILE = 'session-v1.json';

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as NodeJS.ErrnoException).code === code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

export const normalizeCliAccountServiceEndpoint = normalizeAccountServiceEndpoint;

function normalizeProviderId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

function normalizeAdvertisedMethods(value: unknown): CliAccountServiceAdvertisedMethods | null {
  if (!isRecord(value) || !hasExactKeys(value, [
    'keyLoginAvailable',
    'oauthProviderIds',
    'preferredProvisionProviderId',
  ])) {
    return null;
  }
  if (typeof value.keyLoginAvailable !== 'boolean' || !Array.isArray(value.oauthProviderIds)) {
    return null;
  }
  const oauthProviderIds: string[] = [];
  for (const candidate of value.oauthProviderIds) {
    const providerId = normalizeProviderId(candidate);
    if (!providerId || oauthProviderIds.includes(providerId)) return null;
    oauthProviderIds.push(providerId);
  }
  const preferredProvisionProviderId = value.preferredProvisionProviderId === null
    ? null
    : normalizeProviderId(value.preferredProvisionProviderId);
  if (
    value.preferredProvisionProviderId !== null
    && (
      !preferredProvisionProviderId
      || !oauthProviderIds.includes(preferredProvisionProviderId)
    )
  ) {
    return null;
  }
  return {
    keyLoginAvailable: value.keyLoginAvailable,
    oauthProviderIds,
    preferredProvisionProviderId,
  };
}

function normalizeSelection(value: unknown): CliAccountServiceSelection | null {
  if (!isRecord(value) || !hasExactKeys(value, [
    'endpoint',
    'serverIdentityId',
    'canonicalServerUrl',
    'advertisedMethods',
  ])) {
    return null;
  }
  const endpoint = normalizeCliAccountServiceEndpoint(value.endpoint);
  const canonicalServerUrl = normalizeCliAccountServiceEndpoint(value.canonicalServerUrl);
  const serverIdentityId = normalizeServerIdentityIdCapability(value.serverIdentityId);
  const advertisedMethods = normalizeAdvertisedMethods(value.advertisedMethods);
  if (!endpoint || !canonicalServerUrl || !serverIdentityId || !advertisedMethods) return null;
  return { endpoint, serverIdentityId, canonicalServerUrl, advertisedMethods };
}

function normalizeSelectionAuthority(value: unknown): CliAccountServiceSelectionAuthority | null {
  if (!isRecord(value) || !hasExactKeys(value, [
    'endpoint',
    'serverIdentityId',
    'canonicalServerUrl',
  ])) {
    return null;
  }
  const endpoint = normalizeCliAccountServiceEndpoint(value.endpoint);
  const canonicalServerUrl = normalizeCliAccountServiceEndpoint(value.canonicalServerUrl);
  const serverIdentityId = normalizeServerIdentityIdCapability(value.serverIdentityId);
  if (!endpoint || !canonicalServerUrl || !serverIdentityId) return null;
  return { endpoint, serverIdentityId, canonicalServerUrl };
}

function isDirectoryCredentialRecord(value: unknown): value is Record<string, unknown> & { token: string; refreshCredential?: string } {
  return isRecord(value) && typeof value.token === 'string' && value.token.trim().length > 0
    && Object.keys(value).every((key) => ['token', 'refreshCredential', 'accountContentPrivateKey', 'accountContentRoot'].includes(key))
    && (!('accountContentRoot' in value) || 'accountContentPrivateKey' in value)
    && (!('refreshCredential' in value)
      || AccountRefreshCredentialRequestV1Schema.safeParse({ refreshCredential: value.refreshCredential }).success);
}

/** Validates live key material before it can enter the protected session owner. */
function normalizeCredential(value: unknown): CliAccountServiceRestrictedCredential | null {
  if (!isDirectoryCredentialRecord(value)) return null;
  if (!('accountContentPrivateKey' in value)) return {
    token: value.token,
    ...(value.refreshCredential ? { refreshCredential: value.refreshCredential } : {}),
  };
  if (!(value.accountContentPrivateKey instanceof Uint8Array)
    || value.accountContentPrivateKey.byteLength !== tweetnacl.box.secretKeyLength) {
    return null;
  }
  const { accountContentRoot } = value;
  if ('accountContentRoot' in value && (!(accountContentRoot instanceof Uint8Array) || accountContentRoot.byteLength !== 32)) {
    return null;
  }
  return {
    token: value.token,
    ...(value.refreshCredential ? { refreshCredential: value.refreshCredential } : {}),
    accountContentPrivateKey: new Uint8Array(value.accountContentPrivateKey),
    ...(accountContentRoot instanceof Uint8Array ? { accountContentRoot: new Uint8Array(accountContentRoot) } : {}),
  };
}

/** The persisted protected-record form encodes binary Account material as canonical base64. */
function parsePersistedCredential(value: unknown): CliAccountServiceRestrictedCredential | null {
  if (!isDirectoryCredentialRecord(value)) return null;
  if (!('accountContentPrivateKey' in value)) return {
    token: value.token,
    ...(value.refreshCredential ? { refreshCredential: value.refreshCredential } : {}),
  };
  if (typeof value.accountContentPrivateKey !== 'string'
    || readCanonicalPaddedBase64DecodedLength(value.accountContentPrivateKey) !== tweetnacl.box.secretKeyLength) return null;
  const { accountContentRoot } = value;
  if ('accountContentRoot' in value && (typeof accountContentRoot !== 'string'
    || readCanonicalPaddedBase64DecodedLength(accountContentRoot) !== 32)) {
    return null;
  }
  return {
    token: value.token,
    ...(value.refreshCredential ? { refreshCredential: value.refreshCredential } : {}),
    accountContentPrivateKey: decodeBase64(value.accountContentPrivateKey),
    ...(typeof accountContentRoot === 'string' ? { accountContentRoot: decodeBase64(accountContentRoot) } : {}),
  };
}

function persistCredential(
  credential: CliAccountServiceRestrictedCredential,
): PersistedCliAccountServiceRestrictedCredentialV1 {
  return {
    token: credential.token,
    ...(credential.refreshCredential ? { refreshCredential: credential.refreshCredential } : {}),
    ...(credential.accountContentPrivateKey
      ? { accountContentPrivateKey: encodeBase64(credential.accountContentPrivateKey) }
      : {}),
    ...(credential.accountContentRoot ? { accountContentRoot: encodeBase64(credential.accountContentRoot) } : {}),
  };
}

function persistStoredRecord(record: StoredCliAccountServiceSessionV1): PersistedCliAccountServiceSessionV1 {
  return {
    ...record,
    restrictedCredential: record.restrictedCredential
      ? persistCredential(record.restrictedCredential)
      : null,
  };
}

function parseStoredRecord(value: unknown): StoredCliAccountServiceSessionV1 | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const keys = ['v', 'selectedService', 'restrictedCredential'];
  const deliberateSignOut = value.deliberateSignOut === true && value.restrictedCredential === null;
  if (!hasExactKeys(value, deliberateSignOut ? [...keys, 'deliberateSignOut'] : keys)) return null;
  const selectedService = normalizeSelectionAuthority(value.selectedService);
  const restrictedCredential = value.restrictedCredential === null
    ? null
    : parsePersistedCredential(value.restrictedCredential);
  if (!selectedService || (value.restrictedCredential !== null && !restrictedCredential)) return null;

  return { v: 1, selectedService, restrictedCredential, ...(deliberateSignOut ? { deliberateSignOut: true } : {}) };
}

function requireSelection(value: CliAccountServiceSelection): CliAccountServiceSelection {
  const normalized = normalizeSelection(value);
  if (!normalized) throw new CliAccountServiceSessionError('account_service_invalid_selection');
  return normalized;
}

function requireSelectionAuthority(
  value: CliAccountServiceSelectionAuthority,
): CliAccountServiceSelectionAuthority {
  const normalized = isRecord(value)
    ? normalizeSelectionAuthority({
        endpoint: value.endpoint,
        serverIdentityId: value.serverIdentityId,
        canonicalServerUrl: value.canonicalServerUrl,
      })
    : null;
  if (!normalized) throw new CliAccountServiceSessionError('account_service_invalid_selection');
  return normalized;
}

function requireCredential(
  value: CliAccountServiceRestrictedCredential,
): CliAccountServiceRestrictedCredential {
  const normalized = normalizeCredential(value);
  if (!normalized) throw new CliAccountServiceSessionError('account_service_invalid_credential');
  return normalized;
}

function selectionsHaveSameCredentialAuthority(
  left: CliAccountServiceSelectionAuthority,
  right: CliAccountServiceSelectionAuthority,
): boolean {
  return left.endpoint === right.endpoint
    && left.serverIdentityId === right.serverIdentityId
    && left.canonicalServerUrl === right.canonicalServerUrl;
}

export function matchesCliAccountServiceAuthority(
  saved: CliAccountServiceSelectionAuthority,
  observation: Readonly<Record<keyof CliAccountServiceSelectionAuthority, unknown>>,
): boolean {
  const observed = normalizeSelectionAuthority(observation);
  return observed !== null && selectionsHaveSameCredentialAuthority(saved, observed);
}

function selectionAuthority({ endpoint, serverIdentityId, canonicalServerUrl }: CliAccountServiceSelection): CliAccountServiceSelectionAuthority {
  return { endpoint, serverIdentityId, canonicalServerUrl };
}

function requireSelectedService(
  record: StoredCliAccountServiceSessionV1 | null,
  service: CliAccountServiceSelectionAuthority,
): StoredCliAccountServiceSessionV1 {
  if (!record || !selectionsHaveSameCredentialAuthority(record.selectedService, service)) {
    throw new CliAccountServiceSessionError('account_service_selection_mismatch');
  }
  return record;
}

function asStorageFailure(error: unknown): CliAccountServiceSessionError {
  if (error instanceof CliAccountServiceSessionError) return error;
  return new CliAccountServiceSessionError('account_service_storage_unsafe');
}

function combineStorageOptions(
  options: ProtectedLocalStateOptions | undefined,
): ProtectedLocalStateOptions {
  return { ...STORAGE_OPTIONS, ...options, authority: 'admitted' };
}

export function resolveCliAccountServiceSessionRecordPath(happyHomeDir: string): string {
  if (!happyHomeDir || happyHomeDir.trim() !== happyHomeDir) {
    throw new TypeError('Happier home directory must be a canonical non-empty path');
  }
  return join(happyHomeDir, SESSION_NAMESPACE, SESSION_FILE);
}

export function createCliAccountServiceSessionOwner(input: Readonly<{
  happyHomeDir: string;
  organizationPolicy?: OrganizationPolicyLoadResult;
  protectedLocalStateOptions?: ProtectedLocalStateOptions;
}>): CliAccountServiceSessionOwner {
  const organizationPolicy = input.organizationPolicy ?? configuration.organizationPolicy;
  const policyLock = getOrganizationPolicyLock(organizationPolicy, 'accountService');
  const isHiddenByPolicy = (selected: CliAccountServiceSelectionAuthority): boolean => {
    if (!policyLock) return false;
    try {
      assertOrganizationPolicyEndpointAllowed(organizationPolicy, 'accountService', selected.endpoint);
      return false;
    } catch (error) {
      if (error instanceof OrganizationPolicyActionError && error.code === 'organization_policy_locked') return true;
      throw error;
    }
  };
  const recordPath = resolveCliAccountServiceSessionRecordPath(input.happyHomeDir);
  const namespacePath = dirname(recordPath);
  const protectedLocalStateOptions = combineStorageOptions(input.protectedLocalStateOptions);
  let serializationTail: Promise<void> = Promise.resolve();
  let pendingAuthentication: PendingAuthentication | null = null;

  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = serializationTail.then(operation, operation);
    serializationTail = result.then(() => undefined, () => undefined);
    return result;
  };

  const readStoredRecord = async (): Promise<StoredCliAccountServiceSessionV1 | null> => {
    try {
      try {
        await lstat(namespacePath);
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return null;
        throw error;
      }
      await verifyProtectedLocalStatePath(
        namespacePath,
        'directory',
        protectedLocalStateOptions,
      );

      let raw: string;
      try {
        raw = await readProtectedLocalStateFile(recordPath, protectedLocalStateOptions);
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return null;
        throw error;
      }

      let decoded: unknown;
      try {
        decoded = JSON.parse(raw);
      } catch {
        throw new CliAccountServiceSessionError('account_service_storage_corrupt');
      }
      const record = parseStoredRecord(decoded);
      if (!record) {
        throw new CliAccountServiceSessionError('account_service_storage_corrupt');
      }
      return record;
    } catch (error) {
      throw asStorageFailure(error);
    }
  };

  const writeStoredRecord = async (record: StoredCliAccountServiceSessionV1): Promise<void> => {
    try {
      await writeProtectedLocalStateFileAtomic(
        recordPath,
        JSON.stringify(persistStoredRecord(record)),
        protectedLocalStateOptions,
      );
    } catch (error) {
      throw asStorageFailure(error);
    }
  };

  const resolvePending = (
    attempt: PendingAuthentication,
    outcome: CliAccountServiceAuthenticationOutcome,
  ): void => {
    if (attempt.timer) clearTimeout(attempt.timer);
    attempt.timer = null;
    attempt.detachExternalAbort();
    attempt.detachExternalAbort = () => {};
    attempt.controller.abort();
    attempt.resolve(outcome);
  };

  const cancelPending = (
    outcome: Extract<CliAccountServiceAuthenticationOutcome, { kind: 'cancelled' | 'timed_out' }>,
    expected?: PendingAuthentication,
  ): boolean => {
    const attempt = pendingAuthentication;
    if (!attempt || (expected && attempt !== expected)) return false;
    pendingAuthentication = null;
    resolvePending(attempt, outcome);
    return true;
  };

  const completeAttemptWithCredential = async (
    attempt: PendingAuthentication,
    credentialInput: CliAccountServiceRestrictedCredential,
  ): Promise<void> => {
    await serialize(async () => {
      if (pendingAuthentication !== attempt) return;
      try {
        const credential = requireCredential(credentialInput);
        if (attempt.credentialCustody === 'selected_service') {
          if (!attempt.replaceHiddenSelection) requireSelectedService(await readStoredRecord(), attempt.service);
          await writeStoredRecord({ v: 1, selectedService: selectionAuthority(attempt.service), restrictedCredential: credential });
        }
        pendingAuthentication = null;
        resolvePending(attempt, { kind: 'authenticated', credential });
      } catch (error) {
        pendingAuthentication = null;
        resolvePending(attempt, { kind: 'failed', error });
      }
    });
  };

  const completeAttemptWithFailure = async (
    attempt: PendingAuthentication,
    error: unknown,
  ): Promise<void> => {
    await serialize(async () => {
      if (pendingAuthentication !== attempt) return;
      pendingAuthentication = null;
      resolvePending(attempt, { kind: 'failed', error });
    });
  };

  return {
    async readSelection() {
      return await serialize(async () => {
        const selected = (await readStoredRecord())?.selectedService ?? null;
        return selected && isHiddenByPolicy(selected) ? null : selected;
      });
    },

    async readCredential(serviceInput) {
      const service = requireSelectionAuthority(serviceInput);
      return await serialize(async () => {
        const record = await readStoredRecord();
        if (!record || !selectionsHaveSameCredentialAuthority(record.selectedService, service)) return null;
        return record.restrictedCredential;
      });
    },

    async hasDeliberateSignOut(serviceInput) {
      const service = requireSelectionAuthority(serviceInput);
      return await serialize(async () => {
        const record = await readStoredRecord();
        return record?.deliberateSignOut === true && selectionsHaveSameCredentialAuthority(record.selectedService, service);
      });
    },

    async selectService(serviceInput) {
      const service = requireSelection(serviceInput);
      assertOrganizationPolicyEndpointAllowed(organizationPolicy, 'accountService', service.endpoint);
      return await serialize(async () => {
        let record: StoredCliAccountServiceSessionV1 | null;
        try {
          record = await readStoredRecord();
        } catch (error) {
          cancelPending({ kind: 'cancelled' });
          throw error;
        }
        if (record && selectionsHaveSameCredentialAuthority(record.selectedService, service)) {
          await writeStoredRecord({ ...record, selectedService: selectionAuthority(service) });
          return service;
        }
        cancelPending({ kind: 'cancelled' });
        // Leave the hidden choice in place until a sign-in at the policy endpoint completes.
        if (record && isHiddenByPolicy(record.selectedService)) return service;
        await writeStoredRecord({
          v: 1,
          selectedService: selectionAuthority(service),
          restrictedCredential: null,
        });
        return service;
      });
    },

    async replaceCredential({ service: serviceInput, credential: credentialInput }) {
      const service = requireSelectionAuthority(serviceInput);
      const credential = requireCredential(credentialInput);
      await serialize(async () => {
        const record = requireSelectedService(await readStoredRecord(), service);
        cancelPending({ kind: 'cancelled' });
        await writeStoredRecord({ v: 1, selectedService: record.selectedService, restrictedCredential: credential });
      });
    },

    async rejectCredential(serviceInput) {
      const service = requireSelectionAuthority(serviceInput);
      await serialize(async () => {
        const record = requireSelectedService(await readStoredRecord(), service);
        cancelPending({ kind: 'cancelled' });
        await writeStoredRecord({ ...record, restrictedCredential: null });
      });
    },

    async settleCredentialRefresh({ service: serviceInput, previous, credential: credentialInput }) {
      const service = requireSelectionAuthority(serviceInput);
      const credential = credentialInput === null ? null : requireCredential(credentialInput);
      return await serialize(async () => {
        const record = await readStoredRecord();
        if (!record || !selectionsHaveSameCredentialAuthority(record.selectedService, service)
          || !isDeepStrictEqual(record.restrictedCredential, previous)) return false;
        // A refresh belongs to the saved sign-in that started it, independently of any new authentication.
        await writeStoredRecord({ ...record, restrictedCredential: credential });
        return true;
      });
    },

    async authenticate({
      service: serviceInput,
      timeoutMs,
      signal,
      credentialCustody = 'selected_service',
      acquireCredential,
    }) {
      const service = requireSelection(serviceInput);
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
        throw new RangeError('Account Service authentication timeout must be a positive integer');
      }
      if (signal?.aborted) return { kind: 'cancelled' };

      const attempt = await serialize(async (): Promise<PendingAuthentication> => {
        let replaceHiddenSelection = false;
        if (credentialCustody === 'selected_service') {
          const record = await readStoredRecord();
          replaceHiddenSelection = record !== null && isHiddenByPolicy(record.selectedService);
          if (replaceHiddenSelection) {
            assertOrganizationPolicyEndpointAllowed(organizationPolicy, 'accountService', service.endpoint);
          } else {
            requireSelectedService(record, service);
          }
        }
        cancelPending({ kind: 'cancelled' });
        const controller = new AbortController();
        let resolveOutcome!: (outcome: CliAccountServiceAuthenticationOutcome) => void;
        const outcome = new Promise<CliAccountServiceAuthenticationOutcome>((resolve) => {
          resolveOutcome = resolve;
        });
        const next: PendingAuthentication = {
          service,
          credentialCustody,
          replaceHiddenSelection,
          controller,
          outcome,
          resolve: resolveOutcome,
          detachExternalAbort: () => {},
          timer: null,
        };
        pendingAuthentication = next;
        if (signal) {
          const onAbort = (): void => {
            void serialize(async () => {
              cancelPending({ kind: 'cancelled' }, next);
            });
          };
          signal.addEventListener('abort', onAbort, { once: true });
          next.detachExternalAbort = () => signal.removeEventListener('abort', onAbort);
        }
        next.timer = setTimeout(() => {
          void serialize(async () => {
            cancelPending({ kind: 'timed_out' }, next);
          });
        }, timeoutMs);
        if (signal?.aborted) cancelPending({ kind: 'cancelled' }, next);
        return next;
      });

      void Promise.resolve()
        .then(async () => await acquireCredential(attempt.controller.signal))
        .then(
          async (credential) => await completeAttemptWithCredential(attempt, credential),
          async (error) => await completeAttemptWithFailure(attempt, error),
        );
      return await attempt.outcome;
    },

    async logout() {
      await serialize(async () => {
        cancelPending({ kind: 'cancelled' });
        const record = await readStoredRecord();
        if (!record || record.deliberateSignOut || isHiddenByPolicy(record.selectedService)) return;
        await writeStoredRecord({ ...record, restrictedCredential: null, deliberateSignOut: true });
      });
    },

    async clear() {
      await serialize(async () => {
        cancelPending({ kind: 'cancelled' });
        const record = await readStoredRecord();
        if (!record) return;
        try {
          await removeProtectedLocalStateFile(recordPath, protectedLocalStateOptions);
        } catch (error) {
          if (!isErrno(error, 'ENOENT')) throw asStorageFailure(error);
        }
      });
    },
  };
}
