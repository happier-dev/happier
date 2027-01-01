import type { ReviewCommentAnchor } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { isSessionFilePath } from '@/utils/path/isSessionFilePath';
import {
    isAbsoluteLocalPath,
    normalizeLocalPathForComparison,
    resolvePathRelativeToRoot,
} from '@/utils/path/resolvePathRelativeToRoot';

export type ResolvedWorkspaceFileReference = Readonly<{
    filePath: string;
    anchor?: Extract<ReviewCommentAnchor, { kind: 'line' | 'range' }>;
    line?: number;
    endLine?: number;
    column?: number;
}>;

const LOOPBACK_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);
const SANDBOX_ARTIFACT_ROOT = '/mnt/data/';

function normalizeRelativePath(value: string): string {
    return value.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/{2,}/g, '/');
}

function splitLineSuffix(value: string, decodeFragment = false): Readonly<{
    path: string;
    line?: number;
    endLine?: number;
    column?: number;
}> {
    const hashIndex = value.lastIndexOf('#');
    const hash = hashIndex < 0 ? '' : value.slice(hashIndex);
    const hashMatch = /^#L([1-9]\d*)(?:-L?([1-9]\d*))?$/i.exec(decodeFragment ? decodeURIComponent(hash) : hash);
    if (hashIndex > 0 && hashMatch?.[1]) {
        const path = value.slice(0, hashIndex);
        const line = Number.parseInt(hashMatch[1], 10);
        const endLine = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : undefined;
        if (!Number.isSafeInteger(line) || line <= 0) return { path: value };
        if (typeof endLine === 'number') {
            if (!Number.isSafeInteger(endLine) || endLine < line) return { path: value };
            return { path, line, endLine };
        }
        return { path, line };
    }

    const rangeMatch = /^(.*?):([1-9]\d*)-([1-9]\d*)$/.exec(value);
    if (rangeMatch?.[1] && rangeMatch[2] && rangeMatch[3]) {
        const line = Number.parseInt(rangeMatch[2], 10);
        const endLine = Number.parseInt(rangeMatch[3], 10);
        if (!Number.isSafeInteger(line) || line <= 0 || !Number.isSafeInteger(endLine) || endLine < line) {
            return { path: value };
        }
        return { path: rangeMatch[1], line, endLine };
    }

    const match = /^(.*?):([1-9]\d*)(?::([1-9]\d*))?$/.exec(value);
    if (!match?.[1]) return { path: value };
    const rawLine = match[2];
    if (!rawLine) return { path: value };
    const line = Number.parseInt(rawLine, 10);
    const column = match[3] ? Number.parseInt(match[3], 10) : undefined;
    if (!Number.isSafeInteger(line) || line <= 0) return { path: value };
    return {
        path: match[1],
        line,
        ...(typeof column === 'number' && Number.isSafeInteger(column) && column > 0 ? { column } : {}),
    };
}

function withOptionalAnchor(
    filePath: string,
    anchor: Readonly<{ line?: number; endLine?: number; column?: number }>,
): ResolvedWorkspaceFileReference {
    const normalizedAnchor = typeof anchor.line === 'number'
        ? typeof anchor.endLine === 'number' && anchor.endLine > anchor.line
            ? { kind: 'range' as const, filePath, startLine: anchor.line, endLine: anchor.endLine }
            : { kind: 'line' as const, filePath, line: anchor.line }
        : undefined;

    return {
        filePath,
        ...(normalizedAnchor ? { anchor: normalizedAnchor } : {}),
        ...(typeof anchor.line === 'number' ? { line: anchor.line } : {}),
        ...(typeof anchor.endLine === 'number' ? { endLine: anchor.endLine } : {}),
        ...(typeof anchor.column === 'number' ? { column: anchor.column } : {}),
    };
}

function readPathLocation(encodedPath: string, strict: boolean): ReturnType<typeof splitLineSuffix> | null {
    // Decode an explicit fragment independently so filename punctuation stays escaped during anchor parsing.
    try {
        const location = splitLineSuffix(encodedPath, true);
        return { ...location, path: decodeURIComponent(location.path) };
    } catch {
        return strict ? null : splitLineSuffix(encodedPath);
    }
}

function readUrlLocation(rawUrl: string): ReturnType<typeof splitLineSuffix> | null {
    const trimmed = String(rawUrl ?? '').trim();
    if (!trimmed) return null;

    const sandbox = /^sandbox:\/{1,3}mnt\/data\/([^?#]+(?:#[^?]*)?)$/.exec(trimmed);
    if (sandbox) {
        const location = readPathLocation(sandbox[1], true);
        if (!location || !isSafeWorkspaceRelativePath(location.path)) return null;
        return { ...location, path: SANDBOX_ARTIFACT_ROOT + location.path };
    }

    if (/^(?:file|https?):\/\//i.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'file:') {
                const hostname = parsed.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
                if (!LOOPBACK_HTTP_HOSTS.has(hostname)) return null;
            }
            const host = parsed.protocol === 'file:' && parsed.host ? `//${parsed.host}` : '';
            return readPathLocation(`${host}${parsed.pathname}${parsed.hash}`, true);
        } catch {
            return null;
        }
    }

    return readPathLocation(trimmed, false);
}

export function resolveWorkspaceFileReference(params: Readonly<{
    url: string;
    workspacePath: string | null | undefined;
}>): ResolvedWorkspaceFileReference | null {
    const parsed = readUrlLocation(params.url);
    if (!parsed) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(parsed.path) && !/^[a-z]:[\\/]/i.test(parsed.path)) return null;
    const normalizedCandidate = normalizeLocalPathForComparison(parsed.path);
    if (!normalizedCandidate || /[\u0000-\u001f\u007f]/.test(normalizedCandidate)) return null;

    const workspacePath = typeof params.workspacePath === 'string' ? normalizeLocalPathForComparison(params.workspacePath) : null;

    if (!isAbsoluteLocalPath(normalizedCandidate)) {
        const relative = normalizeRelativePath(normalizedCandidate);
        if (isSafeWorkspaceRelativePath(relative)) return withOptionalAnchor(relative, parsed);
        if (!workspacePath || !isAbsoluteLocalPath(workspacePath) || relative.startsWith('~')) return null;
        // Keep resolution at the machine boundary, including its platform and container mapping.
        const absolute = `${workspacePath.replace(/\/$/, '')}/${relative}`;
        return isSessionFilePath(absolute) ? withOptionalAnchor(absolute, parsed) : null;
    }

    if (!isSessionFilePath(normalizedCandidate)) return null;
    const relative = workspacePath ? resolvePathRelativeToRoot({ path: normalizedCandidate, root: workspacePath }) : null;
    if (relative !== null && isSafeWorkspaceRelativePath(relative)) return withOptionalAnchor(relative, parsed);
    return withOptionalAnchor(normalizedCandidate, parsed);
}
