import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRenderableSharedMetadata } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { selectSessionDisplayNameSource, storage } from '@/sync/domains/state/storage';
import { resolveServerIdForSessionIdFromLocalState } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { getSessionName, getSessionWorkContextParts, readSessionPlace } from '@/utils/sessions/sessionUtils';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { ensureAccessibleSessionListReferenceRowsForHome } from '@/sync/domains/session/listing/sessionListReferenceSource';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { t } from '@/text';
import { ALL_SESSIONS_RECORDING_VISIBLE, type SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';

/**
 * The `@session` picker's candidate source (D-7).
 *
 * The canonical session-list row projection already scopes renderables by server.
 * This is a narrow, imperative projection over that owner: it never reads a whole
 * Session record, transcript, thinking state, or presence. A candidate is a display
 * row, the opaque same-server session identity the structured-input writer persists,
 * and the exact Agent identity plus machine/server scope its machine-qualified Agent
 * mark resolves against.
 */
export type ComposerSessionSuggestionItem = Readonly<{
    id: string;
    title: string;
    workspaceLabel: string | null;
    agentLabel: string | null;
    /**
     * The session's exact declared Agent identity, or `null` when it declares none.
     *
     * The canonical Session presentation reader interprets the active metadata layout:
     * legacy owner metadata retains its supported Agent identity resolution, while
     * layout-v1 reads the strict shared Agent presentation envelope. The resulting exact
     * identity is carried to the machine-scoped catalog, which resolves the mark or uses
     * its neutral fallback.
     */
    agentId: string | null;
    /** The machine the session runs on, for machine-qualified catalog marks. */
    machineId: string | null;
    /** The exact server scope this row was projected for. */
    serverId: string;
    /** Public list recency, separate from the persisted reference's title. */
    lastActivityAt?: number | null;
    updatedAt: number;
    active: boolean;
}>;

export type ComposerSessionSuggestionDisplay = Omit<ComposerSessionSuggestionItem, 'updatedAt' | 'active'>;

/**
 * Display facts for an already-admitted exact-Home reference. This does not discover or admit
 * candidates: a Discussion's current roster may include a hidden model Session or a Session
 * absent from this device's cache. Missing display facts leave that membership intact.
 */
export function readComposerSessionSuggestionDisplay(address: Readonly<{
    sessionId: string; serverId: string;
}>): ComposerSessionSuggestionDisplay | null {
    const state = storage.getState();
    const source = selectSessionDisplayNameSource(state, address.sessionId, address.serverId);
    if (!source) return null;
    // The title selector admitted this exact Home's row or hydrated record.
    const session = readSessionListRowForServerId(state.sessionListRowsByServerId, address.serverId, address.sessionId)
        ?? state.sessions[address.sessionId];
    const context = getSessionWorkContextParts(source, address.serverId);
    return {
        id: address.sessionId,
        title: sessionDisplayTitle(source) ?? t('session.untitled'),
        workspaceLabel: context.locationLabel,
        agentLabel: context.agentLabel,
        agentId: context.agentId,
        machineId: context.machineId,
        serverId: address.serverId,
        lastActivityAt: session ? resolveSessionListRenderableMeaningfulActivityAt(session) : null,
    };
}

/**
 * The current server resolver owns the ways a session acquires its scope. The
 * session-row map is then the one candidate source: selecting a row from another
 * server would make the relative `session:<id>` reference ambiguous.
 */
export type ComposerSessionSuggestionState = Readonly<
    Parameters<typeof resolveServerIdForSessionIdFromLocalState>[0]
    & {
        sessionListRowsByServerId?: Readonly<
            Record<string, Readonly<Record<string, SessionListRenderableSession>> | null | undefined>
        > | null | undefined;
    }
>;

/**
 * What the `@session` picker is scoped by.
 *
 * - `serverId` — the Home the host opened or will spawn on. If absent, use the Session's
 *   known Home.
 * - `currentSessionId` — the session doing the referencing, excluded from the results. `null`
 *   when there is none, which excludes nothing: a message composed before its session exists
 *   has nothing to exclude. That is the honest answer, not a degraded one, and it replaces
 *   the `'__new_session__'` sentinel that used to fake a session for this call.
 */
export type ComposerSessionSuggestionScope = Readonly<{
    serverId: string | null;
    currentSessionId: string | null;
    /** A carried Session needs one live row, not a sorted picker catalog per pointer frame. */
    candidateSessionId?: string;
}>;

/** How many id characters the display token carries to disambiguate duplicate titles. */
export const COMPOSER_SESSION_TOKEN_ID_TAIL_LENGTH = 6;

const MAX_SESSION_TOKEN_SLUG_CHARS = 32;

function normalizeTrimmed(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function projectSession(
    session: SessionListRenderableSession,
    serverId: string,
): ComposerSessionSuggestionItem {
    const metadata = session.metadata ?? null;
    const flavor = normalizeTrimmed(metadata?.flavor);
    return {
        id: session.id,
        title: getSessionName(session, serverId),
        workspaceLabel: readSessionPlace(session, serverId),
        agentLabel: flavor,
        // Layout-specific identity interpretation belongs to the shared Session
        // presentation reader. In particular, layout-v1 reads only the strict
        // shared Agent presentation envelope rather than owner-only flavor data.
        agentId: readSessionPresentationAgentId({ metadataLayoutVersion: session.metadataLayoutVersion,
            metadata: readSessionListRenderableSharedMetadata(session) }),
        machineId: normalizeTrimmed(metadata?.machineId),
        serverId,
        lastActivityAt: resolveSessionListRenderableMeaningfulActivityAt(session),
        updatedAt: typeof session.updatedAt === 'number' ? session.updatedAt : 0,
        active: session.active === true,
    };
}

/**
 * Same-server only (D-8): provider dispatch authenticates as the composing
 * session and receives no server override. The current session is excluded
 * because a message cannot usefully reference itself. Archived and hidden system
 * sessions are not user-facing candidates; inactive sessions remain referenceable.
 */
type SortedEligibleSessionRow = Readonly<{
    id: string;
    updatedAt: number;
    session: SessionListRenderableSession;
}>;

// Pure sort cache keyed on the immutable per-server rows record from storage.
// Holds only raw row eligibility & ordering (id, updatedAt, archivedAt, userFacing);
// display names, machine paths, and recording privacy stay live per query.
const sortedEligibleRowsByServerRecord = new WeakMap<object, readonly SortedEligibleSessionRow[]>();

function readSortedEligibleSessionRows(
    rows: Readonly<Record<string, SessionListRenderableSession>>,
): readonly SortedEligibleSessionRow[] {
    const cached = sortedEligibleRowsByServerRecord.get(rows);
    if (cached !== undefined) return cached;
    const seen = new Set<string>();
    const eligible: SortedEligibleSessionRow[] = [];
    for (const key in rows) {
        if (!Object.hasOwn(rows, key)) continue;
        const session = rows[key];
        if (!session) continue;
        const id = normalizeTrimmed(session.id);
        if (!id || seen.has(id)) continue;
        if (session.archivedAt != null || !isUserFacingSession(session)) continue;
        seen.add(id);
        eligible.push({
            id,
            updatedAt: typeof session.updatedAt === 'number' ? session.updatedAt : 0,
            session,
        });
    }
    eligible.sort((left, right) => (right.updatedAt - left.updatedAt) || left.id.localeCompare(right.id));
    sortedEligibleRowsByServerRecord.set(rows, eligible);
    return eligible;
}

function resolveComposerSessionSuggestionServerId(
    state: ComposerSessionSuggestionState,
    scope: ComposerSessionSuggestionScope,
): string | null {
    if (scope.serverId?.trim()) return scope.serverId.trim();
    const sessionId = normalizeTrimmed(scope.currentSessionId);
    return sessionId ? resolveServerIdForSessionIdFromLocalState(state, sessionId) : null;
}

export function projectComposerSessionSuggestionItems(
    state: ComposerSessionSuggestionState,
    scope: ComposerSessionSuggestionScope,
    isSessionVisible: SessionRecordingVisibility = ALL_SESSIONS_RECORDING_VISIBLE,
    options?: Readonly<{
        limit?: number;
        matches?: (item: ComposerSessionSuggestionItem) => boolean;
    }>,
): readonly ComposerSessionSuggestionItem[] {
    const currentSessionId = normalizeTrimmed(scope.currentSessionId);

    const serverId = resolveComposerSessionSuggestionServerId(state, scope);
    if (!serverId) return [];

    const rows = state.sessionListRowsByServerId?.[serverId];
    if (!rows || typeof rows !== 'object') return [];

    const limit = options?.limit;
    const matches = options?.matches;
    const candidateSessionId = normalizeTrimmed(scope.candidateSessionId);
    if (candidateSessionId) {
        const session = rows[candidateSessionId];
        if (!session) return [];
        const id = normalizeTrimmed(session.id);
        if (!id || id === currentSessionId || id !== candidateSessionId) return [];
        if (session.archivedAt != null || !isUserFacingSession(session)) return [];
        if (!isSessionVisible({ sessionId: id, serverId })) return [];
        const projected = projectSession(session, serverId);
        return matches && !matches(projected) ? [] : [projected];
    }

    const sortedRows = readSortedEligibleSessionRows(rows);
    const projected: ComposerSessionSuggestionItem[] = [];
    for (let i = 0; i < sortedRows.length; i += 1) {
        if (limit !== undefined && projected.length >= limit) break;
        const entry = sortedRows[i]!;
        if (entry.id === currentSessionId) continue;
        if (!isSessionVisible({ sessionId: entry.id, serverId })) continue;
        const item = projectSession(entry.session, serverId);
        if (matches && !matches(item)) continue;
        projected.push(item);
    }

    return projected;
}

export function readComposerSessionSuggestionItems(
    scope: ComposerSessionSuggestionScope,
    isSessionVisible: SessionRecordingVisibility,
    options?: Readonly<{
        limit?: number;
        matches?: (item: ComposerSessionSuggestionItem) => boolean;
    }>,
): readonly ComposerSessionSuggestionItem[] {
    const state = storage.getState();
    return projectComposerSessionSuggestionItems(
        {
            sessions: state.sessions,
            sessionListIndexByServerId: state.sessionListIndexByServerId,
            sessionListRowsByServerId: state.sessionListRowsByServerId,
        },
        scope,
        isSessionVisible,
        options,
    );
}

/** Search the loaded rows, bootstrapping the first page when there are no other eligible rows. */
export async function searchComposerSessionSuggestionItems(
    scope: ComposerSessionSuggestionScope,
    isSessionVisible: SessionRecordingVisibility,
    options: Readonly<{
        limit: number;
        matches: (item: ComposerSessionSuggestionItem) => boolean;
        signal?: AbortSignal;
    }>,
): Promise<readonly ComposerSessionSuggestionItem[]> {
    const serverId = resolveComposerSessionSuggestionServerId(storage.getState(), scope);
    if (!serverId) return [];
    const exactScope = { ...scope, serverId };
    const localMatches = readComposerSessionSuggestionItems(exactScope, isSessionVisible, options);
    if (localMatches.length > 0
        || readComposerSessionSuggestionItems(exactScope, isSessionVisible, { limit: 1 }).length > 0) {
        return localMatches;
    }

    if (!await ensureAccessibleSessionListReferenceRowsForHome(serverId, options.signal)) return [];
    return readComposerSessionSuggestionItems(exactScope, isSessionVisible, options);
}

/**
 * The display half of the token is `<slug>-<idTail>`. The full session id is
 * durable identity; the title-derived slug is advisory and changes on rename.
 */
export function buildComposerSessionTokenSlug(
    item: Pick<ComposerSessionSuggestionItem, 'id' | 'title'>,
): string {
    const slug = item.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_SESSION_TOKEN_SLUG_CHARS)
        .replace(/-+$/g, '');
    const idTail = item.id.slice(-COMPOSER_SESSION_TOKEN_ID_TAIL_LENGTH);
    return `${slug.length > 0 ? slug : 'session'}-${idTail}`;
}
