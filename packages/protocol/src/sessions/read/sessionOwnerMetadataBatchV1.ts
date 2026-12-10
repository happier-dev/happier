import { createOpaqueJsonFrameV1, readOpaqueJsonFrameV1 } from '../../storage/opaqueJsonFrameV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionReadBatchResponseV1Schema, type SessionReadBatchResponseV1 } from './sessionReadBatchV1.js';

export const SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE = 'application/vnd.happier.session-owner-metadata.v1';

const PackedCell = lazyZodSchema(() => z.union([z.null(), z.string(), z.number().check(z.int(), z.nonnegative())]));
const PackedSession = lazyZodSchema(() => z.tuple([
    z.number(), z.number(), z.number(), z.boolean(), z.number(),
    z.number(), z.nullable(z.number()), z.number(), z.number(),
    PackedCell, PackedCell, z.nullable(z.record(z.string(), z.unknown())),
]));
const Frame = lazyZodSchema(() => z.strictObject({
    bindings: z.array(z.tuple([z.unknown(), z.unknown(), z.record(z.string(), z.unknown())])),
    rows: z.array(z.union([PackedSession, z.object({ detail: z.unknown() })])),
}));

/**
 * Transfer owned metadata as positional rows and opaque bytes. The request
 * carries the Session IDs. Only the exact ordered, snapshot-only admission uses
 * this representation. Other detail shapes retain the ordinary JSON response.
 */
export function packSessionOwnerMetadataBatchV1(response: SessionReadBatchResponseV1, sessionIds: readonly string[]): Uint8Array | undefined {
    if (response.results.length !== sessionIds.length) return undefined;
    const bindings: unknown[][] = [];
    const bindingIndexes = new Map<string, number>();
    const frame = createOpaqueJsonFrameV1();
    const rows = [];
    for (const [index, result] of response.results.entries()) {
        const { detail } = result;
        if (result.sessionId !== sessionIds[index] || !detail || result.turns || result.messages) return undefined;
        if (detail.status !== 200) { rows.push({ detail }); continue; }
        const { session, ...body } = detail.body;
        const { id, ownerAccountId, effectiveAccess, seq, createdAt, updatedAt, active, activeAt,
            metadataVersion, metadataLayoutVersion, agentStateVersion, metadata, dataEncryptionKey, ...extra } = session;
        if (id !== result.sessionId || effectiveAccess?.level !== 'owner') return undefined;
        const binding = [ownerAccountId, effectiveAccess, body];
        const bindingKey = JSON.stringify(binding);
        let bindingIndex = bindingIndexes.get(bindingKey);
        if (bindingIndex === undefined) {
            bindingIndex = bindings.length;
            bindingIndexes.set(bindingKey, bindingIndex);
            bindings.push(binding);
        }
        // These are fixed properties of the snapshot-only owner projection.
        const { agentState, share, encryptionMode, ...extensions } = extra;
        const encrypted = encryptionMode === 'e2ee';
        if (agentState !== null || share !== null || (encryptionMode !== 'plain' && !encrypted)) return undefined;
        const row = [seq, createdAt, updatedAt, active, activeAt, metadataVersion, metadataLayoutVersion ?? null,
            agentStateVersion, bindingIndex * 2 + Number(encrypted),
            frame.cell(metadata, encrypted), frame.cell(dataEncryptionKey, encrypted)];
        rows.push([...row, Object.values(extensions).some(value => value !== undefined) ? extensions : null]);
    }
    return frame.finish({ bindings, rows });
}

export function unpackSessionOwnerMetadataBatchV1(bytes: Uint8Array, sessionIds: readonly string[]): SessionReadBatchResponseV1 {
    return readOpaqueJsonFrameV1(bytes, (value, unpackCell) => {
        const header = Frame.parse(value);
        if (header.rows.length !== sessionIds.length) throw new Error('Invalid packed Session owner metadata count');
        const results = header.rows.map((row, index) => {
            const sessionId = sessionIds[index];
            if (!Array.isArray(row)) return { sessionId, detail: row.detail };
            const [seq, createdAt, updatedAt, active, activeAt, metadataVersion, metadataLayoutVersion, agentStateVersion,
                bindingAndMode, packedMetadata, packedDataKey, extensions] = row;
            const binding = header.bindings[Math.floor(bindingAndMode / 2)];
            if (!binding || !Number.isSafeInteger(bindingAndMode) || bindingAndMode < 0) throw new Error('Invalid packed Session owner binding');
            const [ownerAccountId, effectiveAccess, body] = binding;
            return { sessionId, detail: { status: 200, body: { ...body, session: {
                ...extensions, id: sessionId, ownerAccountId, effectiveAccess, seq, createdAt, updatedAt, active, activeAt,
                metadataVersion, ...(metadataLayoutVersion === null ? {} : { metadataLayoutVersion }), agentStateVersion, agentState: null, share: null,
                encryptionMode: bindingAndMode % 2 ? 'e2ee' : 'plain',
                metadata: unpackCell(packedMetadata), dataEncryptionKey: unpackCell(packedDataKey),
            } } } };
        });
        return SessionReadBatchResponseV1Schema.parse({ results });
    });
}
