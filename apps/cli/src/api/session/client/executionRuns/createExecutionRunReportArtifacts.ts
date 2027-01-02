import type { AgentStartSessionCallerV1 } from '@happier-dev/protocol/account/settings/agentStartSessionCallerV1';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';

import type { ExecutionRunReportArtifacts } from '@/agent/runtime/bridges/executionRun/finishExecutionRun';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { createCliActionDeps } from '@/session/actions/createCliActionDeps';

export function createExecutionRunReportArtifacts(args: Readonly<{
    sessionActionParams?: Parameters<typeof createCliActionDeps>[0];
    runtimeAccountId?: string;
    readOwnerAccountCredentials?: () => Promise<StoredCredentials | null>;
}>): ExecutionRunReportArtifacts {
    return run => {
        const denied = { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
        const admit = async () => {
            const attribution = run.launch?.actionRequestAttributionV1;
            const requester = attribution?.requester;
            if (!requester || !run.sessionId || run.sessionId !== args.sessionActionParams?.sessionId) return null;
            const actionCaller: AgentStartSessionCallerV1 = {
                kind: 'session', sessionId: run.sessionId, starterDepth: run.depth, turnDepth: 0,
            };

            // An input can change the requester without changing the original Run authorization.
            const retained = run.executionAuthorization;
            const authorization = retained?.binding.accountId === requester.accountId ? retained : undefined;
            const session = args.sessionActionParams;
            const candidate = await args.readOwnerAccountCredentials?.();
            const credentials = candidate && readAccountIdFromToken(candidate.token) === requester.accountId ? candidate : undefined;
            if (!credentials && !authorization) return null;

            const cwd = run.launch?.cwd;
            const { createCliActionDeps } = await import('@/session/actions/createCliActionDeps');
            const deps = createCliActionDeps({ ...session,
                ...(credentials ? { token: credentials.token, credentials } : {}),
                ...(cwd ? { admittedRunWorkspace: { runId: run.runId, directory: cwd,
                    ...(run.reviewWorkMember ? { ownRunRunsAsMember: true } : {}),
                } } : {}),
            });
            const context = {
                actionCaller,
                surface: 'agent' as const,
                defaultSessionId: session.sessionId,
                runtimeRunId: run.runId,
                runtimeAccountId: args.runtimeAccountId,
                externalActionExecutionAuthorization: authorization,
                actionRequestAttributionV1: attribution,
                requesterWorkAttributionV1: run.requesterWorkAttributionV1,
            };
            const projectKey = session.getCurrentSessionProjectKey?.();
            return { deps, context, projectKey };
        };
        let admission: ReturnType<typeof admit> | undefined;
        return {
            publish: async (input, returnPublication, signal) => {
                const admitted = await (admission ??= admit());
                signal?.throwIfAborted();
                if (!admitted) return denied;
                const { deps, context, projectKey } = admitted;
                return deps.artifactAction!({ actionId: ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, input,
                    returnPublication: projectKey ? { ...returnPublication, projectKey } : returnPublication,
                    context: { ...context, signal }, signal,
                });
            },
            publishItem: async (item, publication, signal) => {
                const admitted = await (admission ??= admit());
                signal?.throwIfAborted();
                if (!admitted) return denied;
                const { deps, context, projectKey } = admitted;
                return deps.publishReturnedItem(item, projectKey ? { ...publication, projectKey } : publication, { ...context, signal });
            },
            recordReturn: async input => {
                const admitted = await (admission ??= admit());
                input.signal.throwIfAborted();
                if (!admitted) return denied;
                const { deps, context, projectKey } = admitted;
                return deps.recordArtifactReturn(projectKey ? { ...input, projectKey } : input, { ...context, signal: input.signal });
            },
        };
    };
}
