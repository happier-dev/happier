import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { summarizeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';

import type { SessionBrokerApplicationFailureEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { logger } from '@/ui/logger';
import { NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import {
    createSessionTurnLifecycle as createSharedSessionTurnLifecycle,
    type SessionTurnLifecycle,
    type SessionTurnLifecycleParams as SharedSessionTurnLifecycleParams,
} from '@happier-dev/agent-session-host/sessionTurnLifecycle';

export type {
    SessionTurnLifecycle,
    SessionTurnLifecycleMutationPort,
} from '@happier-dev/agent-session-host/sessionTurnLifecycle';

type SessionTurnLifecycleParams = Omit<SharedSessionTurnLifecycleParams,
    'classifyTurnFailure' | 'enrichTurnFailure' | 'debug' | 'onPublicationFailure'
> & Readonly<{
    readTeamCredentialFailureEvidence?: (turnId: string) => Promise<SessionBrokerApplicationFailureEvidence | null>;
}>;

export function createSessionTurnLifecycle(params: SessionTurnLifecycleParams): SessionTurnLifecycle {
    const { readTeamCredentialFailureEvidence, ...runtime } = params;
    const sessionId = params.session.sessionId;
    const enrichTurnFailure: SharedSessionTurnLifecycleParams['enrichTurnFailure'] = readTeamCredentialFailureEvidence
        ? async (mutation, event) => {
            if (mutation.issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE) return mutation.issue;
            const recordEnrichment = (outcome: 'applied' | 'skipped', reason?: 'evidence_absent') => {
                try {
                    logger.infoFile('[provider-broker-application]', { stage: 'failure_enrichment',
                        sessionId, turnId: mutation.turnId, pid: process.pid,
                        outcome, ...(reason ? { reason } : {}) });
                } catch { /* Diagnostics cannot suppress a terminal outcome. */ }
            };
            let issue = mutation.issue;
            try {
                const evidence = await readTeamCredentialFailureEvidence(mutation.turnId);
                const denial = evidence?.denial;
                if (denial) issue = classifyPrimarySessionRuntimeIssue({
                    provider: params.agentId, cause: 'session_error', error: event?.diagnostic,
                    occurredAt: issue.occurredAt, agentTurnId: issue.agentTurnId,
                    teamCredentialDenial: denial,
                });
                else if (evidence?.requestAuthUsageLimit?.limitCategory === 'auth_invalid') {
                    const refusal = createProviderErrorV1('provider_endpoint_unauthorized');
                    issue = { ...issue, source: 'auth_error', code: refusal.code,
                        sanitizedPreview: summarizeProviderRefusalV1(refusal)[0],
                        usageLimit: { ...evidence.requestAuthUsageLimit, recoverability: 'manual' } };
                }
                else if (evidence?.requestAuthUsageLimit) {
                    issue = classifyPrimarySessionRuntimeIssue({
                        provider: params.agentId, cause: 'usage_limit',
                        error: { details: { usageLimit: evidence.requestAuthUsageLimit },
                            failureCause: { ...issue.failureCause, phase: 'turn', failureReason: 'usage_limit' } },
                        occurredAt: issue.occurredAt, agentTurnId: issue.agentTurnId,
                    });
                }
                else if (evidence?.managedGatewayFailure) {
                    const gatewayFailure = evidence.managedGatewayFailure;
                    const grantRefusal = gatewayFailure.actionCause?.phase === 'session.connected_account_grant'
                        ? gatewayFailure.actionCause.errorCode : null;
                    const authorityUnavailable = gatewayFailure.actionCause?.errorCode === NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE;
                    issue = classifyPrimarySessionRuntimeIssue({
                        provider: params.agentId, cause: 'session_error',
                        error: {
                            code: grantRefusal ?? (authorityUnavailable ? NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE : 'provider_endpoint_unavailable'),
                            ...(grantRefusal ? { data: { error: { type: 'permission_error', code: grantRefusal } } } : {}),
                            failureCause: { ...gatewayFailure, phase: 'turn', failureReason: 'unknown',
                                ...(authorityUnavailable ? { code: NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE } : {}) },
                        },
                        occurredAt: issue.occurredAt, agentTurnId: issue.agentTurnId,
                    });
                }
                // Agents word a refused request differently, often as a failed sign-in.
                // One that already names the limit keeps its own report.
                else if (evidence?.providerLimit && issue.source !== 'usage_limit') issue = classifyPrimarySessionRuntimeIssue({
                    provider: params.agentId, cause: 'usage_limit', error: { data: evidence.providerLimit },
                    occurredAt: issue.occurredAt, agentTurnId: issue.agentTurnId,
                });
                if (evidence?.carrierFailure) issue = { ...issue, failureCause: {
                    phase: 'turn', failureReason: 'unknown', ...issue.failureCause,
                    carrierFailure: evidence.carrierFailure,
                } };
                const applied = !!denial || !!evidence?.managedGatewayFailure || !!evidence?.providerLimit || !!evidence?.requestAuthUsageLimit || !!evidence?.carrierFailure;
                recordEnrichment(applied ? 'applied' : 'skipped', applied ? undefined : 'evidence_absent');
            } catch {
                logger.debug('[session-turn] Broker refusal evidence unavailable');
                recordEnrichment('skipped', 'evidence_absent');
            }
            return issue;
        } : undefined;

    return createSharedSessionTurnLifecycle({
        ...runtime,
        classifyTurnFailure: event => classifyPrimarySessionRuntimeIssue({
            provider: params.agentId,
            cause: 'session_error',
            error: event.diagnostic,
            occurredAt: event.emittedAtMs,
            ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        }),
        ...(enrichTurnFailure ? { enrichTurnFailure } : {}),
        debug: message => logger.debug(message),
        onPublicationFailure: details => logger.infoFile('[provider-broker-application]', {
            stage: 'turn_publication', sessionId, pid: process.pid, ...details, outcome: 'failed',
        }),
    });
}
