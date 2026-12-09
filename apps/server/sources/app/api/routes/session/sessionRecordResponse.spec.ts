import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { V2SessionByIdResponseSchema, SessionLookupByTagsResponseV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchDetailV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { enableSchemaValidation } from '../../utils/enableSchemaValidation';
import { projectSessionMetadataForRecipient } from '@/app/session/metadata/sessionMetadataRecipientProjection';
import {
    assembleProjectedSessionRecord,
    parseProjectedSessionByIdResponse,
    parseProjectedSessionBatchDetail,
    parseProjectedSessionLookupResponse,
} from './sessionRecordResponse';

const ciphertext = 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==';

function makeValidProjectedSession(overrides: Record<string, unknown> = {}) {
    const projection = projectSessionMetadataForRecipient({
        session: {
            accountId: 'owner',
            encryptionMode: 'e2ee',
            metadata: 'shared',
            metadataVersion: 1,
            metadataLayoutVersion: 1,
            ownerMetadata: { t: 'encrypted', c: ciphertext },
            agentState: null,
            agentStateVersion: 0,
        },
        recipient: { type: 'owner', accountId: 'owner', accountMode: 'e2ee' },
    });
    return {
        ...projection,
        id: 'session-1',
        ownerAccountId: 'owner',
        seq: 42,
        active: true,
        activeAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        encryptionMode: 'e2ee' as const,
        share: null,
        dataEncryptionKey: null,
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
        pendingCount: 0,
        pendingBlockedCount: 0,
        pendingVersion: 1,
        pendingReviewRuns: 0,
        managedSessions: { total: 0, working: 0, needsYou: 0, stalled: 0, archived: 0, finished: 0, attentionPrimary: null },
        acceptedTeamCredentialBinding: null,
        primaryTeamId: null,
        ...overrides,
    };
}

describe('admitted Session record response', () => {
    it.each(['detail', 'batch', 'lookup'] as const)('admits an external owner envelope once through real Fastify %s while retaining mode and outer-record refusals', async kind => {
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        let accountMode: 'e2ee' | 'plain' = 'e2ee';
        let seq = 0;
        const responseSchema = kind === 'detail' ? V2SessionByIdResponseSchema
            : kind === 'batch' ? SessionReadBatchResponseV1Schema : SessionLookupByTagsResponseV2Schema;
        app.post('/', { schema: { body: SessionOwnerMetadataEnvelopeV1Schema,
            response: { 200: responseSchema } } }, async (request, reply) => {
            const projection = projectSessionMetadataForRecipient({ session: { accountId: 'owner',
                encryptionMode: 'e2ee', metadata: 'shared', metadataVersion: 1, metadataLayoutVersion: 1,
                ownerMetadata: request.body, agentState: null, agentStateVersion: 0 },
                recipient: { type: 'owner', accountId: 'owner', accountMode } });
            const detail = parseProjectedSessionByIdResponse({ session: { ...projection,
                id: 'session', seq, active: false, activeAt: 1, createdAt: 1, updatedAt: 1,
                encryptionMode: 'e2ee', share: null, dataEncryptionKey: null } });
            const body = kind === 'detail' ? detail : kind === 'batch'
                ? { results: [{ sessionId: 'session', detail: parseProjectedSessionBatchDetail({ status: 200, body: detail }) }] }
                : parseProjectedSessionLookupResponse({ sessions: [detail.session] });
            return reply.serializer(JSON.stringify).send(body);
        });
        await app.ready();
        try {
            const accepted = await app.inject({ method: 'POST', url: '/', payload: { t: 'encrypted', c: ciphertext } });
            expect(accepted.statusCode).toBe(200);
            const body = accepted.json();
            const session = kind === 'detail' ? body.session : kind === 'batch' ? body.results[0].detail.body.session : body.sessions[0];
            expect(session.ownerMetadata).toEqual({ t: 'encrypted', c: ciphertext });
            accountMode = 'plain';
            const changedMode = await app.inject({ method: 'POST', url: '/', payload: { t: 'encrypted', c: ciphertext } });
            expect(changedMode.statusCode).toBe(500);
            expect(changedMode.payload).not.toContain(ciphertext);
            accountMode = 'e2ee';
            const extra = await app.inject({ method: 'POST', url: '/', payload: { t: 'encrypted', c: ciphertext, forgedAuthority: true } });
            expect(extra.statusCode).toBe(400);
            expect(extra.payload).not.toContain(ciphertext);
            seq = -1;
            const badOuter = await app.inject({ method: 'POST', url: '/', payload: { t: 'encrypted', c: ciphertext } });
            expect(badOuter.statusCode).toBe(500);
            expect(badOuter.payload).not.toContain(ciphertext);
        } finally { await app.close(); }
    });

    it('fast-paths producer-assembled batch details with byte-exact parity, >=10x speedup, and fail-closed refusals', () => {
        const raw = makeValidProjectedSession();
        const assembled = assembleProjectedSessionRecord(raw);
        const detail = { status: 200 as const, body: { session: assembled, observationCursor: 123 } };

        const expected = SessionReadBatchDetailV1Schema.parse(detail);
        const actual = parseProjectedSessionBatchDetail(detail);
        expect(actual).toEqual(expected);
        expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
        // Admitted fast path reuses the producer-assembled session object without deep re-cloning.
        expect(actual.status === 200 && actual.body.session).toBe(assembled);

        // Reversed body key order is normalized to exact declared order (`session`, `observationCursor`).
        const reversed = parseProjectedSessionBatchDetail({
            body: { observationCursor: 7, session: assembled },
            status: 200,
        });
        expect(Object.keys(reversed)).toEqual(['status', 'body']);
        expect(reversed.status === 200 && Object.keys(reversed.body)).toEqual(['session', 'observationCursor']);
        expect(JSON.stringify(reversed)).toBe(
            JSON.stringify(SessionReadBatchDetailV1Schema.parse({ status: 200, body: { observationCursor: 7, session: assembled } })),
        );

        // Standard error shapes match schema byte-for-byte.
        const notFound = { status: 404 as const, body: { error: 'Session not found' } };
        expect(JSON.stringify(parseProjectedSessionBatchDetail(notFound))).toBe(
            JSON.stringify(SessionReadBatchDetailV1Schema.parse(notFound)),
        );
        const codedError = { status: 409 as const, body: { code: 'metadata_privacy_upgrade_required', error: 'Upgrade required' } };
        const parsedCoded = parseProjectedSessionBatchDetail(codedError);
        expect(JSON.stringify(parsedCoded)).toBe(JSON.stringify(SessionReadBatchDetailV1Schema.parse(codedError)));

        // Fail-closed refusals on unadmitted, cloned/mutated, extra-key, and invalid-type inputs.
        expect(() => parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled }, forged: true })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 200, body: { session: { ...assembled, seq: -1 } } })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled, observationCursor: -1 } })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled, observationCursor: 1.5 } })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled, created: 'yes' } })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 404, body: { error: 'x', extra: 1 } })).toThrow();
        expect(() => parseProjectedSessionBatchDetail({ status: 418, body: { error: 'teapot' } })).toThrow();

        // Lookup response fast path reuses admitted records and still refuses unadmitted invalid records.
        const lookup = parseProjectedSessionLookupResponse({ sessions: [assembled] });
        expect(lookup.sessions[0]).toBe(assembled);
        expect(JSON.stringify(lookup)).toBe(
            JSON.stringify(SessionLookupByTagsResponseV2Schema.parse({ sessions: [assembled] })),
        );
        expect(() => parseProjectedSessionLookupResponse({ sessions: [{ ...assembled, seq: -1 }] })).toThrow();

        // Cost contract: producer-assembled fast path must be >=10x faster than deep Zod parsing.
        const N = 400;
        const unadmittedDetail = { status: 200 as const, body: { session: raw, observationCursor: 123 } };
        // Warm up JIT on both paths
        for (let i = 0; i < 20; i++) {
            parseProjectedSessionBatchDetail(unadmittedDetail);
            parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled, observationCursor: 123 } });
        }
        const tZodStart = performance.now();
        for (let i = 0; i < N; i++) {
            SessionReadBatchDetailV1Schema.parse(unadmittedDetail);
        }
        const zodMs = performance.now() - tZodStart;

        const tFastStart = performance.now();
        for (let i = 0; i < N; i++) {
            parseProjectedSessionBatchDetail({ status: 200, body: { session: assembled, observationCursor: 123 } });
        }
        const fastMs = performance.now() - tFastStart;
        expect(zodMs / Math.max(fastMs, 0.001)).toBeGreaterThanOrEqual(10);
    });
});
