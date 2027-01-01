import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { readSessionSetupConnectedResourceIdsV1, readSessionStartSourceV1, usesRequesterSessionSetupConnectedAccountsV1, type SessionStartConnectedAccountLayersV1,
  type SessionStartConnectedServiceFactsV1, type SessionStartConnectedServiceOverridesV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import { createAccountServerActionDeps, type AccountServerActionFixedHome } from '@/api/accountServerActionDeps';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { resolveTokenStartContext } from '@/session/actions/tokenStartContext';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';
import { readTeamCredentialLaunchFailureCode } from '@/session/services/sessionTeamCredentialLaunchError';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { canReadPrivateSessionDefaults } from './cliManagedSessionDefaultsContext';
import { ConnectedServicesDefaultUnavailableError, readAgentPurposeDefaults, withSessionSpawnConnectedServicesDefaultContext } from '@/session/services/spawnConnectedServicesDefaults';

type AccountRead = Readonly<{
  overrides?: SessionStartConnectedServiceOverridesV1;
  agentId: string;
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  homeReadConnection?: import('@/api/client/retryHomeOperation').HomeReadConnection;
  context: ActionExecutorContext;
  executionMachineId?: string;
}> & Pick<Parameters<typeof createAccountServerActionDeps>[0],
  'serverIdentityId' | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey'> & AccountServerActionFixedHome;
type Input = AccountRead & Readonly<{ choices: SessionStartConnectedAccountLayersV1; heldAgentTarget?: AgentExecutionTargetV1 }>;

type BoundConnectedCredentialHome = AccountServerActionFixedHome
  & Pick<Parameters<typeof createAccountServerActionDeps>[0],
    'serverIdentityId' | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey' | 'isCredentialCurrent'>
  & Readonly<{ credentials: StoredCredentials; context: ActionExecutorContext; openedRequester?: boolean }>;

export function bindSessionConnectedCredentialHome(input: BoundConnectedCredentialHome) {
  const { context: rootContext, openedRequester, credentials, ...home } = input;
  const { externalActionExecutionAuthorization: _root, externalActionTarget: _target, ...ownContext } = rootContext;
  const context = openedRequester ? ownContext : rootContext;
  let deps: ReturnType<typeof createAccountServerActionDeps> | undefined;
  return ((request) => {
    deps ??= createAccountServerActionDeps({ ...home, credentials, token: credentials.token });
    return deps.homeDomainAction!({ ...request, context });
  }) satisfies NonNullable<ReturnType<typeof createAccountServerActionDeps>['homeDomainAction']>;
}

/** The start as the token's owner, or null when this start's API token doesn't stand for the owner of this computer. */
export async function readTokenOwnerContext(input: Pick<Input, 'context' | 'executionMachineId' | 'credentials' | 'serverHttpBaseUrl'
  | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey'>): Promise<ActionExecutorContext | null> {
  const { context, executionMachineId, externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: privateKey } = input;
  if (!executionMachineId) return null;
  const carried = await resolveTokenStartContext(context, { machineId: executionMachineId, credentials: input.credentials,
    installation: installationId && privateKey ? { installationId, privateKey } : undefined,
    serverHttpBaseUrl: input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), ...(context.signal ? { signal: context.signal } : {}),
  }).catch(() => {
    context.signal?.throwIfAborted();
    // Home couldn't say whether the token is still valid, so nothing starts.
    throw createActionExecuteFailureError({ ok: false, errorCode: 'resource_unavailable', error: 'resource_unavailable', effectAttempted: false });
  });
  if (!carried.ok) throw createActionExecuteFailureError(carried);
  return carried.context === context ? null : carried.context;
}

export async function readSessionStartConnectedServiceFacts(input: Input): Promise<SessionStartConnectedServiceFactsV1> {
  const { choices } = input;
  const agent = { agentId: input.agentId, sessionSource: readSessionStartSourceV1(input.overrides) };
  const signal = input.context.signal;
  // A start from a Session carries its person's own Account transport. The accounts are read as
  // that person, never as the Machine's Account; a start that carries nobody's custody reads nothing.
  const pressed = input.credentials.pressedWorkflowRun;
  const held = input.credentials.heldWorkflowRun?.birth ?? (pressed?.launchFacts ? pressed : undefined);
  const requester = held || canReadPrivateSessionDefaults(input.credentials, input.context) ? undefined
    : readRequesterAccountActionTransportContext(input.context.externalActionExecutionAuthorization);
  // A full API token stands for its owner on their own computer, whose sign-in then reads the named accounts.
  const tokenOwner = requester === null ? await readTokenOwnerContext(input) : null;
  // Their own saved default is in their private Settings, which only some Sessions hold.
  if (requester === null && !tokenOwner || requester && !requester.readAccountSettings
    && usesRequesterSessionSetupConnectedAccountsV1(choices, readAgentPurposeDefaults(agent), input.overrides)) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      details: { reason: 'requester_account_unavailable' }, effectAttempted: false });
  }
  const { credentials, operationContext, context, serverHttpBaseUrl } = requester
    ? { credentials: requester.credentials, operationContext: undefined, context: input.context, serverHttpBaseUrl: requester.serverHttpBaseUrl }
    : tokenOwner ? { ...input, context: tokenOwner } : input;
  const purposes = await (async () => {
    const declared = readAgentPurposeDefaults(agent);
    if (!usesRequesterSessionSetupConnectedAccountsV1(choices, declared, input.overrides)) return declared;
    if (held) {
      // The Run already carries the requester's chosen defaults. Its sign-in cannot open private Settings.
      const defaults = input.heldAgentTarget && held.signIns?.defaultsByAgentTargetKey[buildBackendTargetKeyV2(input.heldAgentTarget)];
      return declared.map(purpose => {
        const binding = defaults?.bindingsByServiceId[buildQualifiedPluginContributionKey(purpose.service)];
        if (binding?.source !== 'connected') return purpose;
        return { ...purpose, target: binding.selection === 'profile'
          ? { kind: 'account' as const, account: { service: purpose.service, accountId: binding.profileId } }
          : { kind: 'group' as const, service: purpose.service, groupId: binding.groupId } };
      });
    }
    const admittedCatalog = input.purposeCatalog;
    if (admittedCatalog?.status === 'ready' && admittedCatalog.record.key === 'purposes') {
      return readAgentPurposeDefaults({ ...agent, purposeCatalog: admittedCatalog });
    }
    try {
      return await withSessionSpawnConnectedServicesDefaultContext({ credentials, operationContext, signal,
        // The person of an Agent's start can be on another Home than this connection.
        homeReadConnection: requester && requester.serverHttpBaseUrl !== input.serverHttpBaseUrl ? undefined : input.homeReadConnection },
        ({ purposeCatalog }) => readAgentPurposeDefaults({ ...agent, purposeCatalog }));
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof ConnectedServicesDefaultUnavailableError)) throw error;
      throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.code,
        details: error.details, failureCause: error.failureCause.actionCause, effectAttempted: false });
    }
  })();
  const resourceIds = readSessionSetupConnectedResourceIdsV1(choices, purposes, input.overrides);
  if (!resourceIds.length) return { purposes };
  const fixedHome: AccountServerActionFixedHome = input.serverId === undefined ? {}
    : { serverId: input.serverId, serverHttpBaseUrl: serverHttpBaseUrl ?? input.serverHttpBaseUrl };
  const homeDomainAction = bindSessionConnectedCredentialHome({ credentials, context,
    ...fixedHome, ...(requester ? { openedRequester: true, isCredentialCurrent: () => requester.isCurrent() } : {}), serverIdentityId: input.serverIdentityId,
    externalActionMachineInstallationId: input.externalActionMachineInstallationId,
    externalActionMachineRequestPrivateKey: input.externalActionMachineRequestPrivateKey,
  });
  try {
    const failures: NonNullable<SessionStartConnectedServiceFactsV1['resourceDiscovery']>['failures'][number][] = [];
    const resources = await readSessionTeamCredentialResourceCatalog({ resourceIds, applications: [],
      homeDomainAction, executionMachineId: input.executionMachineId, signal,
      onDiscoveryFailures: page => failures.push(...page) });
    return { purposes, resources, resourceDiscovery: { resourceIds, failures } };
  } catch (error) {
    signal?.throwIfAborted();
    const code = readTeamCredentialLaunchFailureCode(error) ?? 'resource_unavailable';
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
  }
}

/**
 * The saved default accounts of the person whose Session starts a setup nobody chose an account in. Undefined when
 * they saved none, or when that Session doesn't hold their Settings: the start then stays with the computer's sign-in.
 */
export async function readUnchosenSessionStartAccounts(input: AccountRead) {
  if (!readRequesterAccountActionTransportContext(input.context.externalActionExecutionAuthorization)?.readAccountSettings) return undefined;
  const own = ({ purpose }: SessionStartConnectedServiceFactsV1['purposes'][number]) => ({ purpose, choice: { account: 'own' as const } });
  const declared = readAgentPurposeDefaults({ agentId: input.agentId, sessionSource: readSessionStartSourceV1(input.overrides) });
  if (!declared.length) return undefined;
  const facts = await readSessionStartConnectedServiceFacts({ ...input, choices: { row: declared.map(own) } });
  const saved = facts.purposes.filter(({ target, teamResource }) => target || teamResource);
  return saved.length ? { facts, choices: saved.map(own) } : undefined;
}
