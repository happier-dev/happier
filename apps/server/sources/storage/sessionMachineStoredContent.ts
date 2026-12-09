import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import type { Prisma } from '@prisma/client';
import { decodeStoredText, encodeStoredText } from './storedContent';

/** Byte siblings are storage details; callers continue using their selected text fields. */
function withContentSelect<T extends object>(
    select: T,
    stateField: 'agentState' | 'daemonState',
    stateBytesField: 'agentStateBytes' | 'daemonStateBytes',
): T {
    const selected = select as Record<string, unknown>;
    const addMetadataBytes = selected.metadata === true;
    const addStateBytes = selected[stateField] === true;
    if (!addMetadataBytes && !addStateBytes) return { ...select };
    const out = { ...select } as Record<string, unknown>;
    if (addMetadataBytes) out.metadataBytes = true;
    if (addStateBytes) out[stateBytesField] = true;
    return out as T;
}

export function withSessionContentSelect<T extends Prisma.SessionSelect>(select: T): T {
    return withContentSelect(select, 'agentState', 'agentStateBytes');
}

export function withMachineContentSelect<T extends Prisma.MachineSelect>(select: T): T {
    return withContentSelect(select, 'daemonState', 'daemonStateBytes');
}

function decodeSessionRow(row: Record<string, unknown>): Record<string, unknown> {
    if (!('metadataBytes' in row) && !('agentStateBytes' in row)) return row;
    // Destructuring omits byte siblings without `delete`, preserving V8 fast-mode hidden classes.
    const { metadataBytes, agentStateBytes, ...decoded } = row;
    if (metadataBytes instanceof Uint8Array && (typeof decoded.metadata === 'string' || decoded.metadata === null)) {
        decoded.metadata = decodeStoredText(decoded.metadata, metadataBytes);
    }
    if (agentStateBytes instanceof Uint8Array && (typeof decoded.agentState === 'string' || decoded.agentState === null)) {
        decoded.agentState = decodeStoredText(decoded.agentState, agentStateBytes);
    }
    return decoded;
}

function decodeMachineRow(row: Record<string, unknown>): Record<string, unknown> {
    if (!('metadataBytes' in row) && !('daemonStateBytes' in row)) return row;
    const { metadataBytes, daemonStateBytes, ...decoded } = row;
    if (metadataBytes instanceof Uint8Array && (typeof decoded.metadata === 'string' || decoded.metadata === null)) {
        decoded.metadata = decodeStoredText(decoded.metadata, metadataBytes);
    }
    if (daemonStateBytes instanceof Uint8Array && (typeof decoded.daemonState === 'string' || decoded.daemonState === null)) {
        decoded.daemonState = decodeStoredText(decoded.daemonState, daemonStateBytes);
    }
    return decoded;
}

function decodeContentResult<T>(
    result: T,
    decodeRow: (row: Record<string, unknown>) => Record<string, unknown>,
): T {
    if (Array.isArray(result)) {
        const out = new Array<unknown>(result.length);
        for (let i = 0; i < result.length; i += 1) {
            out[i] = decodeContentResult(result[i], decodeRow);
        }
        return out as T;
    }
    if (result === null || typeof result !== 'object') return result;
    // This projection preserves the query's domain type and removes physical byte siblings.
    return decodeRow(result as Record<string, unknown>) as T;
}

export function decodeSessionStoredContent<T>(result: T): T {
    return decodeContentResult(result, decodeSessionRow);
}

export function decodeMachineStoredContent<T>(result: T): T {
    return decodeContentResult(result, decodeMachineRow);
}

function encodeContentField(
    encoded: Record<string, unknown>,
    value: unknown,
    field: 'metadata' | 'agentState' | 'daemonState',
    bytesField: 'metadataBytes' | 'agentStateBytes' | 'daemonStateBytes',
    isMachine: boolean,
): void {
    if (typeof value !== 'string' && value !== null) return;
    if (isMachine && typeof value === 'string') {
        try {
            decodePlainMachineStoredContent(value);
            encoded[bytesField] = null;
            return;
        } catch { /* Opaque encrypted content is handled by the shared physical codec. */ }
    }
    const stored = encodeStoredText(value);
    encoded[field] = stored.value;
    encoded[bytesField] = stored.bytes;
}

function encodeContentData<T extends object>(
    data: T,
    stateField: 'agentState' | 'daemonState',
    stateBytesField: 'agentStateBytes' | 'daemonStateBytes',
): T {
    const values = data as Record<string, unknown>;
    const encoded = { ...data } as Record<string, unknown>;
    const isMachine = stateField === 'daemonState';
    encodeContentField(encoded, values.metadata, 'metadata', 'metadataBytes', isMachine);
    encodeContentField(encoded, values[stateField], stateField, stateBytesField, isMachine);
    return encoded as T;
}

export function encodeSessionStoredContent<T extends { metadata?: string; agentState?: string | null }>(data: T): T {
    return encodeContentData(data, 'agentState', 'agentStateBytes');
}

export function encodeMachineStoredContent<T extends { metadata?: string; daemonState?: string | null }>(data: T): T {
    return encodeContentData(data, 'daemonState', 'daemonStateBytes');
}

/** A source tuple may still use legacy text; compare its exact accepted representation. */
export function sessionStoredContentWhere(input: Readonly<{ metadata: string; agentState: string | null }>): Prisma.SessionWhereInput {
    return { AND: Object.entries(input).map(([field, value]) => {
        const stored = encodeStoredText(value);
        const legacy = { [field]: value, [field + 'Bytes']: null };
        return stored.bytes === null ? legacy : { OR: [legacy, { [field]: stored.value, [field + 'Bytes']: stored.bytes }] };
    }) };
}
