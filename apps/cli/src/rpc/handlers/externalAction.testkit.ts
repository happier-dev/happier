import {
  computeExternalActionRequestEnvelopeDigestV1,
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionDaemonDispatchRequest,
} from '@happier-dev/protocol/actions';
import { projectExternalActionContributedActionEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

export const testAccountActionCustody = {
  kind: 'account',
  admitPlainOwnAccount: async () => {},
  readInstalledAccountKeys: async () => undefined,
} as const;

/** A dispatch as the Home admits it for the computer's own Account: the signed binding repeats what the request names. */
export function authorizedDispatch<T extends ExternalActionDaemonDispatchRequest>(request: T): T & {
  executionAuthorization: NonNullable<ExternalActionDaemonDispatchRequest['executionAuthorization']>;
} {
  const contributed = projectExternalActionContributedActionEnvelopeV1(request);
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
        // Home stamps the Account's mode on every admitted call; only a plain Account sends the plain envelope.
        accountEncryptionMode: request.envelope.v === 2 ? 'e2ee' : 'plain',
        installationId: 'installation-1',
        actionId: request.actionId,
        ...(contributed ? { contributedActionId: formatQualifiedPluginActionId(contributed) } : {}),
        requestId: request.envelope.requestId ?? 'server-generated-request-id',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        target: request.envelope.target ?? { kind: 'machine', machineId: request.placement.machineId },
      },
    }),
  };
}
