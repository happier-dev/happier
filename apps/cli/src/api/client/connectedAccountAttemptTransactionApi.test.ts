import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishServerHttpRuntimeOrigin } from './serverHttpBaseUrl';

import {
  ConnectedAccountAttemptTransactionApiError,
  createConnectedAccountAttemptTransactionApi,
} from './connectedAccountAttemptTransactionApi';

vi.mock('axios', async importOriginal => {
  const { default: actualAxios } = await importOriginal<typeof import('axios')>();
  return { default: Object.assign(actualAxios, {
    get: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  }) };
});
vi.mock('./connectedServicesServerApiTimeout', () => ({
  resolveConnectedServicesServerApiTimeoutMs: () => 1_000,
}));

describe('Connected Account attempt transaction API', () => {
  const scope = { machineId: 'machine-1', service: { pluginId: 'plugin', localId: 'service' },
    modeId: 'oauth', intent: 'connect' as const, phase: 'starting' as const, createdAtMs: 1 };
  let releaseHome: () => void;
  afterEach(() => releaseHome());
  beforeEach(() => {
    releaseHome = publishServerHttpRuntimeOrigin('https://server.example', 'https');
    vi.mocked(axios.get).mockReset();
    vi.mocked(axios.patch).mockReset();
    vi.mocked(axios.post).mockReset();
    vi.mocked(axios.delete).mockReset();
  });

  it('uses the exact account-authenticated create/read/CAS/delete route', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    const record = {
      kind: 'oauth' as const,
      revision: 1,
      content: { t: 'encrypted' as const, c: 'opaque-ciphertext' },
      expiresAtMs: 123_456,
      scope,
    };
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: record,
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: record,
    });
    vi.mocked(axios.patch).mockResolvedValue({
      status: 200,
      data: {
        ...record,
        revision: 2,
        content: { t: 'encrypted' as const, c: 'opaque-replacement' },
      },
    });
    vi.mocked(axios.delete).mockResolvedValue({
      status: 200,
      data: { status: 'deleted' },
    });

    await expect(api.create({
      kind: 'oauth',
      attemptId: 'attempt-1',
      content: record.content,
      expiresAtMs: record.expiresAtMs,
      scope,
    })).resolves.toEqual(record);
    await expect(api.read({
      attemptId: 'attempt-1',
    })).resolves.toEqual(record);
    await expect(api.replace({
      kind: 'oauth',
      attemptId: 'attempt-1',
      expectedRevision: 1,
      content: { t: 'encrypted', c: 'opaque-replacement' },
      expiresAtMs: record.expiresAtMs,
      scope,
    })).resolves.toEqual({
      ...record,
      revision: 2,
      content: { t: 'encrypted', c: 'opaque-replacement' },
    });
    await expect(api.delete({
      kind: 'oauth',
      attemptId: 'attempt-1',
      expectedRevision: 2,
    })).resolves.toBeUndefined();

    const expectedUrl =
      'https://server.example/v2/connect/connected-account-attempt-transactions/oauth/attempt-1';
    expect(vi.mocked(axios.post).mock.calls[0]?.[0]).toBe(expectedUrl);
    expect(vi.mocked(axios.get).mock.calls[0]?.[0]).toBe('https://server.example/v2/connect/connected-account-attempt-transactions/attempt-1');
    expect(vi.mocked(axios.patch).mock.calls[0]?.[0]).toBe(expectedUrl);
    expect(vi.mocked(axios.delete).mock.calls[0]?.[0]).toBe(expectedUrl);
    for (const options of [
      vi.mocked(axios.post).mock.calls[0]?.[2],
      vi.mocked(axios.get).mock.calls[0]?.[1],
      vi.mocked(axios.patch).mock.calls[0]?.[2],
      vi.mocked(axios.delete).mock.calls[0]?.[1],
    ]) {
      expect(options).toMatchObject({
        headers: { Authorization: 'Bearer account-token' },
        timeout: 1_000,
      });
    }
  });

  it('carries a Home storage refusal through the native manual continuation read', async () => {
    const api = createConnectedAccountAttemptTransactionApi({ token: 'account-token' });
    vi.mocked(axios.get).mockImplementationOnce(async (_url, options) => {
      const response = { status: 503, data: { error: 'database_transaction_timeout', statusCode: 503 } };
      if (options?.validateStatus?.(response.status)) return response;
      throw Object.assign(new Error('HTTP request failed'), { code: 'ERR_BAD_RESPONSE', response });
    });

    await expect(api.read({ attemptId: 'native-manual-attempt' })).rejects.toMatchObject({
      code: 'database_transaction_timeout',
      failureCause: { errorCode: 'database_transaction_timeout', httpStatus: 503 },
    });
  });

  it('returns null only for reads and preserves typed CAS conflicts', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 404,
      data: {
        error: 'connected_account_attempt_transaction_not_found',
      },
    });
    vi.mocked(axios.patch).mockResolvedValue({
      status: 409,
      data: {
        error: 'connected_account_attempt_transaction_conflict',
      },
    });

    await expect(api.read({
      attemptId: 'attempt-2',
    })).resolves.toBeNull();
    await expect(api.replace({
      kind: 'device',
      attemptId: 'attempt-2',
      expectedRevision: 1,
      content: { t: 'encrypted', c: 'opaque' },
      expiresAtMs: 123_456,
      scope,
    })).rejects.toMatchObject({
      name: ConnectedAccountAttemptTransactionApiError.name,
      code: 'connected_account_attempt_transaction_conflict',
    });
  });

  it('surfaces a retained unreadable transaction as a typed failure for every operation', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    const unreadable = {
      status: 409,
      data: {
        error: 'connected_account_attempt_transaction_unreadable',
      },
    };
    vi.mocked(axios.post).mockResolvedValue(unreadable);
    vi.mocked(axios.get).mockResolvedValue(unreadable);
    vi.mocked(axios.patch).mockResolvedValue(unreadable);
    vi.mocked(axios.delete).mockResolvedValue(unreadable);

    await expect(api.create({
      kind: 'oauth',
      attemptId: 'retained-unreadable',
      scope,
      content: { t: 'encrypted', c: 'opaque' },
      expiresAtMs: 123_456,
    })).rejects.toMatchObject({
      name: ConnectedAccountAttemptTransactionApiError.name,
      code: 'connected_account_attempt_transaction_unreadable',
    });
    await expect(api.read({
      attemptId: 'retained-unreadable',
    })).rejects.toMatchObject({
      name: ConnectedAccountAttemptTransactionApiError.name,
      code: 'connected_account_attempt_transaction_unreadable',
    });
    await expect(api.replace({
      kind: 'oauth',
      attemptId: 'retained-unreadable',
      scope,
      expectedRevision: 1,
      content: { t: 'encrypted', c: 'opaque-replacement' },
      expiresAtMs: 123_456,
    })).rejects.toMatchObject({
      name: ConnectedAccountAttemptTransactionApiError.name,
      code: 'connected_account_attempt_transaction_unreadable',
    });
    await expect(api.delete({
      kind: 'oauth',
      attemptId: 'retained-unreadable',
      expectedRevision: 1,
    })).rejects.toMatchObject({
      name: ConnectedAccountAttemptTransactionApiError.name,
      code: 'connected_account_attempt_transaction_unreadable',
    });
    expect(vi.mocked(axios.get).mock.calls[0]?.[1]).toMatchObject({
      validateStatus: expect.any(Function),
    });
    expect(vi.mocked(axios.get).mock.calls[0]?.[1]?.validateStatus?.(409)).toBe(true);
  });

  it('accepts an exact absent record as successful terminal cleanup and still rejects a conflict', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    vi.mocked(axios.delete).mockResolvedValueOnce({
      status: 404,
      data: { error: 'connected_account_attempt_transaction_not_found' },
    });

    await expect(api.delete({
      kind: 'oauth',
      attemptId: 'attempt-4',
      expectedRevision: 3,
    })).resolves.toBeUndefined();

    vi.mocked(axios.delete).mockResolvedValueOnce({
      status: 409,
      data: { error: 'connected_account_attempt_transaction_conflict' },
    });
    await expect(api.delete({
      kind: 'oauth',
      attemptId: 'attempt-4',
      expectedRevision: 3,
    })).rejects.toMatchObject({
      code: 'connected_account_attempt_transaction_conflict',
    });

    vi.mocked(axios.delete).mockResolvedValueOnce({
      status: 404,
      data: { error: 'connected_account_attempt_transaction_conflict' },
    });
    await expect(api.delete({
      kind: 'oauth',
      attemptId: 'attempt-4',
      expectedRevision: 3,
    })).rejects.toMatchObject({
      code: 'connected_account_attempt_transaction_contract_invalid',
    });
  });

  it('rejects malformed server records before exposing them to persistence', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        revision: 0,
        content: { t: 'encrypted', c: '' },
        expiresAtMs: 'not-a-number',
      },
    });

    await expect(api.read({
      attemptId: 'attempt-3',
    })).rejects.toThrow();
  });

  it('rejects a server record whose content is neither a plain nor an encrypted envelope', async () => {
    const api = createConnectedAccountAttemptTransactionApi({
      token: 'account-token',
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        revision: 1,
        // The retired side contract shipped a bare opaque string here. The canonical
        // envelope is explicit about which representation it carries.
        content: 'opaque-ciphertext',
        expiresAtMs: 123_456,
      },
    });

    await expect(api.read({
      attemptId: 'attempt-5',
    })).rejects.toThrow();
  });
});
