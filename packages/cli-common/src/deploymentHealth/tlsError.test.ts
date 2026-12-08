import { describe, expect, it } from 'vitest';
import { isNativeTlsErrorCode } from './tlsError.js';

describe('isNativeTlsErrorCode', () => {
  it.each([
    'CERT_HAS_EXPIRED',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'ERR_TLS_CERT_ALTNAME_FORMAT',
    'ERR_TLS_HANDSHAKE_TIMEOUT',
    'HOSTNAME_MISMATCH',
  ])('classifies real TLS/certificate error code %s', code => {
    expect(isNativeTlsErrorCode(code, true)).toBe(true);
    expect(isNativeTlsErrorCode(code, false)).toBe(true);
  });

  it('classifies EPROTO as TLS only on encrypted connections', () => {
    expect(isNativeTlsErrorCode('EPROTO', true)).toBe(true);
    expect(isNativeTlsErrorCode('EPROTO', false)).toBe(false);
  });

  it.each([
    'OUT_OF_MEM',
    'ENOMEM',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'ENOTFOUND',
  ])('does not classify non-TLS code %s as TLS on cleartext or encrypted connections', code => {
    expect(isNativeTlsErrorCode(code, false)).toBe(false);
    expect(isNativeTlsErrorCode(code, true)).toBe(false);
  });
});
