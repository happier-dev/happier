export type SimpleSyntaxTokenType = 'keyword' | 'string' | 'number' | 'comment' | 'default';

export type SimpleSyntaxToken = Readonly<{
    text: string;
    type: SimpleSyntaxTokenType;
}>;

function isIdentifierStartCode(code: number): boolean {
    return (code >= 65 && code <= 90) // A-Z
        || (code >= 97 && code <= 122) // a-z
        || code === 95 // _
        || code === 36; // $
}

function isIdentifierCharCode(code: number): boolean {
    return isIdentifierStartCode(code) || (code >= 48 && code <= 57); // 0-9
}

function isDigitCode(code: number): boolean {
    return code >= 48 && code <= 57;
}

function isWhitespaceCode(code: number): boolean {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function isNumberBodyCode(code: number): boolean {
    return isDigitCode(code)
        || code === 95 // _
        || code === 46 // .
        || (code >= 97 && code <= 102) // a-f
        || (code >= 65 && code <= 70) // A-F
        || code === 120 // x
        || code === 88 // X
        || code === 111 // o
        || code === 98; // b
}

function isShellWordBoundaryCode(code: number): boolean {
    return isWhitespaceCode(code)
        || code === 61 // =
        || code === 40 // (
        || code === 91 // [
        || code === 123 // {
        || code === 44 // ,
        || code === 58 // :
        || code === 59 // ;
        || code === 124 // |
        || code === 38 // &
        || code === 60 // <
        || code === 62 // >
        || code === 34 // "
        || code === 39; // '
}

const BASE_KEYWORD_LIST = [
    'if',
    'else',
    'for',
    'while',
    'do',
    'switch',
    'case',
    'break',
    'continue',
    'return',
    'try',
    'catch',
    'finally',
    'throw',
    'new',
    'import',
    'export',
    'from',
    'as',
    'in',
    'instanceof',
    'typeof',
    'void',
    'delete',
    'await',
    'async',
] as const;

const TS_KEYWORD_LIST = [
    'const',
    'let',
    'var',
    'function',
    'class',
    'interface',
    'type',
    'enum',
    'extends',
    'implements',
    'public',
    'private',
    'protected',
    'static',
    'readonly',
    'get',
    'set',
] as const;

const PY_KEYWORD_LIST = [
    'def',
    'lambda',
    'pass',
    'yield',
    'with',
    'global',
    'nonlocal',
    'and',
    'or',
    'not',
    'is',
    'None',
    'True',
    'False',
] as const;

const BASE_KEYWORDS: ReadonlySet<string> = new Set(BASE_KEYWORD_LIST);
const TS_KEYWORDS: ReadonlySet<string> = new Set([...BASE_KEYWORD_LIST, ...TS_KEYWORD_LIST]);
const PY_KEYWORDS: ReadonlySet<string> = new Set([...BASE_KEYWORD_LIST, ...PY_KEYWORD_LIST]);

function resolveKeywordSet(lang: string): ReadonlySet<string> {
    if (lang === 'python' || lang === 'py') return PY_KEYWORDS;
    if (lang === 'typescript' || lang === 'ts' || lang === 'javascript' || lang === 'js') return TS_KEYWORDS;
    return BASE_KEYWORDS;
}

const NO_KEYWORD_HIGHLIGHT_LANGUAGES: ReadonlySet<string> = new Set([
    // Markdown and MDX are frequently plain prose; highlighting generic programming keywords is distracting.
    'markdown', 'md', 'mdx',
    // Config-like formats: keep simple string/number/comment tokenization, but avoid keyword highlighting.
    'text', 'ini', 'toml', 'yaml', 'json', 'jsonc', 'dotenv',
]);

// Languages whose comments start with `#`. They have no `//` or `/* */` comments, so a URL such as
// `https://…` in a shell command stays code instead of greying out the rest of the line.
const HASH_COMMENT_LANGUAGES: ReadonlySet<string> = new Set([
    'python', 'py', 'bash', 'sh', 'shell', 'zsh', 'fish', 'powershell', 'ps1', 'ruby', 'rb', 'perl', 'r',
    'yaml', 'yml', 'toml', 'dockerfile', 'makefile', 'dotenv',
]);

// Shell languages, where a word such as `host-01.example` or `ubuntu-24.04` is one argument.
const SHELL_WORD_LANGUAGES: ReadonlySet<string> = new Set(['bash', 'sh', 'shell', 'zsh', 'fish', 'powershell', 'ps1']);

function pushToken(out: SimpleSyntaxToken[], type: SimpleSyntaxTokenType, text: string) {
    const prev = out[out.length - 1];
    if (prev && prev.type === type) {
        out[out.length - 1] = { type, text: prev.text + text };
        return;
    }
    out.push({ type, text });
}

export function tokenizeSimpleSyntaxLine(params: {
    line: string;
    language: string | null;
}): SimpleSyntaxToken[] {
    const raw = params.line ?? '';
    const language = params.language;
    if (!language || raw.length === 0) return [{ text: raw, type: 'default' }];

    const lang = language.toLowerCase();
    const keywords = NO_KEYWORD_HIGHLIGHT_LANGUAGES.has(lang) ? null : resolveKeywordSet(lang);
    const isPython = lang === 'python' || lang === 'py';
    const hashComments = HASH_COMMENT_LANGUAGES.has(lang);
    const isShellWordLang = SHELL_WORD_LANGUAGES.has(lang);

    const out: SimpleSyntaxToken[] = [];
    const len = raw.length;
    let defaultStart = -1;

    const flushDefault = (end: number) => {
        if (defaultStart !== -1) {
            pushToken(out, 'default', raw.slice(defaultStart, end));
            defaultStart = -1;
        }
    };

    let i = 0;
    while (i < len) {
        const code = raw.charCodeAt(i);

        // Line comments (`//` or `#`). Outside Python, `#` opens a comment only at a word start (`$#`, `${#a}` stay code).
        if (!hashComments && code === 47 && i + 1 < len && raw.charCodeAt(i + 1) === 47) {
            flushDefault(i);
            pushToken(out, 'comment', raw.slice(i));
            break;
        }
        if (hashComments && code === 35 && (isPython || i === 0 || isWhitespaceCode(raw.charCodeAt(i - 1)))) {
            flushDefault(i);
            pushToken(out, 'comment', raw.slice(i));
            break;
        }

        // Block comment start (`/*`).
        if (!hashComments && code === 47 && i + 1 < len && raw.charCodeAt(i + 1) === 42) {
            flushDefault(i);
            const end = raw.indexOf('*/', i + 2);
            const commentEnd = end === -1 ? len : end + 2;
            pushToken(out, 'comment', raw.slice(i, commentEnd));
            i = commentEnd;
            continue;
        }

        // Strings (`"`, `'`, `` ` ``).
        if (code === 34 || code === 39 || code === 96) {
            flushDefault(i);
            let j = i + 1;
            while (j < len) {
                const cj = raw.charCodeAt(j);
                if (cj === 92) { // \
                    j += 2;
                    continue;
                }
                if (cj === code) {
                    j += 1;
                    break;
                }
                j += 1;
            }
            pushToken(out, 'string', raw.slice(i, j));
            i = j;
            continue;
        }

        // Shell-family words: a digit inside a word (`host-01.example`, `ubuntu-24.04`) is part of that word, not a number.
        if (isShellWordLang && isDigitCode(code) && i > 0 && !isShellWordBoundaryCode(raw.charCodeAt(i - 1))) {
            if (defaultStart === -1) defaultStart = i;
            let j = i + 1;
            while (j < len && !isWhitespaceCode(raw.charCodeAt(j))) j += 1;
            i = j;
            continue;
        }

        // Numbers.
        if (isDigitCode(code)) {
            flushDefault(i);
            let j = i + 1;
            while (j < len && isNumberBodyCode(raw.charCodeAt(j))) {
                j += 1;
            }
            pushToken(out, 'number', raw.slice(i, j));
            i = j;
            continue;
        }

        // Identifiers / keywords.
        if (isIdentifierStartCode(code)) {
            let j = i + 1;
            while (j < len && isIdentifierCharCode(raw.charCodeAt(j))) {
                j += 1;
            }
            if (keywords !== null) {
                const ident = raw.slice(i, j);
                if (keywords.has(ident)) {
                    flushDefault(i);
                    pushToken(out, 'keyword', ident);
                    i = j;
                    continue;
                }
            }
            if (defaultStart === -1) defaultStart = i;
            i = j;
            continue;
        }

        // Everything else stays in the contiguous default span.
        if (defaultStart === -1) defaultStart = i;
        i += 1;
    }

    flushDefault(len);
    return out;
}

export function tokenizeSimpleSyntaxText(params: {
    text: string;
    language: string | null;
}): SimpleSyntaxToken[] {
    const raw = params.text ?? '';
    if (raw.length === 0) return [{ text: '', type: 'default' }];

    // Fast path for single-line input (the common native CodeBlockView per-line path): avoids split('\n') + spread copy.
    if (!raw.includes('\n')) {
        return tokenizeSimpleSyntaxLine({ line: raw, language: params.language });
    }

    // Tokens must retain source offsets so Find ranges stay aligned after CRLF line endings.
    const lines = raw.split('\n');
    const out: SimpleSyntaxToken[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (i > 0) out.push({ text: '\n', type: 'default' });
        const lineTokens = tokenizeSimpleSyntaxLine({ line: lines[i] ?? '', language: params.language });
        for (let t = 0; t < lineTokens.length; t++) {
            out.push(lineTokens[t]!);
        }
    }
    return out;
}
