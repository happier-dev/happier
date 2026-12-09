import { describe, expect, it } from 'vitest';
import type { MachineProvisionerNativeCredentialBindingV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { ConnectedAccountPortableReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { connectedAccountRuntime } from '../account.js';
import { credentialPolicyMatches, encodeCredentialPolicy } from './credentialPolicy.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

function makeBindings(count: number): {
  bindings: MachineProvisionerNativeCredentialBindingV1[];
  getDestinationReads: () => number;
} {
  let destinationReads = 0;
  const bindings: MachineProvisionerNativeCredentialBindingV1[] = Array.from({ length: count }, (_, index) => {
    const raw: MachineProvisionerNativeCredentialBindingV1 = {
      bindingKey: `binding-${index}`,
      destination: `https://svc-${index}.example.com`,
      placeholder: { header: 'authorization', value: `Bearer placeholder-${index}` },
      attributionHeaders: [{ name: 'x-happier-attribution', value: `attr-${index}` }],
      requests: [
        { path: `/v1/items/${index}`, methods: ['GET', 'POST'] },
        { path: `/v1/items/${index}/meta`, methods: ['GET'] },
      ],
    };
    return new Proxy(raw, {
      get(target, prop, receiver) {
        if (prop === 'destination') destinationReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
  });
  return { bindings, getDestinationReads: () => destinationReads };
}

describe('machine-vercel credentialPolicy & account materialize perf cost contracts', () => {
  it('matches N=100 credential rules in O(R) with 1 policy parse instead of O(R^2) rescans', () => {
    const bindingCount = 50;
    const ruleCount = bindingCount * 2;
    const { bindings, getDestinationReads } = makeBindings(bindingCount);

    let matchReads = 0;
    let policyRulesReads = 0;

    const rawRules = bindings.flatMap((binding, index) => {
      const domain = `svc-${index}.example.com`;
      return binding.requests.map(request => {
        const rawMatch = {
          path: { exact: request.path },
          method: [...request.methods],
          headers: [{ key: { exact: binding.placeholder.header }, value: { exact: binding.placeholder.value } }],
        };
        const trackedMatch = new Proxy(rawMatch, {
          get(target, prop, receiver) {
            if (prop === 'path') matchReads += 1;
            return Reflect.get(target, prop, receiver);
          },
          getOwnPropertyDescriptor(target, prop) {
            if (prop === 'path') matchReads += 1;
            return Reflect.getOwnPropertyDescriptor(target, prop);
          },
        });
        return {
          domain,
          headerNames: ['authorization', 'host', 'x-happier-attribution'],
          match: trackedMatch,
        };
      });
    });

    const policy = new Proxy({ mode: 'allow-all', injectionRules: rawRules }, {
      get(target, prop, receiver) {
        if (prop === 'injectionRules') policyRulesReads += 1;
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'injectionRules') policyRulesReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });

    expect(credentialPolicyMatches(policy, bindings)).toBe(true);
    // Single responsePolicy parse (BEFORE: 2 — parsed again inside credentialPolicyOwnership).
    expect(policyRulesReads).toBe(1);
    // Linear rule parsing/indexing (BEFORE: >5,000 quadratic match.path parses for 100 rules).
    expect(matchReads).toBeLessThanOrEqual(ruleCount * 2);
    // Linear destination parsing (BEFORE: 5,050 quadratic URL parses).
    expect(getDestinationReads()).toBeLessThanOrEqual(bindingCount);

    // Negative check: mismatched method still fails closed.
    const altered = bindings.map((binding, index) => index === bindingCount - 1
      ? {
          bindingKey: binding.bindingKey,
          destination: `https://svc-${index}.example.com`,
          placeholder: binding.placeholder,
          attributionHeaders: binding.attributionHeaders,
          requests: [
            binding.requests[0]!,
            { path: binding.requests[1]!.path, methods: ['DELETE'] },
          ],
        }
      : {
          bindingKey: binding.bindingKey,
          destination: `https://svc-${index}.example.com`,
          placeholder: binding.placeholder,
          attributionHeaders: binding.attributionHeaders,
          requests: binding.requests,
        });
    expect(credentialPolicyMatches(policy, altered)).toBe(false);
  });

  it('materializes credential policy bindings with bounded concurrency (<= 8) while preserving order and first-refusal precedence', async () => {
    const bindingCount = 24;
    const bindings: MachineProvisionerNativeCredentialBindingV1[] = Array.from({ length: bindingCount }, (_, index) => ({
      bindingKey: `binding-${index}`,
      destination: `https://api-${index % 4}.example.com`,
      placeholder: { header: 'authorization', value: `Bearer ph-${index}` },
      attributionHeaders: [{ name: 'x-happier-attribution', value: `attr-${index}` }],
      requests: [{ path: `/v1/op/${index}`, methods: ['POST'] }],
    }));

    let inFlight = 0;
    let peakInFlight = 0;
    const encoded = await encodeCredentialPolicy(
      { baseline: { kind: 'allow-all' }, bindings },
      async ({ bindingKey }) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await tick();
        inFlight -= 1;
        return { ok: true as const, headers: { authorization: `Bearer secret-${bindingKey}` } };
      },
    );

    expect(encoded.kind).toBe('ready');
    if (encoded.kind !== 'ready' || !('allow' in encoded.policy)) throw new Error('Expected allow policy');
    // Bounded concurrency (BEFORE: peakInFlight === 1, 24 serial waves).
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(peakInFlight).toBeLessThanOrEqual(8);
    // Deterministic per-host rule ordering matches input.bindings order.
    expect(encoded.policy.allow['api-0.example.com']?.map(rule => rule.match.path.exact))
      .toEqual(['/v1/op/0', '/v1/op/4', '/v1/op/8', '/v1/op/12', '/v1/op/16', '/v1/op/20']);

    // Fail-closed first-refusal precedence: earlier binding's refusal wins over later invalid destination or faster refusal.
    const mixedBindings: MachineProvisionerNativeCredentialBindingV1[] = [
      {
        bindingKey: 'slow-first-refusal',
        destination: 'https://first.example.com',
        placeholder: { header: 'authorization', value: 'Bearer p0' },
        requests: [{ path: '/v1/a', methods: ['GET'] }],
      },
      {
        bindingKey: 'fast-second-refusal',
        destination: 'https://second.example.com',
        placeholder: { header: 'authorization', value: 'Bearer p1' },
        requests: [{ path: '/v1/b', methods: ['GET'] }],
      },
      {
        bindingKey: 'invalid-third',
        destination: 'http://insecure.example.com',
        placeholder: { header: 'authorization', value: 'Bearer p2' },
        requests: [{ path: '/v1/c', methods: ['GET'] }],
      },
    ];
    const calledKeys: string[] = [];
    const refused = await encodeCredentialPolicy(
      { baseline: { kind: 'allow-all' }, bindings: mixedBindings },
      async ({ bindingKey }) => {
        calledKeys.push(bindingKey);
        if (bindingKey === 'slow-first-refusal') {
          await tick();
          return { ok: false as const, code: 'first_binding_refused' };
        }
        return { ok: false as const, code: 'second_binding_refused' };
      },
    );
    expect(refused).toEqual({ kind: 'refused', code: 'first_binding_refused' });
    expect(calledKeys).not.toContain('invalid-third');
  });

  it('overlaps token and expiresAtMs credential reads during account materialize', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const futureExpiry = String(Date.now() + 600_000);
    const context = {
      signal: new AbortController().signal,
      configuration: {
        target: { kind: 'account' as const, account: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'team_1' }, modeId: 'oauth' },
        revision: '1',
        values: { teamId: 'team_1', projectId: 'prj_1' },
        getSecret: async () => null,
      },
      credentials: {
        async get(key: string) {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          await tick();
          inFlight -= 1;
          if (key === 'token') return 'vercel-token-value';
          if (key === 'expiresAtMs') return futureExpiry;
          return null;
        },
        async set() {},
        async delete() {},
      },
    } as unknown as ConnectedAccountPortableReadContext;

    const materialized = await connectedAccountRuntime.materialize!(
      { kind: 'httpHeaders', origin: 'https://api.vercel.com', headerNames: ['authorization'] },
      context,
    );
    expect(materialized).toEqual({
      kind: 'httpHeaders',
      headers: { authorization: 'Bearer vercel-token-value' },
      expiresAt: Number(futureExpiry),
    });
    // Parallel credential reads (BEFORE: peakInFlight === 1, 2 serial waves).
    expect(peakInFlight).toBe(2);
  });
});
