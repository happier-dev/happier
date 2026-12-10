import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeConnectedAccountAccessTokenFingerprint } from './tokenFingerprint.js';
import { createInMemoryAccountCollection } from '../collections/inMemoryAccountCollection.js';
import { readScmHostingBasicCredentials } from '../scm/hostingCredentials.js';
import { readConnectedAccountQuotaHttp } from '../cloud/quotaHttp.js';
import { requestDeviceGrantStep } from './deviceGrantStep.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plugin-sdk W74 TextEncoder/TextDecoder hoisting cost contract', () => {
  it('performs 0 per-call TextEncoder/TextDecoder constructions across hot SDK helpers', async () => {
    const mem = createInMemoryAccountCollection({
      pluginId: 'test.plugin',
      definition: {
        id: 'items',
        schemaVersion: 1,
        rowIdField: 'id',
        identityFields: ['id'],
        schema: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' } },
          required: ['id', 'name'],
          additionalProperties: false,
        },
        serverReadable: ['name'],
        indexes: [{ id: 'by-name', fields: [{ field: 'name', direction: 'asc' }] }],
        uiQueries: [],
        relations: [],
      },
    });
    const ops = Array.from({ length: 20 }, (_, i) => ({
      kind: 'put' as const,
      value: { id: `r-${i}`, name: `item-${i}` },
      expectedRevision: 'absent' as const,
    }));

    const OrigEncoder = globalThis.TextEncoder;
    const OrigDecoder = globalThis.TextDecoder;
    let encoderNews = 0;
    let decoderNews = 0;

    vi.stubGlobal('TextEncoder', class CountingTextEncoder extends OrigEncoder {
      constructor() {
        super();
        encoderNews += 1;
      }
    });
    vi.stubGlobal('TextDecoder', class CountingTextDecoder extends OrigDecoder {
      constructor(...args: ConstructorParameters<typeof OrigDecoder>) {
        super(...args);
        decoderNews += 1;
      }
    });

    try {
      for (let i = 0; i < 20; i += 1) {
        expect(computeConnectedAccountAccessTokenFingerprint(`token-${i}`)).toMatch(/^sha256:[a-f0-9]{8}$/);
      }

      const measured = await mem.collection.measureBatch(ops);
      expect(measured.operationEncodedBytes).toHaveLength(20);

      const basicAuth = `Basic ${Buffer.from('alice:secret-pw', 'utf8').toString('base64')}`;
      for (let i = 0; i < 10; i += 1) {
        expect(readScmHostingBasicCredentials({ authorization: basicAuth })).toEqual({
          username: 'alice',
          password: 'secret-pw',
        });
      }

      const jsonBytes = new OrigEncoder().encode(JSON.stringify({ ok: true }));
      for (let i = 0; i < 10; i += 1) {
        const quota = await readConnectedAccountQuotaHttp({
          request: async () => ({ status: 200, finalUrl: 'https://api.example/q', headers: {}, body: jsonBytes }),
          serviceName: 'Example',
          observedAtMs: 1000,
        });
        expect(quota).toEqual({ ok: true });
      }

      const pendingBytes = new OrigEncoder().encode(JSON.stringify({ error: 'authorization_pending' }));
      for (let i = 0; i < 5; i += 1) {
        const step = await requestDeviceGrantStep({
          http: {
            request: async () => ({ status: 400, finalUrl: 'https://api.example/token', headers: {}, body: pendingBytes }),
          },
          url: 'https://api.example/token',
          fields: { device_code: 'abc' },
          pollIntervalMs: 5000,
          parseSuccess: (b) => b,
        });
        expect(step).toEqual({ status: 'pending', retryAfterMs: 5000 });
      }

      expect(encoderNews).toBe(0);
      expect(decoderNews).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
