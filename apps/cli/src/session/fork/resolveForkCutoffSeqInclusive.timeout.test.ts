import axios, { type AxiosAdapter } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HttpStatusError } from '@/api/client/httpStatusError';
import type { Credentials } from '@/persistence';

function respondFromHome(status: number, data: unknown) {
  const adapter = vi.fn<AxiosAdapter>(async config => ({ status, data, statusText: '', headers: {}, config }));
  axios.defaults.adapter = adapter;
  return adapter;
}

describe('resolveForkCutoffSeqInclusive timeouts', () => {
  const prevServerUrl = process.env.HAPPIER_SERVER_URL;
  const prevTimeout = process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS;
  const previousAdapter = axios.defaults.adapter;

  afterEach(() => {
    if (prevServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
    else process.env.HAPPIER_SERVER_URL = prevServerUrl;

    if (prevTimeout === undefined) delete process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS;
    else process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS = prevTimeout;

    axios.defaults.adapter = previousAdapter;
    vi.resetModules();
  });

  it('uses configuration.sessionControlHttpTimeoutMs for session message fetches', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS = '54321';

    vi.resetModules();
    const request = respondFromHome(200, {
      messages: [
        {
          seq: 1,
          createdAt: 1,
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'hi' } } },
        },
      ],
    });

    const { resolveForkCutoffSeqInclusive } = await import('./resolveForkCutoffSeqInclusive');

    const credentials: Credentials = {
      token: 't',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };

    await resolveForkCutoffSeqInclusive({
      credentials,
      parentSessionId: 'sess_parent_1',
      parentRawSession: { encryptionMode: 'plain', dataEncryptionKey: null },
      targetSeqInclusive: 1,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0].timeout).toBe(54_321);
  });

  it('throws a stable auth status error for terminal auth failures', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    respondFromHome(403, {});

    const { resolveForkCutoffSeqInclusive } = await import('./resolveForkCutoffSeqInclusive');

    const credentials: Credentials = {
      token: 't',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };

    await expect(
      resolveForkCutoffSeqInclusive({
        credentials,
        parentSessionId: 'sess_parent_1',
        parentRawSession: { encryptionMode: 'plain', dataEncryptionKey: null },
        targetSeqInclusive: 1,
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 403 },
    } satisfies Partial<HttpStatusError>);
  });

  it.each(['attachment', 'unavailable'] as const)('resolves a later user fork with an %s first prompt', async firstPrompt => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    const selected = {
      id: 'later', seq: 3, createdAt: 30, localId: 'later-prompt', sidechainId: null,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue the review' } } },
    };
    const first = {
      id: 'first', seq: 1, createdAt: 10, localId: 'first-prompt', sidechainId: null,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: '' },
        meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{
          v: 1, instanceId: 'review-instance', attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
          key: 'review-42', value: { reviewId: '42' }, presentation: { label: 'Review #42', typeLabel: 'Review comment' },
        }] } },
      } },
    };
    const request = respondFromHome(200, {
      messages: [first], hasMore: true, nextAfterSeq: 1, nextBeforeSeq: null,
    });
    request.mockImplementationOnce(async config => ({
      status: 200, statusText: '', headers: {}, config, data: { messages: [selected] },
    }));
    if (firstPrompt === 'unavailable') {
      request.mockImplementationOnce(async config => ({
        status: 503, statusText: '', headers: {}, config,
        data: { error: 'session_transcript_stored_content_unavailable' },
      }));
    }

    const { resolveForkCutoffSeqInclusive } = await import('./resolveForkCutoffSeqInclusive');
    const result = resolveForkCutoffSeqInclusive({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      parentSessionId: 'sess_parent_1',
      parentRawSession: { encryptionMode: 'plain', dataEncryptionKey: null },
      targetSeqInclusive: 3,
    });
    if (firstPrompt === 'unavailable') {
      await expect(result).rejects.toMatchObject({
        code: 'session_transcript_stored_content_unavailable', response: { status: 503 },
      });
    } else {
      await expect(result).resolves.toEqual({
        cutoffSeqInclusive: 2, draftPrompt: { text: 'Continue the review', sourceMessageId: 'later' },
      });
    }
  });

  it('preserves the typed stored-content-unavailable response', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    respondFromHome(503, { error: 'session_transcript_stored_content_unavailable' });

    const { resolveForkCutoffSeqInclusive } = await import('./resolveForkCutoffSeqInclusive');
    const credentials: Credentials = {
      token: 't',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };

    await expect(resolveForkCutoffSeqInclusive({
      credentials,
      parentSessionId: 'sess_parent_1',
      parentRawSession: { encryptionMode: 'plain', dataEncryptionKey: null },
      targetSeqInclusive: 1,
    })).rejects.toMatchObject({
      code: 'session_transcript_stored_content_unavailable',
      response: { status: 503 },
    });
  });
});
