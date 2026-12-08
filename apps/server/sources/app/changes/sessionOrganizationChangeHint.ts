/**
 * Pin and attention-standing publications each coalesce on their own Account row,
 * so a later edit of another organization scope never replaces the Session ids they
 * name. Clients re-read exactly those Session rows instead of the whole list.
 */
export const SESSION_ORGANIZATION_ROW_CHANGE_ENTITY_IDS = {
    pins: 'session-organization-pins',
    attentionStandings: 'session-organization-attention-standings',
} as const;

const ROW_ENTITY_IDS: ReadonlySet<string> = new Set(Object.values(SESSION_ORGANIZATION_ROW_CHANGE_ENTITY_IDS));
const PREVIOUS_CURSOR_KEY = 'previousOrganizationCursor';

export function isSessionOrganizationRowChangeEntity(kind: string, entityId: string): boolean {
    return kind === 'account' && ROW_ENTITY_IDS.has(entityId);
}

/** CASE arm for the PostgreSQL point upsert: stamp the replaced row's cursor on the new hint. */
export function sessionOrganizationRowHintCaseSql(excluded: string, currentCursor: string): string {
    const entityIds = [...ROW_ENTITY_IDS].map(id => `'${id}'`).join(', ');
    return `WHEN ${excluded}."kind" = 'account' AND ${excluded}."entityId" IN (${entityIds})
                        AND jsonb_typeof(${excluded}."hint") = 'object'
                    THEN ${excluded}."hint" || jsonb_build_object('${PREVIOUS_CURSOR_KEY}', ${currentCursor})`;
}

/** Stored hint for the Prisma providers: the replaced row's cursor travels with the latest ids. */
export function stampSessionOrganizationRowHint(hint: unknown, previousCursor: number | undefined): unknown {
    if (previousCursor === undefined || !hint || typeof hint !== 'object' || Array.isArray(hint)) return hint;
    return { ...hint, [PREVIOUS_CURSOR_KEY]: previousCursor };
}

/**
 * Coalescing keeps only the latest write's Session ids. A reader that applied the
 * replaced row gets them exactly; an earlier reader gets the scope without ids,
 * which keeps its full Session-list refresh.
 */
export function projectSessionOrganizationRowChangeHint(hint: unknown, after: number): unknown {
    if (!hint || typeof hint !== 'object' || Array.isArray(hint) || !(PREVIOUS_CURSOR_KEY in hint)) return hint;
    const { [PREVIOUS_CURSOR_KEY]: previousCursor, ...latest } = hint as Record<string, unknown>;
    if (typeof previousCursor === 'number' && after >= previousCursor) return latest;
    const { sessionIds: _sessionIds, ...scope } = latest;
    return scope;
}
