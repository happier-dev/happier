import { describe, expect, it } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderProbeCancelledError } from '@/providers/probe/client';

import { refreshProviderConnectionUsage } from './providerConnectionUsage';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildUsageInput(params: Readonly<{
  sourceCount: number;
  getUsage: (request: Readonly<{ path: string }>) => Promise<Readonly<{ meters: readonly [] }>>;
  admitSource?: (sourceId: string) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; error: ReturnType<typeof createProviderErrorV1> }>>;
}>) {
  const sources = Array.from({ length: params.sourceCount }, (_, index) => ({
    id: `usage-${index}`,
    endpointTemplateId: 'api',
    path: `/v1/usage/${index}`,
    parser: 'simple',
  }));
  const abortController = new AbortController();
  return {
    connection: {
      connectionId: 'conn-1',
      machineId: 'machine-1',
      deployment: { kind: 'external' as const },
      endpoints: [
        {
          endpointTemplateId: 'api',
          normalizedUrl: 'https://provider.example.test',
          protocol: 'https' as const,
          publicHeaders: {},
        },
      ],
      source: {
        kind: 'contribution' as const,
        contributionKey: 'acme.provider/main',
        definition: {
          id: 'main',
          usageSources: sources,
        },
      },
    },
    providerSettings: { v: 1, connections: {}, secretBindings: {} },
    parsers: {
      activationOccurrenceId: 'occ-1',
      parsersByFormat: {
        simple: () => ({ meters: [] }),
      },
      isCurrent: () => true,
    },
    authorization: {
      authorize: async () => ({
        ok: true as const,
        ticket: 'ticket-1',
        credentialRef: null,
        observationAuthorizationFingerprint: 'fp-1',
      }),
      authorizeDestination: async () => ({ ok: true as const }),
      resolveCredential: async () => ({ ok: false as const, error: createProviderErrorV1('provider_credential_missing') }),
    },
    admitSource: params.admitSource ?? (async () => ({ ok: true as const })),
    client: {
      getUsage: params.getUsage,
    },
    operationScope: {
      lifetime: {
        signal: abortController.signal,
        wallDeadlineAtMs: Date.now() + 30_000,
      },
    },
    staleAfterMs: 60_000,
    now: () => 1_700_000_000_000,
  } as unknown as Parameters<typeof refreshProviderConnectionUsage>[0];
}

describe('refreshProviderConnectionUsage parallel source fetch cost contract (W34-K)', () => {
  it('fetches 8 independent usage sources concurrently instead of serially and preserves source ordering', async () => {
    const sourceCount = 8;
    let inFlight = 0;
    let peakInFlight = 0;
    const gates = Array.from({ length: sourceCount }, () => createDeferred<void>());
    let released = false;

    const input = buildUsageInput({
      sourceCount,
      getUsage: async (request) => {
        const index = Number(request.path.split('/').at(-1));
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        // Release all gates once every source is in flight, or after a microtask turn for serial execution.
        if (inFlight === sourceCount && !released) {
          released = true;
          for (const gate of gates) gate.resolve();
        } else {
          setTimeout(() => gates[index]?.resolve(), 10);
        }
        await gates[index]!.promise;
        inFlight -= 1;
        return { meters: [] };
      },
    });

    const result = await refreshProviderConnectionUsage(input);

    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(result.sources.map((entry) => entry.sourceId)).toEqual(
      Array.from({ length: sourceCount }, (_, index) => `usage-${index}`),
    );
    expect(result.sources.every((entry) => entry.status === 'ok')).toBe(true);
    // Cost contract: all 8 independent HTTP usage sources must run in parallel (peak 8 vs serial peak 1).
    expect(peakInFlight).toBe(sourceCount);
  });

  it('preserves per-source error isolation and propagates cancellation errors', async () => {
    const partial = await refreshProviderConnectionUsage(buildUsageInput({
      sourceCount: 3,
      admitSource: async (sourceId) =>
        sourceId === 'usage-1'
          ? { ok: false as const, error: createProviderErrorV1('provider_endpoint_unavailable') }
          : { ok: true as const },
      getUsage: async () => ({ meters: [] }),
    }));
    expect(partial.status).toBe('success');
    if (partial.status === 'success') {
      expect(partial.sources.map((entry) => [entry.sourceId, entry.status])).toEqual([
        ['usage-0', 'ok'],
        ['usage-1', 'error'],
        ['usage-2', 'ok'],
      ]);
    }

    await expect(refreshProviderConnectionUsage(buildUsageInput({
      sourceCount: 2,
      getUsage: async (request) => {
        if (request.path.endsWith('/1')) throw new ProviderProbeCancelledError();
        return { meters: [] };
      },
    }))).rejects.toBeInstanceOf(ProviderProbeCancelledError);
  });
});
