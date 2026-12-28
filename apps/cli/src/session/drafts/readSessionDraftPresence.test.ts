import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { readSessionDraftPresence } from './readSessionDraftPresence';

const requester = { token: 'requester-token', serverHttpBaseUrl: 'https://server.invalid/', isCurrent: async () => true };
const path = 'https://server.invalid/v2/sessions/target%2Fsession/draft-presence';
const sessionId = 'target/session';

afterEach(() => { vi.restoreAllMocks(); });

describe('session draft presence', () => {
  it.each([
    [{ present: true, updatedAt: 20 }, { status: 'present', updatedAt: 20 }],
    [{ present: false, updatedAt: 20 }, { status: 'absent', updatedAt: 20 }],
    [{ present: false, updatedAt: null }, { status: 'absent' }],
  ])('reads an exact Session projection %j', async (data, expected) => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data });
    const signal = new AbortController().signal;
    expect(await readSessionDraftPresence({ sessionId, requester, signal })).toEqual(expected);
    expect(get).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer requester-token' }), signal,
    }));
  });

  it.each([{ present: false }, { present: true }, { present: false, updatedAt: '20' }, { present: true, updatedAt: null }])(
    'cannot establish draft state from an old or malformed reply %j', async data => {
      vi.spyOn(axios, 'get').mockResolvedValue({ data });
      expect(await readSessionDraftPresence({ sessionId, requester })).toEqual({ status: 'unknown' });
    },
  );

  it('fails closed when the Home refuses or cannot answer the exact request', async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('unavailable'));
    expect(await readSessionDraftPresence({ sessionId, requester })).toEqual({ status: 'unknown' });
  });

  it('fails closed before sending and after a requester retires', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { present: false, updatedAt: null } });
    expect(await readSessionDraftPresence({ sessionId, requester: null })).toEqual({ status: 'unknown' });
    expect(await readSessionDraftPresence({ sessionId, requester: { ...requester, isCurrent: async () => false } }))
      .toEqual({ status: 'unknown' });
    expect(get).not.toHaveBeenCalled();

    const isCurrent = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValue(false);
    expect(await readSessionDraftPresence({ sessionId, requester: { ...requester, isCurrent } })).toEqual({ status: 'unknown' });
    expect(get).toHaveBeenCalledTimes(1);
  });
});
