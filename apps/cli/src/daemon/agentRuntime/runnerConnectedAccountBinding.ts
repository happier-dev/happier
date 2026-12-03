import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { isDeepStrictEqual } from 'node:util';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';

/** Keep SDK services on the requester owner, carrying the admitted subject when present. */
export function readRunnerConnectedAccountBinding(input: Readonly<{
  sessionId: string;
  runKey?: string;
  requesterWorkAttribution?: RequesterWorkAttributionV1;
  connectedServiceRuntimeRegistry: ConnectedServiceRuntimeRegistry;
  requester?: Pick<RequesterSessionRuntimeContext, 'connectedAccountsOwner' | 'connectedServiceRuntimeRegistry'>;
}>) {
  const requester = input.requesterWorkAttribution;
  const registry = input.runKey ? input.connectedServiceRuntimeRegistry.scopeToRequester(target =>
    target.sessionId === input.sessionId && (!target.requesterWorkAttributionV1
      || isDeepStrictEqual(target.requesterWorkAttributionV1, requester))) : input.requester?.connectedServiceRuntimeRegistry;
  const readTarget = () => input.runKey ? registry?.getRunTargetByRunKey(input.runKey) ?? null
    : registry?.getBySessionId(input.sessionId) ?? null;
  const target = readTarget();
  if (input.runKey && !target && input.connectedServiceRuntimeRegistry.getRunTargetByRunKey(input.runKey)) {
    throw new PluginError({ code: 'credential_scope_denied', retryable: false,
      message: 'Execution Run material belongs to a different requester or Session' });
  }
  return {
    target,
    // The scoped view follows the admitted Run's canonical auth refresh, while
    // withdrawal or another Session/requester at that key cannot provide bytes.
    readTarget,
    binding: {
      ...(input.requester ? { connectedAccountsOwner: input.requester.connectedAccountsOwner } : {}),
      ...(target?.exactPurposeBindingSubjectId ? { exactPurposeBindingSubjectId: target.exactPurposeBindingSubjectId } : {}),
    },
  };
}
