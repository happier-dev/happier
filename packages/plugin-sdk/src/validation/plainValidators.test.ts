import { describe, expect, it } from 'vitest';
import {
  cloneLooseObjectRecord,
  countUnicodeCodePoints,
  createPlainValidator,
  hasOnlyAllowedKeys,
  isFiniteNumber,
  isObjectRecord,
  isPlainObject,
  isWithinCodePointLength,
  parseBoundedString,
  parseFiniteNumberInRange,
  parsePlainJsonRecord,
  parsePlainJsonValue,
  parseSafeIntegerInRange,
  parseTrimmedString,
} from './plainValidators.js';

describe('plugin-sdk plainValidators canonical owner', () => {
  it('counts Unicode code points accurately across BMP, surrogate pairs, and lone surrogates', () => {
    expect(countUnicodeCodePoints('')).toBe(0);
    expect(countUnicodeCodePoints('hello')).toBe(5);
    expect(countUnicodeCodePoints('😀')).toBe(1);
    expect(countUnicodeCodePoints('😀'.repeat(128))).toBe(128);
    expect(countUnicodeCodePoints('😀'.repeat(100_000))).toBe(100_000);
    expect(countUnicodeCodePoints('\uD800')).toBe(1);
    expect(countUnicodeCodePoints('\uD800\uD800')).toBe(2);
    expect(isWithinCodePointLength('😀'.repeat(65), 1, 128)).toBe(true);
    expect(isWithinCodePointLength('😀'.repeat(128), 1, 128)).toBe(true);
    expect(isWithinCodePointLength('😀'.repeat(129), 1, 128)).toBe(false);
    expect(isWithinCodePointLength('😀', 2, 10)).toBe(false);
    expect(parseBoundedString('😀'.repeat(100_000), 1, 100_000)).not.toBeNull();
    expect(parseBoundedString('😀'.repeat(100_001), 1, 100_000)).toBeNull();
    expect(parseTrimmedString('  ' + '😀'.repeat(128) + '  ', 1, 128)).toBe('😀'.repeat(128));
    expect(parseTrimmedString('  ' + '😀'.repeat(129) + '  ', 1, 128)).toBeNull();
  });

  it('distinguishes plain objects from non-plain objects and arrays', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(new Date(0))).toBe(false);
    expect(isPlainObject(/re/)).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
    expect(isPlainObject(new Set())).toBe(false);
    expect(isPlainObject(Object.create({ baseline: 1 }))).toBe(false);
    expect(isPlainObject(new (class Dto {})())).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isObjectRecord(new Date(0))).toBe(true);
    expect(isObjectRecord([])).toBe(false);
    expect(hasOnlyAllowedKeys({ a: 1 }, new Set(['a']))).toBe(true);
    expect(hasOnlyAllowedKeys(JSON.parse('{"a":1,"__proto__":{}}'), new Set(['a']))).toBe(false);
  });

  it('strips __proto__ keys in cloneLooseObjectRecord, parsePlainJsonValue, and parsePlainJsonRecord', () => {
    const looseProtoSrc = { extra: 1, ...JSON.parse('{"__proto__":{"polluted":true}}') };
    const clonedProto = cloneLooseObjectRecord(looseProtoSrc, { id: 's1' });
    expect(Object.hasOwn(clonedProto, '__proto__')).toBe(false);
    expect(clonedProto).toEqual({ id: 's1', extra: 1 });

    const looseInheritedSrc = Object.assign(Object.create({ inherited: 'keep' }), { extra: 1 });
    const clonedInherited = cloneLooseObjectRecord(looseInheritedSrc, { id: 's1' });
    expect(clonedInherited).toEqual({ id: 's1', extra: 1, inherited: 'keep' });

    const jsonInput = JSON.parse('{"properties":{"__proto__":{"title":"fixture"},"ok":1}}');
    const parsedJson = parsePlainJsonValue(jsonInput) as Record<string, Record<string, unknown>>;
    expect(parsedJson).toEqual({ properties: { ok: 1 } });
    expect(Object.hasOwn(parsedJson.properties, '__proto__')).toBe(false);

    expect(parsePlainJsonValue(new Date(0))).toBeUndefined();
    expect(parsePlainJsonValue(new Map())).toBeUndefined();
    expect(parsePlainJsonValue(new Set())).toBeUndefined();
    expect(parsePlainJsonValue(Number.NaN)).toBeUndefined();

    expect(parsePlainJsonRecord(new Date(0))).toBeNull();
    expect(parsePlainJsonRecord(Object.create({ baseline: 1 }))).toBeNull();
    expect(parsePlainJsonRecord(new (class Dto {})())).toBeNull();
    const rec = parsePlainJsonRecord(jsonInput);
    expect(rec).toEqual({ properties: { ok: 1 } });
    expect(Object.hasOwn((rec?.properties as Record<string, unknown>), '__proto__')).toBe(false);
  });

  it('validates finite numbers, safe integers, and createPlainValidator parse/safeParse contracts', () => {
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(parseFiniteNumberInRange(0.5, 0, 1)).toBe(0.5);
    expect(parseFiniteNumberInRange(1.1, 0, 1)).toBeNull();
    expect(parseSafeIntegerInRange(10, 0, 100)).toBe(10);
    expect(parseSafeIntegerInRange(1.5, 0, 100)).toBeNull();
    expect(parseSafeIntegerInRange(Number.MAX_SAFE_INTEGER + 1, 0, Number.POSITIVE_INFINITY)).toBeNull();

    const validator = createPlainValidator((v) => (typeof v === 'string' ? v : null), 'TestString');
    expect(validator.safeParse('ok')).toEqual({ success: true, data: 'ok' });
    expect(validator.parse('ok')).toBe('ok');
    expect(validator.safeParse(123).success).toBe(false);
    expect(() => validator.parse(123)).toThrow('Invalid TestString');
  });
});
