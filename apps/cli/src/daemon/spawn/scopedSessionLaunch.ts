import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { matchesInstalledRestrictedSpawnBinding, matchesInstalledRestrictedSpawnScope, readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { ConnectedServicesBindingsIngressSchema } from '../connectedServices/parseConnectedServicesBindings';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { keepStartRole } from '../sessions/scopedSessionRole';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readAgentCredentialEnvironmentNames } from './resolveSpawnChildEnvironment';
import { readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readRestrictedSessionBirthCarrier, readRestrictedSessionKeyDigest } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { REQUESTER_AGENT_CREDENTIAL_REQUIRED } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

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

/** Who a scoped Session runs for. The Home signed this start for that person and this installation. */
export type ScopedSessionRequester = Readonly<{
  attribution: RequesterWorkAttributionV1;
  homeServerIdentityId: string;
  /** Kept so this Machine can run the Session again: the signed start, the start values, and references to its picks. */
  start?: Pick<ExternalActionExecutionAuthorizationV1, 'v' | 'token' | 'binding'>;
  startValues?: RestrictedSessionStartValuesV1;
  /** The Role the start chose. Only the start brings its text; a change while the Session runs removes it. */
  role?: SessionRolesV1;
  /** Names the encrypted Session's key, which the Machine doesn't keep. */
  sessionKeyDigest?: string;
  picks?: Pick<SpawnSessionOptions, 'secretReferenceOverlay' | 'teamCredentialBindings'>;
  /** What limits the start; null where it sets no limit. The Session's own settings are sealed for its person. */
  limits?: Readonly<{ [Limit in SessionStartLimit]: NonNullable<SpawnSessionOptions[Limit]> | null }>;
}>;

type SessionStartLimit = 'allowedTools' | 'unlistedTools' | 'nativeSandbox' | 'workspaceWrites' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived';

type ScopedLaunchInput = Readonly<{
  token: string;
  options: Pick<SpawnSessionOptions, 'spawnActionContext' | 'scopedSessionReopen' | 'secretReferenceOverlay' | 'teamCredentialBindings'
    | 'initialSessionRolesV1' | SessionStartLimit>;
}>;

/** The signed start this launch runs on, when it is one for this installation. */
export function readScopedSessionStart({ token, options }: ScopedLaunchInput): ExternalActionExecutionAuthorizationV1 | undefined {
  const authorization = options.spawnActionContext?.externalActionExecutionAuthorization;
  const scope = readRestrictedMachineCredentialScope(token);
  return authorization && (options.scopedSessionReopen ? matchesInstalledRestrictedSpawnBinding(scope, authorization.binding)
    : matchesInstalledRestrictedSpawnScope(scope, authorization)) ? authorization : undefined;
}

export function readScopedSessionRequester(input: ScopedLaunchInput): ScopedSessionRequester | undefined {
  const authorization = readScopedSessionStart(input);
  if (!authorization) return undefined;
  const { options } = input;
  if (options.scopedSessionReopen) return options.scopedSessionReopen.requester;
  const { v, token, binding } = authorization;
  const { serverIdentityId, accountId, machineId, installationId } = binding;
  const opened = readRestrictedSessionBirthCarrier(authorization);
  // Without that person's sign-in the start brings only the Role it runs as, which is kept below.
  const startValues = opened?.startValues && (opened.birth.credentials ? opened.startValues : { ...opened.startValues, roles: undefined });
  const sessionKeyDigest = readRestrictedSessionKeyDigest(authorization);
  const { secretReferenceOverlay, teamCredentialBindings, allowedTools, unlistedTools, nativeSandbox, approvalProfileId, approvalProfileTeamOrGroupDerived } = options;
  // A Role that may not write stays that way.
  const workspaceWrites = readSessionWorkspaceWritesV1({ workspaceWrites: options.workspaceWrites,
    ...(options.initialSessionRolesV1 ? { work: { sessionRolesV1: options.initialSessionRolesV1 } } : {}) });
  return { attribution: { serverId: serverIdentityId, accountId, machineId, installationId }, homeServerIdentityId: serverIdentityId,
    ...(sessionKeyDigest ? { sessionKeyDigest } : {}),
    // A started Review has its own owner, which starts it again.
    ...(binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 ? { start: { v, token, binding }, ...(startValues ? { startValues } : {}),
      ...(options.initialSessionRolesV1 ? { role: keepStartRole(options.initialSessionRolesV1, startValues) } : {}),
      ...(secretReferenceOverlay || teamCredentialBindings ? { picks: { ...(secretReferenceOverlay ? { secretReferenceOverlay } : {}),
        ...(teamCredentialBindings ? { teamCredentialBindings } : {}) } } : {}) } : {}),
    limits: { allowedTools: allowedTools ?? null, unlistedTools: unlistedTools ?? null, nativeSandbox: nativeSandbox ?? null,
      workspaceWrites: workspaceWrites ?? null, approvalProfileId: approvalProfileId ?? null,
      approvalProfileTeamOrGroupDerived: approvalProfileTeamOrGroupDerived ?? null } };
}

/**
 * Whether a launch is the Machine owner's own: only then may it use this Machine's Agent sign-in
 * and what its owner exported. An admitted requester brings the answer; otherwise a scoped Session,
 * and a stored Session that belongs to somebody else, are not the owner's.
 */
export function allowsNativeAccountCredentials(
  options: Pick<SpawnSessionOptions, 'requesterSessionBootstrap' | 'spawnActionContext'>,
  launch: Readonly<{ token?: string; storedSession?: Parameters<typeof readSessionAccessProjectionRoleV1>[0] }> = {},
): boolean {
  if (options.requesterSessionBootstrap) return options.requesterSessionBootstrap.allowNativeAccountCredentials === true;
  return !isScopedSessionLaunch({ token: launch.token ?? '', options })
    && (!launch.storedSession || readSessionAccessProjectionRoleV1(launch.storedSession) === 'owner');
}

/** The one refusal for a connected account or Team credential, which can't go to another person's Machine yet. */
export function refuseScopedSessionCredential(): ScopedLaunchRefusal {
  return projectSpawnValidationFailure('connected_account_session_binding_unavailable',
    'This credential can’t be used on someone else’s computer yet. Choose a saved secret for this Agent, or use your own computer.');
}

/** A model used through the Team's own computer needs the person's sign-in, which a computer with Restricted access never gets. */
function refuseTeamModelOnRestrictedComputer(): ScopedLaunchRefusal {
  return projectSpawnValidationFailure('connected_account_session_binding_unavailable',
    'This computer has restricted access. Use this Team model on a computer with Full access.');
}

/**
 * Refuse before any workspace or Session exists when the start names nothing the Agent can sign in with.
 * Agents whose CLI credential check only observes local inventory own their launch-time sign-in.
 */
export async function resolveScopedSessionCredentialRefusal(input: Readonly<{
  agentId: string | null;
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'acquireAgentCatalogEntry'>;
  connectedServices: SpawnSessionOptions['connectedServices'];
  environmentVariables: Readonly<Record<string, string>>;
  /** The start brought the requester's own Provider connection, which is the Agent's sign-in. */
  suppliedProvider: boolean;
  /** The service whose picked account feeds the model's Provider. The Agent doesn't sign in with it. */
  modelSourceServiceId?: string;
  /** Grants are opened only by a Session birth; a reopening has none to read. */
  grantedSecrets: SpawnSessionOptions['secretReferenceOverlay'];
  /** The variables whose values the start itself brings as its own grant. */
  suppliedSecretNames?: readonly string[] | undefined;
  /** A new Session gets each account the person picked, their own or a direct Team pick, as its own grant; a reopening has none to read. */
  startsSession: boolean;
  /** The member's Team picks; each direct pick arrives as its own grant, sealed by the member's device. */
  teamCredentialBindings: SpawnSessionOptions['teamCredentialBindings'];
  modelSelection?: SpawnSessionOptions['modelSelection'];
  /** A start with Full access carries the person's own sign-in, one with Restricted access doesn't. `none` is a start no person makes. */
  requesterSignIn?: 'carried' | 'restricted_computer' | 'none';
}>): Promise<ScopedLaunchRefusal | null> {
  const bindings = ConnectedServicesBindingsIngressSchema.safeParse(input.connectedServices);
  if (!bindings.success) return projectSpawnValidationFailure('connected_service_bindings_invalid');
  const pickedByService = Object.entries(bindings.data?.bindingsByServiceId ?? {}).filter(([, binding]) => binding.source !== 'native');
  const picked = pickedByService.map(([, binding]) => binding);
  const teamModelPicked = input.modelSelection?.v === 2 && input.modelSelection.ref.source === 'team_resource'
    || input.teamCredentialBindings?.some(binding => binding.resourceId !== null && binding.slot.kind === 'provider_model');
  const teamPurposes = input.teamCredentialBindings?.filter(binding => binding.resourceId !== null && binding.slot.kind !== 'provider_model') ?? [];
  const teamSelection = input.startsSession ? readRestrictedSpawnTeamSelectionV1({ connectedServices: bindings.data,
    teamCredentialBindings: input.teamCredentialBindings, modelSelection: input.modelSelection }) : [];
  const granted = teamSelection?.filter(({ pick }) => pick.slot.kind === 'connected_service_purpose');
  const teamModel = teamSelection?.find(({ pick }) => pick.slot.kind === 'provider_model');
  // The key of a direct one comes as this Session's own grant, and its signed start reads the rest.
  const keyComesAlong = input.requesterSignIn === 'restricted_computer' && teamModel?.pick.deliveryMode === 'direct';
  if (teamModelPicked && input.requesterSignIn === 'restricted_computer' && !keyComesAlong) return refuseTeamModelOnRestrictedComputer();
  const grantedResources = new Set(granted?.map(({ pick }) => pick.resourceId));
  // A brokered purpose needs the Home to act for the member in the Agent itself, which this Machine cannot.
  if (!granted || granted.length !== teamPurposes.length || (teamModelPicked && (!teamModel || input.requesterSignIn !== 'carried' && !keyComesAlong)) || picked.some(binding => !(
    (input.startsSession && binding.source === 'connected' && binding.selection === 'profile')
    || (binding.source === 'team_resource' && binding.deliveryMode === 'direct' && grantedResources.has(binding.resourceId))))) {
    return refuseScopedSessionCredential();
  }
  // The picked connected account is the Agent's sign-in.
  if (pickedByService.some(([serviceId]) => serviceId !== input.modelSourceServiceId)) return null;
  if (!input.agentId) return projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE);
  const agent = input.registry.contributes.agentDefinitionsById.get(input.agentId);
  const entry = await input.registry.acquireAgentCatalogEntry?.(input.agentId);
  // A key also reaches the Agent under a name it declares only for its connected accounts.
  const signInNames = [...readAgentCredentialEnvironmentNames(agent),
    ...entry?.connectedAccountEnvironmentUses?.filter(use => use.signsIn).map(use => use.environmentKey) ?? []];
  const selected = input.suppliedProvider || teamModel !== undefined || picked.length > 0 || signInNames.some(name => Boolean(input.environmentVariables[name]?.trim())
    || Object.hasOwn(input.grantedSecrets?.bindings ?? {}, name) || input.suppliedSecretNames?.includes(name));
  const observesLocalCredentials = !selected && (await entry?.getCliAuthSpec?.())?.observesLocalCredentials;
  if (!selected && !(agent?.identity && isCustomAcpAgentContributionIdentityV1(agent.identity)) && !observesLocalCredentials) {
    const errorCode = SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT;
    const message = 'Choose a credential you can use for this Agent.';
    return { type: 'error', errorCode,
      errorMessage: message, agentId: input.agentId,
      errorDetail: { kind: 'launch_error', code: errorCode, message,
        failureCause: { code: REQUESTER_AGENT_CREDENTIAL_REQUIRED, phase: 'authentication', failureReason: 'authentication_required' } } };
  }
  // The Agent must be able to run in a home of its own, away from the Machine owner's sign-in.
  const descriptor = await entry?.getConnectedServiceStateSharingDescriptor?.();
  return descriptor?.nativeHome?.environmentKey ? null
    : projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE);
}
