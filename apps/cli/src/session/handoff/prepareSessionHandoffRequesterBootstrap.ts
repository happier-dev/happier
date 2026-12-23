import type {
  SessionRequesterHandoffBootstrapRpcRequestV1,
  SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema,
  SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { proveSessionRequesterRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { z } from 'zod/mini';

import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';

type HandoffBootstrapRequest =
  | Omit<SessionRequesterHandoffBootstrapRpcRequestV1, 'requesterBootstrap'>
  | Omit<z.infer<typeof SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema>, 'requesterBootstrap'>
  | Omit<z.infer<typeof SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema>, 'requesterBootstrap'>;

/** The target receives the person's sign-in. Their own Machine opens the Session with the keys its daemon holds. */
export async function prepareSessionHandoffRequesterBootstrap(input: Readonly<{ request: HandoffBootstrapRequest; credentials: StoredCredentials }>) {
  const keys = resolveAccountProofKeys(input.credentials);
  const request = { ...input.request, requesterBootstrap: { v: 1 as const, disposition: 'ordinary_requester' as const,
    credentials: await encodeRequesterCredentials(input.credentials) } };
  return keys.contentRoot || keys.contentKey ? proveSessionRequesterRequestV1(request, keys) : request;
}
