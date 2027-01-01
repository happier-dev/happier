export type DatabaseStatementRange = Readonly<{ start: number; end: number }>;
export type NormalizedDatabaseStatement = Readonly<{ shape: string; fingerprint: string }>;
export type DatabaseLexicalToken = Readonly<{
    kind: 'word' | 'identifier' | 'literal' | 'parameter' | 'symbol';
    start: number;
    end: number;
}>;
export type DatabaseStatementParameterSlotV1 = Readonly<{
    /** One-based native bind index. Numbered placeholders can leave gaps. */
    index: number;
    placeholder: string;
    /** Native name for dialects that bind named operands. */
    name?: string;
}>;

export class DatabaseStatementError extends Error {
    readonly code = 'unsupported_action';
    constructor(readonly reason: string) { super('The database statement is unavailable'); this.name = 'DatabaseStatementError'; }
}

export type MysqlLexicalOptions = Readonly<{ noBackslashEscapes?: boolean; ansiQuotes?: boolean; dialect?: 'mysql' | 'mariadb' }>;

const storedPrograms: ReadonlySet<string> = new Set(['TRIGGER', 'PROCEDURE', 'FUNCTION', 'EVENT']);
const createdObjects: ReadonlySet<string> = new Set([...storedPrograms, 'TABLE', 'VIEW', 'INDEX', 'DATABASE', 'SCHEMA', 'USER', 'ROLE']);

/** Shared lexical mechanics for dialects without psql's streaming dump grammar. */
export function scanSqlStatements(sql: string, engine: 'mysql' | 'sqlite' | 'bigquery' | 'duckdb', options: MysqlLexicalOptions = {}): Readonly<{
    tokens: readonly DatabaseLexicalToken[];
    ranges: readonly DatabaseStatementRange[];
    hasExecutableComments: boolean;
}> {
    if (sql.includes('\0')) throw new DatabaseStatementError('binary_sql_input');
    const tokens: DatabaseLexicalToken[] = [];
    const ranges: DatabaseStatementRange[] = [];
    const sqliteParameter = /(?:\?[0-9]*|[:@$](?:::)*[\w$\u0080-\uFFFF]+(?:::[\w$\u0080-\uFFFF]*)*(?:\([^)\t\n\v\f\r ]*\))?)/y;
    const duckDbParameter = /(?:\?[0-9]*|\$(?:[0-9]+|[a-zA-Z_\u0080-\uFFFF][a-zA-Z_0-9\u0080-\uFFFF]*))/y;
    const duckDbDollarQuote = /\$(?:[a-zA-Z_\u0080-\uFFFF][a-zA-Z_0-9\u0080-\uFFFF]*)?\$/y;
    const commentDelimiters = /\/\*|\*\//g;
    const bigQueryName = /[a-zA-Z_][a-zA-Z_0-9]*/y;
    const numeric = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9][0-9_]*)?)/y;
    let index = 0;
    let statementStart: number | undefined;
    let statementEnd = 0;
    let executableComment = false;
    let hasExecutableComments = false;
    let created: string | undefined;
    let programDepth = 0;
    let lastWord = '';
    const trackProgram = (word: string, qualified: boolean) => {
        if (created === undefined) created = word === 'CREATE' ? '' : 'OTHER';
        else if (created === '' && createdObjects.has(word)) created = word;
        else if (engine === 'mysql' && storedPrograms.has(created) && !qualified) {
            // END IF, END LOOP, END WHILE and END REPEAT close a word that opened no depth here.
            if (lastWord === 'END' && ['IF', 'LOOP', 'WHILE', 'REPEAT'].includes(word)) programDepth++;
            else if (word === 'BEGIN' || (word === 'CASE' && lastWord !== 'END')) programDepth++;
            else if (word === 'END') programDepth--;
        }
        lastWord = engine === 'sqlite' ? (lastWord === ';' && word === 'END' ? 'END' : '') : word;
    };
    const emit = (kind: DatabaseLexicalToken['kind'], start: number) => {
        if (kind === 'word') trackProgram(sql.slice(start, index).toUpperCase(), sql[start - 1] === '.');
        else lastWord = '';
        tokens.push({ kind, start, end: index });
        statementEnd = index;
    };
    const finish = (end: number) => {
        if (statementStart !== undefined) ranges.push({ start: statementStart, end });
        statementStart = undefined;
        created = undefined; programDepth = 0; lastWord = '';
    };
    const skipQuoted = (opening: string, identifier: boolean, escapes = false) => {
        const closing = opening === '[' ? ']' : opening;
        index += opening.length;
        while (index < sql.length) {
            if (sql[index] === '\\' && (escapes || engine === 'bigquery'
                || (!identifier && engine === 'mysql' && options.noBackslashEscapes !== true))) { index += 2; continue; }
            if (sql.startsWith(closing, index)) {
                index += closing.length;
                if (engine === 'bigquery' || closing === ']' || sql[index] !== closing) return;
            }
            index++;
        }
        throw new DatabaseStatementError('incomplete_sql_input');
    };
    while (index < sql.length) {
        const char = sql[index]!;
        const next = sql[index + 1];
        if (/\s/.test(char)) { index++; continue; }
        if (executableComment && char === '*' && next === '/') {
            index += 2; executableComment = false; statementEnd = index; continue;
        }
        if ((char === '-' && next === '-' && (engine !== 'mysql' || /\s/.test(sql[index + 2] ?? ' ')))
            || ((engine === 'mysql' || engine === 'bigquery') && char === '#')) {
            while (index < sql.length && sql[index] !== '\n') index++;
            continue;
        }
        if (char === '/' && next === '*') {
            const executableMarker = engine !== 'bigquery' && sql[index + 2] === '!' ? 1
                : engine === 'mysql' && options.dialect === 'mariadb' && sql.startsWith('M!', index + 2) ? 2 : 0;
            if (engine === 'mysql' && executableMarker) {
                statementStart ??= index;
                executableComment = true; hasExecutableComments = true; index += 2 + executableMarker;
                while (/[0-9]/.test(sql[index] ?? '')) index++;
            } else if (engine === 'duckdb') {
                let depth = 1;
                commentDelimiters.lastIndex = index + 2;
                while (depth > 0) {
                    const delimiter = commentDelimiters.exec(sql);
                    if (!delimiter) throw new DatabaseStatementError('incomplete_sql_input');
                    depth += delimiter[0] === '/*' ? 1 : -1;
                }
                index = commentDelimiters.lastIndex;
            } else {
                const end = sql.indexOf('*/', index + 2);
                if (end === -1) throw new DatabaseStatementError('incomplete_sql_input');
                index = end + 2;
            }
            continue;
        }
        if (char === ';') {
            // SQLite closes a trigger at a body-statement boundary: ; END ;
            // BEGIN and END can also be identifiers, and CASE owns its own END.
            if (engine === 'sqlite' && created === 'TRIGGER' && lastWord !== 'END') lastWord = ';';
            else if (programDepth > 0) lastWord = '';
            else finish(index);
            index++; continue;
        }
        const start = index;
        statementStart ??= start;
        const quotedIdentifier = char === '`' || (engine === 'sqlite' && (char === '"' || char === '['))
            || (engine === 'mysql' && char === '"' && options.ansiQuotes === true);
        if (engine === 'duckdb' && char === '$') {
            duckDbDollarQuote.lastIndex = index;
            duckDbParameter.lastIndex = index;
            const delimiter = duckDbDollarQuote.exec(sql)?.[0];
            const parameter = delimiter ? undefined : duckDbParameter.exec(sql)?.[0];
            if (delimiter) {
                const end = sql.indexOf(delimiter, index + delimiter.length);
                if (end === -1) throw new DatabaseStatementError('incomplete_sql_input');
                index = end + delimiter.length;
                emit('literal', start);
            } else {
                index += parameter?.length ?? 1;
                emit(parameter ? 'parameter' : 'symbol', start);
            }
        } else if (engine === 'duckdb' && (char === 'E' || char === 'e') && next === "'") {
            index++;
            skipQuoted(next, false, true);
            emit('literal', start);
        } else if (char === "'" || char === '"' || quotedIdentifier) {
            const triple = engine === 'bigquery' && !quotedIdentifier && sql.startsWith(char.repeat(3), index);
            skipQuoted(triple ? char.repeat(3) : char, quotedIdentifier);
            emit(quotedIdentifier ? 'identifier' : 'literal', start);
        } else if (engine === 'bigquery' && char === '@') {
            index++;
            if (next === '@') {
                index++;
                emit('symbol', start);
                continue;
            }
            bigQueryName.lastIndex = index;
            if (next === '`') skipQuoted(next, true);
            else if (bigQueryName.test(sql)) index = bigQueryName.lastIndex;
            emit(index > start + 1 ? 'parameter' : 'symbol', start);
        } else if (char === '?' || (engine === 'sqlite' && /[:@$]/.test(char))) {
            sqliteParameter.lastIndex = index;
            duckDbParameter.lastIndex = index;
            const parameter = engine === 'sqlite' ? sqliteParameter.exec(sql)?.[0]
                : engine === 'duckdb' ? duckDbParameter.exec(sql)?.[0] : '?';
            index += parameter?.length ?? 1;
            emit(parameter ? 'parameter' : 'symbol', start);
        } else if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(next ?? ''))) {
            numeric.lastIndex = index;
            numeric.test(sql);
            index = numeric.lastIndex;
            emit('literal', start);
        } else if (/[a-zA-Z_$\u0080-\uFFFF]/.test(char)) {
            index++;
            while (/[a-zA-Z0-9_$\u0080-\uFFFF]/.test(sql[index] ?? '')) index++;
            emit('word', start);
        } else { index++; emit('symbol', start); }
    }
    if (executableComment) throw new DatabaseStatementError('incomplete_sql_input');
    finish(statementEnd);
    if (!ranges.length && engine !== 'bigquery' && engine !== 'duckdb') throw new DatabaseStatementError('incomplete_sql_input');
    return { tokens, ranges, hasExecutableComments };
}

/** Resolve one statement's parameter tokens using native bind order. SQLite
 * assigns a new name or bare '?' after the largest index seen so far. */
export function projectDatabaseParameterSlots(
    sql: string, engine: 'postgresql' | 'mysql' | 'sqlite' | 'bigquery' | 'duckdb', tokens: readonly DatabaseLexicalToken[],
    start = 0, end = tokens.length,
): DatabaseStatementParameterSlotV1[] {
    const slots = new Map<number, DatabaseStatementParameterSlotV1>();
    const namedIndices = new Map<string, number>();
    let highest = 0;
    for (let cursor = start; cursor < end; cursor++) {
        const token = tokens[cursor]!;
        if (token.kind !== 'parameter') continue;
        const raw = sql.slice(token.start, token.end);
        const placeholder = engine === 'bigquery' && raw.startsWith('@`')
            ? '@' + raw.slice(2, -1).replace(/\\([`\\])/g, '$1') : raw;
        const numberedDuckDb = engine === 'duckdb' && /^\$\d/u.test(placeholder);
        const name = engine === 'bigquery' && placeholder.startsWith('@') ? placeholder.slice(1)
            : engine === 'duckdb' && placeholder.startsWith('$') && !numberedDuckDb
                ? placeholder.slice(1).replace(/[A-Z]/g, letter => letter.toLowerCase()) : undefined;
        let index: number;
        if (engine === 'postgresql' || numberedDuckDb || (placeholder.startsWith('?') && placeholder.length > 1)) {
            index = Number(placeholder.slice(1));
        } else if (placeholder === '?') {
            index = highest + 1;
        } else {
            const key = name ?? placeholder;
            index = namedIndices.get(key) ?? highest + 1;
            namedIndices.set(key, index);
        }
        if (!Number.isSafeInteger(index) || index < 1) continue;
        highest = Math.max(highest, index);
        if (!slots.has(index)) slots.set(index, { index, placeholder, ...(name === undefined ? {} : { name }) });
    }
    return [...slots.values()].sort((left, right) => left.index - right.index);
}

export function databaseStatementWords(sql: string, tokens: readonly DatabaseLexicalToken[]): string[] {
    return tokens.map(token => {
        const raw = sql.slice(token.start, token.end);
        return token.kind === 'word' ? raw.toUpperCase()
            : token.kind === 'identifier' ? raw.slice(1, -1).replace(/``/g, '`').replace(/""/g, '"').toUpperCase() : '';
    });
}
