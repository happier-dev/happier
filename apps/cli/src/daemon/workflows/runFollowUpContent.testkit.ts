import type { ActionExecutorContext } from '@happier-dev/protocol';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { prepareApiTokenDeploymentAccountProjection } from '../sessionEncryption/requesterAccountActionProjection';

type Authorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;

/** The signed root of one token start, as the computer holds it once Home admitted the request. */
export function createTokenStartRoot(options: Readonly<{
  token?: string; grant?: ApiTokenGrantV1; custodianAccountId?: string; mode?: 'plain' | 'e2ee'; requestId?: string; actionId?: string;
}> = {}): Authorization {
  const mode = options.mode ?? 'e2ee';
  const binding = {
    serverIdentityId: 'srv_home', accountId: 'account-a', principalId: 'account-a',
    credentialId: '11111111-1111-4111-8111-111111111111', grant: options.grant ?? API_TOKEN_FULL_GRANT_V1,
    accountEncryptionMode: mode, machineId: 'machine-a', installationId: 'installation-a',
    custodianAccountId: options.custodianAccountId ?? 'account-a', actionId: options.actionId ?? WORKFLOW_RUN_START_ACTION_ID_V1,
    requestId: options.requestId ?? 'suite-start', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine-a' },
  };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: options.token ?? 'signed-start', binding });
  return Object.defineProperty({ ...root }, 'requesterHttpProjection', { enumerable: false, value: {
    accountId: 'account-a', serverId: 'srv_home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://token.test',
    accountEncryptionMode: mode, isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
  } });
}

/** The start request with its opened Account content. Ending the request aborts its signal and drops that content. */
export async function openTokenStart(options: Parameters<typeof createTokenStartRoot>[0] & Readonly<{ secret?: number }> = {}) {
  const authorization = createTokenStartRoot(options);
  const request = new AbortController();
  const opened = await prepareApiTokenDeploymentAccountProjection(authorization, request.signal, { openedOwnAccountRoot: {
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(options.secret ?? 7) } } });
  if (!opened) throw new Error('token_start_content_required');
  return { authorization, endRequest: () => { opened.dispose(); request.abort(); } };
}
