import type { PosthogSourceContext } from '../api/invocationClient.js';
import { posthogToggleFlagPath, resolvePosthogTeamRouteId } from '../api/paths.js';
import { readObject, readSafeInteger } from '../api/types/primitives.js';
import {
    SetConnectedFlagEnabledInputSchema, SetConnectedFlagEnabledResultSchema,
} from './connectedReleasesContract.js';
import { resolvePosthogAccountClient, toTriageSourceFailure } from './operations.js';

type WriteResult = ReturnType<typeof SetConnectedFlagEnabledResultSchema.parse>;
type Scope = ReturnType<typeof SetConnectedFlagEnabledInputSchema.parse>['scope'];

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

    const result = await connection.client.requestJson(
        {
            method: 'POST', path: posthogToggleFlagPath(route.teamRouteId, id, input.enabled),
            body: version === undefined ? {} : { version },
        },
        (body) => {
            const flag = readObject(body);
            return flag?.id === id && flag.active === input.enabled
                ? { kind: 'confirmed' as const, flagId: input.flagId, enabled: input.enabled }
                : null;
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
