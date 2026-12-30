import {
    SESSION_READ_STATE_HTTP_METHOD_V1,
    SESSION_READ_STATE_HTTP_PATHS_V1,
    SessionMarkReadBatchResponseV1Schema,
    type SessionMarkReadBatchResponseV1,
} from '@happier-dev/protocol/sessions/readState/api';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { resolveSessionReadStateActionRequest, projectSessionReadStateActionTransportFailure } from '@happier-dev/protocol/sessions/readState/actionTransport';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { SESSION_READ_STATE_ACTION_IDS_V1 } from '@happier-dev/protocol/sessions/readState/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import type { SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createServerRequestForResolvedServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { resolveServerAccountRequestContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

export type SessionReadStateApiResult<T> =
    | Readonly<{ kind: 'ok'; value: T }>
    | Readonly<{ kind: 'failed'; error: string; viewer?: SessionViewerProjectionV1 }>;

const UNAVAILABLE = Object.freeze({ kind: 'failed', error: 'unavailable' } as const);

/** Exact Home and Account binding shared by both read-state HTTP writes. */
async function sendScopedReadStateRequest(
    resolveRequest: () => ReturnType<typeof resolveSessionReadStateActionRequest>,
    serverId: string,
    signal?: AbortSignal,
    admit?: (target: Readonly<{ targetServerId: string; targetAccountId: string }>, signal?: AbortSignal) => Promise<string | null>,
): Promise<SessionReadStateApiResult<unknown>> {
    if (!serverId.trim() || signal?.aborted) return UNAVAILABLE;
    return runWithServerAccountScopeRequestGuard<SessionReadStateApiResult<unknown>>({
        scope: { serverId }, signal,
        staleError: () => new Error('Read state request retired'),
    }, async ({ activeScope, signal, isCurrent, check }) => {
        if (!activeScope || !isCurrent()) return UNAVAILABLE;
        let context: Awaited<ReturnType<typeof resolveServerAccountRequestContext>> | undefined;
        try {
            const request = resolveRequest();
            context = await resolveServerAccountRequestContext({ serverId, preferScoped: true });
            check();
            if (context.scope !== 'scoped') return UNAVAILABLE;
            if (areServerProfileIdentifiersEquivalent(context.targetServerId, activeScope.serverId)
                && context.targetAccountId !== activeScope.accountId) return UNAVAILABLE;
            if (admit) {
                const error = await admit(context, signal);
                check();
                if (error) return { kind: 'failed', error };
            }

            const send = createServerRequestForResolvedServerScope({
                context,
                activeRequest: async () => { throw new Error('Read state requires an explicit Home'); },
            });
            const response = await send(request.path, {
                method: request.method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request.body),
                signal,
            });
            if (!isCurrent()) return UNAVAILABLE;
            const payload: unknown = await response.json().catch(() => null);
            if (!isCurrent()) return UNAVAILABLE;
            if (!response.ok) {
                const failure = projectSessionReadStateActionTransportFailure(response.status, payload);
                return {
                    kind: 'failed',
                    error: failure.errorCode,
                    ...(failure.viewer ? { viewer: failure.viewer } : {}),
                };
            }
            // The shared Protocol executor is the sole Action response interpreter.
            // Keep this host adapter transport-only so route and Action projections
            // cannot drift or be applied twice.
            return { kind: 'ok', value: payload };
        } catch {
            return UNAVAILABLE;
        } finally {
            if (context?.scope === 'scoped') await releaseCompletedServerRequest(context);
        }
    });
}

export const sessionReadStateAction: NonNullable<ActionExecutorDeps['sessionReadStateAction']> = async (args) => {
    const result = await sendScopedReadStateRequest(() => resolveSessionReadStateActionRequest(args.actionId, args.input),
        args.serverId ?? '', args.signal);
    return result.kind === 'ok' ? result.value : {
        ok: false,
        errorCode: result.error,
        error: result.error,
        ...(result.viewer ? { details: { viewer: result.viewer } } : {}),
    };
};

async function admitInboxReadWrite(
    { targetServerId, targetAccountId }: Readonly<{ targetServerId: string; targetAccountId: string }>,
    signal?: AbortSignal,
): Promise<string | null> {
    // These are the same manual read writes as before, so the target Account's setting still applies.
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(targetServerId, signal);
    try {
        if (account.accountId !== targetAccountId) return 'session_account_changed';
        const settings = resolveExecutorActionsSettingsV1(await account.readSettings());
        account.assertCurrent();
        const [actionId] = SESSION_READ_STATE_ACTION_IDS_V1;
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
        const spec = getActionSpec(actionId);
        if (!resolveActionSurfaceAvailability({ actionId, definition: spec, surface: context.surface, settings }).available) {
            return 'action_disabled';
        }
        const routing = resolveActionApprovalRouting({ actionId, spec, settings, context });
        return routing.required || routing.uiConfirmationRequired === true ? 'action_interactive_review_required' : null;
    } finally {
        account.dispose();
    }
}

export async function markSessionsReadOnHome(
    serverId: string,
    sessionIds: readonly string[],
    signal?: AbortSignal,
    shownSessionSeqs?: Readonly<Record<string, number>>,
): Promise<SessionReadStateApiResult<SessionMarkReadBatchResponseV1>> {
    const response = await sendScopedReadStateRequest(() => ({
        path: SESSION_READ_STATE_HTTP_PATHS_V1.markReadBatch,
        method: SESSION_READ_STATE_HTTP_METHOD_V1,
        body: { sessionIds, ...(shownSessionSeqs ? { shownSessionSeqs } : {}) },
    }), serverId, signal, admitInboxReadWrite);
    if (response.kind === 'failed') return response;
    const parsed = SessionMarkReadBatchResponseV1Schema.safeParse(response.value);
    return parsed.success ? { kind: 'ok', value: parsed.data } : UNAVAILABLE;
}
