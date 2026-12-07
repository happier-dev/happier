import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';

import { readPluginWebhookSignedVerifierV1 } from './catalog';

// Sentry integration-platform webhooks: `Sentry-Hook-Signature` is the
// lowercase HMAC-SHA256 hex digest of the exact request body bytes, keyed by
// the integration's Client Secret (docs.sentry.io, read 2026-10-30). The
// golden digest below was computed independently with `openssl dgst -hmac`.
const SENTRY_BODY = new TextEncoder().encode(
  '{"action":"assigned","installation":{"uuid":"7a485448-a9e2-4c85-8a3c-4f44175783c9"},"data":{"issue":{"id":"1170820242","status":"unresolved"}},"actor":{"type":"user","id":1,"name":"Ana"}}',
);
const SENTRY_SECRET = 'sentry-client-secret-fixture';
const SENTRY_SIGNATURE =
  '381d8ad84b90917ee20e3e6526f491dfda2b77532935d461ddb0b8c9ea471c6a';

function verifySentry(params: {
  rawBody?: Uint8Array;
  secret?: string;
  signatureHeader: unknown;
}): boolean {
  const entry = readPluginWebhookSignedVerifierV1('sentry_hmac_sha256_v1');
  if (!entry)
    throw new Error('expected the Sentry verifier kind in the catalog');
  const verifier = entry.createVerifier(params.secret ?? SENTRY_SECRET);
  verifier.update(params.rawBody ?? SENTRY_BODY);
  return verifier.verify(params.signatureHeader);
}

describe('plugin webhook signed verifier catalog', () => {
  it('authenticates Linear raw bytes and exposes its delivery and event headers', () => {
    const body = Buffer.from('{"type":"Comment","actor":{"id":"actor-1"}}');
    const entry = readPluginWebhookSignedVerifierV1('linear_hmac_sha256_v1');
    expect(entry).toMatchObject({ signatureHeader: 'linear-signature', deliveryIdHeader: 'linear-delivery', eventHeader: 'linear-event' });
    if (!entry) throw new Error('Linear verifier missing');
    const signature = createHmac('sha256', 'secret').update(body).digest('hex');
    const verify = (bytes: Uint8Array, header: unknown) => {
      const verifier = entry.createVerifier('secret');
      verifier.update(bytes);
      return verifier.verify(header);
    };
    expect(verify(body, signature)).toBe(true);
    expect(verify(Buffer.from('{"type":"Issue"}'), signature)).toBe(false);
    expect(verify(body, signature.toUpperCase())).toBe(false);
    expect(verify(body, ['bad', signature])).toBe(false);
    expect(verify(body, undefined)).toBe(false);
  });
  it("names Sentry's documented headers and accepts a Sentry-signed body", () => {
    expect(
      readPluginWebhookSignedVerifierV1('sentry_hmac_sha256_v1'),
    ).toMatchObject({
      signatureHeader: 'sentry-hook-signature',
      deliveryIdHeader: 'request-id',
      eventHeader: 'sentry-hook-resource',
    });
    expect(verifySentry({ signatureHeader: SENTRY_SIGNATURE })).toBe(true);
  });

  it('refuses a tampered body, a wrong secret, and missing or malformed signatures without throwing', () => {
    const tampered = SENTRY_BODY.slice();
    tampered[tampered.length - 2] ^= 1;
    expect(
      verifySentry({ rawBody: tampered, signatureHeader: SENTRY_SIGNATURE }),
    ).toBe(false);
    expect(
      verifySentry({
        secret: 'another-integration-secret',
        signatureHeader: SENTRY_SIGNATURE,
      }),
    ).toBe(false);
    for (const signatureHeader of [
      undefined,
      '',
      `sha256=${SENTRY_SIGNATURE}`,
      SENTRY_SIGNATURE.toUpperCase(),
      SENTRY_SIGNATURE.slice(2),
      `${SENTRY_SIGNATURE}00`,
      [SENTRY_SIGNATURE],
    ]) {
      expect(() => verifySentry({ signatureHeader })).not.toThrow();
      expect(verifySentry({ signatureHeader })).toBe(false);
    }
  });

  it("keeps GitHub's verifier on its own headers (signature vectors: githubHmacSha256.spec.ts)", () => {
    expect(readPluginWebhookSignedVerifierV1('github_hmac_sha256_v1')).toMatchObject({
      signatureHeader: 'x-hub-signature-256',
      deliveryIdHeader: 'x-github-delivery',
      eventHeader: 'x-github-event',
    });
  });

  it('authenticates Standard Webhooks (SEP-3415) with whsec_ key, v1 signature, and 5-minute replay window', () => {
    const rawKey = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
    const secret = `whsec_${rawKey.toString('base64')}`;
    const body = Buffer.from(JSON.stringify({
      eventId: 'evt_123',
      name: 'issues.opened',
      timestamp: '2026-12-06T12:00:00.000Z',
      data: { issueNumber: 42 },
    }));
    const now = new Date('2026-12-06T12:00:00.000Z');
    const webhookId = 'msg_01JSEP3415';
    const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
    const entry = readPluginWebhookSignedVerifierV1('standard_webhooks_v1');
    expect(entry).toMatchObject({
      kind: 'standard_webhooks_v1',
      signatureHeader: 'webhook-signature',
      deliveryIdHeader: 'webhook-id',
    });
    if (!entry) throw new Error('standard_webhooks_v1 verifier missing');

    const sign = (key: Buffer, id: string, ts: string, bytes: Uint8Array) =>
      `v1,${createHmac('sha256', key).update(`${id}.${ts}.`).update(bytes).digest('base64')}`;

    const verify = (params: {
      bytes?: Uint8Array;
      keySecret?: string;
      id?: string;
      ts?: string;
      sig?: unknown;
      at?: Date;
    }) => {
      const verifier = entry.createVerifier(params.keySecret ?? secret, {
        headers: {
          ...(params.id !== undefined ? { 'webhook-id': params.id } : { 'webhook-id': webhookId }),
          ...(params.ts !== undefined ? { 'webhook-timestamp': params.ts } : { 'webhook-timestamp': webhookTimestamp }),
        },
        now: params.at ?? now,
      });
      verifier.update(params.bytes ?? body);
      return verifier.verify(params.sig);
    };

    const validSig = sign(rawKey, webhookId, webhookTimestamp, body);
    expect(verify({ sig: validSig })).toBe(true);
    // Rotation header with multiple space-separated signatures
    const otherKey = Buffer.from('fedcba9876543210fedcba9876543210', 'utf8');
    expect(verify({ sig: `${sign(otherKey, webhookId, webhookTimestamp, body)} ${validSig}` })).toBe(true);
    // Boundary of 5-minute replay window (300s passes, 301s fails)
    expect(verify({ sig: validSig, at: new Date(now.getTime() + 300_000) })).toBe(true);
    expect(verify({ sig: validSig, at: new Date(now.getTime() + 301_000) })).toBe(false);
    expect(verify({ sig: validSig, at: new Date(now.getTime() - 301_000) })).toBe(false);
    // Tampered body, wrong secret, missing id, malformed signature
    expect(verify({ bytes: Buffer.from('{"tampered":true}'), sig: validSig })).toBe(false);
    expect(verify({ keySecret: `whsec_${otherKey.toString('base64')}`, sig: validSig })).toBe(false);
    expect(verify({ id: '', sig: validSig })).toBe(false);
    expect(verify({ sig: 'v2,invalid' })).toBe(false);
    expect(verify({ sig: undefined })).toBe(false);
  });

  it('has no signed verifier for capability URLs or unknown kinds', () => {
    expect(readPluginWebhookSignedVerifierV1('capabilityUrl_v1')).toBeNull();
    expect(readPluginWebhookSignedVerifierV1('sentry_hmac_sha1_v0')).toBeNull();
  });
});
