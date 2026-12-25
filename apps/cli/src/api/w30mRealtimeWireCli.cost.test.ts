import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import {
    decryptLegacy,
    decryptWithDataKey,
    encryptLegacy,
    encryptWithDataKey,
} from './encryption';
import { createKeyedLatestWorkScheduler } from './connection/scheduling/createKeyedLatestWorkScheduler';
import { handleSessionNewMessageUpdate } from './session/sessionNewMessageUpdate';
import { UserMessageSchema, type Update } from './types';

describe('W30-M CLI realtime encryption / socket message / work scheduler cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('C1: encryption round-trips 50 dataKey + 50 legacy payloads with 0 per-call TextEncoder/TextDecoder/Buffer.concat/slice copies', () => {
        const key = new Uint8Array(32).fill(7);
        const sample = { role: 'agent', content: { type: 'output', text: 'hello realtime wire' }, seq: 1 };

        // Warm up module-level codecs
        const warmDk = encryptWithDataKey(sample, key);
        expect(decryptWithDataKey(warmDk, key)).toEqual(sample);
        const warmLeg = encryptLegacy(sample, key);
        expect(decryptLegacy(warmLeg, key)).toEqual(sample);

        const OrigTextEncoder = globalThis.TextEncoder;
        const OrigTextDecoder = globalThis.TextDecoder;
        let encoderConstructs = 0;
        let decoderConstructs = 0;
        globalThis.TextEncoder = class CountingTextEncoder extends OrigTextEncoder {
            constructor() {
                super();
                encoderConstructs += 1;
            }
        } as typeof TextEncoder;
        globalThis.TextDecoder = class CountingTextDecoder extends OrigTextDecoder {
            constructor(...args: ConstructorParameters<typeof TextDecoder>) {
                super(...args);
                decoderConstructs += 1;
            }
        } as typeof TextDecoder;

        const concatSpy = vi.spyOn(Buffer, 'concat');
        const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');

        try {
            // DataKey (AES-256-GCM): 0 TextEncoder, 0 TextDecoder, 0 Buffer.concat
            for (let i = 0; i < 50; i += 1) {
                const payload = { ...sample, seq: i };
                const encDk = encryptWithDataKey(payload, key);
                expect(decryptWithDataKey(encDk, key)).toEqual(payload);
            }
            expect(encoderConstructs).toBe(0);
            expect(decoderConstructs).toBe(0);
            expect(concatSpy).toHaveBeenCalledTimes(0);

            // Legacy (TweetNaCl): 0 TextEncoder, 0 input-buffer slice copies (down from 100)
            let inputSliceCalls = 0;
            for (let i = 0; i < 50; i += 1) {
                const payload = { ...sample, seq: i };
                const encLeg = encryptLegacy(payload, key);
                const origSlice = encLeg.slice.bind(encLeg);
                encLeg.slice = (...args: Parameters<Uint8Array['slice']>) => {
                    inputSliceCalls += 1;
                    return origSlice(...args);
                };
                expect(decryptLegacy(encLeg, key)).toEqual(payload);
            }
            expect(encoderConstructs).toBe(0);
            expect(inputSliceCalls).toBe(0);
        } finally {
            globalThis.TextEncoder = OrigTextEncoder;
            globalThis.TextDecoder = OrigTextDecoder;
        }

        // Security control: tampered ciphertext still fails closed
        const tampered = new Uint8Array(warmDk);
        tampered[tampered.length - 1] ^= 0xff;
        expect(decryptWithDataKey(tampered, key)).toBeNull();
    });

    it('C2: handleSessionNewMessageUpdate skips 3 wasted Zod safeParse failures on 50 inbound assistant messages', () => {
        const receiptSpy = vi.spyOn(SessionInputAdmissionReceiptV1Schema, 'safeParse');
        const userMsgSpy = vi.spyOn(UserMessageSchema, 'safeParse');
        const runtimeEventSpy = vi.spyOn(AgentSessionRuntimeEventSchema, 'safeParse');

        const receivedMessageIds = new Set<string>();
        const emitted: Array<{ event: string; payload: unknown }> = [];
        let lastSeq = 0;

        for (let i = 1; i <= 50; i += 1) {
            const update: Update = {
                id: `upd-${i}`,
                seq: i,
                createdAt: 1_700_000_000_000 + i,
                body: {
                    t: 'new-message',
                    sid: 'sess-1',
                    delivery: 'full',
                    message: {
                        id: `msg-${i}`,
                        seq: i,
                        localId: `loc-${i}`,
                        createdAt: 1_700_000_000_000 + i,
                        updatedAt: 1_700_000_000_000 + i,
                        messageRole: 'assistant',
                        content: {
                            t: 'plain',
                            v: {
                                role: 'agent',
                                content: { type: 'output', data: { type: 'assistant', text: `chunk ${i}` } },
                            },
                        },
                    },
                },
            } as unknown as Update;

            const result = handleSessionNewMessageUpdate({
                update,
                mode: 'plain',
                ctx: null,
                serverId: 'srv-1',
                sessionId: 'sess-1',
                receivedMessageIds,
                lastObservedMessageSeq: lastSeq,
                lastObservedUserMessageSeq: 0,
                emit: (event, payload) => emitted.push({ event, payload }),
                debug: () => {},
                debugLargeJson: () => {},
            });
            expect(result.handled).toBe(true);
            lastSeq = result.lastObservedMessageSeq;
        }

        expect(emitted).toHaveLength(50);
        expect(emitted.every((e) => e.event === 'message')).toBe(true);
        expect(receiptSpy).toHaveBeenCalledTimes(0);
        expect(userMsgSpy).toHaveBeenCalledTimes(0);
        expect(runtimeEventSpy).toHaveBeenCalledTimes(0);

        // Positive control: a real user message still validates and emits 'user-message'
        const userUpdate: Update = {
            id: 'upd-user',
            seq: 51,
            createdAt: 1_700_000_001_000,
            body: {
                t: 'new-message',
                sid: 'sess-1',
                delivery: 'full',
                message: {
                    id: 'msg-user',
                    seq: 51,
                    localId: 'loc-user',
                    createdAt: 1_700_000_001_000,
                    updatedAt: 1_700_000_001_000,
                    messageRole: 'user',
                    content: {
                        t: 'plain',
                        v: {
                            role: 'user',
                            content: { type: 'text', text: 'hello' },
                        },
                    },
                },
            },
        } as unknown as Update;

        handleSessionNewMessageUpdate({
            update: userUpdate,
            mode: 'plain',
            ctx: null,
            serverId: 'srv-1',
            sessionId: 'sess-1',
            receivedMessageIds,
            lastObservedMessageSeq: lastSeq,
            lastObservedUserMessageSeq: 0,
            emit: (event, payload) => emitted.push({ event, payload }),
            debug: () => {},
            debugLargeJson: () => {},
        });
        expect(emitted[emitted.length - 1]?.event).toBe('user-message');
        expect(userMsgSpy).toHaveBeenCalledTimes(1);
    });

    it('C3: createKeyedLatestWorkScheduler drains 200 keys with 0 Array.shift / Array.splice queue scans and O(1) LRU eviction', async () => {
        const origShift = Array.prototype.shift;
        const origSplice = Array.prototype.splice;
        let shiftCount = 0;
        let spliceCount = 0;

        const executed: string[] = [];
        let clock = 1_000;
        const scheduler = createKeyedLatestWorkScheduler<string, number>({
            run: async (key) => {
                executed.push(key);
            },
            maxConcurrent: 4,
            minKeyIntervalMs: 0,
            maxKeys: 60,
            now: () => (clock += 1),
        });

        Array.prototype.shift = function (...args: unknown[]) {
            shiftCount += 1;
            return origShift.apply(this, args as []);
        };
        Array.prototype.splice = function (...args: Parameters<typeof origSplice>) {
            spliceCount += 1;
            return origSplice.apply(this, args);
        };
        try {
            for (let i = 0; i < 200; i += 1) {
                scheduler.enqueue(`key-${i}`, i);
                if (i % 10 === 0) {
                    scheduler.cancelKey(`key-${Math.max(0, i - 1)}`);
                }
            }
            await scheduler.flushAll(5_000);
            scheduler.dispose();
        } finally {
            Array.prototype.shift = origShift;
            Array.prototype.splice = origSplice;
        }

        expect(executed.length).toBeGreaterThanOrEqual(50);
        expect(shiftCount).toBe(0);
        expect(spliceCount).toBe(0);
    });
});
