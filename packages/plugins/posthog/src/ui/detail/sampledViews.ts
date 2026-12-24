/**
 * The three sampled-data views, as pure projections of one detail-instance sample.
 *
 * Occurrences, Stack Trace and Affected Sessions read the same rows. Keeping their
 * projections here — rather than inside three panels — is what makes "one loader, three
 * consumers" enforceable instead of aspirational: none of these functions can fetch,
 * cache, or hold anything, so a panel that wants different rows has to ask the
 * controller rather than quietly opening its own read.
 *
 * Affected Sessions is deliberately conservative: a sampled session id is not evidence
 * that a recording exists. When the configured instance resolves a same-origin PostHog
 * origin and environment route id, this projection constructs the safe same-origin
 * session URL so the reader can open it in PostHog without falsely claiming a recording
 * exists.
 */

import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';

import { resolvePosthogTeamRouteId, type PosthogTeamRouteId } from '../../api/paths.js';
import type { PosthogApiOrigin } from '../../connect/origin.js';
import { parsePosthogCollisionScope } from '../../source/identity.js';
import { resolvePosthogInvocationScope } from '../../source/invocationScope.js';
import type { PosthogProjectedIssueEvent } from './issueEventProjection.js';

export type PosthogOccurrenceRowV1 = Readonly<{
    uuid: string;
    atMs: number | null;
    /** The exception this occurrence carried, or a stated absence. */
    headline: string;
    /** The page the exception was thrown on, when the sample named one. */
    detail: string | null;
}>;

export type PosthogStackFrameRowV1 = Readonly<{
    /** Stable within one occurrence: exception index and frame index. */
    id: string;
    label: string;
    location: string | null;
    inApp: boolean;
}>;

export type PosthogStackTraceV1 = Readonly<{
    exceptionLabel: string | null;
    frames: readonly PosthogStackFrameRowV1[];
    /**
     * The frame PostHog itself calls the top in-app frame: the last application frame in
     * the exception list, or `null` when the occurrence carried none.
     */
    topFrame: PosthogStackFrameRowV1 | null;
    appFrameCount: number;
    otherFrameCount: number;
}>;

export type PosthogSessionLinkTargetV1 = Readonly<{
    origin: PosthogApiOrigin;
    teamRouteId: PosthogTeamRouteId;
}>;

export type PosthogAffectedSessionRowV1 = Readonly<{
    sessionId: string;
    occurrenceCount: number;
    firstAtMs: number | null;
    lastAtMs: number | null;
    url: string | null;
    /** Safe same-origin PostHog session URL when the environment route is known. */
    sessionUrl?: string;
}>;

const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/u;

/**
 * Resolves the same-origin PostHog deployment and environment route id from the mounted
 * detail input. Returns `null` whenever the instance scope, collision scope, or
 * environment route cannot be verified as same-origin.
 */
export function resolvePosthogSessionLinkTarget(
    input: TriageDetailSurfaceInputV1,
): PosthogSessionLinkTargetV1 | null {
    const scope = resolvePosthogInvocationScope(input.instance);
    if (!scope.ok) return null;
    const collision = parsePosthogCollisionScope(input.observation.entryRef.collisionScope);
    if (collision === null || collision.origin !== (scope.origin as string)) return null;
    const environment = scope.configuration.environments.find(
        (candidate) => candidate.teamUuid === collision.teamUuid,
    );
    if (environment === undefined) return null;
    const route = resolvePosthogTeamRouteId(environment.teamPathId);
    if (!route.ok) return null;
    return { origin: scope.origin, teamRouteId: route.teamRouteId };
}

/**
 * Constructs a safe same-origin PostHog session URL for a sampled session id.
 * Fails closed (`null`) on empty, traversal, or cross-origin inputs.
 */
export function buildPosthogSessionUrl(
    target: PosthogSessionLinkTargetV1,
    sessionId: string,
): string | null {
    const trimmed = sessionId.trim();
    if (
        trimmed.length === 0
        || trimmed === '.'
        || trimmed === '..'
        || !SAFE_SESSION_ID_PATTERN.test(trimmed)
    ) {
        return null;
    }
    const encodedSessionId = encodeURIComponent(trimmed);
    const expectedPath = `/project/${String(target.teamRouteId)}/replay/${encodedSessionId}`;
    let parsed: URL;
    try {
        parsed = new URL(expectedPath, target.origin as string);
    } catch {
        return null;
    }
    if (parsed.origin !== (target.origin as string) || parsed.pathname !== expectedPath) {
        return null;
    }
    return parsed.toString();
}

type SampledTextV1 = (key: string, fallback: string) => string;
const ENGLISH: SampledTextV1 = (_key, fallback) => fallback;

function exceptionLabel(event: PosthogProjectedIssueEvent): string | null {
    const first = event.exceptions[0];
    if (first === undefined) {
        return null;
    }
    if (first.type !== undefined && first.value !== undefined) {
        return `${first.type}: ${first.value}`;
    }
    return first.type ?? first.value ?? null;
}

export function posthogOccurrenceRows(
    events: readonly PosthogProjectedIssueEvent[],
    text: SampledTextV1 = ENGLISH,
): readonly PosthogOccurrenceRowV1[] {
    // Provider order is preserved: this sample carries no ranking, and reordering it
    // here would invent one.
    return events.map((event) => ({
        uuid: event.uuid,
        atMs: event.timestampMs ?? null,
        headline: exceptionLabel(event) ?? text('plugins.posthog.ui.exceptionUnavailable', 'Exception details unavailable'),
        detail: event.url ?? null,
    }));
}

function frameLocation(
    source: string | undefined,
    line: number | undefined,
    column: number | undefined,
): string | null {
    if (source === undefined) {
        return null;
    }
    if (line === undefined) {
        return source;
    }
    return column === undefined ? `${source}:${String(line)}` : `${source}:${String(line)}:${String(column)}`;
}

export function posthogStackTrace(
    event: PosthogProjectedIssueEvent | undefined,
    text: SampledTextV1 = ENGLISH,
): PosthogStackTraceV1 {
    if (event === undefined) {
        return {
            exceptionLabel: null,
            frames: [],
            topFrame: null,
            appFrameCount: 0,
            otherFrameCount: 0,
        };
    }
    const frames: PosthogStackFrameRowV1[] = [];
    let appFrameCount = 0;
    event.exceptions.forEach((exception, exceptionIndex) => {
        exception.frames.forEach((frame, frameIndex) => {
            const inApp = frame.inApp === true;
            if (inApp) {
                appFrameCount += 1;
            }
            frames.push({
                id: `${String(exceptionIndex)}:${String(frameIndex)}`,
                label: frame.function ?? frame.source ?? text('plugins.posthog.ui.unnamedFrame', 'Unnamed frame'),
                location: frameLocation(frame.source, frame.line, frame.column),
                inApp,
            });
        });
    });
    return {
        exceptionLabel: exceptionLabel(event),
        frames,
        topFrame: [...frames].reverse().find((frame) => frame.inApp) ?? null,
        appFrameCount,
        otherFrameCount: frames.length - appFrameCount,
    };
}

export function posthogAffectedSessionRows(
    events: readonly PosthogProjectedIssueEvent[],
    sessionTarget?: PosthogSessionLinkTargetV1 | null,
): readonly PosthogAffectedSessionRowV1[] {
    const bySession = new Map<string, {
        occurrenceCount: number;
        firstAtMs: number | null;
        lastAtMs: number | null;
        url: string | null;
    }>();

    for (const event of events) {
        const sessionId = event.sessionId;
        if (sessionId === undefined) {
            continue;
        }
        const atMs = event.timestampMs ?? null;
        const existing = bySession.get(sessionId);
        if (existing === undefined) {
            bySession.set(sessionId, {
                occurrenceCount: 1,
                firstAtMs: atMs,
                lastAtMs: atMs,
                url: event.url ?? null,
            });
            continue;
        }
        existing.occurrenceCount += 1;
        if (atMs !== null) {
            existing.firstAtMs = existing.firstAtMs === null
                ? atMs
                : Math.min(existing.firstAtMs, atMs);
            existing.lastAtMs = existing.lastAtMs === null
                ? atMs
                : Math.max(existing.lastAtMs, atMs);
        }
        if (existing.url === null && event.url !== undefined) {
            existing.url = event.url;
        }
    }

    return [...bySession.entries()].map(([sessionId, aggregate]) => {
        const sessionUrl = sessionTarget == null ? null : buildPosthogSessionUrl(sessionTarget, sessionId);
        return {
            sessionId,
            occurrenceCount: aggregate.occurrenceCount,
            firstAtMs: aggregate.firstAtMs,
            lastAtMs: aggregate.lastAtMs,
            url: aggregate.url,
            ...(sessionUrl === null ? {} : { sessionUrl }),
        };
    });
}
