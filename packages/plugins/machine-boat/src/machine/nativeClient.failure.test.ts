import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createBoatNativeClient } from './nativeClient.js';

describe('boat native HTTP failure boundary', () => {
  it('preserves a typed HTTP refusal during a native read', async () => {
    const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Interceptor activation failed',
      details: { phase: 'activation' } });
    const request: typeof fetch = async () => { throw refusal; };
    await expect(createBoatNativeClient({ fetch: request }).check()).rejects.toBe(refusal);
  });

  it('says a create made nothing when Boat did not take the key', async () => {
    // The host answers a 401 itself, before this client sees the response.
    const request: typeof fetch = async () => { throw new PluginError({ code: 'credential_unavailable' }); };
    const client = createBoatNativeClient({ fetch: request });
    await expect(client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-1' }))
      .resolves.toEqual({ kind: 'refused', code: 'credential_unavailable' });
    await expect(client.power({ sandboxId: 'bx_abcdefgh' }, 'stop', async () => {})).rejects.toMatchObject({ code: 'credential_unavailable' });
  });

  it.each([
    // NoReadyMachine, https://docs.boat.dev/openapi/boat-v1.yaml
    { status: 503, code: 'no_ready_machine', kind: 'refused' },
    { status: 503, code: 'service_unavailable', kind: 'pending' },
    { status: 502, code: 'no_ready_machine', kind: 'pending' },
  ])('asks only for a machine that is ready now, and $status $code leaves the create $kind', async ({ status, code, kind }) => {
    const bodies: unknown[] = [];
    const request: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: false, code }, { status });
    };
    for (const source of [{ kind: 'blank' }, { kind: 'fork', sandboxId: 'bx_abcdefgh' }] as const) {
      await expect(createBoatNativeClient({ fetch: request }).acquire({ launch: { size: 'small', source }, idempotencyKey: 'managed-1' }))
        .resolves.toMatchObject({ kind, ...(kind === 'refused' ? { code: 'provider_unavailable' } : {}) });
    }
    expect(bodies).toEqual([expect.objectContaining({ failFast: true }), expect.objectContaining({ failFast: true })]);
  });
});
