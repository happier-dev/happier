import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoredCredentials } from '@/persistence';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { createSavedSecretProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { mayStartAgain, neededAccountKey, isWaitingForAccountKey } from './waitingForAccountKey';

const home = 'https://daemon-home.test';

const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.fixture`;
const paired = { token, encryption: { type: 'dataKey', publicKey: new Uint8Array(32), machineKey: new Uint8Array(32).fill(1) } } as StoredCredentials;
const withKey = { ...paired, encryption: { ...paired.encryption, contentRoot: new Uint8Array(32).fill(2) } } as StoredCredentials;
const encrypted = { mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signer', contentKeyFingerprint: 'content', accountScopedWriteV2At: null };
const upgraded = { ...encrypted, pqEnrollmentAvailable: true };
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  { case: 'an upgraded Account whose key this daemon lacks', started: paired, account: upgraded, waits: true },
  { case: 'an upgraded Account whose key this daemon started with', started: withKey, account: upgraded, waits: false },
  { case: 'an encrypted Account that has no new key yet', started: paired, account: encrypted, waits: false },
  { case: 'an unencrypted Account', started: paired, account: { mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }, waits: false },
  { case: 'a sign-in without a key', started: { token, encryption: null } as StoredCredentials, account: upgraded, waits: false },
])('decides from the sign-in and the Account: $case', async ({ started, account, waits }) => {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: account });
  await expect(isWaitingForAccountKey(started, home)).resolves.toBe(waits);
  for (const [url] of get.mock.calls) expect(url, 'asks the Home this daemon belongs to').toMatch(/^https:\/\/daemon-home\.test\//);
});

it('keeps the start\'s own failure when the Home does not answer', async () => {
  vi.spyOn(axios, 'get').mockRejectedValue(new Error('offline'));
  await expect(isWaitingForAccountKey(paired, home)).resolves.toBe(false);
});

it.each([
  ['a profile\'s saved secret that can\'t be opened now', 'reference_unavailable', { sourceProfileId: 'profile-1' }, true],
  ['a deleted secret', 'reference_deleted', { sourceProfileId: 'profile-1' }, false],
  ['a secret of something else than the profile', 'reference_unavailable', { connectionId: 'connection-1' }, false],
] as const)('reads %s from the refusal\'s own cause', (_label, reason, context, expected) => {
  expect(neededAccountKey(buildProviderSpawnErrorResult(createSavedSecretProviderErrorV1(reason, context)))).toBe(expected);
});

it.each([
  ['SPAWN_VALIDATION_FAILED', true],
  ['CHILD_EXITED_BEFORE_WEBHOOK', true],
  ['SESSION_WEBHOOK_TIMEOUT', false],
  ['cancelled', false],
] as const)('hands a failed start to the fresh daemon only when no Session can come of it: %s', (errorCode, expected) => {
  expect(mayStartAgain({ type: 'error', errorCode, errorMessage: 'failed' })).toBe(expected);
});

it.each([
  ['profile_catalog_unavailable', true],
  ['profile_target_incompatible', false],
  ['profile_changed', false],
  ['profile_program_path_missing', false],
] as const)('waits for the key only when it can repair the refused launch profile: %s', (reason, expected) => {
  expect(neededAccountKey({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'refused', errorDetail: { kind: 'launch_error',
    code: 'profile_launch_unavailable', message: 'refused', profileRefusal: { profileId: 'profile-1', reason } } })).toBe(expected);
});

it('reads a new Session that could not be sealed from the refusal\'s own code, and leaves every other start failure alone', () => {
  expect(neededAccountKey(projectSpawnValidationFailure(new AccountRecipientKeyUnavailableError('encryption_inconsistent').code))).toBe(true);
  expect(neededAccountKey(projectSpawnValidationFailure('credential_scope_denied'))).toBe(false);
});
