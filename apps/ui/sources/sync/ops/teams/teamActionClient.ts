import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import {
    createActionApprovalContinuation,
    type ActionApprovalRegistration,
} from '@/components/approvals/actionApprovalContinuation';
import {
    resetScopedHomeActionExecutorsForTests,
    scopedHomeActionExecutor,
} from '@/sync/ops/actions/scopedHomeActionExecutor';
import { classifyHomeActionOutcome, type HomeActionFailure, type HomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import type { HomeDomainFailure as HomeTransportFailure } from '@/sync/api/home/homeServerActionTransport';

/** Team wrappers retain the transport fields and the classifier's actual
 * refusal vocabulary, including failures before the Home is dispatched. */
export type HomeDomainFailure<
    TCode extends string = NonNullable<HomeActionFailure['code']>,
> = HomeTransportFailure<TCode>;
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';

/**
 * The one way a Team surface invokes a Team intent.
 *
 * Every Team, member, Group and invitation wrapper goes through the canonical
 * `ActionExecutor.execute` front door, so Action settings, per-surface
 * enablement, dangerous-action approval and provenance are enforced for Team
 * governance exactly as they are for every other Action. The Home HTTP executor
 * stays *below* the front door as a transport dependency; calling it directly
 * from a wrapper would bypass all of that, which is why the Home identity and
 * Team identity clients that still do so are not a precedent to copy.
 *
 * This module owns no paths, no codecs and no policy. The Action row declares
 * the method, path and schemas; the front door owns admission and approval; the
 * family dependency owns which Home the intent is carried to.
 */

/**
 * One front door per exact Home and Account.
 *
 * The scope stamps the exact Home and Account onto every Team invocation.
 * The Account captured by the shared front door also lends its request to the
 * Home port. Admission, settings, approval and output validation stay with the
 * shared front door.
 *
 * Executors are cached per scope because building one is not free and a device
 * holds few Homes; the cache holds no Team state and no credentials.
 */
/** Test-only reset of the per-scope front-door cache. */
export function resetTeamActionClientForTests(): void {
    resetScopedHomeActionExecutorsForTests();
}

/**
 * Binds one deferred approval to the operation that asked for it.
 *
 * The binding is deliberately exact: the shared continuation owner re-checks
 * the Artifact's own recorded Action id, surface, authority, Account and Home
 * against this scope before it hands a result back, so an approval executed for
 * another intent, another Account or another Home is ignored rather than
 * mistaken for this one's answer. Reads instead retain their original invocation
 * through the shared Action executor's approval waiter below.
 */
function buildTeamActionApprovalRegistration<TValue>(input: Readonly<{
    artifactId: string;
    actionId: ActionId;
    scope: ServerAccountScope;
    actionRequestId: string;
    parse: (value: unknown) => TValue;
    onSucceeded?: (value: TValue) => void | Promise<void>;
    onFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}>): ActionApprovalRegistration {
    if (!input.onSucceeded && !input.onFailed) return input.artifactId;
    const actionId = input.actionId;
    return createActionApprovalContinuation<unknown, typeof actionId>({
        artifactId: input.artifactId,
        actionId,
        scope: input.scope,
        expectedRequestId: input.actionRequestId,
        // The declared output schema has already accepted this value; the
        // caller's own parse is what narrows it to the exact type its screen
        // renders, and a disagreement there is reported as a failure rather
        // than surfaced as a half-typed success.
        onSucceeded: async (value) => await input.onSucceeded?.(input.parse(value)),
        onFailed: (code, failure) => input.onFailed?.(code, failure),
    });
}

export type TeamActionOutcome<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Extract<HomeActionOutcome, { kind: 'failed' }>;

/**
 * The shared Action front door created a durable approval request instead of
 * reaching the Home.  Team callers must surface that request to the present
 * user; treating it as an ordinary domain failure loses the artifact id and
 * makes a valid danger action look like a transport error.
 *
 * `registration` is what a caller hands to the approval host. When the caller
 * supplied result handlers it is a result-bearing continuation bound to this
 * exact Action, Home, Account and Artifact, so the operation that was deferred
 * finishes with its real answer — a created resource id, a revoked key, a
 * deleted row — instead of degrading into "something changed, reload". When it
 * did not, it stays the bare Artifact id, which is what every existing
 * non-result-bearing caller already registers.
 */
export class TeamActionApprovalPendingError extends Error {
    readonly registration: ActionApprovalRegistration;

    constructor(public readonly artifactId: string, registration?: ActionApprovalRegistration) {
        super('team_action_approval_pending');
        this.name = 'TeamActionApprovalPendingError';
        this.registration = registration ?? artifactId;
        Object.setPrototypeOf(this, TeamActionApprovalPendingError.prototype);
    }
}

export function isTeamActionApprovalPendingError(
    cause: unknown,
): cause is TeamActionApprovalPendingError {
    return cause instanceof TeamActionApprovalPendingError;
}

/**
 * Runs one Team intent against one exact Home.
 *
 * `scope` is captured by the caller before any user-independent work, and its
 * Home is carried in the execution context, so focusing another Home mid-flight
 * cannot retarget an in-flight Team mutation. Approval remains wholly owned by
 * the shared Action policy: its default recognizes UI + present-user dispatch,
 * while an explicit user requirement on their own UI press uses an inline
 * confirmation. The Home continues to perform its current feature,
 * authentication and capability checks.
 */
export async function runTeamAction<TValue>(params: Readonly<{
    scope: ServerAccountScope;
    actionId: ActionId;
    input: unknown;
    /** Completed UI confirmation; explicit Ask settings still govern admission. */
    approval?: 'surface_confirmed';
    /** Nested Actions retain the originating caller's surface and authority. */
    actionContext?: ActionExecutorContext;
    signal?: AbortSignal;
    /** A mounted read delegates admission and approval settlement to its originating invocation. */
    executeRead?: (actionId: ActionId, input: unknown, signal: AbortSignal) => Promise<ActionExecuteResult>;
    /**
     * Receives this intent's real answer once a deferred approval executes.
     * Supplying it is what turns the thrown pending error into a result-bearing
     * continuation; settlement never redispatches the mutation, because the
     * Home already performed it when the approval was granted.
     */
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    /** Receives the refusal code and the shared continuation's validated failure. */
    onApprovalFailed?: (code: string, failure?: ActionExecuteFailure) => void;
    /** Invocation-local encryption progress stays below admission and outside Action input. */
    executorOptions?: Parameters<typeof scopedHomeActionExecutor>[1];
}> & (
    | Readonly<{ parse: (value: unknown) => TValue; outputSchema?: never }>
    | Readonly<{ outputSchema: Readonly<{ parse(value: unknown): TValue }>; parse?: never }>
)): Promise<TeamActionOutcome<TValue>> {
    const actionRequestId = randomUUID();
    // Settings Ask applies to reads too. Keep the original read/result recipient
    // with the incumbent approval owner rather than throwing away its result as
    // a deferred mutation. The snapshot loader still owns demand currentness.
    const spec = getActionSpec(params.actionId);
    const read = spec.sideEffectClass === 'read';
    const { parse: parseProjection, outputSchema } = params;
    const parse = outputSchema ? (value: unknown) => outputSchema.parse(value) : parseProjection;
    // Observations and point surfaces supply their demand signal. A finite
    // caller without an observer instead retains its read until the decision.
    const signal = params.signal ?? params.actionContext?.signal ?? (read ? new AbortController().signal : undefined);
    const actionContext: ActionExecutorContext = {
        ...(params.actionContext ?? { surface: 'ui', authority: 'present_user' }),
        serverId: params.scope.serverId,
        actionRequestId,
        ...(signal ? { signal } : {}),
    };
    const canConsumeHomeReadOutput = read && outputSchema !== undefined && outputSchema === spec.outputSchema;
    let receivedHomeReadResponse = false;
    const executorOptions = read && signal && actionContext.surface === 'ui' ? {
        ...params.executorOptions,
        hostActionApprovalLifetime: { actionId: params.actionId, signal, surface: 'ui' as const },
    } : params.executorOptions;
    let result: ActionExecuteResult;
    if (params.executeRead && signal && read) {
        result = await params.executeRead(params.actionId, params.input, signal);
    } else {
        const execute = scopedHomeActionExecutor(params.scope, canConsumeHomeReadOutput ? {
            ...executorOptions,
            onHomeDomainReadResponse: actionId => { if (actionId === params.actionId) receivedHomeReadResponse = true; },
        } : executorOptions);
        result = await (params.approval === 'surface_confirmed' ? execute.confirmed : execute)(params.actionId, params.input, actionContext);
    }

    const outcome = classifyHomeActionOutcome(result, params.actionId);
    if (outcome.kind === 'failed') {
        return Object.freeze({
            kind: 'failed' as const,
            failure: outcome.failure,
        });
    }

    if (outcome.kind === 'approval_pending') {
        throw new TeamActionApprovalPendingError(
            outcome.artifactId,
            buildTeamActionApprovalRegistration({
                artifactId: outcome.artifactId,
                actionId: params.actionId,
                scope: params.scope,
                actionRequestId,
                parse,
                ...(params.onApprovalSucceeded ? { onSucceeded: params.onApprovalSucceeded } : {}),
                ...(params.onApprovalFailed ? { onFailed: params.onApprovalFailed } : {}),
            }),
        );
    }

    try {
        // The native Home read and Action settlement validated this exact
        // schema. Results supplied by other paths still use the caller codec.
        const value = receivedHomeReadResponse ? outcome.result as TValue : parse(outcome.result);
        return Object.freeze({ kind: 'succeeded' as const, value });
    } catch {
        // The front door already validated against the row's declared output, so
        // a parse failure here means this build and the Home disagree about the
        // contract. That is not a usable answer and never renders as success.
        return Object.freeze({
            kind: 'failed' as const,
            failure: Object.freeze({ kind: 'invalid' as const, retryable: false, code: null }),
        });
    }
}
