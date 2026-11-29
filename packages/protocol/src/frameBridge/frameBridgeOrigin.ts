export type FrameBridgeIdentityV1 = Readonly<{
  instanceId: string;
  mountNonce: string;
}>;

export function wireIdentitiesEqual(expected: FrameBridgeIdentityV1, actual: FrameBridgeIdentityV1): boolean {
  return expected.instanceId === actual.instanceId && expected.mountNonce === actual.mountNonce;
}

/** Exact WHATWG origin; renderer-specific custom schemes belong in their adapter. */
export function isExactBridgeOriginV1(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.origin === value && parsed.origin !== 'null';
  } catch {
    return false;
  }
}
