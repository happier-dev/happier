import { describe, expect, it } from 'vitest';

import { resolveTargetedChildPresentation } from './targetedChildPresentation';

/**
 * Delta check 37 (cut 77b): on a cold deep link a Triage detail painted its source view's "This source's detail view
 * is unavailable" fallback for one frame, because the host answered "no inventory" while the parent's targeted
 * inventory was still being read. A caller's fallback is for a child that cannot be presented, never for one whose
 * inventory has not arrived. Round-10 P3 #3: the decision carries the inventory it mounts with, so the host's two
 * adapters re-check nothing.
 */
describe('a parent surface\'s targeted child', () => {
  const inventory = Object.freeze({ mounts: [], target: 'parent-target' });
  const base = { embedded: false, inventoryRequired: true, inventory: null, readFailed: false } as const;

  it('waits, drawing the host\'s loading state, while the parent\'s inventory is still being read', () => {
    expect(resolveTargetedChildPresentation(base)).toEqual({ kind: 'pending' });
  });

  it('mounts with the inventory once it is ready', () => {
    const decision = resolveTargetedChildPresentation({ ...base, inventory });
    expect(decision).toEqual({ kind: 'mount', inventory });
    expect(decision.kind === 'mount' && decision.inventory).toBe(inventory);
  });

  it('shows the caller\'s fallback when the read failed, so the wait ends with its subject', () => {
    expect(resolveTargetedChildPresentation({ ...base, readFailed: true })).toEqual({ kind: 'fallback' });
  });

  it('shows the caller\'s fallback when no inventory can ever arrive: an embedded child, or no mounted target', () => {
    expect(resolveTargetedChildPresentation({ ...base, embedded: true, inventory })).toEqual({ kind: 'fallback' });
    expect(resolveTargetedChildPresentation({ ...base, inventoryRequired: false, inventory })).toEqual({ kind: 'fallback' });
  });
});
