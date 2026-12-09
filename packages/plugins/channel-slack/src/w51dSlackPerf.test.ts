import { describe, expect, it } from 'vitest';
import { createSlackApi } from './slackApi.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function jsonBytes(body: unknown) {
  return new TextEncoder().encode(JSON.stringify(body));
}

describe('W51-D Slack API performance contracts', () => {
  it('uploads multiple files concurrently with bounded concurrency while preserving completeUploadExternal order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let getUrlCount = 0;
    const overlapGate = createDeferred();
    let completedBody: { files?: Array<{ id: string; title: string }> } | undefined;

    const api = createSlackApi({
      credentials: { botToken: 'xoxb-test' },
      http: {
        async request(input) {
          const url = new URL(input.url);
          if (url.pathname === '/api/files.getUploadURLExternal') {
            const parsed = JSON.parse(new TextDecoder().decode(input.body)) as { filename: string };
            const idx = Number(parsed.filename.replace('chart-', '').replace('.png', ''));
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            getUrlCount += 1;
            if (getUrlCount >= 4) overlapGate.resolve();
            await Promise.race([overlapGate.promise, new Promise((r) => setTimeout(r, 25))]);
            inFlight -= 1;
            return {
              status: 200,
              headers: {},
              finalUrl: input.url,
              body: jsonBytes({ ok: true, upload_url: `https://files.slack.com/upload/v1/f${idx}`, file_id: `F${idx}` }),
            };
          }
          if (url.pathname.startsWith('/upload/v1/f')) {
            return { status: 200, headers: {}, finalUrl: input.url, body: new Uint8Array() };
          }
          if (url.pathname === '/api/files.completeUploadExternal') {
            completedBody = JSON.parse(new TextDecoder().decode(input.body)) as { files?: Array<{ id: string; title: string }> };
            return { status: 200, headers: {}, finalUrl: input.url, body: jsonBytes({ ok: true }) };
          }
          throw new Error(`Unexpected URL: ${input.url}`);
        },
      },
    });

    const files = [0, 1, 2, 3].map((i) => ({
      filename: `chart-${i}.png`,
      mime: 'image/png',
      bytes: Uint8Array.from([i, i + 1]),
    }));

    const result = await api.uploadFilesV2({ channelId: 'C123', text: 'Report', files });
    console.log(`[W51-D METRIC] slackApi.uploadFilesV2 maxInFlight=${maxInFlight}`);
    expect(result).toEqual({ kind: 'delivered', providerMessageIds: [] });
    expect(maxInFlight).toBe(4);
    expect(completedBody?.files).toEqual([
      { id: 'F0', title: 'chart-0.png' },
      { id: 'F1', title: 'chart-1.png' },
      { id: 'F2', title: 'chart-2.png' },
      { id: 'F3', title: 'chart-3.png' },
    ]);
  });

  it('rejects invalid file metadata before issuing any HTTP requests', async () => {
    let calls = 0;
    const api = createSlackApi({
      credentials: { botToken: 'xoxb-test' },
      http: {
        async request() {
          calls += 1;
          throw new Error('should not issue HTTP');
        },
      },
    });
    const result = await api.uploadFilesV2({
      channelId: 'C123',
      text: 'Report',
      files: [
        { filename: 'ok.png', mime: 'image/png', bytes: Uint8Array.from([1]) },
        { filename: '', mime: 'image/png', bytes: Uint8Array.from([2]) },
      ],
    });
    expect(result).toEqual({ kind: 'notDelivered', retry: 'never' });
    expect(calls).toBe(0);
  });
});
