import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  stoppedPorts: [] as number[],
}));

vi.mock('./proxy.js', () => ({
  startPostgresProxy: vi.fn(async (opts: { listenPort: number }) => {
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    await new Promise((r) => setTimeout(r, 20));
    state.inFlight -= 1;
    return {
      port: opts.listenPort,
      setRecording: vi.fn(),
      stop: vi.fn(async () => { state.stoppedPorts.push(opts.listenPort); }),
    };
  }),
}));

import { bindLocalCapture, type CaptureUrlOffer } from './launch.js';
import type { CaptureRuntime } from './runtime.js';

afterEach(() => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.stoppedPorts.length = 0;
});

describe('Telemetry bindLocalCapture concurrency cost contract (W88-P6 W7)', () => {
  it('acquires all URL proxies and the OTLP receiver concurrently with deterministic output', async () => {
    const offers: CaptureUrlOffer[] = Array.from({ length: 5 }, (_, i) => {
      const original = `postgres://user:pass@db${i}.local:5432/app`;
      const hostStart = original.indexOf(`db${i}.local:5432`);
      return {
        name: `DB_URL_${i}`,
        original,
        upstream: { host: `db${i}.local`, port: 5432 },
        hostSpan: { start: hostStart, end: hostStart + `db${i}.local:5432`.length },
        assignedPort: 15430 + i,
      };
    });

    const runtime = {
      observeWire: vi.fn(),
      recordCoverage: vi.fn(),
      acquireReceiver: vi.fn(async ({ port }: { port: number }) => {
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((r) => setTimeout(r, 20));
        state.inFlight -= 1;
        return {
          endpoint: `http://127.0.0.1:${port}`,
          release: vi.fn(async () => {}),
        };
      }),
    } as unknown as CaptureRuntime;

    const bound = await bindLocalCapture({
      partition: 'wt-w88',
      physicalRootIdentity: 'root-w88',
      enabled: true,
      runtime,
      urls: offers,
      otlpPort: 14318,
      signal: new AbortController().signal,
    });

    expect(Object.keys(bound.replacements)).toEqual(offers.map((o) => o.name));
    expect(bound.endpoint).toBe('http://127.0.0.1:14318');
    expect(bound.failures).toEqual([]);
    expect(state.maxInFlight).toBeGreaterThanOrEqual(5);

    await bound.release();
    expect(state.stoppedPorts).toHaveLength(5);
  });
});
