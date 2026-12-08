import { AsyncLocalStorage } from 'node:async_hooks';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { BoundSessionApprovalConsentsV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';

type Caller = Readonly<{ token: string; sessionId: string; requestId?: string }>;
type ConsentRead = Promise<BoundSessionApprovalConsentsV1 | null>;
type Invocation = Caller & {
  serverHttpBaseUrl: string;
  closed: boolean;
  consentRead?: ConsentRead;
};
const currentInvocation = new AsyncLocalStorage<Invocation>();

/** The local placement query and dispatch share one Session invocation. Nested
 * work with the same bearer, Home, Session and request ID belongs to that
 * invocation and can reuse its read until the outer scope closes. */
export async function withSessionActionConsentRead<T>(
  caller: Caller & Readonly<{ serverHttpBaseUrl: string }>, run: () => Promise<T>,
): Promise<T> {
  const invocation: Invocation = { ...caller, serverHttpBaseUrl: normalizeServerHttpBaseUrl(caller.serverHttpBaseUrl), closed: false };
  try { return await currentInvocation.run(invocation, run); }
  finally {
    invocation.closed = true;
    invocation.consentRead = undefined;
  }
}

/** Called only after the CLI has qualified the bearer and stamped caller Session. */
export function readSessionActionConsentOnce(caller: Caller, read: () => ConsentRead): ConsentRead {
  const invocation = currentInvocation.getStore();
  if (!invocation || invocation.closed || !caller.requestId || caller.requestId !== invocation.requestId
    || caller.token !== invocation.token || caller.sessionId !== invocation.sessionId
    || resolveServerHttpBaseUrl() !== invocation.serverHttpBaseUrl) return read();
  return invocation.consentRead ??= read();
}
