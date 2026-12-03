import { describe, expect, it } from 'vitest';

import { resolveTargetedChildPresentation } from './targetedChildPresentation';

/**
 * Delta check 37 (cut 77b): on a cold deep link a Triage detail painted its source view's "This source's detail view
 * is unavailable" fallback for one frame, because the host answered "no inventory" while the parent's targeted
 * inventory was still being read. A caller's fallback is for a child that cannot be presented, never for one whose
 * inventory has not arrived.
 */
describe("a parent surface's targeted child", () => {
  const base = {
    embedded: false,
    inventoryRequired: true,
    inventoryReady: false,
    readFailed: false,
  } as const;

  it("waits, drawing the host's loading state, while the parent's inventory is still being read", () => {
    expect(resolveTargetedChildPresentation(base)).toBe('pending');
  });

  it('mounts once the inventory is ready', () => {
    expect(
      resolveTargetedChildPresentation({ ...base, inventoryReady: true }),
    ).toBe('mount');
  });

  it("shows the caller's fallback when the read failed, so the wait ends with its subject", () => {
    expect(
      resolveTargetedChildPresentation({ ...base, readFailed: true }),
    ).toBe('fallback');
  });

  it("shows the caller's fallback when no inventory can ever arrive: an embedded child, or no mounted target", () => {
    expect(resolveTargetedChildPresentation({ ...base, embedded: true })).toBe(
      'fallback',
    );
    expect(
      resolveTargetedChildPresentation({ ...base, inventoryRequired: false }),
    ).toBe('fallback');
  });
});
