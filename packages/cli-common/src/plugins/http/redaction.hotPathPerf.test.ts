import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProviderRedactionLease, PROVIDER_REDACTION_REPLACEMENT } from './redaction.js';

describe('provider streaming redaction hot-path cost contract & parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scans large clean streaming chunks without byte-by-byte startsWith churn', () => {
    const secrets = Array.from({ length: 10 }, (_, i) => `sk-live-secret-token-${String(i).padStart(4, '0')}-abcdef123456`);
    const lease = createProviderRedactionLease({ values: secrets });
    const sanitizer = lease.createStreamingSanitizer();
    const chunk = new Uint8Array(16 * 1024).fill(0x61); // 16 KB of 'a'

    const startsWithSpy = vi.spyOn(String.prototype, 'startsWith');
    try {
      let totalOut = 0;
      for (let i = 0; i < 10; i += 1) {
        totalOut += sanitizer.pushBytes(chunk).byteLength;
      }
      totalOut += sanitizer.flushBytes().byteLength;

      expect(totalOut).toBe(10 * chunk.byteLength);
      // Old byte-by-byte loop called startsWith > 1,600,000 times on 160 KB x 10 secrets.
      // Indexed search + tail check should stay tiny (< 5,000 calls across 10 chunks).
      expect(startsWithSpy.mock.calls.length).toBeLessThan(5_000);
    } finally {
      lease.close();
    }
  });

  it('keeps launch secrets masked when the lease closes after an empty priming push', () => {
    const lease = createProviderRedactionLease({ values: ['fixture-launch-secret'] });
    const sanitizer = lease.createStreamingSanitizer();

    expect(sanitizer.pushBytes(new Uint8Array())).toEqual(new Uint8Array());
    lease.close();

    expect(sanitizer.push('output fixture-launch-secret') + sanitizer.flush())
      .toBe(`output ${PROVIDER_REDACTION_REPLACEMENT}`);
  });

  it('preserves exact redaction, longest-match precedence, split-chunk secrets, binary bytes, spans, and sticky lease semantics', () => {
    const spans: Array<[number, boolean]> = [];
    const lease = createProviderRedactionLease({ values: ['secret', 'secret-longer', 'split-token-xyz'] });
    const sanitizer = lease.createStreamingSanitizer((byteLength, redacted) => {
      spans.push([byteLength, redacted]);
    });

    // Longest-match precedence: 'secret-longer' wins over 'secret'
    const out1 = sanitizer.push('prefix secret-longer mid secret tail split-tok');
    // Second chunk completes 'split-token-xyz' across boundary
    const out2 = sanitizer.push('en-xyz done');
    // Dynamic secret added mid-stream
    lease.add(['dynamic-key-99']);
    const out3 = sanitizer.push(' with dynamic-key-99 ');
    // Closing lease must retain already-known secrets for this sanitizer
    lease.close();
    const out4 = sanitizer.push('still secret here');
    const out5 = sanitizer.flush();

    expect(out1 + out2 + out3 + out4 + out5).toBe(
      `prefix ${PROVIDER_REDACTION_REPLACEMENT} mid ${PROVIDER_REDACTION_REPLACEMENT} tail ${PROVIDER_REDACTION_REPLACEMENT} done with ${PROVIDER_REDACTION_REPLACEMENT} still ${PROVIDER_REDACTION_REPLACEMENT} here`,
    );

    // Total accounted original input bytes across spans equals total UTF-8 input length
    const expectedTotalBytes =
      'prefix secret-longer mid secret tail split-tok'.length
      + 'en-xyz done'.length
      + ' with dynamic-key-99 '.length
      + 'still secret here'.length;
    expect(spans.reduce((sum, [len]) => sum + len, 0)).toBe(expectedTotalBytes);
    expect(spans.filter(([, redacted]) => redacted).map(([len]) => len)).toEqual([
      'secret-longer'.length,
      'secret'.length,
      'split-token-xyz'.length,
      'dynamic-key-99'.length,
      'secret'.length,
    ]);

    // Binary bytes (including 0x00 and 0xff) survive untouched when no secret matches
    const binaryLease = createProviderRedactionLease({ values: ['top-secret'] });
    const binarySanitizer = binaryLease.createStreamingSanitizer();
    const binaryInput = Uint8Array.from([0x00, 0xff, 0x80, 0xfe, 0x41, 0x42]);
    const b1 = binarySanitizer.pushBytes(binaryInput);
    const b2 = binarySanitizer.flushBytes();
    const combined = new Uint8Array(b1.byteLength + b2.byteLength);
    combined.set(b1, 0);
    combined.set(b2, b1.byteLength);
    expect(combined).toEqual(binaryInput);
    binaryLease.close();
  });
});
