import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import {
    isAbsoluteLocalPath,
    normalizeLocalPathForComparison,
    normalizeRelativeLocalPath,
    normalizeAbsoluteLocalPath,
    resolvePathRelativeToRoot,
} from '@/utils/path/resolvePathRelativeToRoot';
import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import type { MarkdownImageSource } from '@happier-dev/plugin-ui/components';
import { hasRenderedTextPreview, resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';

export type WorkspaceFileReferenceAnchor = Extract<ReviewCommentAnchor, { kind: 'line' | 'range' }>;

export type ResolvedWorkspaceFileReference = Readonly<{
    filePath: string;
    anchor?: WorkspaceFileReferenceAnchor;
    line?: number;
    endLine?: number;
    column?: number;
}>;

const SANDBOX_ARTIFACT_ROOT = '/mnt/data/';

function normalizeRelativePath(value: string): string {
    return normalizeRelativeLocalPath(value.trim());
}

function splitLineSuffix(value: string, urlHash?: string): Readonly<{
    path: string;
    line?: number;
    endLine?: number;
    column?: number;
}> {
    // URL input supplies its authored fragment separately from the path.
    const hashIndex = urlHash === undefined ? value.lastIndexOf('#') : -1;
    const hash = urlHash ?? (hashIndex < 0 ? '' : value.slice(hashIndex));
    const hashPath = hashIndex < 0 ? value : value.slice(0, hashIndex);
    const hashMatch = /^#L([1-9]\d*)(?:-L?([1-9]\d*))?$/i.exec(hash);
    if (hashPath && hashMatch?.[1]) {
        const line = Number.parseInt(hashMatch[1], 10);
        const endLine = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : undefined;
        if (!Number.isSafeInteger(line) || line <= 0) return { path: value };
        if (typeof endLine === 'number') {
            if (!Number.isSafeInteger(endLine) || endLine < line) return { path: value };
            return { path: hashPath, line, endLine };
        }
        return { path: hashPath, line };
    }

    if (urlHash) return { path: value };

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

const drivePathPrefix = /^[a-z]:[\\/]/i;
const pathSeparator = /[\\/]/;

function hasNonFilePathScheme(path: string): boolean {
    return /^[a-z][a-z\d+.-]*:/i.test(path) && !drivePathPrefix.test(path);
}

/** Authored links may name files without extensions or line numbers. */
export function isWorkspaceFileLinkTarget(value: string, allowUnqualifiedPath: boolean): boolean {
    if (hasNonFilePathScheme(value)) {
        return allowUnqualifiedPath && (readSandboxArtifactLocation(value) !== null || readInlineCodeWorkspaceFileReference(value) !== null);
    }
    return pathSeparator.test(value) || allowUnqualifiedPath && (
        value.startsWith('#') || resolveWorkspaceFileReference({ url: value, workspacePath: null }) !== null
    );
}

/** Recognize a file reference in literal inline code without consulting the Machine. */
export function readInlineCodeWorkspaceFileReference(text: string): string | null {
    if (!text || /[\s\u0000-\u001F\u007F?<>]/.test(text) || /^(?:www\.|\/\/)/i.test(text)
        || hasMarkdownPathCharacterReference(text)) return null;
    const { path, line } = splitLineSuffix(text);
    if (hasNonFilePathScheme(path)) return null;
    const pathWithoutDrive = drivePathPrefix.test(path) ? path.slice(2) : path;
    if (/[:#]/.test(pathWithoutDrive)) return null;
    const leaf = pathWithoutDrive.slice(Math.max(pathWithoutDrive.lastIndexOf('/'), pathWithoutDrive.lastIndexOf('\\')) + 1);
    if (!leaf || leaf === '.' || leaf === '..') return null;
    if (drivePathPrefix.test(path) || /^(?:\.{1,2}|~)?[\\/]/.test(path)) return text;
    const hasExtension = /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(leaf);
    return hasExtension && (pathSeparator.test(path) || line !== undefined) ? text : null;
}

function withOptionalAnchor(
    filePath: string,
    anchor: Readonly<{ line?: number; endLine?: number; column?: number }>,
): ResolvedWorkspaceFileReference {
    const normalizedAnchor: WorkspaceFileReferenceAnchor | undefined = typeof anchor.line === 'number'
        ? typeof anchor.endLine === 'number' && anchor.endLine > anchor.line
            ? { kind: 'range', filePath, startLine: anchor.line, endLine: anchor.endLine }
            : { kind: 'line', filePath, line: anchor.line }
        : undefined;

    return {
        filePath,
        ...(normalizedAnchor ? { anchor: normalizedAnchor } : {}),
        ...(typeof anchor.line === 'number' ? { line: anchor.line } : {}),
        ...(typeof anchor.endLine === 'number' ? { endLine: anchor.endLine } : {}),
        ...(typeof anchor.column === 'number' ? { column: anchor.column } : {}),
    };
}

type UrlLocation = ReturnType<typeof splitLineSuffix> & Readonly<{ sandboxArtifact?: true }>;

function readEncodedLocation(path: string, hash: string): UrlLocation {
    // Decode after parsing anchors so encoded colons stay in the filename.
    const location = splitLineSuffix(path, decodeURIComponent(hash));
    return { ...location, path: decodeURIComponent(location.path) };
}

function readSandboxArtifactLocation(url: string): UrlLocation | null {
    const sandbox = /^sandbox:\/{1,3}mnt\/data\/([^?#]+)(#[^?]*)?$/.exec(url);
    if (!sandbox) return null;
    try {
        const location = readEncodedLocation(sandbox[1], sandbox[2] ?? '');
        if (!isSafeWorkspaceRelativePath(location.path) || /[\u0000-\u001f\u007f]/.test(location.path)) return null;
        return { ...location, path: SANDBOX_ARTIFACT_ROOT + location.path, sandboxArtifact: true };
    } catch {
        return null;
    }
}

function readUrlLocation(rawUrl: string): UrlLocation | null {
    const trimmed = unquoteGitPath(String(rawUrl ?? '').trim());
    if (!trimmed) return null;
    if (trimmed.startsWith('sandbox:')) return readSandboxArtifactLocation(trimmed);

    if (/^file:\/\//i.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            const path = parsed.host ? `//${parsed.host}${parsed.pathname}` : parsed.pathname;
            return readEncodedLocation(path, parsed.hash);
        } catch {
            return null;
        }
    }

    // Markdown supplies the authored destination. HTTP links retain their URL
    // identity, including loopback links that open on the Session's Machine.
    if (/^https?:\/\//i.test(trimmed)) return null;

    const hashIndex = trimmed.indexOf('#');
    const path = (hashIndex < 0 ? trimmed : trimmed.slice(0, hashIndex)).replace(/\?.*$/, '');
    const hash = hashIndex < 0 ? '' : trimmed.slice(hashIndex);
    try {
        return readEncodedLocation(path, hash);
    } catch {
        return splitLineSuffix(path, hash);
    }
}

function unquoteGitPath(value: string): string {
    if (!value.startsWith('"') || !value.endsWith('"')) return value;
    return value.slice(1, -1).replace(/((?:\\[0-7]{3})+)|\\([\\"tnr])/g, (_match, encoded: string | undefined, escaped: string | undefined) => {
        if (encoded) return new TextDecoder().decode(Uint8Array.from(encoded.match(/[0-7]{3}/g)!.map(octal => Number.parseInt(octal, 8))));
        if (escaped === 't') return '\t';
        if (escaped === 'n') return '\n';
        if (escaped === 'r') return '\r';
        return escaped ?? '';
    });
}

export function isWorkspaceFileReferenceAnchorForFile(params: Readonly<{
    anchor: WorkspaceFileReferenceAnchor;
    filePath: string;
}>): boolean {
    const anchorPath = normalizeRelativePath(params.anchor.filePath);
    const filePath = normalizeRelativePath(params.filePath);
    return anchorPath === filePath;
}

export function buildWorkspaceFileReferenceAnchorKey(params: Readonly<{
    filePath: string;
    source: ReviewCommentSource;
    anchor: ReviewCommentAnchor;
}>): string {
    const { anchor, filePath, source } = params;
    if (anchor.kind === 'fileLine') {
        return `${filePath}:${source}:fileLine:${anchor.startLine}:${anchor.lineHash ?? ''}`;
    }
    if (anchor.kind === 'diffLine') {
        return `${filePath}:${source}:diffLine:${anchor.startLine}:${anchor.side}:${anchor.oldLine ?? ''}:${anchor.newLine ?? ''}:${anchor.lineHash ?? ''}`;
    }
    if (anchor.kind === 'line') {
        return `${anchor.filePath || filePath}:${source}:line:${anchor.line}:${anchor.side ?? ''}:${anchor.lineHash ?? ''}`;
    }
    return `${anchor.filePath || filePath}:${source}:range:${anchor.startLine}:${anchor.endLine}:${anchor.side ?? ''}:${anchor.startLineHash ?? ''}:${anchor.endLineHash ?? ''}`;
}

/** Raw file identities retain filename bytes; URL interpretation belongs to the reference boundary below. */
export function resolveWorkspaceFilePath(params: Readonly<{
    path: string;
    workspacePath: string | null | undefined;
    allowOutsideWorkspace?: boolean;
}>): string | null {
    const path = params.path.replace(/\\/g, '/').replace(/^\/+([A-Za-z]:\/)/, '$1');
    const candidate = isAbsoluteLocalPath(path) ? path : normalizeRelativeLocalPath(path);
    if (!candidate || candidate.includes('\0') || candidate === '~' || candidate.startsWith('~/')) return null;
    if (!isAbsoluteLocalPath(candidate)) {
        if (isSafeWorkspaceRelativePath(candidate)) return candidate;
        const root = params.workspacePath?.replace(/\\/g, '/');
        // Keep dot segments until the session's agent root has been mapped onto its machine root.
        return params.allowOutsideWorkspace && root && isAbsoluteLocalPath(root)
            ? `${root.endsWith('/') ? root : `${root}/`}${candidate}` : null;
    }
    const relative = params.workspacePath
        ? resolvePathRelativeToRoot({ path: candidate, root: params.workspacePath, preservePathSpelling: true }) : null;
    if (relative !== null && isSafeWorkspaceRelativePath(relative)) return relative;
    return params.allowOutsideWorkspace ? candidate : null;
}

export function resolveWorkspaceFileReference(params: Readonly<{
    url: string;
    workspacePath: string | null | undefined;
    homeDir?: string;
    /** Transcript references may address another readable machine path; rendered documents stay contained. */
    allowOutsideWorkspace?: boolean;
}>): ResolvedWorkspaceFileReference | null {
    const location = readUrlLocation(params.url);
    if (!location?.path) return null;
    if (params.allowOutsideWorkspace && hasNonFilePathScheme(location.path)) return null;
    const parsed = { ...location, path: resolveAbsolutePath(location.path, params.homeDir) };
    const filePath = resolveWorkspaceFilePath({ path: parsed.path, workspacePath: params.workspacePath,
        allowOutsideWorkspace: params.allowOutsideWorkspace });
    return filePath === null ? null : withOptionalAnchor(filePath, parsed);
}

type WorkspaceMarkdownReferenceInput = Readonly<{
    destination: string;
    workspacePath: string | null | undefined;
    sourceFilePath: string;
}>;

/** Local Markdown paths use URI percent escapes, not renderer-dependent HTML entity decoding. */
export function hasMarkdownPathCharacterReference(value: string): boolean {
    return /&(?:#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*;)/i.test(value);
}


function resolveMarkdownLocalReference(input: WorkspaceMarkdownReferenceInput): ResolvedWorkspaceFileReference | null {
    const raw = input.destination.trim();
    if (hasMarkdownPathCharacterReference(raw)) return null;
    if (!raw || /^(?:data|javascript|vbscript|mailto):/i.test(raw)) return null;
    if ((raw.startsWith('//') || raw.startsWith('\\\\'))
        && resolvePathRelativeToRoot({ path: raw, root: input.workspacePath ?? '' }) === null) return null;
    const parsed = readUrlLocation(raw);
    const root = normalizeLocalPathForComparison(input.workspacePath ?? '');
    if (!parsed || !root) return null;
    const machineFileUrl = parsed.sandboxArtifact || /^file:\/\//i.test(raw);
    if (!machineFileUrl && /^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return null;
    const rootPrefix = root.endsWith('/') ? root : `${root}/`;
    const candidate = parsed.path.replace(/\\/g, '/');
    if (!candidate || candidate.includes('\0') || candidate.startsWith('~')) return null;
    const absolute = isAbsoluteLocalPath(candidate);
    let joined: string;
    if (machineFileUrl || /^[A-Za-z]:\//.test(candidate) || candidate.startsWith('//')) {
        joined = candidate;
    } else if (absolute) {
        // Existing absolute workspace paths retain their meaning; other slash-prefixed Markdown paths are root-relative.
        const contained = resolvePathRelativeToRoot({ path: candidate, root });
        joined = contained === null ? `${rootPrefix}${candidate.replace(/^\/+/, '')}` : candidate;
    } else {
        const source = resolveWorkspaceFilePath({ path: input.sourceFilePath, workspacePath: root });
        if (!source) return null;
        const directory = source.slice(0, Math.max(0, source.lastIndexOf('/')));
        joined = `${rootPrefix}${directory ? `${directory}/` : ''}${candidate}`;
    }
    const normalized = normalizeAbsoluteLocalPath(joined);
    const relative = resolvePathRelativeToRoot({ path: normalized, root, preservePathSpelling: true });
    if (!relative || !isSafeWorkspaceRelativePath(relative)) return null;
    return withOptionalAnchor(relative, parsed);
}

export function resolveWorkspaceMarkdownImage(input: WorkspaceMarkdownReferenceInput): MarkdownImageSource {
    const destination = input.destination.trim();
    if (/^https?:\/\//i.test(destination)) {
        try {
            const url = new URL(destination);
            if (url.protocol === 'http:' || url.protocol === 'https:') return { kind: 'remote', url: destination };
        } catch { /* Invalid URLs stay inert. */ }
        return { kind: 'blocked' };
    }
    if (/^(?:data|javascript|mailto|sandbox):/i.test(destination)) return { kind: 'blocked' };
    const resolved = resolveMarkdownLocalReference(input);
    return resolved ? { kind: 'workspace', path: resolved.filePath } : { kind: 'blocked' };
}

export type ResolvedWorkspaceMarkdownLink = Readonly<
    | { kind: 'anchor'; anchor: string }
    | { kind: 'external'; url: string }
    | { kind: 'markdown' | 'file'; path: string; line?: number; column?: number }
    | { kind: 'blocked' }
>;

export function resolveWorkspaceMarkdownLink(input: WorkspaceMarkdownReferenceInput): ResolvedWorkspaceMarkdownLink {
    const destination = input.destination.trim();
    if (destination.startsWith('#')) return { kind: 'anchor', anchor: destination.slice(1) };
    if (/^(?:https?:\/\/|mailto:)/i.test(destination)) return { kind: 'external', url: destination };
    const resolved = resolveMarkdownLocalReference(input);
    if (!resolved) return { kind: 'blocked' };
    return {
        kind: hasRenderedTextPreview(resolveFileViewerKind({ path: resolved.filePath }).kind) ? 'markdown' : 'file',
        path: resolved.filePath,
        ...(resolved.line ? { line: resolved.line } : {}),
        ...(resolved.column ? { column: resolved.column } : {}),
    };
}
