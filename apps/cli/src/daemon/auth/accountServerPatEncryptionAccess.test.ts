import axios, { AxiosHeaders, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { createAccountServerPatCurrentnessReader, createAccountServerPatEncryptionAccessReader } from './accountServerPatEncryptionAccess';

const tokenId = '00000000-0000-4000-8000-000000000001';
const token = `hap_v1_${tokenId}_${'A'.repeat(43)}`;
const value = { v: 1, accountId: 'account-1', tokenId,
  encryptionAccess: { v: 1, serverIdentityId: 'srv_test', contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=',
    wrappedContentPrivateKey: 'A'.repeat(96) } };

function response(status: number, data: unknown): AxiosResponse<unknown> {
  return { status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } };
}

let get: Mock<typeof axios.get>;
let post: Mock<typeof axios.post>;

beforeEach(() => {
  get = vi.spyOn(axios, 'get');
  post = vi.spyOn(axios, 'post');
});
afterEach(() => { vi.restoreAllMocks(); });

describe('direct daemon PAT-self wrapping transport', () => {

  it('reads from the bound Home with only the caller bearer and preserves the opaque record', async () => {
    post.mockResolvedValue(response(200, value));
    let serverBaseUrl = 'https://home.example/base/';
    const read = createAccountServerPatEncryptionAccessReader({ accountId: 'account-1', get serverBaseUrl() { return serverBaseUrl; } });
    await expect(read(token)).resolves.toEqual({ statusCode: 200, body: value });
    expect(post).toHaveBeenCalledWith('https://home.example/base/v1/auth/api-tokens/encryption-access', {},
      expect.objectContaining({ headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }));
    serverBaseUrl = 'http://127.0.0.1:43361';
    await expect(read(token)).resolves.toEqual({ statusCode: 200, body: value });
    expect(post.mock.calls.at(-1)?.[0]).toBe(`${serverBaseUrl}/v1/auth/api-tokens/encryption-access`);
  });

  it('does not cache wrapping records and rejects another token or Account', async () => {
    post.mockResolvedValueOnce(response(200, value))
      .mockResolvedValueOnce(response(409, { error: 'api_token_encryption_stale' }))
      .mockResolvedValueOnce(response(200, { ...value, accountId: 'other' }))
      .mockResolvedValueOnce(response(200, { ...value, tokenId: '00000000-0000-4000-8000-000000000002' }));
    const read = createAccountServerPatEncryptionAccessReader({ accountId: 'account-1', serverBaseUrl: 'https://home.example' });
    await expect(read(token)).resolves.toEqual({ statusCode: 200, body: value });
    await expect(read(token)).resolves.toEqual({ statusCode: 409, body: { error: 'api_token_encryption_stale' } });
    await expect(read(token)).resolves.toEqual({ statusCode: 503, body: { error: 'auth_unavailable' } });
    await expect(read(token)).resolves.toEqual({ statusCode: 503, body: { error: 'auth_unavailable' } });
  });

  it('rejects combined/malformed credentials before HTTP and redacts upstream exceptions', async () => {
    const read = createAccountServerPatEncryptionAccessReader({ accountId: 'account-1', serverBaseUrl: 'https://home.example' });
    await expect(read('hapc_v1_do-not-forward')).resolves.toEqual({ statusCode: 401, body: { error: 'invalid_token' } });
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValue(new Error('sensitive-upstream-diagnostic'));
    await expect(read(token)).resolves.toEqual({ statusCode: 503, body: { error: 'auth_unavailable' } });
  });
});

describe('direct daemon PAT currentness transport', () => {
  it('uses the caller bearer at its Home and preserves refusals', async () => {
    const currentness = { mode: 'e2ee', version: 3, accountScopedWriteV2At: 123,
      signingKeyFingerprint: null, contentKeyFingerprint: 'retained', updatedAt: 123 };
    get.mockResolvedValueOnce(response(200, { ...currentness, laterHomeField: true }))
      .mockResolvedValueOnce(response(403, { error: 'credential_scope_denied' }))
      .mockResolvedValueOnce(response(401, { error: 'invalid_token' }));
    const read = createAccountServerPatCurrentnessReader({ serverBaseUrl: 'https://home.example/base/' });
    const { signal } = new AbortController();
    await expect(read(token, signal)).resolves.toEqual({ statusCode: 200, body: currentness });
    expect(get).toHaveBeenCalledWith('https://home.example/base/v1/account/encryption/currentness',
      expect.objectContaining({ headers: { Authorization: `Bearer ${token}` }, signal }));
    await expect(read(token)).resolves.toEqual({ statusCode: 403, body: { error: 'credential_scope_denied' } });
    await expect(read(token)).resolves.toEqual({ statusCode: 401, body: { error: 'invalid_token' } });
  });
});
