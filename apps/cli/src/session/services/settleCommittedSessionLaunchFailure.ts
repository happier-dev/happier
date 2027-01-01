import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { deliverSessionTurnMutation } from '@/api/session/client/transport/mutations/deliverSessionTurnMutation';
import { sanitizeConnectedServiceDiagnosticString } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { withConnectedAccountSignInFailure } from '@/daemon/connectedServices/runtimeAuth/attributeConnectedAccountSignInFailure';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { ConnectedAccountServiceKeyIngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** Settle a known pre-runner refusal on its already committed Session. */
export async function settleCommittedSessionLaunchFailure(args: Readonly<{
  token: string;
  sessionId: string;
  failure: Parameters<typeof projectSessionSpawnFailure>[0];
  lentSignIn?: boolean;
  authorizeRequest?: Parameters<typeof deliverSessionTurnMutation>[0]['resolveAuthorizationHeaders'];
}>): Promise<boolean> {
  const failure = projectSessionSpawnFailure(args.failure);
  // Its person stopped the start: no turn ran and nothing failed.
  if (failure.code === 'cancelled') return false;
  const launchError = 'launchError' in failure ? failure.launchError : undefined;
  const providerError = 'providerError' in failure ? failure.providerError : undefined;
  const code = launchError?.code ?? providerError?.code ?? args.failure.errorCode;
  const diagnostic = launchError?.uxDiagnostic;
  const service = ConnectedAccountServiceKeyIngressSchema.safeParse(diagnostic?.serviceId);
  const reconnect = diagnostic?.code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
    && service.success ? {
      serviceId: service.data, profileId: args.lentSignIn ? null : diagnostic.profileId ?? null,
      groupId: args.lentSignIn ? null : diagnostic.groupId ?? null,
    } : undefined;
  const ownerCause: ReturnType<typeof readSessionRuntimeFailureCause> = reconnect
    ? { phase: 'client_start', failureReason: 'authentication_required', code }
    : launchError?.failureCause ?? readSessionRuntimeFailureCause(providerError, 'client_start');
  const disposition = launchError?.childExit?.code ?? launchError?.childExit?.signal;
  const failureCause = ownerCause
    ? disposition == null || ownerCause.phase === 'workspace' || ownerCause.providerErrorCode !== undefined
      ? ownerCause
      : { ...ownerCause, providerErrorCode: disposition }
    : { phase: 'client_start' as const, failureReason: 'unknown' as const, code,
      providerErrorCode: disposition ?? sanitizeConnectedServiceDiagnosticString(code) };
  const agentId = diagnostic?.agentId ?? (typeof args.failure.agentId === 'string' ? args.failure.agentId : undefined);
  // The host ends this turn before any input was accepted.
  const lifecycle = createSessionTurnLifecycle({ ...(agentId ? { agentId } : {}),
    readTurnFacts: () => ({ initiator: 'host', workDepth: 0 }), session: {
    sessionId: args.sessionId,
    enqueueSessionTurnMutation: async mutation => {
      // This launch producer owns the binding. The turn classifier only receives Agent diagnostics.
      const published = mutation.action === 'fail' && reconnect
        ? { ...mutation, issue: withConnectedAccountSignInFailure({
          ...mutation.issue, code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired,
        }, reconnect) }
        : mutation;
      const delivery = await deliverSessionTurnMutation({ token: args.token, socket: null, mutation: published,
        ...(args.authorizeRequest ? { resolveAuthorizationHeaders: args.authorizeRequest } : {}),
      });
      if (!delivery.delivered) throw new Error(delivery.reason);
    },
  } });
  try {
    const issue = classifyPrimarySessionRuntimeIssue({ cause: failureCause.failureReason === 'authentication_required' ? 'auth_error'
      : failureCause.failureReason === 'usage_limit' ? 'usage_limit' : 'session_error',
      ...(agentId ? { provider: agentId } : {}),
      error: { code, severity: 'error', failureCause },
    });
    await lifecycle.failTurn({ allocateWhenIdle: true,
      issue,
    });
    return reconnect !== undefined;
  } finally { lifecycle.dispose(); }
}
