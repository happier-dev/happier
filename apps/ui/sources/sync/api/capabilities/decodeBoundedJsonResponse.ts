const sharedFatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Why a Home's metadata answer cannot be used as a contract answer. A closed,
 * secret-free code (never a URL, body or id) shared by the features and
 * auth-entry readers so an "incompatible Home" can name itself.
 */
export type HomeResponseIncompatibleCause = 'non_json' | 'schema' | 'too_large';

export type BoundedJsonReadResult =
    | Readonly<{ ok: true; value: unknown }>
    | Readonly<{ ok: false; cause: Extract<HomeResponseIncompatibleCause, 'non_json' | 'too_large'> }>;

/**
 * Reads one bounded JSON metadata response without trusting Content-Length.
 * Byte charging happens before UTF-8 decoding and JSON parsing.
 */
export async function readBoundedJsonResponse(
    response: Response,
    maxUtf8Bytes: number,
): Promise<BoundedJsonReadResult> {
    const declaredLength = response.headers.get('content-length');
    if (declaredLength !== null && /^\d+$/u.test(declaredLength)) {
        const bytes = Number(declaredLength);
        if (!Number.isSafeInteger(bytes) || bytes > maxUtf8Bytes) {
            await response.body?.cancel().catch(() => undefined);
            return { ok: false, cause: 'too_large' };
        }
    }

    const reader = response.body?.getReader();
    if (!reader) return { ok: false, cause: 'non_json' };
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const next = await reader.read();
            if (next.done) break;
            totalBytes += next.value.byteLength;
            if (totalBytes > maxUtf8Bytes) {
                await reader.cancel().catch(() => undefined);
                return { ok: false, cause: 'too_large' };
            }
            chunks.push(next.value);
        }
    } catch {
        return { ok: false, cause: 'non_json' };
    } finally {
        reader.releaseLock();
    }

    let encoded: Uint8Array;
    if (chunks.length === 1) {
        encoded = chunks[0]!;
    } else {
        encoded = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
            encoded.set(chunk, offset);
            offset += chunk.byteLength;
        }
    }
    try {
        return { ok: true, value: JSON.parse(sharedFatalUtf8Decoder.decode(encoded)) };
    } catch {
        return { ok: false, cause: 'non_json' };
    }
}

/** Value-or-null view of {@link readBoundedJsonResponse} for readers that do not name the cause. */
export async function decodeBoundedJsonResponse(
    response: Response,
    maxUtf8Bytes: number,
): Promise<unknown | null> {
    const read = await readBoundedJsonResponse(response, maxUtf8Bytes);
    return read.ok ? read.value : null;
}
