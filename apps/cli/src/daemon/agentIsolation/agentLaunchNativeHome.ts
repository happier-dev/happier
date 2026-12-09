import { join } from 'node:path';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';
import { ensurePrivateConnectedServiceMaterializedRoot } from '../connectedServices/materialize/privateMaterializedRoot';

/** Shared by native Agent launch and finite operations that read or write its retained state. */
export const AGENT_LAUNCH_NATIVE_HOME_RELATIVE_PATH = 'native-home';

export function resolveAgentLaunchNativeHomeDirectory(runtimeHome: string): string {
  return join(runtimeHome, AGENT_LAUNCH_NATIVE_HOME_RELATIVE_PATH);
}

export async function prepareAgentLaunchNativeHome(runtimeHome: string): Promise<void> {
  await ensurePrivateConnectedServiceMaterializedRoot(runtimeHome);
  await ensurePrivateConnectedServiceMaterializedRoot(resolveAgentLaunchNativeHomeDirectory(runtimeHome));
}

export function resolveAgentLaunchNativeHome(
  runtimeHome: string,
  descriptor: ConnectedServiceStateSharingDescriptor | null | undefined,
  use?: 'provider_binding',
) {
  if (descriptor?.providerSupportStatus !== 'supported' || !descriptor.nativeHome) return undefined;
  const providerBindingFx = use === 'provider_binding' && areSameAgentRoutingIdentity(descriptor.providerId, 'fx');
  if (use === 'provider_binding' && !providerBindingFx && !areSameAgentRoutingIdentity(descriptor.providerId, 'kimi')) return undefined;
  const directory = resolveAgentLaunchNativeHomeDirectory(runtimeHome);
  const stateRootKey = descriptor.state.rootEnvironmentKey;
  return {
    directory,
    environment: {
      [descriptor.nativeHome.environmentKey]: directory,
      ...(stateRootKey ? { [stateRootKey]: directory } : {}),
      // FX_HOME points to the profile, which FX also finds at HOME/.fx.
      ...(providerBindingFx ? { FX_HOME: join(directory, '.fx') } : {}),
    },
  };
}
