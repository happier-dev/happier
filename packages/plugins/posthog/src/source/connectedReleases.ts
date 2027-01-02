import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { fitActionResultPageV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import type { PosthogSourceContext } from '../api/invocationClient.js';
import { posthogReleasesPath, posthogToggleFlagPath, resolvePosthogTeamRouteId } from '../api/paths.js';
import { isForwardDirectoryContinuation, parsePosthogPaginatedEnvelope } from '../api/types/directory.js';
import { readArray, readBoolean, readObject, readSafeInteger, readString, readTimestampMs } from '../api/types/primitives.js';
import { MAX_POSTHOG_DIRECTORY_ROWS_PER_PAGE_V1 } from '../connect/configurationContract.js';
import { POSTHOG_PLUGIN_ID } from '../posthogContracts.js';
import {
    ConnectedReleaseRowSchema, POSTHOG_CONNECTED_RELEASE_ORIGIN_MISMATCH, ListConnectedReleasesInputSchema, ListConnectedReleasesResultSchema,
    SetConnectedFlagEnabledInputSchema, SetConnectedFlagEnabledResultSchema,
} from './connectedReleasesContract.js';
import { resolvePosthogAccountClient, toTriageSourceFailure } from './operations.js';

type Row = ReturnType<typeof ConnectedReleaseRowSchema.parse>;
type ListResult = ReturnType<typeof ListConnectedReleasesResultSchema.parse>;
type WriteResult = ReturnType<typeof SetConnectedFlagEnabledResultSchema.parse>;
type Scope = ReturnType<typeof ListConnectedReleasesInputSchema.parse>['scope'];

function readDecimal(value: string): number {
    return /^(0|[1-9]\d*)$/u.test(value) ? Number(value) : NaN;
}

function readTeam(scope: Scope) {
    return resolvePosthogTeamRouteId(scope.environmentId === undefined ? readDecimal(scope.projectId) : NaN);
}

function readId(value: unknown): number | null {
    const id = readSafeInteger(value);
    return id !== null && id > 0 ? id : null;
}

const originMismatch = {
    class: 'unsupportedContract',
    code: POSTHOG_CONNECTED_RELEASE_ORIGIN_MISMATCH,
} satisfies TriageSourceFailureV1;

function unavailable(failure: TriageSourceFailureV1): ListResult {
    return { kind: 'unavailable', failure };
}

function experimentState(row: Record<string, unknown>, now: number): Row['state'] {
    switch (row.status) {
        case 'paused': return 'paused';
        case 'exposure_frozen': return 'exposureFrozen';
        case 'complete':
        case 'stopped': return 'ended';
    }
    const start = readTimestampMs(row.start_date);
    const end = readTimestampMs(row.end_date);
    if (end !== null && end <= now) return 'ended';
    if (start !== null) return start <= now ? 'running' : 'scheduled';
    if (row.status === 'running') return 'running';
    if (row.status === 'draft' || (row.start_date === null && row.end_date === null)) return 'draft';
    return 'unknown';
}

function readRow(
    value: unknown, kind: 'flags' | 'experiments', origin: string, team: number, now: number,
): Row | null {
    const row = readObject(value);
    const id = readId(row?.id);
    if (!row || id === null) return null;
    const title = readString(row.name)?.trim() || (kind === 'flags' ? readString(row.key)?.trim() : undefined);
    if (!title) return null;
    const flag = kind === 'flags' ? row : readObject(row.feature_flag);
    const active = readBoolean(flag?.active);
    let state: Row['state'] = 'unknown';
    if (row.archived === true) state = 'archived';
    else if (kind === 'flags' && active !== null) state = active ? 'enabled' : 'disabled';
    else if (kind === 'experiments') state = experimentState(row, now);

    const flagId = readId(flag?.id);
    const version = readSafeInteger(flag?.version);
    const filters = readObject(flag?.filters);
    const groups = kind === 'experiments' && row.feature_flag_rule_id != null ? null : readArray(filters?.groups);
    const rules = groups?.map((value) => {
        const group = readObject(value);
        const properties = readArray(group?.properties);
        return {
            ...(group?.rollout_percentage == null ? {} : { rolloutPercentage: group.rollout_percentage }),
            conditions: properties?.map((value) => {
                const property = readObject(value);
                return {
                    type: property?.type, key: property?.key, value: property?.value,
                    ...(property?.operator == null ? {} : { operator: property.operator }),
                };
            }),
        };
    });
    const detail = `/project/${team}/${kind === 'flags' ? 'feature_flags' : 'experiments'}/${id}`;
    const identity = {
        id: String(id), title, provider: POSTHOG_PLUGIN_ID, state, url: new URL(detail, origin).href,
        ...(flagId === null ? {} : { flagId: String(flagId) }),
        ...(version === null ? {} : { flagVersion: String(version) }),
        ...(active === null ? {} : { flagEnabled: active }),
    };
    if (rules === undefined) return { ...identity, audience: { kind: 'unknown' } };
    const projected = ConnectedReleaseRowSchema.safeParse({ ...identity, audience: { kind: 'rules', rules } });
    return projected.success ? projected.data : { ...identity, audience: { kind: 'unknown' } };
}

export async function listPosthogConnectedReleases(value: unknown, context: PosthogSourceContext): Promise<ListResult> {
    const input = ListConnectedReleasesInputSchema.parse(value);
    const route = readTeam(input.scope);
    const offset = readDecimal(input.cursor ?? '0');
    if (!route.ok || !Number.isSafeInteger(offset)) {
        return unavailable(toTriageSourceFailure({ kind: 'requestInvalid', at: route.ok ? 'cursor' : 'scope' }));
    }
    const connection = await resolvePosthogAccountClient(context, input.binding, context.signal);
    if (!connection.ok) return unavailable(connection.failure);
    if (input.scope.origin !== undefined && input.scope.origin !== connection.origin) return unavailable(originMismatch);

    const path = posthogReleasesPath(route.teamRouteId, input.kind);
    const query = { limit: String(MAX_POSTHOG_DIRECTORY_ROWS_PER_PAGE_V1), offset: String(offset) };
    const read = await connection.client.requestJson(
        { method: 'GET', path, query }, parsePosthogPaginatedEnvelope, { signal: context.signal },
    );
    if (!read.ok) return unavailable(toTriageSourceFailure(read.failure));

    const currentUrl = new URL(path, connection.origin);
    currentUrl.searchParams.set('offset', query.offset);
    const { rawResults, next, nextUnreadable } = read.value;
    const admittedNext = next === null ? null : connection.client.admitProviderUrl(next);
    if (nextUnreadable || (next !== null && (admittedNext === null
        || !isForwardDirectoryContinuation(currentUrl.href, admittedNext)))) {
        return unavailable(toTriageSourceFailure({ kind: 'malformedResponse', at: 'releases.next' }));
    }
    const now = Date.now();
    const rows = rawResults.map((item) => readRow(item, input.kind, connection.origin, route.teamRouteId, now));
    // Keep provider positions until the response is sized so a resumed page
    // advances past any malformed rows in the included prefix.
    const nextOffset = admittedNext === null ? undefined : String(Number(new URL(admittedNext).searchParams.get('offset')));
    const fitted = fitActionResultPageV1(rows, nextOffset, (items, omitted, continuation) => ({
        kind: 'page' as const,
        rows: items.filter((row) => row !== null),
        nextCursor: omitted > 0 ? String(offset + items.length) : continuation ?? null,
    }));
    if (rows.length > 0 && fitted.includedCount === 0) {
        return unavailable(toTriageSourceFailure({ kind: 'malformedResponse', at: 'releases.resultSize' }));
    }
    return fitted.result;
}

export async function setPosthogConnectedFlagEnabled(value: unknown, context: PosthogSourceContext): Promise<WriteResult> {
    const input = SetConnectedFlagEnabledInputSchema.parse(value);
    const route = readTeam(input.scope);
    const id = readId(readDecimal(input.flagId));
    const version = input.flagVersion === undefined ? undefined : readDecimal(input.flagVersion);
    if (!route.ok || id === null || (version !== undefined && !Number.isSafeInteger(version))) {
        return { kind: 'refused', failure: toTriageSourceFailure({
            kind: 'requestInvalid', at: !route.ok ? 'scope' : id === null ? 'flagId' : 'flagVersion',
        }) };
    }
    const connection = await resolvePosthogAccountClient(context, input.binding, context.signal);
    if (!connection.ok) return { kind: 'refused', failure: connection.failure };
    if (input.scope.origin !== undefined && input.scope.origin !== connection.origin)
        return { kind: 'refused', failure: originMismatch };

    const result = await connection.client.requestJson(
        {
            method: 'POST', path: posthogToggleFlagPath(route.teamRouteId, id, input.enabled),
            body: version === undefined ? {} : { version },
        },
        (body) => {
            const flag = readObject(body);
            if (flag?.id !== id || flag.active !== input.enabled) return null;
            const confirmedVersion = readSafeInteger(flag.version);
            return {
                kind: 'confirmed' as const, flagId: input.flagId, enabled: input.enabled,
                ...(confirmedVersion === null ? {} : { flagVersion: String(confirmedVersion) }),
            };
        },
        { signal: context.signal },
    );
    if (result.ok) return result.value;
    const failure = toTriageSourceFailure(result.failure);
    const status = 'status' in result.failure ? result.failure.status : undefined;
    // 408 and 499 say that somebody stopped waiting, not that PostHog refused: the flag may have changed.
    const rejected = failure.class === 'authentication' || failure.class === 'permission'
        || (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 499);
    return { kind: rejected ? 'refused' : 'notKnown', failure };
}
