import { describe, expect, it } from 'vitest';

import { defineDeferredDeclarationField, forwardDeclarationField, spreadPreservingDeferredFields } from './deferredDeclarationFields';
import { assertStrictPluginJsonValue, cloneStrictPluginJsonValue, isStrictPluginJsonValue } from './strictJsonValue';

describe('host-deferred declaration fields at the strict JSON owner', () => {
  it('reads a deferred field as data in every strict check and clone, once forwarded or spread', () => {
    let reads = 0;
    const action: Record<string, unknown> = { id: 'list' };
    defineDeferredDeclarationField(action, 'inputSchema', () => { reads += 1; return { type: 'object' }; });
    const forwarded: Record<string, unknown> = {};
    forwardDeclarationField(forwarded, 'schema', action, 'inputSchema');
    const spread = spreadPreservingDeferredFields<Record<string, unknown>>(action, { title: 'List' });
    expect(reads).toBe(0);
    for (const value of [action, forwarded, spread, { nested: [action] }]) {
      expect(() => assertStrictPluginJsonValue(value, 'value')).not.toThrow();
      expect(isStrictPluginJsonValue(value)).toBe(true);
    }
    expect(cloneStrictPluginJsonValue(spread, 'value')).toEqual({ id: 'list', inputSchema: { type: 'object' }, title: 'List' });
    expect(Object.getOwnPropertyDescriptor(cloneStrictPluginJsonValue(action, 'value'), 'inputSchema')).toHaveProperty('value');
  });

  it('still refuses every accessor that is not a host-deferred declaration field', () => {
    const authored = { id: 'list', get inputSchema() { return { type: 'object' }; } };
    expect(() => assertStrictPluginJsonValue(authored, 'value')).toThrow(/enumerable data property/u);
    expect(isStrictPluginJsonValue(authored)).toBe(false);
  });
});
