import { isUserFacingSession } from './isUserFacingSession';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { didSessionListRenderableStructuralFieldsChange } from './sessionListRenderable';
import { resolveSessionListRenderableMeaningfulActivityAt } from './sessionListRenderableSorting';
export type SessionListIndexRebuildSettings = Readonly<{
    layoutV1?: 'projects' | 'recent_activity';
}>;

export function shouldRebuildSessionListIndexForRenderableChange(
    previous: SessionListRenderableSession | undefined,
    next: SessionListRenderableSession,
    settings?: SessionListIndexRebuildSettings | null,
): boolean {
    if (!previous || didSessionListRenderableStructuralFieldsChange(previous, next)) return true;
    if ((previous.archiving === true) !== (next.archiving === true)
        || isUserFacingSession(previous) !== isUserFacingSession(next)) return true;

    const previousActivityAt = resolveSessionListRenderableMeaningfulActivityAt(previous);
    const nextActivityAt = resolveSessionListRenderableMeaningfulActivityAt(next);
    if (previousActivityAt === nextActivityAt) {
        return false;
    }

    return settings?.layoutV1 === 'recent_activity';
}

export function shouldRebuildSessionListIndexForRowStateChange(
    previousRows: Readonly<Record<string, SessionListRenderableSession>> | null | undefined,
    nextRows: Readonly<Record<string, SessionListRenderableSession>> | null | undefined,
    settings?: SessionListIndexRebuildSettings | null,
    changedSessionIds?: ReadonlySet<string>,
): boolean {
    if (previousRows === nextRows) {
        return false;
    }
    if (!previousRows || !nextRows) {
        return previousRows !== nextRows;
    }

    const candidates = changedSessionIds ?? Object.keys(previousRows);
    if (Array.isArray(candidates) && candidates.length !== Object.keys(nextRows).length) return true;
    for (const sessionId of candidates) {
        const previous = previousRows[sessionId];
        const next = nextRows[sessionId];
        if (previous === next) continue;
        if (!next || shouldRebuildSessionListIndexForRenderableChange(previous, next, settings)) return true;
    }

    return false;
}
