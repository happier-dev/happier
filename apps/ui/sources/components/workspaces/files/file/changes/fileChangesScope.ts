import { FileChangesScopeSchema, type FileChangesScope } from '@happier-dev/protocol/scm';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';

export function fileChangesScopeOfComparison(comparison: unknown): FileChangesScope | null {
    if (!comparison || typeof comparison !== 'object' || Array.isArray(comparison)) return null;
    const source = comparison as Record<string, unknown>;
    if (source.kind === 'turnCheckpoint') return readFileChangesScope({ kind: 'turn', turnId: source.turnId });
    return source.kind === 'session' || source.kind === 'workingTree' ? readFileChangesScope(source) : null;
}

export function fileChangesComparisonOfScope(scope: FileChangesScope): SessionScmReviewComparison {
    return scope.kind === 'turn' ? { kind: 'turnCheckpoint', turnId: scope.turnId } : { kind: scope.kind };
}

/** Tolerant persisted-state reader; Action input admission remains strict at its schema. */
export function readFileChangesScope(value: unknown): FileChangesScope | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const parsed = FileChangesScopeSchema.safeParse(record.kind === 'turn'
        ? { kind: record.kind, turnId: record.turnId } : { kind: record.kind });
    return parsed.success ? parsed.data : null;
}

function areFileChangesScopesEqual(left: FileChangesScope, right: FileChangesScope): boolean {
    if (left.kind !== right.kind) return false;
    return left.kind !== 'turn' || (right.kind === 'turn' && left.turnId === right.turnId);
}

/** One selection policy for UI scope, live-diff admission and captured evidence. */
export function resolveFileChangesScope(input: Readonly<{
    storedScope?: unknown;
    initialChanges?: SessionScmReviewComparison;
    sessionId?: string | null;
    latestTurnId?: string | null;
    readOnly?: boolean;
    implicitWorkingTree?: boolean;
}>) {
    const stored = input.readOnly ? null : readFileChangesScope(input.storedScope);
    const openingScope = fileChangesScopeOfComparison(input.initialChanges);
    const hasImplicitSession = Boolean(input.sessionId) && !stored && !input.initialChanges && !input.readOnly;
    const current = stored ?? openingScope
        ?? { kind: input.sessionId && !(hasImplicitSession && input.implicitWorkingTree) ? 'session' as const : 'workingTree' as const };
    const selector = input.readOnly && input.initialChanges ? input.initialChanges : openingScope && areFileChangesScopesEqual(openingScope, current)
        ? input.initialChanges! : fileChangesComparisonOfScope(current);
    const turnId = current.kind === 'turn' ? current.turnId
        : openingScope?.kind === 'turn' ? openingScope.turnId : input.latestTurnId ?? null;
    const capture = current.kind !== 'workingTree' || Boolean(selector.comparisonId);
    return { current, selector, capture, implicitSession: hasImplicitSession && current.kind === 'session', readOnly: input.readOnly === true || (current.kind === 'workingTree' && capture), turnId };
}
