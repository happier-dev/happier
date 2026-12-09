import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import {
  defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject,
  defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import type { MachineProvisionerNativeCredentialApplyInputV1, MachineProvisionerNativeCredentialBindingV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

type MaterializeHeaders = PluginInvocationContext['services']['machineProvisioners']['materializeNativeCredentialHeaders'];
type Rule = Readonly<{
  match: Readonly<{ path: Readonly<{ exact: string }>; method: readonly string[];
    headers: readonly Readonly<{ key: Readonly<{ exact: string }>; value: Readonly<{ exact: string }> }>[] }>;
  transform: readonly Readonly<{ headers: Readonly<Record<string, string>> }>[];
}>;
type Policy = Readonly<{ mode: 'allow-all' }> | Readonly<{ allow: Readonly<Record<string, readonly Rule[]>> }>;
type Result = Readonly<{ kind: 'ready'; policy: Policy }> | Readonly<{ kind: 'refused'; code: string }>;
const MAX_MATERIALIZE_CONCURRENCY = 8;
const closed = { policy: 'closed' } as const;
const text = defineProtocolString({ minLength: 1 });
const exact = defineProtocolObject({ exact: text }, closed);
const ownedMatch = defineProtocolObject({ path: exact, method: defineProtocolArray(text),
  headers: defineProtocolArray(defineProtocolObject({ key: exact, value: exact }, closed)) }, closed);
// SDK 3.9.0 commit 0fd6b326b429167f662b91fd423cdb76a1c0ca76:
// responses expose rule identity and header names, never the injected values.
const responsePolicy = defineProtocolObject({
  mode: defineProtocolUnion([defineProtocolLiteral('allow-all'), defineProtocolLiteral('custom')]),
  allowedDomains: defineProtocolArray(text).optional(),
  allowedCIDRs: defineProtocolArray(text).optional(), deniedCIDRs: defineProtocolArray(text).optional(),
  injectionRules: defineProtocolArray(defineProtocolObject({ domain: text, headerNames: defineProtocolArray(text).optional(),
    match: defineProtocolJsonValue().optional() }, closed)).optional(),
  forwardRules: defineProtocolArray(defineProtocolJsonValue()).optional(),
}, closed);
type ParsedResponsePolicy = ProtocolSchemaOutput<typeof responsePolicy>;
type IndexedRule = Readonly<{ methods: ReadonlySet<string>; headerNames: ReadonlySet<string> }>;
const sameSet = (actual: ReadonlySet<string>, expected: readonly string[]) => {
  if (actual.size !== expected.length) return false;
  const seen = new Set<string>();
  for (const value of expected) {
    if (!actual.has(value) || seen.has(value)) return false;
    seen.add(value);
  }
  return seen.size === actual.size;
};
function destinationFor(binding: MachineProvisionerNativeCredentialBindingV1) {
  try {
    const destination = new URL(binding.destination);
    return destination.protocol === 'https:' && !destination.port && !destination.username && !destination.password
      && !destination.hash && !destination.search && !destination.hostname.includes('*') ? destination : undefined;
  } catch { return undefined; }
}
function classifyParsedPolicyOwnership(policy: ParsedResponsePolicy): 'owned' | 'conflict' | 'unknown' {
  if (policy.mode !== 'allow-all' && !policy.allowedDomains?.includes('*')
    || policy.allowedCIDRs?.length || policy.deniedCIDRs?.length || policy.forwardRules?.length) return 'conflict';
  for (const rule of policy.injectionRules ?? []) {
    if (!rule.headerNames) return 'unknown';
    if (!rule.headerNames.some(name => name.toLowerCase() === 'x-happier-attribution')) return 'conflict';
  }
  return 'owned';
}

export function credentialPolicyOwnership(value: unknown): 'owned' | 'conflict' | 'unknown' {
  const result = responsePolicy.safeParse(value);
  if (!result.success) return 'unknown';
  return classifyParsedPolicyOwnership(result.data);
}

/** GET redacts injected values. Compare its published selectors and header
 * names with the admitted descriptors; never reconstruct private transforms. */
export function credentialPolicyMatches(value: unknown, bindings: readonly MachineProvisionerNativeCredentialBindingV1[]): boolean {
  const result = responsePolicy.safeParse(value);
  if (!result.success || classifyParsedPolicyOwnership(result.data) !== 'owned') return false;
  const rules = result.data.injectionRules ?? [];
  let expectedRuleCount = 0;
  for (const binding of bindings) expectedRuleCount += binding.requests.length;
  if (rules.length !== expectedRuleCount) return false;

  const indexed = new Map<string, IndexedRule[]>();
  for (const rule of rules) {
    const parsed = ownedMatch.safeParse(rule.match);
    if (!parsed.success || !rule.headerNames || parsed.data.headers.length !== 1) continue;
    const match = parsed.data;
    const methods = new Set(match.method);
    if (methods.size !== match.method.length) continue;
    const headerNames = new Set<string>();
    let duplicateHeaderName = false;
    for (const name of rule.headerNames) {
      const lower = name.toLowerCase();
      if (headerNames.has(lower)) { duplicateHeaderName = true; break; }
      headerNames.add(lower);
    }
    if (duplicateHeaderName) continue;
    const header = match.headers[0]!;
    const key = `${rule.domain.toLowerCase()}\0${match.path.exact}\0${header.key.exact.toLowerCase()}\0${header.value.exact}`;
    let bucket = indexed.get(key);
    if (!bucket) {
      bucket = [];
      indexed.set(key, bucket);
    }
    bucket.push({ methods, headerNames });
  }

  for (const binding of bindings) {
    const destination = destinationFor(binding);
    if (!destination) return false;
    const placeholderHeader = binding.placeholder.header.toLowerCase();
    const expectedNames = [...new Set([
      placeholderHeader,
      'host',
      ...(binding.attributionHeaders ?? []).map(header => header.name.toLowerCase()),
    ])];
    for (const request of binding.requests) {
      const bucket = indexed.get(`${destination.hostname}\0${request.path}\0${placeholderHeader}\0${binding.placeholder.value}`);
      if (!bucket || !bucket.some(rule => sameSet(rule.methods, request.methods) && sameSet(rule.headerNames, expectedNames))) {
        return false;
      }
    }
  }
  return true;
}

/** Encode complete admitted descriptors; never reconstruct secrets from GET. */
export async function encodeCredentialPolicy(input: MachineProvisionerNativeCredentialApplyInputV1,
  materializeHeaders: MaterializeHeaders): Promise<Result> {
  if (input.baseline.kind !== 'allow-all') return { kind: 'refused', code: 'vercel_egress_baseline_unsupported' };
  if (!input.bindings.length) return { kind: 'ready', policy: { mode: 'allow-all' } };
  const destinations: URL[] = [];
  let invalidIndex = input.bindings.length;
  for (let index = 0; index < input.bindings.length; index += 1) {
    const binding = input.bindings[index]!;
    const destination = destinationFor(binding);
    if (!destination || !binding.requests.length) {
      invalidIndex = index;
      break;
    }
    destinations.push(destination);
  }
  const transforms: Array<readonly Readonly<{ headers: Readonly<Record<string, string>> }>[]> = new Array(invalidIndex);
  let earliestFailureIndex = Number.POSITIVE_INFINITY;
  let earliestFailureCode = 'vercel_native_credential_unavailable';
  const recordFailure = (index: number, code: string) => {
    if (index < earliestFailureIndex) {
      earliestFailureIndex = index;
      earliestFailureCode = code;
    }
  };
  let nextIndex = 0;
  const workerCount = Math.min(MAX_MATERIALIZE_CONCURRENCY, invalidIndex);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      if (index >= invalidIndex || index >= earliestFailureIndex) return;
      nextIndex = index + 1;
      const binding = input.bindings[index]!;
      const destination = destinations[index]!;
      try {
        const materialized = await materializeHeaders({ bindingKey: binding.bindingKey });
        if (!materialized.ok) {
          recordFailure(index, materialized.code);
          continue;
        }
        const headers = new Headers(materialized.headers);
        if (!headers.has(binding.placeholder.header)) {
          recordFailure(index, 'vercel_native_credential_unavailable');
          continue;
        }
        for (const header of binding.attributionHeaders ?? []) headers.set(header.name, header.value);
        headers.set('host', destination.host);
        transforms[index] = [{ headers: Object.fromEntries(headers.entries()) }];
      } catch {
        recordFailure(index, 'vercel_native_credential_unavailable');
      }
    }
  }));
  if (earliestFailureIndex < invalidIndex) return { kind: 'refused', code: earliestFailureCode };
  if (invalidIndex < input.bindings.length) return { kind: 'refused', code: 'vercel_native_destination_unsupported' };
  const allow = new Map<string, Rule[]>([['*', []]]);
  for (let index = 0; index < input.bindings.length; index += 1) {
    const binding = input.bindings[index]!;
    const destination = destinations[index]!;
    const transform = transforms[index]!;
    let siblings = allow.get(destination.hostname);
    if (!siblings) {
      siblings = [];
      allow.set(destination.hostname, siblings);
    }
    for (const request of binding.requests) {
      siblings.push({
        match: {
          path: { exact: request.path },
          method: request.methods,
          headers: [{ key: { exact: binding.placeholder.header }, value: { exact: binding.placeholder.value } }],
        },
        transform,
      });
    }
  }
  return { kind: 'ready', policy: { allow: Object.fromEntries(allow) } };
}
