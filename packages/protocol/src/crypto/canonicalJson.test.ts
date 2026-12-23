import { describe, expect, it, vi } from 'vitest';

import { normalizeStrictJsonValue } from '../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput, matchesDecodedJsonCanonicalSigningInput } from './canonicalJson.js';

describe('createCanonicalJsonSigningInput', () => {
  it('canonicalizes deep serializable JSON without consuming the call stack', () => {
    let value: unknown = null;
    for (let depth = 0; depth < 1_200; depth += 1) value = { z: [value], a: 1 };
    expect(createCanonicalJsonSigningInput(value)).toBe('{"a":1,"z":['.repeat(1_200) + 'null' + ']}'.repeat(1_200));
  });
  it('always returns canonical string output for accepted JSON', () => {
    expect(createCanonicalJsonSigningInput(null)).toBe('null');
    expect(createCanonicalJsonSigningInput({ z: [true, 1, 'value'], a: { b: null } }))
      .toBe('{"a":{"b":null},"z":[true,1,"value"]}');
  });

  it('preserves canonical numeric-key ordering, prototype-named data and scalar escaping', () => {
    const value = JSON.parse('{"z":"\\ud800","__proto__":{"z":-0,"a":"quote\\\""},"10":10,"2":2}');
    expect(createCanonicalJsonSigningInput(value)).toBe('{"2":2,"10":10,"__proto__":{"a":"quote\\\"","z":0},"z":"\\ud800"}');
  });

  it('orders a mix of fresh and admitted JSON without building a second record graph', () => {
    const admitted = normalizeStrictJsonValue({ z: 1, a: 2 });
    const fromEntries = vi.spyOn(Object, 'fromEntries');
    let serialized: string;
    let recordCopies: number;
    try {
      serialized = createCanonicalJsonSigningInput({ z: [admitted], a: 3 });
      recordCopies = fromEntries.mock.calls.length;
    } finally {
      fromEntries.mockRestore();
    }
    expect(serialized).toBe('{"a":3,"z":[{"a":2,"z":1}]}');
    expect(recordCopies).toBe(0);
  });

  it.each([
    undefined,
    () => undefined,
    Symbol('invalid'),
    1n,
    { invalid: undefined },
    { invalid: () => undefined },
    [undefined],
  ])('fails explicitly for invalid runtime input %#', (value) => {
    expect(() => createCanonicalJsonSigningInput(value as never)).toThrow();
  });
});

describe('matchesDecodedJsonCanonicalSigningInput', () => {
  it('avoids per-key property descriptor allocations for already-admitted strict JSON graphs while still rejecting non-matching or non-strict values', () => {
    const raw = {
      pluginId: 'acme.demo',
      items: Array.from({ length: 12 }, (_, index) => ({
        id: `item-${index}`,
        enabled: index % 2 === 0,
        count: index,
        nested: { tags: ['a', 'b', 'c'], meta: null },
      })),
    };
    const admitted = normalizeStrictJsonValue(raw);
    const decoded = JSON.parse(JSON.stringify(raw)) as unknown;

    const getOwnPropDesc = vi.spyOn(Object, 'getOwnPropertyDescriptor');
    const getOwnPropSymbols = vi.spyOn(Object, 'getOwnPropertySymbols');
    try {
      expect(matchesDecodedJsonCanonicalSigningInput(decoded, admitted)).toBe(true);
      expect(getOwnPropDesc).not.toHaveBeenCalled();
      expect(getOwnPropSymbols).not.toHaveBeenCalled();
    } finally {
      getOwnPropDesc.mockRestore();
      getOwnPropSymbols.mockRestore();
    }

    // Behavioral parity: mismatches, extra keys, __proto__, and non-strict accessors still fail closed.
    const mutated = JSON.parse(JSON.stringify(raw)) as { items: Array<{ count: number }> };
    mutated.items[0]!.count = 999;
    expect(matchesDecodedJsonCanonicalSigningInput(mutated, admitted)).toBe(false);
    expect(matchesDecodedJsonCanonicalSigningInput(JSON.parse('{"__proto__":{"a":1}}'), normalizeStrictJsonValue(JSON.parse('{"__proto__":{"a":1}}')))).toBe(false);
    const getterObj = {};
    Object.defineProperty(getterObj, 'a', { enumerable: true, get: () => 1 });
    expect(matchesDecodedJsonCanonicalSigningInput({ a: 1 }, getterObj)).toBe(false);
  });

  it('avoids Object.getOwnPropertyDescriptors and double ownKeys scans for valid dense arrays during normalizeStrictJsonValue', () => {
    const raw = { arr: Array.from({ length: 32 }, (_, i) => i) };
    const getOwnPropDescs = vi.spyOn(Object, 'getOwnPropertyDescriptors');
    const ownKeysSpy = vi.spyOn(Reflect, 'ownKeys');
    let normalized: unknown;
    let descsCount = -1;
    let ownKeysCount = -1;
    try {
      normalized = normalizeStrictJsonValue(raw);
      descsCount = getOwnPropDescs.mock.calls.length;
      ownKeysCount = ownKeysSpy.mock.calls.length;
    } finally {
      getOwnPropDescs.mockRestore();
      ownKeysSpy.mockRestore();
    }
    expect(normalized).toEqual(raw);
    expect(descsCount).toBe(0);
    expect(ownKeysCount).toBe(2);
    const extraArray = [1, 2] as unknown as Record<string, unknown>;
    extraArray.extra = 'bad';
    expect(() => normalizeStrictJsonValue(extraArray)).toThrow(/extra array properties/i);
  });
});
