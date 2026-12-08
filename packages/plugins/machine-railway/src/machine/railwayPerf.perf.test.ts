import { describe, expect, it } from 'vitest';
import { railwayVendor } from '../../testkit/vendor.js';
import { createRailwayNativeClient } from './nativeClient.js';

describe('machine-railway performance cost contracts', () => {
  it('exec() with stdin mints one shell token and reads /out and /err concurrently', async () => {
    const v = railwayVendor();
    try {
      const client = createRailwayNativeClient(v.request);
      const acquired = await client.acquire({ environmentId: 'environment-one' }, 'managed-perf');
      if (acquired.kind !== 'bound') throw new Error('Expected bound sandbox');
      const resource = acquired.resource.value;

      const OriginalWebSocket = globalThis.WebSocket;
      let activeReads = 0;
      let peakReads = 0;
      const gates: Array<() => void> = [];

      class InstrumentedWebSocket extends OriginalWebSocket {
        override send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
          if (typeof data === 'string') {
            try {
              const parsed = JSON.parse(data) as { type?: string };
              if (parsed.type === 'read') {
                activeReads++;
                peakReads = Math.max(peakReads, activeReads);
                const done = () => {
                  super.send(data);
                };
                gates.push(done);
                if (gates.length === 2) {
                  for (const release of gates.splice(0)) release();
                } else {
                  setTimeout(() => {
                    const idx = gates.indexOf(done);
                    if (idx !== -1) {
                      gates.splice(idx, 1);
                      done();
                    }
                  }, 40);
                }
                return;
              }
            } catch { /* fall through */ }
          }
          super.send(data);
        }
        override close(code?: number, reason?: string) {
          if (activeReads > 0) activeReads--;
          super.close(code, reason);
        }
      }

      globalThis.WebSocket = InstrumentedWebSocket as unknown as typeof WebSocket;
      const callsBefore = v.calls.length;
      try {
        const inputBase64 = Buffer.from('hello-stdin').toString('base64');
        const result = await client.exec({
          resource,
          argv: ['sh', '-c', 'cat; printf err >&2'],
          inputBase64,
        });
        expect(result).toMatchObject({
          termination: { observed: { kind: 'exit', exitCode: 0 } },
          stdoutBase64: inputBase64,
          stderrBase64: Buffer.from('err').toString('base64'),
        });
      } finally {
        globalThis.WebSocket = OriginalWebSocket;
      }

      const tokenCalls = v.calls
        .slice(callsBefore)
        .filter(call => call.query.includes('generateShellToken('));
      expect(tokenCalls).toHaveLength(1);
      expect(peakReads).toBe(2);
    } finally {
      v.cleanup();
    }
  });
});
