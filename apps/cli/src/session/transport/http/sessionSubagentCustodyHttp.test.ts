import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeSessionSubagentCustody } from './sessionSubagentCustodyHttp';

describe('Session custody authentication refusal', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([
    { payload: { error: 'credential_scope_denied' }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', details: {} }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', unknownTransitFact: true }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', requestId: 42 }, code: 'not_authenticated' },
    { payload: { error: 'unknown_denial' }, code: 'not_authenticated' },
  ])('preserves the typed scope refusal: $code', async ({ payload, code }) => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 403, data: payload });
    await expect(probeSessionSubagentCustody({ token: 'token', sessionId: 'same' }))
      .rejects.toMatchObject({ code });
  });
});
