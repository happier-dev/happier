import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as privacyKit from 'privacy-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyAndDecodeAccountJsonKvStoredContent } from '@/app/kv/accountJsonKvStoredContent';
import { deriveSessionSystemRecordAddressKeys } from '@/app/session/systemRecords/sessionSystemRecordAddressKeys';
import { initEncrypt } from '@/modules/encrypt';
import { preparePrivateBinaryContent } from '@/storage/privateFiles/privateBinaryContent';

describe('W31-S Server KV/digest/binary codec cost contracts & byte-equality', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    describe('app/kv/accountJsonKvStoredContent', () => {
        it('preserves exact classification for envelopes, BOM/whitespace JSON, non-objects, and opaque ciphertext', () => {
            const plain = new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { ok: 1 } }));
            const encrypted = new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: 'cipher' }));
            const task = new TextEncoder().encode(JSON.stringify({ t: 'encrypted', k: 'task', c: 'task-cipher' }));
            const paddedPlain = new TextEncoder().encode(` \n\t${JSON.stringify({ t: 'plain', v: { ok: 2 } })} `);
            const bomPlain = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), plain]);
            const jsonArray = new TextEncoder().encode('[1,2,3]');

            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: plain }).classification).toMatchObject({ representation: 'current_plain' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: encrypted }).classification).toMatchObject({ representation: 'current_encrypted' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: task }).classification).toMatchObject({ representation: 'current_resource_encrypted' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: paddedPlain }).classification).toMatchObject({ representation: 'current_plain' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: bomPlain }).classification).toMatchObject({ representation: 'current_plain' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: jsonArray }).classification).toMatchObject({ representation: 'legacy_encrypted' });
            expect(classifyAndDecodeAccountJsonKvStoredContent({ key: 'todo.1', value: new Uint8Array(0) }).classification).toMatchObject({ representation: 'legacy_encrypted' });
        });

        it('skips TextDecoder.decode and JSON.parse on 50 opaque E2EE KV ciphertexts', () => {
            const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
            const jsonParseSpy = vi.spyOn(JSON, 'parse');

            const ciphertexts = Array.from({ length: 50 }, (_, idx) => {
                const bytes = new Uint8Array(128);
                let first = (idx % 200) + 1;
                if (first === 0x7b || first === 0x20 || first === 0x09 || first === 0x0a || first === 0x0d || first === 0xef) {
                    first = 0x09 + 2; // 0x0b
                }
                bytes[0] = first;
                for (let j = 1; j < bytes.length; j += 1) bytes[j] = (idx * 29 + j * 17) & 0xff;
                return bytes;
            });

            for (let i = 0; i < ciphertexts.length; i += 1) {
                const result = classifyAndDecodeAccountJsonKvStoredContent({
                    key: `todo.item-${i}`,
                    value: ciphertexts[i],
                });
                expect(result.classification).toEqual({
                    domain: 'todo',
                    keyKind: 'item',
                    representation: 'legacy_encrypted',
                });
            }

            expect(decodeSpy).toHaveBeenCalledTimes(0);
            expect(jsonParseSpy).toHaveBeenCalledTimes(0);
        });
    });

    describe('app/session/systemRecords/sessionSystemRecordAddressKeys', () => {
        it('matches golden SHA-256 vectors byte-for-byte with standalone 32B ArrayBuffers and 0 TextEncoder.encode/flatMap calls', () => {
            const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
            const flatMapSpy = vi.spyOn(Array.prototype, 'flatMap');

            const vectors = [
                {
                    address: { ownerKind: 'host' as const, pluginId: null, namespace: 'memory', localId: 'memory:summary_shard:v1:1-10' },
                    namespaceHex: '94f924d4d5cfbf803c112a9b5276f3f803072a910317f49242f1fb141c018f4b',
                    recordHex: '5d29665ec81142c5e283f9ff961b6468fe33afae060ab0119cdd979e0f534f29',
                },
                {
                    address: { ownerKind: 'plugin' as const, pluginId: 'com.exämple.plugin', namespace: 'memory', localId: 'Ä:一' },
                    namespaceHex: '3dad3816c8a25d607129122cb8bd471c548432cf669e21d57e57e7f34a25fa35',
                    recordHex: '94a8c2dcd4fc754b09e29c811f185b3b8ca0af4b01449e15f9cc458da24049b5',
                },
            ];

            for (let i = 0; i < 25; i += 1) {
                for (const vector of vectors) {
                    const keys = deriveSessionSystemRecordAddressKeys(vector.address);
                    expect(Buffer.from(keys.namespaceAddressKey).toString('hex')).toBe(vector.namespaceHex);
                    expect(Buffer.from(keys.recordAddressKey).toString('hex')).toBe(vector.recordHex);
                    expect(keys.namespaceAddressKey.byteOffset).toBe(0);
                    expect(keys.namespaceAddressKey.byteLength).toBe(32);
                    expect(keys.namespaceAddressKey.buffer.byteLength).toBe(32);
                    expect(keys.recordAddressKey.byteOffset).toBe(0);
                    expect(keys.recordAddressKey.byteLength).toBe(32);
                    expect(keys.recordAddressKey.buffer.byteLength).toBe(32);
                }
            }

            expect(encodeSpy).toHaveBeenCalledTimes(0);
            expect(flatMapSpy).toHaveBeenCalledTimes(0);
        });
    });

    describe('storage/privateFiles/privateBinaryContent', () => {
        it('produces byte-identical inline and staged plain/encrypted payloads with 0 per-call TextEncoder and native Buffer base64', async () => {
            await initEncrypt('w31s-test-master-secret-32-bytes-0000');
            const prevEnv = process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST;
            process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = 'none';
            const tmpDir = mkdtempSync(join(tmpdir(), 'w31s-private-bin-'));

            try {
                const payload = Buffer.alloc(10_007);
                for (let i = 0; i < payload.byteLength; i += 1) payload[i] = (i * 41 + 9) & 0xff;
                const payloadB64 = payload.toString('base64');
                const expectedSha = createHash('sha256').update(payload).digest('hex');

                const OrigTextEncoder = globalThis.TextEncoder;
                let encoderConstructs = 0;
                vi.stubGlobal('TextEncoder', class CountingTextEncoder extends OrigTextEncoder {
                    constructor() {
                        super();
                        encoderConstructs += 1;
                    }
                });
                const pkEncodeSpy = vi.spyOn(privacyKit, 'encodeBase64');

                for (let i = 0; i < 20; i += 1) {
                    const inlinePlain = preparePrivateBinaryContent(['account', 'a1'], { t: 'plain', v: payloadB64 });
                    expect(inlinePlain.sizeBytes).toBe(payload.byteLength);
                    expect(inlinePlain.contentSha256).toBe(expectedSha);
                    expect(Buffer.from(inlinePlain.stored as Uint8Array).toString('utf8')).toBe(
                        JSON.stringify({ t: 'plain', v: payloadB64 }),
                    );

                    const inlineEnc = preparePrivateBinaryContent(['account', 'a1'], { t: 'encrypted', c: payloadB64 });
                    expect(inlineEnc.sizeBytes).toBe(payload.byteLength);
                    expect(inlineEnc.contentSha256).toBe(expectedSha);
                    expect(Buffer.from(inlineEnc.stored as Uint8Array)).toEqual(payload);
                }

                // Staged plain stream must match exact base64 JSON envelope byte-for-byte without privacyKit.encodeBase64.
                const stagedFile = join(tmpDir, 'blob.bin');
                writeFileSync(stagedFile, payload);
                const stagedPlain = preparePrivateBinaryContent(['account', 'a1'], {
                    t: 'plain',
                    staged: { tempPath: stagedFile, sizeBytes: payload.byteLength, sha256: expectedSha },
                });
                const streamedChunks: Buffer[] = [];
                for await (const chunk of (stagedPlain.stored as { chunks: AsyncIterable<Uint8Array>; byteLength: number }).chunks) {
                    streamedChunks.push(Buffer.from(chunk));
                }
                const streamedBytes = Buffer.concat(streamedChunks);
                const expectedEnvelope = Buffer.from(`{"t":"plain","v":"${payloadB64}"}`, 'utf8');
                expect(streamedBytes).toEqual(expectedEnvelope);
                expect((stagedPlain.stored as { byteLength: number }).byteLength).toBe(expectedEnvelope.byteLength);

                expect(encoderConstructs).toBe(0);
                expect(pkEncodeSpy).toHaveBeenCalledTimes(0);

                // Also verify server_sealed mode encodes without privacyKit.encodeBase64.
                process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = 'server_sealed';
                const sealedInline = preparePrivateBinaryContent(['account', 'a1'], { t: 'plain', v: payloadB64 });
                const sealedParsed = JSON.parse(Buffer.from(sealedInline.stored as Uint8Array).toString('utf8')) as { t: string; c: string };
                expect(sealedParsed.t).toBe('sealed_v1');
                expect(sealedParsed.c.length).toBeGreaterThan(0);
                expect(pkEncodeSpy).toHaveBeenCalledTimes(0);
            } finally {
                if (prevEnv === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST;
                else process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = prevEnv;
                rmSync(tmpDir, { recursive: true, force: true });
            }
        });
    });
});
