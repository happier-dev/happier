import {
  computeExternalActionRequestEnvelopeDigestV1,
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionDaemonDispatchRequest,
} from '@happier-dev/protocol/actions';

/** A dispatch as the Home admits it for the computer's own Account: the signed binding repeats what the request names. */
export function authorizedDispatch<T extends ExternalActionDaemonDispatchRequest>(request: T): T & {
  executionAuthorization: NonNullable<ExternalActionDaemonDispatchRequest['executionAuthorization']>;
} {
  return {
    ...request,
    executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: `authorization-${request.actionId}`,
      binding: {
        serverIdentityId: 'server-reserved-rpc',
        accountId: request.principal.accountId,
        ...('credentialId' in request.principal ? {
          principalId: request.principal.principalId,
          credentialId: request.principal.credentialId,
          grant: request.principal.grant,
        } : { authentication: request.principal.authentication }),
        machineId: request.placement.machineId,
        custodianAccountId: request.principal.accountId,
        installationId: 'installation-1',
        actionId: request.actionId,
        requestId: request.envelope.requestId ?? 'server-generated-request-id',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        target: request.envelope.target ?? { kind: 'machine', machineId: request.placement.machineId },
      },
    }),
  };
}
