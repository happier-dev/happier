import { SessionAgentTransitionBriefPreviewRequestV1Schema, SessionAgentTransitionBriefPreviewV1Schema, SessionContinuationInspectionBatchRequestV1Schema, SessionContinuationInspectionBatchResultV1Schema, SessionContinuationInspectionRequestV1Schema, SessionContinuationInspectionV1Schema } from '@happier-dev/protocol/sessions/agentTransition';
import type { SessionAgentTransitionBriefPreviewV1, SessionContinuationInspectionV1 } from '@happier-dev/protocol';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { formatLegacyConfiguredAcpAgentId, isLegacyConfiguredAcpCompatible } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { logger } from '@/ui/logger';

/**
 * Machine-scoped read-only continuation operations. Mutation enters through
 * the canonical admitted Account Action transport, not a parallel raw RPC.
 *
 * All are thin: request validation in, the canonical owner, zod-validated
 * result out. No transition state, retry loop, or recovery command lives here.
 */

export type SessionAgentTransitionRpcRegistrationOptions = Readonly<{
    readCredentials: () => Promise<StoredCredentials | null>;
    requester?: Readonly<{
        serverId: string;
        withSessionAccountContext: RequesterSessionAccountContextCustody['withSessionAccountContext'];
    }>;
}>;

function normalizeReleasedInspectionSelection(value: unknown): unknown {
    if (!value || typeof value !== 'object' || !('backendTarget' in value)) return value;
    const { backendTarget, ...selection } = value;
    if (!backendTarget || typeof backendTarget !== 'object' || !('kind' in backendTarget)
        || !('agentId' in selection) || typeof selection.agentId !== 'string') return value;
    if (backendTarget.kind === 'configuredAcpBackend' && 'backendId' in backendTarget
        && typeof backendTarget.backendId === 'string' && backendTarget.backendId.trim()) {
        const backendId = backendTarget.backendId.trim();
        if (isLegacyConfiguredAcpCompatible({ legacyAgent: selection.agentId, configuredBackendId: backendId })) {
            return { ...selection, agentId: formatLegacyConfiguredAcpAgentId(backendId) };
        }
    }
    if (backendTarget.kind === 'builtInAgent' && 'agentId' in backendTarget && typeof backendTarget.agentId === 'string') {
        if (areSameAgentRoutingIdentityV1(selection.agentId, backendTarget.agentId)) return selection;
    }
    return value;
}

function normalizeReleasedInspectionRequest(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    if ('selection' in raw) return { ...raw, selection: normalizeReleasedInspectionSelection(raw.selection) };
    if ('selections' in raw && Array.isArray(raw.selections)) {
        return { ...raw, selections: raw.selections.map(normalizeReleasedInspectionSelection) };
    }
    return raw;
}

async function withInspectionRequester<T>(
    options: SessionAgentTransitionRpcRegistrationOptions,
    context: RpcHandlerContext | undefined,
    sessionId: string,
    run: (credentials: StoredCredentials, operationContext?: SavedSecretOperationContextV1) => Promise<T>,
): Promise<T | null> {
    if (!context) return null;
    const { authorization, machineAdmission: admission } = context;
    context.signal.throwIfAborted();
    const scopedRead = authorization?.kind === 'session.read' && authorization.sessionId === sessionId;
    const releasedOwnerRead = context.authenticatedHomeSocket && authorization === undefined;
    if (!scopedRead && !releasedOwnerRead) return null;
    if (!admission ? context.authenticatedHomeSocket : isCustodianMachineAdmission(admission)) {
        const credentials = await options.readCredentials();
        return credentials && (!admission || readAccountIdFromToken(credentials.token) === admission.actorAccountId)
            ? run(credentials) : null;
    }
    if (!admission || !scopedRead) return null;
    const requester = options.requester;
    if (!requester) return null;
    let result: T | null = null;
    try {
        result = await requester.withSessionAccountContext(sessionId, async (retained) => {
            if (!retained) return null;
            result = await runWithServerHttpBaseUrl(retained.bootstrap.serverHttpBaseUrl, () => run(
                retained.bootstrap.credentials, retained.bootstrap.savedSecretOperationContext,
            ));
            return result;
        }, {
            serverId: requester.serverId,
            accountId: admission.actorAccountId,
            machineId: admission.machineId,
            installationId: admission.installationId,
        }, context.signal, context);
    } catch (error) {
        context.signal.throwIfAborted();
        if (result !== null) {
            logger.warn('[SessionContinuation] Could not release inspection requester custody');
            return result;
        }
        if (!isPluginError(error)) throw error;
    }
    return result;
}

const CREDENTIALS_UNAVAILABLE_INSPECTION: SessionContinuationInspectionV1 = {
    type: 'unavailable',
    reason: 'operation_unavailable',
};

/**
 * A process with no credentials cannot read the Session at all, which is the
 * same standing as a Session this machine cannot address. It is deliberately
 * NOT `empty`: reporting "nothing was carried over" because we could not look
 * is the one answer this surface must never give.
 */
const CREDENTIALS_UNAVAILABLE_BRIEF_PREVIEW: SessionAgentTransitionBriefPreviewV1 = {
    type: 'unavailable',
    reason: 'unsupported_session',
};

export function registerSessionAgentTransitionRpcHandlers(
    rpc: RpcHandlerRegistrar,
    options: SessionAgentTransitionRpcRegistrationOptions,
): void {
    rpc.registerHandler(RPC_METHODS.SESSION_CONTINUATION_INSPECT, async (raw: unknown, context) => {
        const parsed = SessionContinuationInspectionRequestV1Schema.safeParse(normalizeReleasedInspectionRequest(raw));
        if (!parsed.success) {
            return SessionContinuationInspectionV1Schema.parse({
                type: 'unavailable',
                reason: 'unsupported_session',
            });
        }
        const inspection = await withInspectionRequester(options, context, parsed.data.sourceSessionId, async (credentials, operationContext) => {
            const { inspectSessionContinuation } = await import('@/session/agentTransition/sessionContinuationInspection');
            return inspectSessionContinuation({ credentials, request: parsed.data, operationContext });
        });
        return SessionContinuationInspectionV1Schema.parse(inspection ?? CREDENTIALS_UNAVAILABLE_INSPECTION);
    });

    const inspectBatch = async (raw: unknown, context?: RpcHandlerContext) => {
        const parsed = SessionContinuationInspectionBatchRequestV1Schema.safeParse(normalizeReleasedInspectionRequest(raw));
        if (!parsed.success) return SessionContinuationInspectionBatchResultV1Schema.parse({ v: 1, inspections: [] });
        const result = await withInspectionRequester(options, context, parsed.data.sourceSessionId, async (credentials, operationContext) => {
            const { inspectSessionContinuations } = await import('@/session/agentTransition/sessionContinuationInspection');
            return inspectSessionContinuations({ credentials, request: parsed.data, operationContext });
        });
        return SessionContinuationInspectionBatchResultV1Schema.parse(result ?? {
            v: 1,
            inspections: parsed.data.selections.map(() => CREDENTIALS_UNAVAILABLE_INSPECTION),
        });
    };
    rpc.registerHandler(RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH, inspectBatch);
    rpc.registerHandler(RPC_METHODS.SESSION_CONTINUATION_INSPECT_BACKEND_TARGETS, inspectBatch);

    rpc.registerHandler(RPC_METHODS.SESSION_AGENT_TRANSITION_BRIEF_PREVIEW, async (raw: unknown) => {
        const parsed = SessionAgentTransitionBriefPreviewRequestV1Schema.safeParse(raw);
        if (!parsed.success) {
            return SessionAgentTransitionBriefPreviewV1Schema.parse({
                type: 'unavailable',
                reason: 'unsupported_session',
            });
        }
        const credentials = await options.readCredentials();
        if (!credentials) {
            return SessionAgentTransitionBriefPreviewV1Schema.parse(CREDENTIALS_UNAVAILABLE_BRIEF_PREVIEW);
        }
        const { previewSessionAgentTransitionBrief } = await import('@/session/agentTransition/previewSessionAgentTransitionBrief');
        const preview = await previewSessionAgentTransitionBrief({
            credentials,
            request: parsed.data,
        });
        return SessionAgentTransitionBriefPreviewV1Schema.parse(preview);
    });
}
