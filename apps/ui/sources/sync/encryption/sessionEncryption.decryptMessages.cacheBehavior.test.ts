import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { describe, it, expect, vi } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { EncryptionCache } from './encryptionCache';
import { SessionEncryption } from './sessionEncryption';
import { AES256Encryption } from './encryptor';

import {
  NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON,
  type CryptoWorkerScope,
  type NativeCryptoWorker,
} from './nativeCryptoWorker/types';

describe('SessionEncryption.decryptMessages (cache behavior)', () => {
  it('opens only the exact authenticated tool output even when another part uses the same Session key', async () => {
    const sessionId = 'session-with-detached-output';
    const localId = 'terminal-result';
    const encryptor = new AES256Encryption(new Uint8Array(32).fill(4));
    const body = { v: 1, fields: { stdout: 'synthetic output' }, textBlocks: [] };
    const [partBytes, otherPartBytes] = await encryptor.encrypt([body, {
      ...body, fields: { stdout: 'another terminal command' },
    }]);
    const part = { t: 'encrypted', c: encodeBase64(partBytes, 'base64') } as const;
    const digest = computeCanonicalDomainSeparatedDigest('happier.session-message.tool-output.v1', [
      sessionId, localId, createCanonicalJsonSigningInput(part),
    ]);
    const shell = {
      role: 'agent', content: { type: 'acp', data: { type: 'tool-result', callId: 'shell', output: { exitCode: 0 } } },
      meta: { happierToolOutputV1: { v: 1, digest } },
    };
    const [shellBytes] = await encryptor.encrypt([shell], { contentCodec: 'session-message' });
    const message = {
      id: 'tool-result', seq: 1, localId, createdAt: 1,
      content: { t: 'encrypted', c: encodeBase64(shellBytes, 'base64') },
      toolOutputAvailability: { status: 'available' }, toolOutputPart: part,
    } satisfies SessionMessageV1;
    const session = new SessionEncryption(sessionId, encryptor, new EncryptionCache());
    const options = { toolOutput: true } as const;
    expect(await session.decryptMessage(message, options)).toMatchObject({ toolOutput: { status: 'available', body } });
    expect(await session.decryptMessage({ ...message, toolOutputPart: {
      t: 'encrypted', c: encodeBase64(otherPartBytes, 'base64'),
    } }, options)).toMatchObject({ toolOutput: { status: 'corrupt' } });
    expect(await session.decryptMessage({ ...message, localId: 'different-local-id' }, options))
      .toMatchObject({ toolOutput: { status: 'corrupt' } });
    expect(await session.decryptMessage({ ...message, toolOutputPart: undefined }, options))
      .toMatchObject({ toolOutput: { status: 'corrupt' } });
  });

  it('opens accepted delivery facts and refreshes unchanged ciphertext after settlement', async () => {
    const encryptor = new AES256Encryption(new Uint8Array(32).fill(4));
    const facts = { v: 1, acceptedAtMs: 1234, delivery: { kind: 'steer', turnId: 'turn-1' } } as const;
    const storedFacts = { ...facts, retired: true, delivery: { ...facts.delivery, retired: true } };
    const [messageBytes, factBytes, malformedFactBytes] = await encryptor.encrypt([
      { role: 'user', content: { type: 'text', text: 'hello' } }, storedFacts,
      { ...storedFacts, delivery: { ...storedFacts.delivery, turnId: '' } },
    ]);
    const sessionEnc = new SessionEncryption('s-accepted', encryptor, new EncryptionCache());
    const message = { id: 'm-accepted', seq: 1, localId: 'input-1', createdAt: 1, updatedAt: 1,
      content: { t: 'encrypted', c: encodeBase64(messageBytes, 'base64') } } as const;
    expect((await sessionEnc.decryptMessage(message))?.acceptedDelivery).toBeUndefined();
    const settled = { ...message, deliveryResolution: { v: 1, kind: 'provider_accepted',
      content: { t: 'encrypted', c: encodeBase64(factBytes, 'base64') } } } as const;
    expect((await sessionEnc.decryptMessage(settled))?.acceptedDelivery).toEqual(facts);
    const malformed = { ...settled, deliveryResolution: { ...settled.deliveryResolution,
      content: { t: 'encrypted', c: encodeBase64(malformedFactBytes, 'base64') } } } as const;
    expect((await sessionEnc.decryptMessage(malformed))?.acceptedDelivery).toBeUndefined();
    const mismatched = { ...message, deliveryResolution: { v: 1, kind: 'provider_accepted',
      content: { t: 'plain', v: facts } } } as const;
    expect((await sessionEnc.decryptMessage(mismatched))?.acceptedDelivery).toBeUndefined();
  });
  it('releases decrypted message entries for one session without clearing another session', () => {
    const cache = new EncryptionCache();
    const first = {
      id: 'm_clear_1',
      seq: 1,
      localId: null,
      createdAt: 1,
      content: { role: 'user', content: { type: 'text', text: 'first' } },
    } as any;
    const second = {
      id: 'm_clear_2',
      seq: 1,
      localId: null,
      createdAt: 1,
      content: { role: 'user', content: { type: 'text', text: 'second' } },
    } as any;

    cache.setCachedMessage('m_clear_1', first, 'plain:first', 's_clear_1');
    cache.setCachedMessage('m_clear_2', second, 'plain:second', 's_clear_2');

    cache.clearSessionCache('s_clear_1');

    expect(cache.getCachedMessage('m_clear_1', 'plain:first', 's_clear_1')).toBeNull();
    expect(cache.getCachedMessage('m_clear_2', 'plain:second', 's_clear_2')).toBe(second);
  });

  it('evicts decrypted messages by approximate byte budget instead of entry count only', () => {
    const maxMessageBytes = 1024;
    const cache = new EncryptionCache({ maxMessageBytes });
    const largeContent = (text: string) => ({
      id: text,
      seq: 1,
      localId: null,
      createdAt: 1,
      content: { role: 'agent', content: { type: 'text', text: text.repeat(60) } },
    });

    cache.setCachedMessage('m_large_1', largeContent('a'), 'fp1', 's_large');
    const oneMessageBytes = cache.getStats().messageBytes;
    expect(oneMessageBytes).toBeLessThanOrEqual(maxMessageBytes);
    expect(oneMessageBytes * 2).toBeGreaterThan(maxMessageBytes);
    cache.setCachedMessage('m_large_2', largeContent('b'), 'fp2', 's_large');

    expect(cache.getCachedMessage('m_large_1', 'fp1', 's_large')).toBeNull();
    expect(cache.getCachedMessage('m_large_2', 'fp2', 's_large')).not.toBeNull();
    expect(cache.getStats().messageBytes).toBeLessThanOrEqual(maxMessageBytes);
  });

  it('rejects a plaintext envelope before disclosure in an E2EE Session', async () => {
    const cache = new EncryptionCache()
    const sessionId = 's_plain'

    const encryptor = {
      encrypt: async () => {
        throw new Error('encrypt should not be called')
      },
      decrypt: async () => {
        throw new Error('decrypt should not be called')
      },
    }

    const sessionEnc = new SessionEncryption(sessionId, encryptor as any, cache)

    const msg = {
      id: 'm_plain_1',
      seq: 1,
      localId: null,
      createdAt: 1,
      updatedAt: 1,
      content: {
        t: 'plain' as const,
        v: { role: 'user', content: { type: 'text', text: 'hello' } },
      },
    }

    const first = await sessionEnc.decryptMessages([msg as any])
    expect(first[0]).toBeTruthy()
    expect(first[0]!.content).toBeNull()

    const second = await sessionEnc.decryptMessages([msg as any])
    expect(second[0]).toBeTruthy()
    expect(second[0]!.content).toBeNull()
  })

  it('rejects plaintext envelope updates for the same message id in an E2EE Session', async () => {
    const cache = new EncryptionCache()
    const sessionId = 's_plain_stream'

    const encryptor = {
      encrypt: async () => {
        throw new Error('encrypt should not be called')
      },
      decrypt: async () => {
        throw new Error('decrypt should not be called')
      },
    }

    const sessionEnc = new SessionEncryption(sessionId, encryptor as any, cache)

    const base = {
      id: 'm_plain_stream_1',
      seq: 1,
      localId: null,
      createdAt: 1,
      updatedAt: 1,
    }

    const msg1 = { ...base, content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'partial' } } } }
    const msg2 = { ...base, updatedAt: 2, content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'final' } } } }

    const first = await sessionEnc.decryptMessages([msg1 as any])
    expect(first[0]).toBeTruthy()
    expect(first[0]!.content).toBeNull()

    const second = await sessionEnc.decryptMessages([msg2 as any])
    expect(second[0]).toBeTruthy()
    expect(second[0]!.content).toBeNull()
  })

  it('retries decrypting encrypted messages when a prior attempt failed (does not permanently cache null)', async () => {
    const cache = new EncryptionCache();
    const sessionId = 's1';
    const wrongKey = new Uint8Array(32).fill(3);
    const correctKey = new Uint8Array(32).fill(4);

    const payload = { kind: 'user-text', text: 'hello' };
    const correctEncryptor = new AES256Encryption(correctKey);
    const encrypted = await correctEncryptor.encrypt([payload]);
    const ciphertextB64 = encodeBase64(encrypted[0], 'base64');

    const msg = {
      id: 'm1',
      seq: 1,
      localId: null,
      createdAt: 1,
      updatedAt: 1,
      content: { t: 'encrypted' as const, c: ciphertextB64 },
    };

    const wrongSessionEnc = new SessionEncryption(sessionId, new AES256Encryption(wrongKey), cache);
    const first = await wrongSessionEnc.decryptMessages([msg as any]);
    expect(first[0]).toBeTruthy();
    expect(first[0]!.content).toBeNull();

    const correctSessionEnc = new SessionEncryption(sessionId, new AES256Encryption(correctKey), cache);
    const second = await correctSessionEnc.decryptMessages([msg as any]);
    expect(second[0]).toBeTruthy();
    expect(second[0]!.content).toEqual(payload);
  });

  it('does not return a row another Session opened when the same row is delivered for this Session', async () => {
    const cache = new EncryptionCache();
    const other = new AES256Encryption(new Uint8Array(32).fill(21));
    const payload = { role: 'agent', content: { type: 'text', text: 'written in the other Session' } };
    const [bytes] = await other.encrypt([payload]);
    const row = { id: 'm_other_session', seq: 1, localId: null, createdAt: 1,
      content: { t: 'encrypted' as const, c: encodeBase64(bytes, 'base64') } } satisfies SessionMessageV1;
    const [opened] = await new SessionEncryption('s_other', other, cache).decryptMessages([row]);
    expect(opened?.content).toEqual(payload);

    const here = new SessionEncryption('s_here', new AES256Encryption(new Uint8Array(32).fill(22)), cache);
    const [delivered] = await here.decryptMessages([row]);
    expect(delivered?.content).toBeNull();
  });

  it('retries decrypting encrypted messages when a cached null result is present', async () => {
    const cache = new EncryptionCache();
    const sessionId = 's_cached_null';
    const key = new Uint8Array(32).fill(17);
    const payload = { kind: 'user-text', text: 'hello from retry' };
    const encryptor = new AES256Encryption(key);
    const encrypted = await encryptor.encrypt([payload]);
    const ciphertextB64 = encodeBase64(encrypted[0], 'base64');
    const sessionEnc = new SessionEncryption(sessionId, encryptor, cache);
    const message = {
      id: 'm_cached_null',
      seq: 1,
      localId: null,
      createdAt: 1,
      updatedAt: 1,
      content: { t: 'encrypted' as const, c: ciphertextB64 },
    } satisfies SessionMessageV1;

    const cacheWrite = vi.spyOn(cache, 'setCachedMessage');
    const warm = await sessionEnc.decryptMessages([message]);
    expect(warm[0]?.content).toEqual(payload);
    const written = cacheWrite.mock.calls.find(([messageId]) => messageId === message.id);
    cacheWrite.mockRestore();
    if (!written) throw new Error('The real Session reader did not populate its message cache');
    const [, cachedMessage, fingerprint, ownerSessionId] = written;
    const cachedNull = { ...cachedMessage, content: null };
    cache.setCachedMessage(message.id, cachedNull, fingerprint, ownerSessionId);
    expect(cache.getCachedMessage(message.id, fingerprint, sessionId)).toBe(cachedNull);

    const result = await sessionEnc.decryptMessages([message]);

    expect(result[0]).toBeTruthy();
    expect(result[0]!.content).toEqual(payload);
  });

  it('passes encrypted message base64 directly to native AES decrypt without re-encoding', async () => {
    const cache = new EncryptionCache();
    const sessionId = 's_native_direct_base64';
    const key = new Uint8Array(32).fill(21);
    const scope: CryptoWorkerScope = { accountId: 'account', serverId: 'server', generation: 1 };
    const decryptAesGcmJson = vi.fn(async () => ({
      status: 'ok' as const,
      source: 'native' as const,
      items: [{ role: 'user', content: { type: 'text', text: 'native' } }],
    }));
    const worker: NativeCryptoWorker = {
      async probe() {
        return {
          available: true,
          failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
          nativeVersion: 1,
        };
      },
      async decryptDataKeyEnvelopeV1() {
        throw new Error('decryptDataKeyEnvelopeV1 should not be called');
      },
      async decryptSecretboxJson() {
        throw new Error('decryptSecretboxJson should not be called');
      },
      decryptAesGcmJson,
    };
    const encryptor = new AES256Encryption(key, {
      nativeCryptoWorker: {
        getWorker: () => worker,
        getRouting: () => ({ mode: 'require', minPayloadBytes: 0 }),
        getScope: () => scope,
        isScopeCurrent: () => true,
      },
      decryptString: async () => {
        throw new Error('decryptString should not be called when native worker handles base64 input');
      },
      encryptString: async () => {
        throw new Error('encryptString should not be called');
      },
    });
    const sessionEnc = new SessionEncryption(sessionId, encryptor, cache);
    const apiCiphertextBase64 = 'AAE';

    const result = await sessionEnc.decryptMessages([{
      id: 'm_native_direct_base64',
      seq: 1,
      localId: null,
      createdAt: 1,
      updatedAt: 1,
      content: { t: 'encrypted' as const, c: apiCiphertextBase64 },
    } as any]);

    expect(result[0]?.content).toEqual({ role: 'user', content: { type: 'text', text: 'native' } });
    expect(decryptAesGcmJson).toHaveBeenCalledTimes(1);
    expect(decryptAesGcmJson).toHaveBeenCalledWith(expect.objectContaining({
      scope,
      items: [{
        encryptedPayloadBase64: apiCiphertextBase64,
        keyBase64: encodeBase64(key, 'base64'),
      }],
    }));
  });

  it('re-decrypts when encrypted ciphertext changes for the same message id (streaming updates)', async () => {
    const cache = new EncryptionCache();
    const sessionId = 's_stream';
    const key = new Uint8Array(32).fill(9);

    const encryptor = new AES256Encryption(key);
    const sessionEnc = new SessionEncryption(sessionId, encryptor, cache);

    const payload1 = { kind: 'agent-text', text: 'partial' };
    const payload2 = { kind: 'agent-text', text: 'final' };

    const encrypted1 = await encryptor.encrypt([payload1]);
    const encrypted2 = await encryptor.encrypt([payload2]);
    const ciphertext1 = encodeBase64(encrypted1[0], 'base64');
    const ciphertext2 = encodeBase64(encrypted2[0], 'base64');

    const msg1 = {
      id: 'm_stream_1',
      seq: 10,
      localId: null,
      createdAt: 10,
      updatedAt: 10,
      content: { t: 'encrypted' as const, c: ciphertext1 },
    };
    const msg2 = {
      ...msg1,
      updatedAt: 11,
      content: { t: 'encrypted' as const, c: ciphertext2 },
    };

    const first = await sessionEnc.decryptMessages([msg1 as any]);
    expect(first[0]).toBeTruthy();
    expect(first[0]!.content).toEqual(payload1);

    const second = await sessionEnc.decryptMessages([msg2 as any]);
    expect(second[0]).toBeTruthy();
    expect(second[0]!.content).toEqual(payload2);
  });

  it('caches decrypted messages using ciphertext-derived byte estimates without calling JSON.stringify', async () => {
    const cache = new EncryptionCache();
    const key = new Uint8Array(32).fill(11);
    const encryptor = new AES256Encryption(key);
    const sessionEnc = new SessionEncryption('s_no_stringify', encryptor, cache);
    const payload = { role: 'agent', content: { type: 'text', text: 'x'.repeat(500) } };
    const [encrypted] = await encryptor.encrypt([payload]);
    const ciphertext = encodeBase64(encrypted, 'base64');

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const results = await sessionEnc.decryptMessages([{
        id: 'm_fast_cache',
        seq: 1,
        localId: null,
        createdAt: 1,
        updatedAt: 1,
        content: { t: 'encrypted' as const, c: ciphertext },
      } as any]);
      expect(results[0]?.content).toEqual(payload);
      expect(stringifySpy).not.toHaveBeenCalled();
      expect(cache.getStats().messages).toBe(1);
      expect(cache.getStats().messageBytes).toBeGreaterThanOrEqual(500);
    } finally {
      stringifySpy.mockRestore();
    }
  });
});
