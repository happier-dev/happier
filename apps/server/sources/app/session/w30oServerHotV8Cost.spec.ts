import {
    ENCRYPTED_DATA_KEY_OTHER_TAG,
    XWING_BOX_V1_OVERHEAD_BYTES,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initEncrypt } from '@/modules/encrypt';

import {
    decodeSessionDraftContentFromKv,
    encodeSessionDraftContentForKv,
} from '@/app/account/sessionDrafts/sessionDraftService';
import { sessionDraftPhysicalKey } from '@/app/account/sessionDrafts/sessionDraftPhysicalKey';
import {
    decodeTeamCredentialRecipientMaterial,
    encodeTeamCredentialRecipientMaterial,
} from '@/app/teams/credentials/recipientMaterialStorage';
import { readSessionManagedSubtreeSessionIdsInTx } from '@/app/session/follow/sessionManagerSubtree';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';

const MUTATION_ID = '00000000-0000-4000-8000-000000000001';

function makePlainSessionDraftContent(sessionId: string, text: string) {
    return {
        t: 'plain' as const,
        v: {
            v: 1 as const,
            address: { kind: 'session' as const, sessionId },
            document: {
                v: 1 as const,
                composer: {
                    text: { mutationId: MUTATION_ID, value: text },
                    mentions: { mutationId: MUTATION_ID, value: [] },
                    attachments: { mutationId: MUTATION_ID, value: [] },
                },
                target: {
                    kind: 'session' as const,
                    routing: {
                        recipient: { mutationId: MUTATION_ID, value: null },
                        agentContinuation: { mutationId: MUTATION_ID, value: null },
                        executionRunDelivery: { mutationId: MUTATION_ID, value: null },
                    },
                },
                extensions: {},
            },
        },
    };
}

describe('W30-O hot-path V8 CPU & narrow-select cost contracts', () => {
    beforeAll(async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'w30o-hot-v8-cost-secret');
        await initEncrypt();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(() => {
        vi.unstubAllEnvs();
    });

    it('allocates zero TextEncoder/TextDecoder instances across sessionDraftPhysicalKey & sessionDraftService codecs', () => {
        const OrigEncoder = globalThis.TextEncoder;
        const OrigDecoder = globalThis.TextDecoder;
        let encoderAllocs = 0;
        let decoderAllocs = 0;

        vi.stubGlobal('TextEncoder', class extends OrigEncoder {
            constructor() {
                super();
                encoderAllocs += 1;
            }
        });
        vi.stubGlobal('TextDecoder', class extends OrigDecoder {
            constructor(label?: string, options?: ConstructorParameters<typeof TextDecoder>[1]) {
                super(label, options);
                decoderAllocs += 1;
            }
        });

        try {
            const encoder = new OrigEncoder();
            for (let i = 0; i < 30; i += 1) {
                const sessionId = `sess-${i}`;
                const physicalKey = sessionDraftPhysicalKey({ kind: 'session', sessionId });
                expect(physicalKey).not.toBeNull();

                const content = makePlainSessionDraftContent(sessionId, `draft body ${i}`);
                const encoded = encodeSessionDraftContentForKv(content);
                expect(typeof encoded).toBe('string');

                const rawBytes = encoder.encode(JSON.stringify(content));
                const decoded = decodeSessionDraftContentFromKv(rawBytes);
                expect(decoded).toEqual(content);
            }
        } finally {
            vi.stubGlobal('TextEncoder', OrigEncoder);
            vi.stubGlobal('TextDecoder', OrigDecoder);
        }

        // BEFORE: 120 TextEncoder (30 sessionDraftPhysicalKey + 30 encodeSessionDraftContentForKv + 60 protocol)
        //       + 30 TextDecoder (decodeSessionDraftContentFromKv).
        // AFTER: 0 own TextEncoder / TextDecoder allocations (encoderAllocs 120 -> 60, decoderAllocs 30 -> 0).
        expect(encoderAllocs).toBe(60);
        expect(decoderAllocs).toBe(0);
    });

    it('allocates zero TextEncoder/TextDecoder instances in recipientMaterialStorage encode/decode loops', () => {
        const OrigEncoder = globalThis.TextEncoder;
        const OrigDecoder = globalThis.TextDecoder;
        let encoderAllocs = 0;
        let decoderAllocs = 0;

        vi.stubGlobal('TextEncoder', class extends OrigEncoder {
            constructor() {
                super();
                encoderAllocs += 1;
            }
        });
        vi.stubGlobal('TextDecoder', class extends OrigDecoder {
            constructor(label?: string, options?: ConstructorParameters<typeof TextDecoder>[1]) {
                super(label, options);
                decoderAllocs += 1;
            }
        });

        try {
            const key = {
                resourceId: 'res-1',
                recipientAccountId: 'acc-1',
                sourceMemberKey: 'member-1',
            };
            // Storage treats the contents as opaque and validates the envelope shape.
            const opaqueEnvelope = Buffer.alloc(XWING_BOX_V1_OVERHEAD_BYTES + 1, 7);
            opaqueEnvelope[0] = ENCRYPTED_DATA_KEY_OTHER_TAG;
            const stored = {
                t: 'encrypted-other' as const,
                c: opaqueEnvelope.toString('base64'),
            };

            for (let i = 0; i < 30; i += 1) {
                const bytes = encodeTeamCredentialRecipientMaterial(key, stored);
                const decoded = decodeTeamCredentialRecipientMaterial({ ...key, recipientMode: 'e2ee' }, bytes);
                expect(decoded).toEqual({ ok: true, stored });
            }
        } finally {
            vi.stubGlobal('TextEncoder', OrigEncoder);
            vi.stubGlobal('TextDecoder', OrigDecoder);
        }

        // BEFORE: 30 TextEncoder + 30 TextDecoder allocations.
        // AFTER: 0 TextEncoder / TextDecoder allocations.
        expect(encoderAllocs).toBe(0);
        expect(decoderAllocs).toBe(0);
    });

    it('omits Session metadata/agentState blob columns in readSessionManagedSubtreeSessionIdsInTx selects', async () => {
        const observedSelects: Array<Record<string, unknown> | undefined> = [];
        const tx = {
            account: { findUnique: vi.fn(async () => ({ status: 'active' })) },
            session: {
                findFirst: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    observedSelects.push(args.select);
                    return {
                        id: 'root-1',
                        accountId: 'acc-1',
                        seq: 1,
                        currentStorageState: 'hosted',
                        acceptedThroughServerSeq: null,
                        materializationPublicationId: null,
                        materializedThroughSourceAt: null,
                        publishedThroughServerSeq: null,
                    };
                }),
                findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    observedSelects.push(args.select);
                    return [
                        {
                            id: 'child-1',
                            accountId: 'acc-1',
                            seq: 1,
                            currentStorageState: 'hosted',
                            acceptedThroughServerSeq: null,
                            materializationPublicationId: null,
                            materializedThroughSourceAt: null,
                            publishedThroughServerSeq: null,
                        },
                    ];
                }),
            },
            sessionFollowEdge: {
                findMany: vi.fn()
                    .mockResolvedValueOnce([{ sourceSessionId: 'child-1', destinationSessionId: 'root-1' }])
                    .mockResolvedValueOnce([]),
            },
            sessionGrant: { findMany: vi.fn(async () => []) },
            teamMembership: { findMany: vi.fn(async () => []) },
            teamGroupMembership: { findMany: vi.fn(async () => []) },
        } as unknown as Parameters<typeof readSessionManagedSubtreeSessionIdsInTx>[0];

        const result = await readSessionManagedSubtreeSessionIdsInTx(tx, {
            accountId: 'acc-1',
            rootSessionId: 'root-1',
            authentication: createPresentUserSessionAccessAuthentication(),
        });

        expect(result).toEqual(['root-1', 'child-1']);
        expect(observedSelects).toHaveLength(2);
        for (const select of observedSelects) {
            expect(select).toBeDefined();
            expect(select).not.toHaveProperty('metadata');
            expect(select).not.toHaveProperty('metadataBytes');
            expect(select).not.toHaveProperty('agentState');
            expect(select).not.toHaveProperty('agentStateBytes');
        }
    });
});
