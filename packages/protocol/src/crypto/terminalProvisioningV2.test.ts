import { describe, expect, it } from 'vitest';

import tweetnacl from 'tweetnacl';

import {
  inspectTerminalProvisioningV3Payload,
  isTerminalProvisioningV3Payload,
  openTerminalProvisioningV3Response,
  openTerminalProvisioningV3Payload,
  resolveTerminalProvisioningVariantV2,
  sealTerminalProvisioningV3TokenOnlyPayload,
  sealTerminalProvisioningV3Payload,
} from './terminalProvisioningV2.js';
import { openBoxBundle } from './boxBundle.js';
import { decodeBase64 } from './base64.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65.js';
import * as terminalProvisioning from './terminalProvisioningV2.js';

function deterministicRandomBytesFactory(): (length: number) => Uint8Array {
  let counter = 1;
  return (length: number) => {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = counter & 0xff;
      counter++;
    }
    return out;
  };
}

describe('terminalProvisioningV3', () => {
  const terminalSecretKey = new Uint8Array(32).fill(9);
  const terminalPublicKey = tweetnacl.box.keyPair.fromSecretKey(terminalSecretKey).publicKey;
  const pairingSecret = new Uint8Array(32).fill(11);
  const context = {
    terminalEphemeralPublicKey: terminalPublicKey,
    pairingSecret,
    createdAtMs: 1_000,
    expiresAtMs: 61_000,
  } as const;

  it('authenticates the Account ML-DSA pin inside the terminal provisioning response', () => {
    const material = { type: 'tokenOnly', accountMlDsa65PublicKey: new Uint8Array(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES).fill(71) } as const;
    const payload = terminalProvisioning.sealTerminalProvisioningV3Response({
      ...context, randomBytes: deterministicRandomBytesFactory(),
    }, material);
    expect(inspectTerminalProvisioningV3Payload(payload)).toEqual({ type: 'tokenOnly' });
    const open = { ...context, payload, recipientSecretKey: terminalSecretKey, nowMs: 2_000 };
    expect(openTerminalProvisioningV3Response(open)).toEqual(material);
    // The opening device's clock can be behind the one that made the code.
    expect(openTerminalProvisioningV3Response({ ...open, nowMs: context.createdAtMs - 1 })).toEqual(material);
    expect(openTerminalProvisioningV3Response({ ...open, nowMs: context.expiresAtMs + 1 })).toBeNull();
    const tampered = payload.slice();
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    expect(openTerminalProvisioningV3Response({ ...open, payload: tampered })).toBeNull();
    expect(openTerminalProvisioningV3Response({ ...open, pairingSecret: new Uint8Array(32).fill(4) })).toBeNull();
  });

  it('authenticates current root and public locator as distinct terminal custody', () => {
    expect(terminalProvisioning.resolveTerminalProvisioningVariantV2({
      encryptionMode: 'e2ee',
      rotatedBinding: true,
    })).toBe('rotatedContent');
    const material = {
      type: 'rotatedContent',
      contentRoot: new Uint8Array(32).fill(91),
      recoveryLocator: new Uint8Array(32).fill(92),
    } as const;
    const payload = terminalProvisioning.sealTerminalProvisioningV3Response({
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    }, material);
    expect(inspectTerminalProvisioningV3Payload(payload)).toEqual({ type: 'rotatedContent' });
    const open = {
      ...context,
      payload,
      recipientSecretKey: terminalSecretKey,
      nowMs: 2_000,
    };
    expect(openTerminalProvisioningV3Response(open)).toEqual(material);
    expect(openTerminalProvisioningV3Payload(open)).toBeNull();
    const predecessorHeader = sealTerminalProvisioningV3Payload({
      ...context,
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      randomBytes: deterministicRandomBytesFactory(),
    }).subarray(0, 4);
    const relabelledPayload = payload.slice();
    relabelledPayload.set(predecessorHeader);
    expect(openTerminalProvisioningV3Response({ ...open, payload: relabelledPayload })).toBeNull();
  });

  it('authenticates Restricted custody only for an opted-in terminal', () => {
    const material = {
      type: 'restricted',
      accountPqBindingDigest: new Uint8Array(32).fill(93),
    } as const;
    const payload = terminalProvisioning.sealTerminalProvisioningV3Response({
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    }, material);
    expect(payload.subarray(0, 4)).toEqual(new TextEncoder().encode('HPM4'));
    expect(inspectTerminalProvisioningV3Payload(payload)).toBeNull();
    expect(inspectTerminalProvisioningV3Payload(payload, { supportsRestrictedMachine: true })).toEqual({ type: 'restricted' });
    const claimant = {
      ...context,
      payload,
      recipientSecretKey: terminalSecretKey,
      nowMs: 2_000,
    };
    expect(openTerminalProvisioningV3Response(claimant)).toBeNull();
    expect(openTerminalProvisioningV3Response({ ...claimant, supportsRestrictedMachine: true })).toEqual(material);
    expect(openTerminalProvisioningV3Response({
      ...claimant,
      supportsRestrictedMachine: true,
      pairingSecret: new Uint8Array(32).fill(12),
    })).toBeNull();
  });

  it('keeps content material confidential when only the receiver box key is exposed', () => {
    const contentPrivateKey = new Uint8Array(32).fill(7);
    const payload = sealTerminalProvisioningV3Payload({
      ...context,
      contentPrivateKey,
      contentRoot: new Uint8Array(32).fill(91),
      randomBytes: deterministicRandomBytesFactory(),
    });

    // Generated independently with Python HMAC and libsodium secretbox.
    expect(payload).toEqual(decodeBase64(
      'SFBWNAECAwQFBgcICQoLDA0ODxAREhMUFRYXGJqcj2s4IqXOUeixqL06mIMItC0lcNs21qHK43+JAneANyrb8Bq+RcH/wz0cRVaVJmat4A2pZKwB5hbxdN8aDJ36p6f3bEFomiHuic9KON+23w==',
    ));
    expect(openBoxBundle({
      bundle: payload.subarray(4, -32),
      recipientSecretKeyOrSeed: terminalSecretKey,
    })).toBeNull();
    expect(openTerminalProvisioningV3Response({
      ...context,
      payload,
      recipientSecretKey: terminalSecretKey,
      nowMs: 2_000,
    })).toEqual({ type: 'dataKey', key: contentPrivateKey, contentRoot: new Uint8Array(32).fill(91) });
  });

  it('rejects both variants of the retired box-and-MAC envelope', () => {
    for (const encoded of [
      'SFBWMwejfLwUIJPIt1XcGxDobLQmN0rRaqhT7QvfwLK4bRx8ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4A4QhrGjtxxNUAplUSOdxF+gWcqRefGz0wq3Mu8kAJwc5bu5qAHEnuHAX6kYACRJzIuHULCLyBM12KEo1/EJcyEzNXClcNP3k8OUxbqtH4Y6o',
      'SFBWMwejfLwUIJPIt1XcGxDobLQmN0rRaqhT7QvfwLK4bRx8ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4a56BVuZ6I82ZK5AygItuqumgtMGeXSWkfcLcvYBzG5CAqSS1aQha9vKjylaWnogZgA==',
    ]) {
      const payload = decodeBase64(encoded);
      expect(inspectTerminalProvisioningV3Payload(payload)).toBeNull();
      expect(openTerminalProvisioningV3Response({
        ...context,
        payload,
        recipientSecretKey: terminalSecretKey,
        nowMs: 2_000,
      })).toBeNull();
    }
  });

  it('authenticates the sealed content key with the QR-only secret', () => {
    const contentPrivateKey = new Uint8Array(32).fill(7);
    const payload = sealTerminalProvisioningV3Payload({
      contentPrivateKey,
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });

    expect(isTerminalProvisioningV3Payload(payload)).toBe(true);
    expect(openTerminalProvisioningV3Payload({
      payload,
      recipientSecretKey: terminalSecretKey,
      ...context,
      nowMs: 2_000,
    })).toEqual(contentPrivateKey);
  });

  it('fails closed for tampering or a different QR secret', () => {
    const payload = sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const tampered = payload.slice();
    tampered[10] ^= 1;

    for (const candidate of [
      { payload: tampered, pairingSecret },
      { payload, pairingSecret: new Uint8Array(32).fill(12) },
    ]) {
      expect(openTerminalProvisioningV3Payload({
        ...candidate,
        recipientSecretKey: terminalSecretKey,
        terminalEphemeralPublicKey: terminalPublicKey,
        createdAtMs: context.createdAtMs,
        expiresAtMs: context.expiresAtMs,
        nowMs: 2_000,
      })).toBeNull();
    }
  });

  it('rejects an expired authenticated response', () => {
    const payload = sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });
    expect(openTerminalProvisioningV3Payload({
      payload,
      recipientSecretKey: terminalSecretKey,
      ...context,
      nowMs: context.expiresAtMs + 1,
    })).toBeNull();
  });

  it('authenticates the exact token-only variant without carrying a key', () => {
    const payload = sealTerminalProvisioningV3TokenOnlyPayload({
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });

    expect(isTerminalProvisioningV3Payload(payload)).toBe(true);
    expect(openTerminalProvisioningV3Response({
      payload,
      recipientSecretKey: terminalSecretKey,
      ...context,
      nowMs: 2_000,
    })).toEqual({ type: 'tokenOnly' });
    expect(openTerminalProvisioningV3Payload({
      payload,
      recipientSecretKey: terminalSecretKey,
      ...context,
      nowMs: 2_000,
    })).toBeNull();
  });

  it('rejects a v3 envelope with bytes appended to the ciphertext', () => {
    const tokenOnlyPayload = sealTerminalProvisioningV3TokenOnlyPayload({
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const malformed = new Uint8Array(tokenOnlyPayload.length + 1);
    malformed.set(tokenOnlyPayload);

    expect(isTerminalProvisioningV3Payload(malformed)).toBe(false);
    expect(openTerminalProvisioningV3Response({
      payload: malformed,
      recipientSecretKey: terminalSecretKey,
      ...context,
      nowMs: 2_000,
    })).toBeNull();
  });

  it('rejects a dataKey response sealed for a different recipient key', () => {
    const payload = sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });
    expect(openTerminalProvisioningV3Payload({
      payload,
      recipientSecretKey: new Uint8Array(32).fill(5),
      ...context,
      nowMs: 2_000,
    })).toBeNull();
  });

  it('fails closed on invalid pairing context lengths and validity windows', () => {
    const payload = sealTerminalProvisioningV3TokenOnlyPayload({
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const base = {
      payload,
      recipientSecretKey: terminalSecretKey,
      terminalEphemeralPublicKey: terminalPublicKey,
      createdAtMs: 1_000,
      expiresAtMs: 61_000,
      nowMs: 2_000,
    } as const;
    expect(openTerminalProvisioningV3Response({ ...base, pairingSecret: new Uint8Array(31) })).toBeNull();
    expect(openTerminalProvisioningV3Response({ ...base, terminalEphemeralPublicKey: new Uint8Array(31) })).toBeNull();
    expect(openTerminalProvisioningV3Response({ ...base, createdAtMs: 61_000, expiresAtMs: 61_000 })).toBeNull();
    expect(openTerminalProvisioningV3Response({ ...base, createdAtMs: Number.NaN })).toBeNull();
  });

  it('refuses to seal data-key material of the wrong length or an inverted validity window', () => {
    expect(() => sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(31),
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      randomBytes: deterministicRandomBytesFactory(),
    })).toThrow();
    expect(() => sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      ...context,
      createdAtMs: 2_000,
      expiresAtMs: 1_000,
      randomBytes: deterministicRandomBytesFactory(),
    })).toThrow();
  });
});

describe('terminalProvisioningV3 structural inspection', () => {
  const inspectorContext = {
    terminalEphemeralPublicKey: tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(9)).publicKey,
    pairingSecret: new Uint8Array(32).fill(11),
    createdAtMs: 1_000,
    expiresAtMs: 61_000,
  } as const;

  it('reports the canonical v3 structure of both variants without authenticating', () => {
    const dataKeyPayload = sealTerminalProvisioningV3Payload({
      contentPrivateKey: new Uint8Array(32).fill(7),
      contentRoot: new Uint8Array(32).fill(91),
      ...inspectorContext,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const tokenOnlyPayload = sealTerminalProvisioningV3TokenOnlyPayload({
      ...inspectorContext,
      randomBytes: deterministicRandomBytesFactory(),
    });
    expect(inspectTerminalProvisioningV3Payload(dataKeyPayload)).toEqual({ type: 'dataKey' });
    expect(inspectTerminalProvisioningV3Payload(tokenOnlyPayload)).toEqual({ type: 'tokenOnly' });

    // Structural inspection only: tampering the authentication tag keeps the
    // declared structure, while authenticated opening fails closed.
    const tamperedCiphertext = dataKeyPayload.slice();
    tamperedCiphertext[tamperedCiphertext.length - 1] ^= 1;
    expect(inspectTerminalProvisioningV3Payload(tamperedCiphertext)).toEqual({ type: 'dataKey' });
    expect(openTerminalProvisioningV3Payload({
      payload: tamperedCiphertext,
      recipientSecretKey: new Uint8Array(32).fill(9),
      ...inspectorContext,
      nowMs: 2_000,
    })).toBeNull();
  });

  it('rejects truncated, extended, wrong-magic, and empty payloads', () => {
    const payload = sealTerminalProvisioningV3TokenOnlyPayload({
      ...inspectorContext,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const wrongMagic = payload.slice();
    wrongMagic[0] ^= 0xff;
    const extended = new Uint8Array(payload.length + 1);
    extended.set(payload);

    expect(inspectTerminalProvisioningV3Payload(wrongMagic)).toBeNull();
    expect(inspectTerminalProvisioningV3Payload(payload.slice(1))).toBeNull();
    expect(inspectTerminalProvisioningV3Payload(extended)).toBeNull();
    expect(inspectTerminalProvisioningV3Payload(new Uint8Array(0))).toBeNull();
    expect(isTerminalProvisioningV3Payload(wrongMagic)).toBe(false);
  });
});

describe('terminalProvisioningVariantPolicy', () => {
  it('resolves plain accounts to token-only material', () => {
    expect(resolveTerminalProvisioningVariantV2({ encryptionMode: 'plain' })).toBe('tokenOnly');
  });

  it('resolves e2ee accounts to dataKey material', () => {
    expect(resolveTerminalProvisioningVariantV2({ encryptionMode: 'e2ee' })).toBe('dataKey');
  });
});
