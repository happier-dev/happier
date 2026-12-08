import { describe, expect, it, vi } from 'vitest';

import { isRetainedManagedProviderInvocationCurrent } from './invocationCurrentness';

function currentness(overrides: Partial<Parameters<typeof isRetainedManagedProviderInvocationCurrent>[0]> = {}) {
  return {
    readsRetainedAuthorityCurrent: () => true,
    revalidatePolicy: vi.fn(async () => true),
    fenceRetainedPolicy: async () => undefined,
    readHardRevocationRevision: vi.fn(async () => 7),
    readGenerationIntegrityCurrentness: vi.fn(async () => true),
    hardRevocationRevisionAtAdmission: 7,
    ...overrides,
  };
}

describe('isRetainedManagedProviderInvocationCurrent', () => {
  it('does no Home policy or plugin filesystem reads across admitted model requests', async () => {
    const input = currentness();
    for (let request = 0; request < 3; request += 1) {
      await expect(isRetainedManagedProviderInvocationCurrent(input)).resolves.toBe(true);
    }
    expect(input.revalidatePolicy).not.toHaveBeenCalled();
    expect(input.readHardRevocationRevision).not.toHaveBeenCalled();
    expect(input.readGenerationIntegrityCurrentness).not.toHaveBeenCalled();
    // The pushed route withdrawal is the local authority for the next call.
    await expect(isRetainedManagedProviderInvocationCurrent({
      ...input, readsRetainedAuthorityCurrent: () => false,
    })).resolves.toBe(false);
  });
});
