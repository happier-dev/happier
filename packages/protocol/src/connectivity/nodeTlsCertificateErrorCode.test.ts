import { describe, expect, it } from 'vitest';
import { isNodeTlsCertificateErrorCode } from './nodeTlsCertificateErrorCode.js';

describe('isNodeTlsCertificateErrorCode', () => {
  it.each([
    'CERT_CHAIN_TOO_LONG',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'CERT_REJECTED',
    'CERT_REVOKED',
    'CERT_SIGNATURE_FAILURE',
    'CERT_UNTRUSTED',
    'CRL_HAS_EXPIRED',
    'CRL_NOT_YET_VALID',
    'CRL_SIGNATURE_FAILURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'ERROR_IN_CERT_NOT_AFTER_FIELD',
    'ERROR_IN_CERT_NOT_BEFORE_FIELD',
    'ERROR_IN_CRL_LAST_UPDATE_FIELD',
    'ERROR_IN_CRL_NEXT_UPDATE_FIELD',
    'ERR_TLS_CERT_ALTNAME_FORMAT',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'HOSTNAME_MISMATCH',
    'INVALID_CA',
    'INVALID_PURPOSE',
    'PATH_LENGTH_EXCEEDED',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
    'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
    'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
    'UNABLE_TO_GET_CRL',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  ])('classifies real TLS/certificate error code %s', code => {
    expect(isNodeTlsCertificateErrorCode(code)).toBe(true);
  });

  it.each([
    'OUT_OF_MEM',
    'ENOMEM',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPROTO',
    'ERR_TLS_PRIVATE_TOKEN',
    '',
  ])('rejects non-TLS or unknown error code %s', code => {
    expect(isNodeTlsCertificateErrorCode(code)).toBe(false);
  });
});
