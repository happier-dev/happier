import type { AgentSessionControlContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { SessionGoalControlAdapterParams } from '@/session/goalControls/sessionGoalControlTypes';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import type { BoundAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

export type InactiveSessionControlLaunchScope = Readonly<{
  environment: Readonly<Record<string, string>>;
  nativeOperation?: import('../agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
  nativeHome?: AgentSessionControlContext['session']['nativeHome'];
  connectedAccounts: AgentSessionControlContext['session']['connectedAccounts'];
  exactPurposeBindingSubjectId?: string;
  agentCliLaunch?: BoundAgentCliLaunchSpec;
  providerBindingActive?: boolean;
  connectedAccountsOwner?: import('@/plugins/runtime/invocation/services/connectedAccounts').StablePluginConnectedAccountsOwner;
  assertCurrent(): Promise<void>;
  dispose(): Promise<void>;
}>;

export type ResolveInactiveSessionControlLaunchScope = (input: Readonly<{
  agentId: string;
  runtimeRegistryLease: PluginRuntimeRegistryLease;
  adapterParams: Pick<SessionGoalControlAdapterParams, 'sessionId' | 'rawSession' | 'metadata' | 'cwd' | 'credentials'>;
  signal: AbortSignal;
}>) => Promise<InactiveSessionControlLaunchScope>;

export class InactiveSessionControlLaunchInputError extends PluginError {
  constructor(input: 'missing_directory' | 'missing_backend_target' | 'agent_mismatch' | 'invalid_connected_services'
    | (Pick<SessionSpawnLaunchErrorV1, 'code' | 'message'> & {
      profileRefusal: NonNullable<SessionSpawnLaunchErrorV1['profileRefusal']>;
    }), options?: ErrorOptions) {
    super(typeof input === 'string'
      ? { code: `inactive_agent_launch_scope_${input}`, message: `The Session launch binding was refused (${input})` }
      : { code: input.code, message: input.message, details: { profileRefusal: input.profileRefusal } }, options);
  }
}

/** A launch owner's user-facing diagnostic for a stopped Session control. */
export class InactiveSessionControlLaunchRefusal extends PluginError {}

export class InactiveSessionControlProviderError extends PluginError {
  constructor(providerError: ProviderErrorV1, message: string, cause?: unknown) {
    super({
      code: providerError.code, retryable: providerError.retryable, message,
      details: { providerError: normalizeStrictJsonValue(providerError) },
    }, { cause });
  }
}

// The daemon installs its existing admitted Session/Account launch composition.
// Controls outside that owner have no authority to borrow a host-default home.
let activeResolver: ResolveInactiveSessionControlLaunchScope | null = null;

export function bindInactiveSessionControlLaunchScope(resolver: ResolveInactiveSessionControlLaunchScope): () => void {
  activeResolver = resolver;
  return () => { if (activeResolver === resolver) activeResolver = null; };
}

export const resolveInactiveSessionControlLaunchScope: ResolveInactiveSessionControlLaunchScope = async input => {
  if (!activeResolver) throw new PluginError({
    code: 'inactive_agent_launch_scope_unavailable',
    message: 'The Session launch admission owner is unavailable',
  });
  return await activeResolver(input);
};
