import { stripBrowserDiagnosticUrlValues } from '@happier-dev/protocol/browser/diagnostics/egress/url';

export const REDACTED_PATH_TOKEN = '<path_redacted>';

const ABSOLUTE_PATH_PATTERNS = [
    /\/Users\/[^\s"'<>]+/g,
    /\/home\/[^\s"'<>]+/g,
    /\/tmp\/[^\s"'<>]+/g,
    // Not the end of a longer word: "https://" is no drive.
    /\b[A-Za-z]:[\\/][^\s"'<>]+/g,
    /\\\\[^\s"'<>]+/g,
] as const;

// An address is matched whole: its site stays readable, and only its page is judged as a path.
const CANDIDATE_PATH_TOKEN_PATTERN = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"<>]+|[~./A-Za-z0-9_-][A-Za-z0-9._~\\/-]*[\\/][A-Za-z0-9._~\\/-]*/g;
const COMMON_RELATIVE_PATH_ROOTS = new Set([
    '.project',
    '.vscode',
    'apps',
    'bin',
    'dist',
    'docs',
    'packages',
    'scripts',
    'skills',
    'sources',
    'src',
    'test',
    'tests',
]);
const PATH_FIELD_KEY_PATTERN = /(?:^|_)(?:path|paths|dir|directory|cwd|root|repo|workspace|location|checkout|worktree)$/i;

function stripWrappingPunctuation(value: string): string {
    return value.replace(/^[("'`[{<]+/, '').replace(/[)"'`\]}>.,!?;:]+$/, '');
}

function isAbsolutePathLike(value: string): boolean {
    return ABSOLUTE_PATH_PATTERNS.some((pattern) => pattern.test(value));
}

function looksLikeRelativePathLike(value: string): boolean {
    if (!value || value.includes('://')) return false;
    const normalized = value.replace(/\\/g, '/');
    if (normalized.startsWith('./') || normalized.startsWith('../') || normalized.startsWith('~/')) {
        return normalized.includes('/');
    }

    const segments = normalized.split('/').filter(Boolean);
    if (segments.length < 2) return false;
    if (segments.length >= 3) return true;

    const first = segments[0]?.toLowerCase() ?? '';
    const last = segments[segments.length - 1] ?? '';
    if (COMMON_RELATIVE_PATH_ROOTS.has(first)) return true;
    if (/\.[A-Za-z0-9]{1,8}$/.test(last)) return true;
    return false;
}

function replaceAbsolutePathPatterns(value: string): string {
    let current = value;
    if (current.includes('/Users/')) current = current.replace(ABSOLUTE_PATH_PATTERNS[0], REDACTED_PATH_TOKEN);
    if (current.includes('/home/')) current = current.replace(ABSOLUTE_PATH_PATTERNS[1], REDACTED_PATH_TOKEN);
    if (current.includes('/tmp/')) current = current.replace(ABSOLUTE_PATH_PATTERNS[2], REDACTED_PATH_TOKEN);
    if (current.includes(':')) current = current.replace(ABSOLUTE_PATH_PATTERNS[3], REDACTED_PATH_TOKEN);
    if (current.includes('\\\\')) current = current.replace(ABSOLUTE_PATH_PATTERNS[4], REDACTED_PATH_TOKEN);
    return current;
}

/** The site stays. User name, query and fragment go, and the page goes too when it reads like a path. */
function redactAddress(address: string): string {
    const plain = stripBrowserDiagnosticUrlValues(address);
    const page = plain.indexOf('/', plain.indexOf('://') + 3);
    if (!plain.includes('://') || page < 0) return plain;
    return looksLikeRelativePathLike(plain.slice(page)) ? plain.slice(0, page) + REDACTED_PATH_TOKEN : plain;
}

function redactPathLikeTokens(value: string, preserveCatalogRelativePaths = false): string {
    if (!value.includes('/') && !value.includes('\\')) return value;
    return value.replace(CANDIDATE_PATH_TOKEN_PATTERN, (candidate: string, offset: number) => {
        if (candidate.includes('://')) return redactAddress(candidate);
        const trimmed = stripWrappingPunctuation(candidate);
        if (!trimmed) return candidate;
        if (preserveCatalogRelativePaths) {
            if (!/^(?:\/|~[\\/]|\.{1,2}[\\/])/.test(trimmed)) return candidate;
        } else if (trimmed.startsWith('/')) {
            // The ASCII token matcher can start inside a slash-separated phrase.
            const preceding = value[offset - 1];
            if (preceding && preceding.charCodeAt(0) > 0x7f && /(?=\p{L})\p{Script=Latin}/u.test(preceding)) return candidate;
            const namedParts = trimmed.split(/[\\/]+/).filter(part => part && part !== '.' && part !== '..');
            if (namedParts.length < 2) return candidate;
        } else if (!looksLikeRelativePathLike(trimmed)) return candidate;
        return candidate.replace(trimmed, REDACTED_PATH_TOKEN);
    });
}

function isPathBearingFieldKey(key: string | null): boolean {
    if (!key) return false;
    const normalized = key.trim();
    if (!normalized) return false;
    return PATH_FIELD_KEY_PATTERN.test(normalized);
}

export function redactVoicePathLikeString(value: string): string {
    if (!value.includes('/') && !value.includes('\\')) return value;
    return redactPathLikeTokens(replaceAbsolutePathPatterns(value));
}

export function redactVoicePathLikeData(input: unknown, options?: Readonly<{
    preserveSchemaFieldPaths?: boolean;
    catalogMetadata?: 'settingsDeclarations';
}>): unknown {
    const seen = new Set<object>();

    const walk = (value: unknown, depth: number, parentKey: string | null, schemaSectionField = false,
        catalogValue = false): unknown => {
        // Provider-bound redaction must fail closed at the traversal guard. An
        // untouched deep subtree could otherwise carry paths beyond the limit.
        if (depth > 20) return null;
        if (typeof value === 'string') {
            // The Action catalog owns these section pointers. They address
            // schema definitions, rather than files on the person's machine.
            if (options?.preserveSchemaFieldPaths && schemaSectionField && parentKey === 'path') return value;
            // Catalog `path` values name schema operands (pageId, anchor, ...).
            // Actual filesystem strings still pass through content redaction below.
            if (isPathBearingFieldKey(parentKey) && value.trim()
                && !(options?.preserveSchemaFieldPaths && parentKey === 'path')) {
                return REDACTED_PATH_TOKEN;
            }
            // Catalog values can contain qualified IDs with slashes.
            // Absolute paths still pass through the standard redactor.
            if (!value.includes('/') && !value.includes('\\')) return value;
            return catalogValue
                ? redactPathLikeTokens(replaceAbsolutePathPatterns(value), true)
                : redactVoicePathLikeString(value);
        }
        if (!value || typeof value !== 'object') return value;
        if (seen.has(value as object)) return null;
        seen.add(value as object);

        if (Array.isArray(value)) {
            const declarations = options?.catalogMetadata === 'settingsDeclarations' && parentKey === 'items';
            return value.map(entry => walk(entry, depth + 1, parentKey, false, catalogValue || declarations));
        }

        const record = value as Record<string, unknown>;
        const output: Record<string, unknown> = {};
        const isSchemaSectionParent = parentKey === 'schemaSections' || parentKey === 'schemaSection';
        for (const key in record) {
            if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
            // A refused input names its field here (`['payload', 'locator']`), so Voice can correct the call.
            const isInputFieldPath = parentKey === 'issues' && key === 'path' && Array.isArray(record[key]);
            output[key] = walk(record[key], depth + 1, isInputFieldPath ? null : key, isSchemaSectionParent, catalogValue);
        }
        return output;
    };

    return walk(input, 0, null);
}

/** An Agent writes a tool's description about its arguments, so Voice gets it only where it gets those. */
export function formatVoiceToolDescription(
    description: string | null | undefined,
    prefs: Readonly<{ shareToolArgs: boolean; shareFilePaths: boolean }>,
): string {
    if (!description || !prefs.shareToolArgs) return '';
    return ` - ${prefs.shareFilePaths ? description : redactVoicePathLikeString(description)}`;
}
