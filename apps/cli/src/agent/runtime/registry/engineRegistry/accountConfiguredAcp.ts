import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { buildConfiguredAcpAgentSelectionV1, isCustomAcpAgentContributionIdentityV1, type AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { agentRoutingIdAddressesContributionIdentityV1, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { listValueRefSecretIdsV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

import { readStoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { savedSecretOperationAdmissionStatus } from '@/settings/secrets/savedSecretCatalog';
import { acquireSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { SavedSecretResolutionError } from '@/settings/secrets/savedSecretCatalog';
import { refreshActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { materializeConfiguredAcpEnvironment } from '@/agent/acp/catalog/configured/materializeEnvironment';
import { AcpCatalogUnavailableError, requireReadyAcpCatalog, resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveBackend';
import { buildConfiguredAcpBackendSessionMetadata } from '@/agent/acp/catalog/configured/sessionMetadata';
import { configuredAcpRuntimeConfiguration, normalizeConfiguredAcpDefinition, type ConfiguredAcpDefinitionShape } from '@/agent/acp/runtime/definition/configured';
import {
  listConfiguredAcpLaunchSecretValues, projectConfiguredAcpLaunchFacts, projectConfiguredAcpLaunchMaterial,
  type AdmittedConfiguredAcpLaunch, type ConfiguredAcpLaunchFactsV1, type ConfiguredAcpLaunchMaterialV1,
} from '@/agent/acp/catalog/configured/admittedConfiguredAcpLaunch';
import { ensureAcpLaunchForSession } from '@/agent/acp/catalog/configured/resolveAcpLaunch';
import { resolveAcpRuntimeLaunch } from '@/agent/acp/runtime/definition/launch';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { PublicAcpHostLaunchResolver } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import type { HostSessionRuntimeConfig } from '@/agent/runtime/session/loop/runHostSessionRuntime';

/** Account definitions supply launch data to the declared Agent's public ACP runtime. */
export async function resolveAccountConfiguredAcpLaunch(
  definitionId: string,
  savedSecretOperationContext?: SavedSecretOperationContextV1,
) {
  const readSnapshot = () => savedSecretOperationContext ? savedSecretOperationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
  let accountSnapshot = readSnapshot();
  if (!accountSnapshot?.scopeKey || accountSnapshot.source === 'none') throw new AcpCatalogUnavailableError('account-settings-unavailable');
  const scopeKey = accountSnapshot.scopeKey;
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const assertAccountCurrent = async () => {
    if (savedSecretOperationContext && !await savedSecretOperationContext.isCurrent()
      || readSnapshot()?.scopeKey !== scopeKey || !savedSecretOperationContext && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
      throw new AcpCatalogUnavailableError('scope-retired');
    }
  };
  const credentials = savedSecretOperationContext?.credentials ?? await readStoredCredentials();
  await assertAccountCurrent();
  const credentialScope = credentials && (savedSecretOperationContext
    ? runWithServerHttpBaseUrl(savedSecretOperationContext.serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials))
    : resolveAccountSettingsScopeKey(credentials));
  if (!credentials || credentialScope !== scopeKey) throw new AcpCatalogUnavailableError('credentials-unavailable');
  // The runner's ready projection may predate a definition saved after its
  // Account snapshot was captured. Select launch data from the owning row.
  await refreshActiveAcpCatalog({ credentials, operationContext: savedSecretOperationContext });
  await assertAccountCurrent();
  accountSnapshot = readSnapshot()!;
  if (accountSnapshot.source === 'none') throw new AcpCatalogUnavailableError('account-settings-unavailable');
  const catalog = requireReadyAcpCatalog(accountSnapshot.acpCatalog);
  const configuredBackend = resolveConfiguredAcpBackendFromAccountSettings(accountSnapshot.settings, definitionId, catalog);
  if (!configuredBackend) throw new AcpCatalogUnavailableError('definition-not-found');
  // This launch retains its selected definition; later catalog reads configure
  // the next launch without withdrawing this one's captured configuration.
  const resolveLaunchMaterial = async (request: Parameters<PublicAcpHostLaunchResolver>[0]) => {
    await assertAccountCurrent();
    if (configuredBackend.launch.kind !== 'command') {
      const admission = savedSecretOperationContext?.machineAdmission;
      if (savedSecretOperationContext
        ? !admission?.actorAccountId
        : credentials.requesterSessionCredentialScope || sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) {
        throw new AcpCatalogUnavailableError('managed-install-account-unavailable');
      }
    }
    const references = Object.values(configuredBackend.env)
      .flatMap(value => listValueRefSecretIdsV1(value).map(ref => ({ ref })));
    if (references.length > 0) {
      try {
        const { refreshSavedSecretCatalogForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
        const refresh = () => refreshSavedSecretCatalogForOperation({
          expectedScopeKey: scopeKey, references, operationContext: savedSecretOperationContext,
        });
        await (savedSecretOperationContext
          ? runWithServerHttpBaseUrl(savedSecretOperationContext.serverHttpBaseUrl, refresh)
          : refresh());
      } catch (error) {
        if (!(error instanceof SavedSecretOperationAdmissionError)) throw error;
        const field = Object.entries(configuredBackend.env)
          .find(([, value]) => listValueRefSecretIdsV1(value).includes(error.reference))?.[0];
        throw new SavedSecretResolutionError({
          status: savedSecretOperationAdmissionStatus(error.reason), reference: error.reference,
          consumer: 'acp', field: `env:${field ?? error.reference}`,
        });
      }
    }
    await assertAccountCurrent();
    const launchSnapshot = readSnapshot()!;
    const processEnv = buildScopedProcessEnv({
      baseEnv: sessionProcessEnvironment(),
      explicitEnv: request.launchEnvironment?.values,
      unsetEnvKeys: request.launchEnvironment?.unset,
    });
    // A literal may expand `${NAME}`. Only the Machine's own custodian may read this process's
    // environment that way; another person's definition sees just its explicit launch values.
    const mayReadNativeEnvironment = !savedSecretOperationContext
      || savedSecretOperationContext.machineAdmission !== undefined
        && isCustodianMachineAdmission(savedSecretOperationContext.machineAdmission);
    const launchEnv = materializeConfiguredAcpEnvironment({
        processEnv: mayReadNativeEnvironment ? processEnv : { ...request.launchEnvironment?.values },
        backend: configuredBackend, accountSettings: launchSnapshot.settings, credentials,
        savedSecretResources: launchSnapshot.savedSecretResources,
        savedSecretMaterializer: await acquireSavedSecretMaterializerForOperation({ snapshot: launchSnapshot, references,
          operationContext: savedSecretOperationContext }),
    });
    const resolved = await ensureAcpLaunchForSession({
      accountId: savedSecretOperationContext?.machineAdmission?.actorAccountId ?? readAccountIdFromToken(credentials.token) ?? undefined,
      definition: { id: configuredBackend.backendId, title: configuredBackend.title, launch: configuredBackend.launch },
      platform: process.platform, arch: process.arch, env: processEnv,
      launchEnv,
      settings: launchSnapshot.settings, machineId: await readActiveMachineId() ?? '',
    });
    await assertAccountCurrent();
    return Object.freeze({
      material: projectConfiguredAcpLaunchMaterial(resolved, launchEnv),
      secretValues: listConfiguredAcpLaunchSecretValues(configuredBackend, launchEnv),
    });
  };
  const resolveHostLaunch: PublicAcpHostLaunchResolver = async (request) => {
    const { material } = await resolveLaunchMaterial(request);
    const launch = await buildConfiguredAcpHostLaunch(configuredBackend, material, request);
    await assertAccountCurrent();
    return launch;
  };
  /** The daemon's admitted result: non-secret facts for the runner bootstrap and launch material it keeps. */
  const admitLaunch = async (request: Parameters<PublicAcpHostLaunchResolver>[0]): Promise<AdmittedConfiguredAcpLaunch> => ({
    facts: projectConfiguredAcpLaunchFacts(definitionId, configuredBackend), ...await resolveLaunchMaterial(request),
  });
  await assertAccountCurrent();
  const hostLaunchFromMaterial = (material: ConfiguredAcpLaunchMaterialV1, request: Parameters<PublicAcpHostLaunchResolver>[0]) =>
    buildConfiguredAcpHostLaunch(configuredBackend, material, request);
  return Object.freeze({ ...composeConfiguredAcpLaunch(definitionId, configuredBackend, resolveHostLaunch),
    configuredBackend, admitLaunch, hostLaunchFromMaterial });
}

/** One composition for the Account owner and the daemon-admitted runner: only non-secret fields shape it. */
function composeConfiguredAcpLaunch(definitionId: string, backend: ConfiguredAcpDefinitionShape, resolveHostLaunch: PublicAcpHostLaunchResolver) {
  const selection = buildConfiguredAcpAgentSelectionV1(definitionId);
  // This launch retains its selected definition; later catalog reads configure
  // the next launch without withdrawing this one's captured configuration.
  const runtimeDefinition: AgentAcpRuntimeDefinition = Object.freeze(configuredAcpRuntimeConfiguration(backend));
  const configurationDefaults = backend.defaultMode || backend.defaultModel ? Object.freeze({
    ...(backend.defaultMode ? { mode: backend.defaultMode } : {}),
    ...(backend.defaultModel ? { model: backend.defaultModel } : {}),
  }) : undefined;
  const sessionCapabilities: AgentSessionCapabilities = {
    open: ['create', ...(backend.capabilities.supportsLoadSession ? ['resume' as const] : [])],
    delivery: ['newTurn', 'steer', 'followUp'], cancel: true, configuration: true,
    executionRunContext: { versions: [1] },
  };
  const sessionProjection = Object.freeze({
    flavor: selection.flavor,
    agentMessageType: selection.agentId,
    augmentSessionMetadata: (metadata) => ({
      ...metadata,
      flavor: selection.flavor,
      ...buildConfiguredAcpBackendSessionMetadata({ backendId: backend.backendId, title: backend.title }),
    }),
  } satisfies Readonly<{
    flavor: string;
    agentMessageType: HostSessionRuntimeConfig['agentMessageType'];
    augmentSessionMetadata: NonNullable<HostSessionRuntimeConfig['augmentSessionMetadata']>;
  }>);
  return Object.freeze({ ...selection, definitionId, runtimeDefinition, configurationDefaults, sessionCapabilities, sessionProjection, resolveHostLaunch });
}

/** The ACP process launch from resolved material, in this process's own Session environment. */
async function buildConfiguredAcpHostLaunch(
  backend: ConfiguredAcpDefinitionShape,
  material: ConfiguredAcpLaunchMaterialV1,
  request: Parameters<PublicAcpHostLaunchResolver>[0],
) {
  const processEnv = buildScopedProcessEnv({
    baseEnv: sessionProcessEnvironment(),
    explicitEnv: request.launchEnvironment?.values,
    unsetEnvKeys: request.launchEnvironment?.unset,
  });
  const { launchEnv, ...resolved } = material;
  const definition = normalizeConfiguredAcpDefinition({ backend, launch: { kind: 'ready', ...resolved }, launchEnv });
  const launch = await resolveAcpRuntimeLaunch({ definition, cwd: request.cwd, processEnv });
  return Object.freeze({
    command: launch.command, args: Object.freeze([...launch.args]), env: Object.freeze({ ...launch.env }),
    unsetEnv: Object.freeze([]),
    timeouts: Object.freeze({}),
  });
}

type ConfiguredAcpAgentSelectionParams = Readonly<{
  identity: PluginContributionIdentityV1;
  agentTarget?: AgentExecutionTargetV1;
  startupRuntimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1'];
}>;

/** The definition this launch addresses: its target and its startup descriptor must agree. */
function selectConfiguredAcpDefinitionId(params: ConfiguredAcpAgentSelectionParams): string | null {
  if (!isCustomAcpAgentContributionIdentityV1(params.identity)) return null;
  const target = params.agentTarget;
  if (target && (!isCustomAcpAgentContributionIdentityV1(target.identity))) {
    throw new AcpCatalogUnavailableError('contribution-mismatch');
  }
  const selectedDefinitionId = target?.definitionId;
  if (params.startupRuntimeDescriptorV1
    && !agentRoutingIdAddressesContributionIdentityV1(params.startupRuntimeDescriptorV1.agentId, params.identity)) {
    throw new AcpCatalogUnavailableError('contribution-mismatch');
  }
  const described = params.startupRuntimeDescriptorV1?.agent?.definitionId;
  const describedDefinitionId = typeof described === 'string' ? described : undefined;
  if (selectedDefinitionId && describedDefinitionId && selectedDefinitionId !== describedDefinitionId) {
    throw new AcpCatalogUnavailableError('definition-mismatch');
  }
  const definitionId = selectedDefinitionId ?? describedDefinitionId;
  if (!definitionId) throw new AcpCatalogUnavailableError('definition-required');
  return definitionId;
}

function withStartupRuntimeDescriptor<Launch extends Readonly<{ runtimeDescriptorV1: NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']> }>>(
  launch: Launch,
  startupRuntimeDescriptorV1: AgentSessionOpenRequest['runtimeDescriptorV1'] | undefined,
) {
  if (!startupRuntimeDescriptorV1) return launch;
  return Object.freeze({
    ...launch,
    runtimeDescriptorV1: {
      ...startupRuntimeDescriptorV1,
      ...launch.runtimeDescriptorV1,
      agent: { ...startupRuntimeDescriptorV1.agent, ...launch.runtimeDescriptorV1.agent },
    },
  });
}

/** The declared ACP contribution binds an instance, never a synthetic Agent. */
export async function resolveAccountConfiguredAcpLaunchForAgent(params: ConfiguredAcpAgentSelectionParams & Readonly<{
  savedSecretOperationContext?: SavedSecretOperationContextV1;
}>) {
  const definitionId = selectConfiguredAcpDefinitionId(params);
  if (!definitionId) return null;
  return withStartupRuntimeDescriptor(
    await resolveAccountConfiguredAcpLaunch(definitionId, params.savedSecretOperationContext), params.startupRuntimeDescriptorV1);
}

/**
 * A daemon-started runner composes the definition its daemon admitted under the requester: non-secret
 * facts from the private bootstrap, launch material from the daemon at Open. It never opens Account
 * Settings, a catalog or a Saved Secret, and refuses a missing or different definition.
 */
export function resolveAdmittedConfiguredAcpLaunchForAgent(params: ConfiguredAcpAgentSelectionParams & Readonly<{
  facts: ConfiguredAcpLaunchFactsV1;
  readMaterial(): Promise<Readonly<{ definitionId: string; material: ConfiguredAcpLaunchMaterialV1 }>>;
}>) {
  const definitionId = selectConfiguredAcpDefinitionId(params);
  if (!definitionId) return null;
  if (params.facts.definitionId !== definitionId) throw new AcpCatalogUnavailableError('definition-mismatch');
  const backend = params.facts;
  const resolveHostLaunch: PublicAcpHostLaunchResolver = async (request) => {
    const admitted = await params.readMaterial();
    if (admitted.definitionId !== definitionId) throw new AcpCatalogUnavailableError('definition-mismatch');
    return await buildConfiguredAcpHostLaunch(backend, admitted.material, request);
  };
  return withStartupRuntimeDescriptor(composeConfiguredAcpLaunch(definitionId, backend, resolveHostLaunch), params.startupRuntimeDescriptorV1);
}
