import { coerceTextFromContentBlocks } from './toolEnvelope';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function decodeUtf8ByteArray(value: unknown): string | null {
    if (!Array.isArray(value)) return null;
    if (!value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) return null;
    return new TextDecoder().decode(Uint8Array.from(value));
}

function normalizeTextualProcessFields(record: UnknownRecord): UnknownRecord {
    const normalized: UnknownRecord = { ...record };
    for (const field of ['stdout', 'stderr'] as const) {
        if (typeof normalized[field] === 'string') continue;
        const decoded = decodeUtf8ByteArray(normalized[field]);
        if (decoded !== null) normalized[field] = decoded;
    }
    return normalized;
}

function parseGrepLine(line: string): { filePath: string; line?: number; excerpt?: string } | null {
    const trimmed = line.trim();
    if (trimmed.length === 0) return null;
    const match = trimmed.match(/^(.+?):(\d+):\s?(.*)$/);
    if (!match) return null;
    const n = Number(match[2]);
    return {
        filePath: match[1],
        line: Number.isFinite(n) ? n : undefined,
        excerpt: match[3],
    };
}

function parseFileGroupedLineSearch(text: string): { matches: Array<{ filePath: string; line?: number; excerpt?: string }> } | null {
    if (!text.includes('matches')) return null;
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const matches: Array<{ filePath: string; line?: number; excerpt?: string }> = [];
    let currentFile: string | null = null;

    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;

        // "/path/file:" header
        if (!line.startsWith(' ') && trimmed.endsWith(':') && trimmed.includes('/')) {
            currentFile = trimmed.slice(0, -1);
            continue;
        }

        // "Line 2: beta"
        const m = trimmed.match(/^Line\s+(\d+):\s?(.*)$/i);
        if (m && currentFile) {
            const n = Number(m[1]);
            matches.push({
                filePath: currentFile,
                line: Number.isFinite(n) ? n : undefined,
                excerpt: m[2],
            });
            continue;
        }

        // Fallback: grep-ish "path:line: text"
        const grep = parseGrepLine(line);
        if (grep) matches.push(grep);
    }

    if (matches.length === 0) return null;
    return { matches };
}

export function normalizeGlobInput(rawInput: unknown): UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const out: UnknownRecord = { ...record };

    if (typeof out.pattern !== 'string' && typeof out.glob === 'string' && out.glob.trim().length > 0) {
        out.pattern = out.glob.trim();
    }
    if (typeof out.path !== 'string' && typeof out.cwd === 'string' && out.cwd.trim().length > 0) {
        out.path = out.cwd.trim();
    }

    return out;
}

export function normalizeGlobResult(rawOutput: unknown): UnknownRecord {
    if (Array.isArray(rawOutput) && rawOutput.every((v) => typeof v === 'string')) {
        return { matches: rawOutput };
    }

    if (Array.isArray(rawOutput)) {
        const text = coerceTextFromContentBlocks(rawOutput);
        if (text) {
            const lines = text
                .replace(/\r\n/g, '\n')
                .split('\n')
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
            return { matches: lines.length > 0 ? lines : [text] };
        }
    }

    if (typeof rawOutput === 'string') {
        const lines = rawOutput
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
        if (lines.length > 0) return { matches: lines };
        return {};
    }

    const record = asRecord(rawOutput);
    if (record) {
        const contentText = coerceTextFromContentBlocks((record as any).content);
        if (contentText) {
            const lines = contentText
                .replace(/\r\n/g, '\n')
                .split('\n')
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
            return { ...record, matches: lines.length > 0 ? lines : [contentText] };
        }
        if (typeof record.error === 'string') return record;
    }
    if (record && Array.isArray((record as any).matches)) {
        return { matches: (record as any).matches };
    }

    return { value: rawOutput };
}

export function normalizeCodeSearchInput(rawInput: unknown): UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const out: UnknownRecord = { ...record };

    const query =
        typeof out.query === 'string' && out.query.trim().length > 0
            ? out.query.trim()
            : typeof out.q === 'string' && out.q.trim().length > 0
                ? out.q.trim()
                : typeof out.pattern === 'string' && out.pattern.trim().length > 0
                    ? out.pattern.trim()
                    : typeof (out as any).information_request === 'string' && (out as any).information_request.trim().length > 0
                        ? (out as any).information_request.trim()
                        : typeof (out as any).informationRequest === 'string' && (out as any).informationRequest.trim().length > 0
                            ? (out as any).informationRequest.trim()
                    : null;

    if (query && typeof out.query !== 'string') out.query = query;

    return out;
}

export function normalizeCodeSearchResult(rawOutput: unknown): UnknownRecord {
    if (typeof rawOutput === 'string') {
        const parsed = parseFileGroupedLineSearch(rawOutput);
        if (parsed) return parsed;

        const lines = rawOutput
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
        if (lines.length > 0) return { matches: lines.map((l) => ({ excerpt: l })) };
        return {};
    }

    if (Array.isArray(rawOutput)) {
        const text = coerceTextFromContentBlocks(rawOutput);
        if (text) return { matches: [{ excerpt: text }] };
    }

    const record = asRecord(rawOutput);
    if (!record) return { value: rawOutput };

    // A provider error is authoritative even when it also includes stale aggregate counters.
    // Do not reinterpret that payload as a successful aggregate-only search result.
    const error = record.error;
    const hasError = record.isError === true
        || error === true
        || (typeof error === 'string' && error.trim().length > 0)
        || (error !== null && typeof error === 'object')
        || record.status === 'error'
        || record.status === 'failed';
    if (hasError) {
        const normalized: UnknownRecord = { ...record, matches: Array.isArray(record.matches) ? record.matches : [] };
        delete normalized.matchDetailsUnavailable;
        delete normalized.detailsUnavailable;
        return normalized;
    }

    if (Array.isArray((record as any).matches)) {
        const matches = (record as any).matches as unknown[];
        const aggregateCount = [record.totalMatches, record.totalFiles]
            .find((value) => typeof value === 'number' && Number.isFinite(value) && value > 0);
        const normalized: UnknownRecord = { ...record, matches };
        delete normalized.matchDetailsUnavailable;
        if (matches.length === 0 && aggregateCount !== undefined) {
            normalized.detailsUnavailable = true;
        } else {
            delete normalized.detailsUnavailable;
        }
        return normalized;
    }

    const metadata = asRecord((record as any).metadata);
    const textCandidate =
        coerceTextFromContentBlocks(record.output)
        ?? (typeof metadata?.output === 'string'
            ? metadata.output
            : typeof record.aggregated_output === 'string'
                ? record.aggregated_output
                : typeof record.formatted_output === 'string'
                    ? record.formatted_output
                    : typeof record.stdout === 'string'
                        ? record.stdout
                        : typeof record.text === 'string'
                            ? record.text
                            : typeof record.value === 'string'
                                ? record.value
                                : null);

    if (typeof textCandidate === 'string' && textCandidate.trim().length > 0) {
        const parsed = parseFileGroupedLineSearch(textCandidate);
        if (parsed) return parsed;
        const lines = textCandidate
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
        if (lines.length > 0) return { ...record, matches: lines.map((l) => ({ excerpt: l })) };
    }

    const aggregateCount = [record.totalMatches, record.totalFiles]
        .find((value) => typeof value === 'number' && Number.isFinite(value) && value > 0);
    if (aggregateCount !== undefined) {
        return { ...record, detailsUnavailable: true };
    }

    // Always guarantee a stable schema for the UI/tests, even for error-only outputs.
    return { ...record, matches: [] };
}

export function normalizeGrepInput(rawInput: unknown): UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const out: UnknownRecord = { ...record };

    if (typeof out.pattern !== 'string' && typeof out.query === 'string' && out.query.trim().length > 0) {
        out.pattern = out.query.trim();
    }

    return out;
}

export function normalizeGrepResult(rawOutput: unknown): UnknownRecord {
    const rawRecord = asRecord(rawOutput);
    const record = rawRecord ? normalizeTextualProcessFields(rawRecord) : null;
    if (Array.isArray(record?.matches)) return { matches: record.matches };

    const text = typeof rawOutput === 'string'
        ? rawOutput
        : coerceTextFromContentBlocks(record?.content) ?? coerceTextFromContentBlocks(record?.output);
    if (text != null) {
        const excerpt = text.trim();
        if (!excerpt) return record ?? {};

        const matches: Array<{ filePath: string; line?: number; excerpt?: string }> = [];
        for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
            const parsed = parseGrepLine(line);
            if (parsed) matches.push(parsed);
        }
        return { ...record, matches: matches.length > 0 ? matches : [{ excerpt }] };
    }

    return record ?? { value: rawOutput };
}

export function normalizeLsInput(rawInput: unknown): UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const out: UnknownRecord = { ...record };

    if (typeof out.path !== 'string' && typeof out.dir === 'string' && out.dir.trim().length > 0) {
        out.path = out.dir.trim();
    }

    return out;
}

export function normalizeLsResult(rawOutput: unknown): UnknownRecord {
    if (Array.isArray(rawOutput)) {
        return { entries: rawOutput };
    }

    const record = asRecord(rawOutput);
    if (record) {
        const contentText = coerceTextFromContentBlocks((record as any).content);
        if (contentText) {
            const lines = contentText
                .replace(/\r\n/g, '\n')
                .split('\n')
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
            return { ...record, entries: lines };
        }
    }
    if (record && Array.isArray((record as any).entries)) return { entries: (record as any).entries };
    if (record && Array.isArray((record as any).files)) return { entries: (record as any).files };
    if (record) return { ...record };
    return { value: rawOutput };
}
