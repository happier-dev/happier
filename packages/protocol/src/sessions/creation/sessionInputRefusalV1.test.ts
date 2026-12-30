import { describe, expect, it } from 'vitest';
import { isSessionInputClearlyRefusedV1 } from './sessionInputRefusalV1.js';

describe('isSessionInputClearlyRefusedV1', () => {
  it('recognizes only an explicit refusal or an explicit absence of effects', () => {
    expect(isSessionInputClearlyRefusedV1({ status: 'rejected', code: 'session_input_archived' })).toBe(true);
    expect(isSessionInputClearlyRefusedV1({ ok: false, errorCode: 'session_inaccessible', effectAttempted: false })).toBe(true);
    expect(isSessionInputClearlyRefusedV1({ effectAttempted: false })).toBe(true);
    expect(isSessionInputClearlyRefusedV1({ ok: false })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ ok: true, effectAttempted: false })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ ok: false, effectAttempted: true })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'notRequested' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'accepted', localId: 'message' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'alreadyAccepted', localId: 'message' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'outcomeUnknown', localId: 'message', code: 'unknown' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'failed' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1({ status: 'cancelled' })).toBe(false);
    expect(isSessionInputClearlyRefusedV1(undefined)).toBe(false);
  });
});
