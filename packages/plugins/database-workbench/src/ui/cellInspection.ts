import type { DatabaseCellResultV1, DatabaseCellV1, DatabaseValueRangeV1 } from '@happier-dev/plugin-sdk/database';
import { decodeBase64, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

export type JsonCellInspection =
    | Readonly<{ status: 'complete'; value: string; formatted: string }>
    | Readonly<{ status: 'incomplete'; result: DatabaseCellResultV1 }>
    | Readonly<{ status: 'unavailable'; reason: 'not_json' | 'invalid_json' }>;

/** Format tokens, rather than round-tripping JS numbers, to preserve database JSON precision. */
export function formatJson(value: string): string | undefined {
    try { JSON.parse(value); } catch { return undefined; }
    const tokens: string[] = [];
    const tokenPattern = /["{}\[\],:]|[^\s"{}\[\],:]+/gu;
    for (let match = tokenPattern.exec(value); match; match = tokenPattern.exec(value)) {
        if (match[0] !== '"') {
            tokens.push(match[0]);
            continue;
        }
        // JSON.parse guarantees a closing quote. Scan for it without regex backtracking over the string body.
        let end = value.indexOf('"', tokenPattern.lastIndex);
        for (;;) {
            let backslash = end - 1;
            while (value[backslash] === '\\') backslash--;
            if ((end - 1 - backslash) % 2 === 0) break;
            end = value.indexOf('"', end + 1);
        }
        tokenPattern.lastIndex = end + 1;
        tokens.push(value.slice(match.index, end + 1));
    }
    let depth = 0;
    let formatted = '';
    const newline = () => { formatted += `\n${'  '.repeat(depth)}`; };
    for (const [index, token] of tokens.entries()) {
        if (token === '{' || token === '[') {
            formatted += token;
            depth++;
            if (tokens[index + 1] !== '}' && tokens[index + 1] !== ']') newline();
        } else if (token === '}' || token === ']') {
            depth--;
            if (tokens[index - 1] !== '{' && tokens[index - 1] !== '[') newline();
            formatted += token;
        } else if (token === ',') { formatted += token; newline(); }
        else formatted += token === ':' ? ': ' : token;
    }
    return formatted;
}

/** Detail-only demand follows the existing cell range/continuation owner; no independent cap. */
export async function inspectJsonCell(cell: DatabaseCellV1, read: (range: DatabaseValueRangeV1) => Promise<DatabaseCellResultV1>): Promise<JsonCellInspection> {
    if (cell.type !== 'json' && (cell.type !== 'partial' || cell.valueType !== 'json')) return { status: 'unavailable', reason: 'not_json' };
    return inspectCell(cell, read);
}

export async function inspectCell(cell: DatabaseCellV1, read: (range: DatabaseValueRangeV1) => Promise<DatabaseCellResultV1>): Promise<JsonCellInspection> {
    const type = cell.type === 'partial' ? cell.valueType : cell.type;
    let value: string | undefined;
    if (cell.type === 'json' || cell.type === 'text' || cell.type === 'binary') value = cell.value;
    else if (cell.type === 'partial') {
        let result = await read({ ...cell.range, offset: 0, length: cell.range.total ?? cell.range.length });
        const parts: string[] = [];
        let offset = 0;
        while (result.value.type === 'partial' && result.value.valueType === type) {
            const part = result.value;
            if (part.range.offset !== offset || part.range.length === 0) return { status: 'incomplete', result };
            parts.push(part.value);
            offset += part.range.length;
            if (part.range.total !== undefined && offset === part.range.total) {
                if (type !== 'binary') value = parts.join('');
                else {
                    // Base64 chunks can end in padding. Join the decoded bytes before encoding for display.
                    const bytes = new Uint8Array(offset);
                    let start = 0;
                    for (const encoded of parts) {
                        const chunk = decodeBase64(encoded);
                        bytes.set(chunk, start);
                        start += chunk.length;
                    }
                    value = encodeBase64(bytes);
                }
                break;
            }
            const continuation = !result.completeness.complete ? result.completeness.continuation : undefined;
            if (continuation?.kind !== 'cell') return { status: 'incomplete', result };
            result = await read(continuation.range);
        }
        if ((result.value.type === 'json' || result.value.type === 'text' || result.value.type === 'binary')
            && result.value.type === type && result.completeness.complete) value = result.value.value;
        else if (value === undefined) return { status: 'incomplete', result };
    }
    if (value === undefined) return { status: 'unavailable', reason: 'not_json' };
    const formatted = type === 'json' ? formatJson(value) : value;
    return formatted === undefined ? { status: 'unavailable', reason: 'invalid_json' } : { status: 'complete', value, formatted };
}
