import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

type AttemptCurrentnessEntry = Readonly<{
  requesterResourceKey: string;
  witness: AccountEncryptionCurrentnessResponse;
}>;

type AttemptCurrentnessStore = Map<string, AttemptCurrentnessEntry>;

const attemptCurrentnessStorage = new AsyncLocalStorage<AttemptCurrentnessStore>();

function hashOpaque(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeAuthorizationHeaderFingerprint(headers?: Readonly<Record<string, string>>): string {
  if (!headers) return '';
  const pairs = Object.entries(headers)
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return hashOpaque(JSON.stringify(pairs));
}

export type AccountEncryptionCurrentnessAttemptKeyInput = Readonly<{
  token: string;
  authorizationHeaders?: Readonly<Record<string, string>>;
  serverBaseUrl: string;
  path?: string;
  allowCredentialRecovery?: boolean;
  expectedRevision?: number;
}>;

function buildRequesterResourceKey(input: AccountEncryptionCurrentnessAttemptKeyInput): string {
  const serverBaseUrl = input.serverBaseUrl.replace(/\/+$/, '');
  const path = input.path ?? ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1;
  const accountId = readAccountIdFromToken(input.token) ?? '';
  const tokenHash = hashOpaque(input.token);
  const authHash = normalizeAuthorizationHeaderFingerprint(input.authorizationHeaders);
  return `${accountId}\0${tokenHash}\0${authHash}\0${serverBaseUrl}\0${path}`;
}

function buildScopeKey(input: AccountEncryptionCurrentnessAttemptKeyInput): string {
  const requesterResourceKey = buildRequesterResourceKey(input);
  const recoveryScope = input.allowCredentialRecovery === false ? '0' : '1';
  return `${requesterResourceKey}\0read\0${recoveryScope}`;
}

function sameCheckedCurrentnessRevision(
  a: AccountEncryptionCurrentnessResponse,
  b: AccountEncryptionCurrentnessResponse,
): boolean {
  return a.version === b.version
    && a.mode === b.mode
    && (a.contentKeyFingerprint ?? null) === (b.contentKeyFingerprint ?? null)
    && (a.rotatedContentKeyFingerprint ?? null) === (b.rotatedContentKeyFingerprint ?? null)
    && (a.accountScopedWriteV2At ?? null) === (b.accountScopedWriteV2At ?? null)
    && (a.pqEnrollmentAvailable ?? null) === (b.pqEnrollmentAvailable ?? null);
}

/**
 * Scope one attempt so non-final-effect currentness reads reuse a checked
 * result only when requester, resource, scope, and revision all match.
 * Final-effect (`fetchAccountEncryptionCurrentness`) always reads fresh and
 * immediately invalidates stale entries in this attempt on change or refusal.
 */
export function runWithAccountEncryptionCurrentnessAttempt<T>(fn: () => Promise<T>): Promise<T>;
export function runWithAccountEncryptionCurrentnessAttempt<T>(fn: () => T): T;
export function runWithAccountEncryptionCurrentnessAttempt<T>(fn: () => T): T {
  if (attemptCurrentnessStorage.getStore()) return fn();
  return attemptCurrentnessStorage.run(new Map<string, AttemptCurrentnessEntry>(), fn);
}

export function readAccountEncryptionCurrentnessFromAttempt(
  input: AccountEncryptionCurrentnessAttemptKeyInput,
): AccountEncryptionCurrentnessResponse | null {
  const store = attemptCurrentnessStorage.getStore();
  if (!store) return null;
  const entry = store.get(buildScopeKey(input));
  if (!entry) return null;
  if (input.expectedRevision !== undefined && entry.witness.version !== input.expectedRevision) {
    return null;
  }
  return structuredClone(entry.witness);
}

export function recordAccountEncryptionCurrentnessInAttempt(
  input: AccountEncryptionCurrentnessAttemptKeyInput,
  witness: AccountEncryptionCurrentnessResponse,
): void {
  const store = attemptCurrentnessStorage.getStore();
  if (!store) return;
  const requesterResourceKey = buildRequesterResourceKey(input);
  const scopeKey = buildScopeKey(input);
  store.set(scopeKey, { requesterResourceKey, witness: structuredClone(witness) });
}

export function observeFreshAccountEncryptionCurrentnessInAttempt(
  input: AccountEncryptionCurrentnessAttemptKeyInput,
  witness: AccountEncryptionCurrentnessResponse,
): void {
  const store = attemptCurrentnessStorage.getStore();
  if (!store) return;
  const requesterResourceKey = buildRequesterResourceKey(input);
  for (const [key, entry] of store) {
    if (entry.requesterResourceKey !== requesterResourceKey) continue;
    if (!sameCheckedCurrentnessRevision(entry.witness, witness)) {
      store.delete(key);
    }
  }
}

export function invalidateAccountEncryptionCurrentnessAttempt(
  input: AccountEncryptionCurrentnessAttemptKeyInput,
): void {
  const store = attemptCurrentnessStorage.getStore();
  if (!store) return;
  const requesterResourceKey = buildRequesterResourceKey(input);
  for (const [key, entry] of store) {
    if (entry.requesterResourceKey === requesterResourceKey) {
      store.delete(key);
    }
  }
}
