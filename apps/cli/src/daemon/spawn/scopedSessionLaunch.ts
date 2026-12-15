import { SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { ConnectedServicesBindingsIngressSchema } from '../connectedServices/parseConnectedServicesBindings';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readAgentCredentialEnvironmentNames } from './resolveSpawnChildEnvironment';

type ScopedLaunchRefusal = Extract<SpawnSessionResult, { type: 'error' }>;

/**
 * Another person's Session on this Machine, started or reopened without their
 * sign-in. The installed Account is only its transport: it supplies no Settings,
 * Agent sign-in, connected account, Provider or Project to the launch.
 */
export function isScopedSessionLaunch(input: Readonly<{
  token: string;
  options: Pick<SpawnSessionOptions, 'spawnActionContext'>;
}>): boolean {
  return readRestrictedMachineCredentialScope(input.token) !== undefined
    || input.options.spawnActionContext?.externalActionExecutionAuthorization?.binding.restrictedTarget === true;
}

/** The Machine's native Agent sign-in belongs to its installed Account, unless a requester was admitted to it. */
export function allowsNativeAccountCredentials(
  options: Pick<SpawnSessionOptions, 'requesterSessionBootstrap'>,
): boolean {
  return !options.requesterSessionBootstrap || options.requesterSessionBootstrap.allowNativeAccountCredentials === true;
}

/**
 * Refuse before any workspace or Session exists when the start names nothing the Agent can sign in with.
 * A custom Agent declares no sign-in, so it starts with what it was given and reports its own.
 */
export async function resolveScopedSessionCredentialRefusal(input: Readonly<{
  agentId: string | null;
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'acquireAgentCatalogEntry'>;
  connectedServices: SpawnSessionOptions['connectedServices'];
  environmentVariables: Readonly<Record<string, string>>;
  /** Grants are opened only by a Session birth; a reopening has none to read. */
  grantedSecrets: SpawnSessionOptions['secretReferenceOverlay'];
}>): Promise<ScopedLaunchRefusal | null> {
  const bindings = ConnectedServicesBindingsIngressSchema.safeParse(input.connectedServices);
  if (!bindings.success) return projectSpawnValidationFailure('connected_service_bindings_invalid');
  const selectedAccount = Object.entries(bindings.data?.bindingsByServiceId ?? {})
    .find(([, binding]) => binding.source !== 'native');
  if (selectedAccount) {
    const [serviceId, binding] = selectedAccount;
    const name = binding.source === 'connected'
      ? binding.selection === 'group' ? binding.groupId : binding.profileId : 'Team credential';
    return projectSpawnValidationFailure('connected_account_session_binding_unavailable',
      `Connected account '${name}' (${serviceId}) can't be used on another person's Machine yet. Select a saved secret for this Agent instead.`);
  }
  if (!input.agentId) return projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable');
  const agent = input.registry.contributes.agentDefinitionsById.get(input.agentId);
  const selected = [...readAgentCredentialEnvironmentNames(agent)].some(name => Boolean(input.environmentVariables[name]?.trim())
    || Object.hasOwn(input.grantedSecrets?.bindings ?? {}, name));
  if (!selected && !(agent?.identity && isCustomAcpAgentContributionIdentityV1(agent.identity))) {
    return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT,
      errorMessage: `Sign in to Agent '${input.agentId}' before starting a session.`, agentId: input.agentId };
  }
  // The Agent must be able to run in a home of its own, away from the Machine owner's sign-in.
  const entry = await input.registry.acquireAgentCatalogEntry?.(input.agentId);
  const descriptor = await entry?.getConnectedServiceStateSharingDescriptor?.();
  return descriptor?.nativeHome?.environmentKey ? null
    : projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', 'Requester Agent credential isolation unavailable');
}
