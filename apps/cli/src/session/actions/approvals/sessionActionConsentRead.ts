import { AsyncLocalStorage } from 'node:async_hooks';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { BoundSessionApprovalConsentsV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';

import type { BoundApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

type Caller = Readonly<{ token: string; sessionId: string; requestId?: string }>;
type ConsentRead = Promise<BoundSessionApprovalConsentsV1 | null>;
type Invocation = Caller & {
  serverHttpBaseUrl: string;
  closed: boolean;
  consentRead?: ConsentRead;
  profileRead?: { id: string; binding: Promise<BoundApprovalProfileV1> };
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
    invocation.profileRead = undefined;
  }
}

/** Called only after the CLI has qualified the bearer and stamped caller Session. */
export function readSessionActionConsentOnce(caller: Caller, read: () => ConsentRead): ConsentRead {
  const invocation = readInvocation(caller, resolveServerHttpBaseUrl());
  return invocation ? invocation.consentRead ??= read() : read();
}

/** The descriptor and executor use the same binding to the same Session profile. */
export function readSessionActionProfileOnce(
  caller: Caller & Readonly<{ serverHttpBaseUrl: string }>, id: string,
  read: () => Promise<BoundApprovalProfileV1>,
): Promise<BoundApprovalProfileV1> {
  const invocation = readInvocation(caller, normalizeServerHttpBaseUrl(caller.serverHttpBaseUrl));
  if (!invocation) return read();
  const admitted = invocation.profileRead ??= { id, binding: read() };
  return admitted.id === id ? admitted.binding : read();
}

function readInvocation(caller: Caller, serverHttpBaseUrl: string): Invocation | undefined {
  const invocation = currentInvocation.getStore();
  if (!invocation || invocation.closed || !caller.requestId || caller.requestId !== invocation.requestId
    || caller.token !== invocation.token || caller.sessionId !== invocation.sessionId
    || serverHttpBaseUrl !== invocation.serverHttpBaseUrl) return undefined;
  return invocation;
}
