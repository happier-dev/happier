import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { scanSqlStatements, type DatabaseLexicalToken, type NormalizedDatabaseStatement } from './lexer.js';
export * from './lexer.js';

/** Fingerprints contain only the masked shape, never original SQL or values. */
export function fingerprintDatabaseStatement(shape: string): NormalizedDatabaseStatement {
    return { shape, fingerprint: computeSha256HexDigest(shape) };
}

/** The last token of a literal starting here, including an adjacent introducer. */
export function databaseLiteralEnd(
    sql: string, tokens: readonly DatabaseLexicalToken[], index: number, raw: string,
): number | undefined {
    const token = tokens[index]!;
    if (token.kind === 'literal') return index;
    if (token.kind !== 'word') return undefined;
    if (/^(null|true|false)$/i.test(raw)) return index;
    const next = tokens[index + 1];
    if (!next || token.end !== next.start) return undefined;
    if (next.kind === 'literal' && /^(?:[ebxn]|_[a-zA-Z0-9_]+)$/i.test(raw)) return index + 1;
    if (next.kind === 'symbol' && /^u$/i.test(raw) && sql.slice(next.start, next.end) === '&'
        && tokens[index + 2]?.kind === 'literal' && next.end === tokens[index + 2]!.start) return index + 2;
    return undefined;
}

export function normalizeDatabaseTokens(sql: string, tokens: readonly DatabaseLexicalToken[]): NormalizedDatabaseStatement {
    const shape: string[] = [];
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!;
        const raw = sql.slice(token.start, token.end);
        const literalEnd = databaseLiteralEnd(sql, tokens, index, raw);
        if (literalEnd !== undefined) index = literalEnd;
        shape.push(literalEnd !== undefined || token.kind === 'parameter' ? '?' : token.kind === 'word' ? raw.toLowerCase() : raw);
    }
    return fingerprintDatabaseStatement(shape.join(' '));
}

export function normalizeScannedStatement(sql: string, scanned: ReturnType<typeof scanSqlStatements>): NormalizedDatabaseStatement {
    let tokenIndex = 0;
    const shapes = scanned.ranges.map(range => {
        const start = tokenIndex;
        while (tokenIndex < scanned.tokens.length && scanned.tokens[tokenIndex]!.end <= range.end) tokenIndex++;
        return normalizeDatabaseTokens(sql, scanned.tokens.slice(start, tokenIndex)).shape;
    });
    return fingerprintDatabaseStatement(shapes.join(' ; '));
}
