import type { SignedProviderBrokerActionRouteGrantV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import type { InvokeTargetActionParams } from '@/plugins/runtime/invocation/targetActionRegistry';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';

export type BrokeredDeploymentSource = Readonly<{
  source: NonNullable<PluginInvocationServicesSeed['deploymentSource']>;
  execInvocationSignal?: InvokeTargetActionParams['execInvocationSignal'];
  execOutputObserver?: InvokeTargetActionParams['execOutputObserver'];
}>;

/** The native carrier authenticates the signed grant. The admitted folder port stays in this daemon.
 * A target plugin must never run the folder's own code with the provider key in its environment. */
export function createTeamCredentialDeploymentSourceHandoff() {
  const pending = new Map<string, BrokeredDeploymentSource>();
  return {
    retain(authority: SignedProviderBrokerActionRouteGrantV3, source: BrokeredDeploymentSource) {
      const key = authority.signature.valueBase64Url;
      pending.set(key, source);
      return () => { pending.delete(key); };
    },
    take(authority: SignedProviderBrokerActionRouteGrantV3) {
      const key = authority.signature.valueBase64Url;
      const source = pending.get(key);
      pending.delete(key);
      return source;
    },
  };
}
