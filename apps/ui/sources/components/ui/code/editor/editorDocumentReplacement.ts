export type EditorDocumentReplacement = Readonly<{ expectedText: string; replacement: string }>;

export type EditorDocumentReplacementResult =
    | Readonly<{ ok: true; before: string; after: string }>
    | Readonly<{ ok: false; code: 'version_mismatch' | 'unavailable' }>;

/** The native transport carries the engine's acknowledged effect, never a host-side prediction. */
export function readEditorDocumentReplacementResult(value: unknown): EditorDocumentReplacementResult | null {
    if (!value || typeof value !== 'object') return null;
    if ('ok' in value && value.ok === true && 'before' in value && typeof value.before === 'string'
        && 'after' in value && typeof value.after === 'string') {
        return { ok: true, before: value.before, after: value.after };
    }
    if ('ok' in value && value.ok === false && 'code' in value
        && (value.code === 'version_mismatch' || value.code === 'unavailable')) {
        return { ok: false, code: value.code };
    }
    return null;
}
