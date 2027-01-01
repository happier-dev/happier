import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { ManagedWorkspaceAddressV2Schema, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ReviewCommentCreateRequestV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { isLineContentHash } from '@/utils/text/lineContentHash';
import { resolveProjectCockpitRouteFromPathname, resolveProjectRoutePathForSurface } from '@/components/workspaceCockpit/project/projectCockpitState';
import { WorkspaceFileOpenInputSchema, type WorkspaceFileOpenInput } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { fileChangesComparisonOfScope } from '@/components/workspaces/files/file/changes/fileChangesScope';
import { serializeScmReviewTarget } from './scmReviewTargetUrl';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';

type ExpoLocalSearchParams = Readonly<Record<string, unknown>>;

export type FileTargetAnchor = ReviewCommentAnchor;
export const FILE_TARGET_ANCHOR_PARAM_KEYS = ['source', 'anchor', 'line', 'startLine', 'endLine', 'side', 'oldLine', 'newLine', 'lineHash', 'startLineHash', 'endLineHash', 'selectedTextHash'] as const;

export type SearchFileTarget = Readonly<{
    path: string;
    rootPath?: string;
    anchor?: FileTargetAnchor;
    anchorSource?: ReviewCommentSource;
    column?: number;
    sessionId?: string;
    serverId?: string;
    workspaceRefId?: string;
}>;

function firstString(value: unknown): string | null {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    return null;
}

export type WorkspaceFileLinkView = Readonly<Pick<WorkspaceFileOpenInput, 'view' | 'viewer' | 'blame' | 'rootPath' | 'filePosition'> & { openAs?: 'preview' | 'pinned'; blameRequest?: string }>;

export type CapturedFileReviewContext = Readonly<{ reviewId: string; roundOrdinal: number }>;

export function readCapturedFileReviewContext(params: Readonly<Record<string, unknown>>): CapturedFileReviewContext | undefined {
    const reviewId = ReviewCommentCreateRequestV1Schema.shape.reviewId.safeParse(firstString(params.reviewId));
    const roundOrdinal = ReviewCommentCreateRequestV1Schema.shape.roundOrdinal.safeParse(Number(firstString(params.reviewRound)));
    return reviewId.success && typeof reviewId.data === 'string' && roundOrdinal.success && typeof roundOrdinal.data === 'number'
        ? { reviewId: reviewId.data, roundOrdinal: roundOrdinal.data } : undefined;
}

export type CapturedWorkspaceFileTarget = Readonly<{
    scope: WorkspaceScopeBase;
    path: string;
    comparison: SessionScmReviewComparison;
    comparisonSessionId?: string;
    review?: CapturedFileReviewContext;
}>;

/** Machine-owned evidence has a File page even when no Session or Project owns the checkout. */
export function buildCapturedWorkspaceFileLink(input: CapturedWorkspaceFileTarget): string {
    const query = new URLSearchParams({ serverId: input.scope.serverId, machineId: input.scope.machineId,
        rootPath: input.scope.rootPath, path: input.path, fileView: 'changes',
        ...(input.scope.workspace ? { managedWorkspace: JSON.stringify(input.scope.workspace) } : {}),
        ...serializeScmReviewTarget({ comparison: input.comparison, evidenceSessionId: input.comparisonSessionId }),
        ...(input.review ? { reviewId: input.review.reviewId, reviewRound: String(input.review.roundOrdinal) } : {}) });
    return `/files/captured?${query}`;
}

export function readCapturedFileWorkspace(value: unknown): Extract<WorkspaceAddressV2, { kind: 'managed' }> | undefined {
    const encoded = firstString(value);
    if (!encoded) return undefined;
    try {
        return ManagedWorkspaceAddressV2Schema.safeParse(JSON.parse(encoded)).data;
    } catch {
        return undefined;
    }
}

export function readFilePositionParam(value: unknown): WorkspaceFileOpenInput['filePosition'] {
    const encoded = firstString(value);
    if (!encoded) return undefined;
    try {
        const parsed = WorkspaceFileOpenInputSchema.shape.filePosition.safeParse(JSON.parse(encoded));
        return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
}

/** URL launch fields share the Action's view validator; unknown intent stays absent. */
export function readWorkspaceFileLinkView(params: unknown): WorkspaceFileLinkView {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
    const record = params as ExpoLocalSearchParams;
    const mode = WorkspaceFileOpenInputSchema.shape.view.safeParse(firstString(record.fileView) ?? undefined);
    const viewer = WorkspaceFileOpenInputSchema.shape.viewer.safeParse(firstString(record.fileViewer) ?? undefined);
    const blame = typeof record.blame === 'boolean' ? record.blame : firstString(record.blame);
    const openAs = firstString(record.fileOpenAs);
    const blameRequest = firstString(record.blameRequest);
    const filePosition = readFilePositionParam(record.filePosition);
    const rootPath = WorkspaceFileOpenInputSchema.shape.rootPath.safeParse(firstString(record.rootPath) ?? undefined);
    return {
        ...(rootPath.success && rootPath.data ? { rootPath: rootPath.data } : {}),
        ...(filePosition ? { filePosition } : {}),
        ...(mode.success && mode.data ? { view: mode.data } : {}),
        ...(viewer.success && viewer.data ? { viewer: viewer.data } : {}),
        ...(typeof blame === 'boolean' ? { blame } : blame === '1' || blame === '0' ? { blame: blame === '1' } : {}),
        ...(blameRequest ? { blameRequest } : {}),
        ...(openAs === 'preview' || openAs === 'pinned' ? { openAs } : {}),
    };
}

function parseOptionalInt(value: string | null): number | null {
    if (!value || !/^\d+$/.test(value)) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
}

function getAnchorStartLine(anchor: ReviewCommentAnchor): number {
    if (anchor.kind === 'line') return anchor.line;
    return anchor.startLine;
}

export function buildSessionFileDeepLink(params: {
    sessionId: string;
    serverId?: string | null;
    filePath: string;
    source?: ReviewCommentSource;
    anchor?: ReviewCommentAnchor;
}): string {
    const base = `/session/${encodeURIComponent(params.sessionId)}/file?path=${encodeURIComponent(params.filePath)}${params.serverId ? `&serverId=${encodeURIComponent(params.serverId)}` : ''}`;
    if (!params.anchor || !params.source) return base;
    const parts = Object.entries(serializeFileTargetAnchor(params.anchor, params.source))
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);
    return `${base}&${parts.join('&')}`;
}

/** Canonical file links address the retained File page in either workspace host. */
export function buildWorkspaceFileLink(input: WorkspaceFileOpenInput): string {
    const extra: Record<string, string> = {
        ...(input.rootPath ? { rootPath: input.rootPath } : {}),
        ...(input.changesScope ? serializeScmReviewTarget({ comparison: fileChangesComparisonOfScope(input.changesScope) }) : {}),
        ...(input.view ? { fileView: input.view } : {}),
        ...(input.viewer ? { fileViewer: input.viewer } : {}),
        ...(input.filePosition ? { filePosition: JSON.stringify(input.filePosition) } : {}),
        ...(input.blame === undefined ? {} : { blame: input.blame ? '1' : '0' }),
    };
    const source = input.anchorSource ?? (input.anchor?.kind === 'diffLine' ? 'diff' : 'file');
    if (input.target.kind === 'session') {
        const legacy = buildSessionFileDeepLink({ sessionId: input.target.sessionId, serverId: input.target.serverId,
            filePath: input.path, anchor: input.anchor, source });
        const query = new URLSearchParams(legacy.slice(legacy.indexOf('?') + 1));
        query.set('right', 'files');
        query.set('details', 'file');
        for (const [key, value] of Object.entries(extra)) query.set(key, value);
        return `/session/${encodeURIComponent(input.target.sessionId)}?${query}`;
    }
    return resolveProjectRoutePathForSurface({ workspaceRefId: input.target.workspaceRefId,
        serverId: input.target.serverId, surface: 'code', rawActiveRootPath: input.target.rootPath ?? input.rootPath,
        // The file keeps this checkout when the page selects another; admission drops the Project's own folder.
        routeParams: { initialFile: input.path, ...(input.target.rootPath ? { rootPath: input.target.rootPath } : {}), ...(input.anchor ? serializeFileTargetAnchor(input.anchor, source) : {}), ...extra },
    });
}

/** All file routes use the standalone file link's anchor vocabulary. */
export function serializeFileTargetAnchor(anchor: FileTargetAnchor, source: ReviewCommentSource = anchor.kind === 'diffLine' ? 'diff' : 'file'): Record<string, string> {
    const out: Record<string, string> = { source, anchor: anchor.kind, startLine: String(getAnchorStartLine(anchor)) };
    if (anchor.kind === 'diffLine') {
        out.side = anchor.side;
        if (typeof anchor.oldLine === 'number') out.oldLine = String(anchor.oldLine);
        if (typeof anchor.newLine === 'number') out.newLine = String(anchor.newLine);
    }
    if (anchor.kind === 'line' && anchor.side) out.side = anchor.side;
    if ((anchor.kind === 'fileLine' || anchor.kind === 'diffLine' || anchor.kind === 'line') && anchor.lineHash) out.lineHash = anchor.lineHash;
    if (anchor.kind === 'range') {
        out.endLine = String(anchor.endLine);
        if (anchor.side) out.side = anchor.side;
        if (anchor.startLineHash) out.startLineHash = anchor.startLineHash;
        if (anchor.endLineHash) out.endLineHash = anchor.endLineHash;
        if (anchor.selectedTextHash) out.selectedTextHash = anchor.selectedTextHash;
    }
    return out;
}

/** Search grammar only: a final positive line, with an optional positive column. */
export function parseSearchFileTarget(query: string): SearchFileTarget | null {
    const value = query.trim();
    if (!value) return null;
    try {
        const url = new URL(value, 'https://happier.invalid');
        const session = /^\/session\/([^/]+)(?:\/file)?$/.exec(url.pathname);
        const project = resolveProjectCockpitRouteFromPathname(url.pathname);
        const path = url.searchParams.get(session ? 'path' : 'initialFile');
        if (((session && (url.pathname.endsWith('/file') || url.searchParams.get('details') === 'file')) || project) && path) {
            const parsed = parseSessionFileDeepLinkAnchor({ ...Object.fromEntries(url.searchParams), path });
            const serverId = url.searchParams.get('serverId');
            const { rootPath: explicitRootPath } = readWorkspaceFileLinkView(Object.fromEntries(url.searchParams));
            const rootPath = explicitRootPath ?? (project ? readWorkspacePathSpellingV1(url.searchParams.get('activeRootPath')) : null);
            return { path, ...(parsed ? { anchor: parsed.anchor } : {}),
                ...(rootPath ? { rootPath } : {}),
                ...(parsed?.source === 'diff' ? { anchorSource: parsed.source } : {}),
                ...(session ? { sessionId: decodeURIComponent(session[1]) } : {}),
                ...(project ? { workspaceRefId: project.workspaceRefId } : {}),
                ...(serverId ? { serverId } : {}) };
        }
    } catch { /* Ordinary filesystem paths are not URLs. */ }
    const driveLength = /^[a-zA-Z]:[\\/]/.test(value) ? 2 : 0;
    const suffix = /:(\d+)(?::(\d+))?$/.exec(value.slice(driveLength));
    if (!suffix || suffix.index === 0) return null;
    const path = value.slice(0, driveLength + suffix.index);
    if (/^[a-z]$/i.test(path) || path.endsWith(':')) return null;
    const line = parseOptionalInt(suffix[1]);
    const column = suffix[2] === undefined ? null : parseOptionalInt(suffix[2]);
    if (!line || line <= 0 || (suffix[2] !== undefined && (!column || column <= 0))) return null;
    return { path, anchor: { kind: 'fileLine', startLine: line }, ...(column ? { column } : {}) };
}

/** Validate typed resources through the route parser instead of trusting renderer casts. */
export function readFileTargetAnchorResource(resource: unknown): ReturnType<typeof parseSessionFileDeepLinkAnchor> {
    if (!resource || typeof resource !== 'object') return null;
    const record = resource as Record<string, unknown>;
    const legacy = record.deepLinkAnchor;
    const value = legacy && typeof legacy === 'object' ? legacy as Record<string, unknown> : record;
    const anchor = value.anchor;
    if (!anchor || typeof anchor !== 'object') return null;
    const candidate = anchor as Record<string, unknown>;
    const params: Record<string, unknown> = {
        path: typeof record.path === 'string' ? record.path : '', source: value.source ?? record.anchorSource ?? (candidate.kind === 'diffLine' ? 'diff' : 'file'),
        anchor: candidate.kind, startLine: String(candidate.kind === 'line' ? candidate.line : candidate.startLine),
    };
    for (const key of FILE_TARGET_ANCHOR_PARAM_KEYS) {
        if (key !== 'source' && key !== 'anchor' && key !== 'startLine' && candidate[key] != null) params[key] = String(candidate[key]);
    }
    return parseSessionFileDeepLinkAnchor(params);
}

export function parseSessionFileDeepLinkAnchor(params: ExpoLocalSearchParams): {
    source: ReviewCommentSource;
    anchor: ReviewCommentAnchor;
} | null {
    const sourceRaw = firstString(params.source);
    const anchorKind = firstString(params.anchor);
    const startLine = anchorKind === 'line' ? parseOptionalInt(firstString(params.line)) ?? parseOptionalInt(firstString(params.startLine))
        : parseOptionalInt(firstString(params.startLine));
    if (!sourceRaw || (sourceRaw !== 'file' && sourceRaw !== 'diff')) return null;
    if (!anchorKind || !startLine || startLine <= 0) return null;

    const source: ReviewCommentSource = sourceRaw;
    const filePath = firstString(params.path) ?? '';
    const lineHashRaw = firstString(params.lineHash);
    const lineHash = isLineContentHash(lineHashRaw) ? lineHashRaw : undefined;

    if (anchorKind === 'fileLine') {
        return { source, anchor: { kind: 'fileLine', startLine, lineHash } };
    }

    if (anchorKind === 'diffLine') {
        const sideRaw = firstString(params.side);
        if (sideRaw !== 'before' && sideRaw !== 'after') return null;
        const oldLine = parseOptionalInt(firstString(params.oldLine));
        const newLine = parseOptionalInt(firstString(params.newLine));
        return {
            source,
            anchor: {
                kind: 'diffLine',
                startLine,
                side: sideRaw,
                oldLine,
                newLine,
                lineHash,
            },
        };
    }

    if (anchorKind === 'line') {
        const sideRaw = firstString(params.side);
        const side = sideRaw === 'before' || sideRaw === 'after' ? sideRaw : undefined;
        return { source, anchor: { kind: 'line', filePath, line: startLine, ...(side ? { side } : {}), ...(lineHash ? { lineHash } : {}) } };
    }

    if (anchorKind === 'range') {
        const endLine = parseOptionalInt(firstString(params.endLine));
        if (!endLine || endLine < startLine) return null;
        const sideRaw = firstString(params.side);
        const side = sideRaw === 'before' || sideRaw === 'after' ? sideRaw : undefined;
        const startLineHashRaw = firstString(params.startLineHash);
        const endLineHashRaw = firstString(params.endLineHash);
        const selectedTextHashRaw = firstString(params.selectedTextHash);
        const startLineHash = isLineContentHash(startLineHashRaw) ? startLineHashRaw : undefined;
        const endLineHash = isLineContentHash(endLineHashRaw) ? endLineHashRaw : undefined;
        const selectedTextHash = isLineContentHash(selectedTextHashRaw) ? selectedTextHashRaw : undefined;
        return {
            source,
            anchor: {
                kind: 'range',
                filePath,
                startLine,
                endLine,
                ...(side ? { side } : {}),
                ...(startLineHash ? { startLineHash } : {}),
                ...(endLineHash ? { endLineHash } : {}),
                ...(selectedTextHash ? { selectedTextHash } : {}),
            },
        };
    }

    return null;
}
