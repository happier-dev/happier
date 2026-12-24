import { describe, expect, it, vi } from 'vitest';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
// The store loads before its readers, as it does in the App.
import '@/sync/domains/state/storageStore';
import { fetchAndApplySessionById, type SessionByIdEncryption } from './sessionById';

const PLAIN_ACCOUNT_CURRENTNESS = {
    mode: 'plain',
    version: 1,
    signingKeyFingerprint: null,
    contentKeyFingerprint: null,
    updatedAt: 1,
} satisfies AccountEncryptionCurrentnessResponse;

const PLAINTEXT_ENCRYPTION: SessionByIdEncryption = {
    decryptEncryptionKey: async () => null,
    initializeSessions: async () => {},
    getSessionEncryption: () => null,
};

describe('sessionById W21-C cost contract', () => {
    it('does not clone account-wide sessionDataKeys / sessionDataKeyEnvelopes Maps during single-session by-ID hydration (O(K) -> O(1))', async () => {
        const sessionId = 'sess-target';
        const K = 2_000;
        const backingKeys = new Map<string, Uint8Array>();
        const backingEnvelopes = new Map<string, string>();
        for (let i = 0; i < K; i += 1) {
            backingKeys.set(`sess-${i}`, new Uint8Array(32).fill(i % 251));
            backingEnvelopes.set(`sess-${i}`, `env-${i}`);
        }

        let keyMapIterations = 0;
        let envelopeMapIterations = 0;
        const countedKeys = new Proxy(backingKeys, {
            get(target, prop) {
                if (prop === Symbol.iterator || prop === 'entries' || prop === 'keys' || prop === 'values' || prop === 'forEach') {
                    keyMapIterations += 1;
                }
                const value = Reflect.get(target, prop, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const countedEnvelopes = new Proxy(backingEnvelopes, {
            get(target, prop) {
                if (prop === Symbol.iterator || prop === 'entries' || prop === 'keys' || prop === 'values' || prop === 'forEach') {
                    envelopeMapIterations += 1;
                }
                const value = Reflect.get(target, prop, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });

        const result = await fetchAndApplySessionById({
            sessionId,
            serverId: 'server-a',
            credentials: { token: 't' },
            encryption: PLAINTEXT_ENCRYPTION,
            sessionDataKeys: countedKeys,
            sessionDataKeyEnvelopes: countedEnvelopes,
            accountCurrentness: PLAIN_ACCOUNT_CURRENTNESS,
            request: vi.fn(async () => Response.json({ error: 'unexpected' }, { status: 404 })),
            applySessions: vi.fn(),
            log: { log() {} },
            prefetched: {
                detail: {
                    status: 200,
                    body: {
                        session: {
                            id: sessionId,
                            createdAt: 1,
                            updatedAt: 900,
                            seq: 1,
                            active: true,
                            activeAt: 900,
                            encryptionMode: 'plain',
                            dataEncryptionKey: null,
                            metadataLayoutVersion: 0,
                            metadataVersion: 1,
                            metadata: JSON.stringify({ name: 'Target' }),
                            agentStateVersion: 1,
                            agentState: null,
                            share: null,
                        },
                    },
                },
                turns: {
                    status: 200,
                    body: { v: 1, sessionId, updatedAt: 900, turns: [] },
                },
            },
        });

        expect(result.ok).toBe(true);
        expect(keyMapIterations).toBe(0);
        expect(envelopeMapIterations).toBe(0);
    });
});
