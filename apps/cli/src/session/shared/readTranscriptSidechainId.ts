import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function readTranscriptSidechainId(sidechainId: unknown, decrypted: unknown): string | null {
    const materialized = readNonBlankOpaqueIdentifier(sidechainId);
    if (materialized) return materialized;
    // Imported transcript rows can retain their sidechain identity only in metadata.
    return readNonBlankOpaqueIdentifier(asRecord(asRecord(decrypted)?.meta)?.sidechainId);
}
