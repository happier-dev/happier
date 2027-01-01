import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { buildConfiguredAcpAgentSelectionV1, isCustomAcpAgentContributionIdentityV1, type AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { agentRoutingIdAddressesContributionIdentityV1, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { listValueRefSecretIdsV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AcpCatalogDefinitionV1 } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { savedSecretOperationAdmissionStatus } from '@/settings/secrets/savedSecretCatalog';
import { acquireSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createSavedSecretMaterializerFromSnapshotV1, SavedSecretResolutionError, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { refreshActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { materializeConfiguredAcpEnvironment } from '@/agent/acp/catalog/configured/materializeEnvironment';
import { AcpCatalogUnavailableError, requireReadyAcpCatalog, resolveConfiguredAcpBackendFromAccountSettings, type ResolvedConfiguredAcpBackend } from '@/agent/acp/catalog/configured/resolveBackend';
import { buildConfiguredAcpBackendSessionMetadata } from '@/agent/acp/catalog/configured/sessionMetadata';
import { configuredAcpRuntimeConfiguration, normalizeConfiguredAcpDefinition, type ConfiguredAcpDefinitionShape } from '@/agent/acp/runtime/definition/configured';
import {
  projectConfiguredAcpLaunchFacts, projectConfiguredAcpLaunchMaterial,
  type AdmittedConfiguredAcpLaunch, type ConfiguredAcpLaunchFactsV1, type ConfiguredAcpLaunchMaterialV1,
} from '@/agent/acp/catalog/configured/admittedConfiguredAcpLaunch';
import { ensureAcpLaunchForSession, type AcpLaunchDefinition, type AcpLaunchResolution } from '@/agent/acp/catalog/configured/resolveAcpLaunch';
import type { AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { resolveAcpRuntimeLaunch } from '@/agent/acp/runtime/definition/launch';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { PublicAcpHostLaunchResolver } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import type { HostSessionRuntimeConfig } from '@/agent/runtime/session/loop/runHostSessionRuntime';

/** The definition a person sent with their Session start on this Machine. Their Account isn't signed in here. */
export type SessionSuppliedAcpDefinition = Readonly<{ definition: AcpCatalogDefinitionV1; accountId: string }>;

/** Where one launch's definition comes from: the Account signed in here, or the start that brought it. */
type ConfiguredAcpDefinitionSource = Readonly<{
  configuredBackend: ResolvedConfiguredAcpBackend;
  assertCurrent(): Promise<void>;
  /** A literal may expand `${NAME}` from this process's environment only for the Machine's own custodian. */
  mayReadNativeEnvironment: boolean;
  /** Reads what one launch needs beside the definition, at the time of that launch. */
  prepareLaunch(): Promise<Readonly<{
    snapshot: ActiveAccountSettingsSnapshot;
    credentials?: StoredCredentials;
    accountId: string | undefined;
    savedSecretMaterializer: SavedSecretMaterializerV1;
  }>>;
}>;

/** A start sealed to this installation names its definition; selected secrets are already in the Session's environment. */
function readSuppliedAcpDefinition(definitionId: string, supplied: SessionSuppliedAcpDefinition): ConfiguredAcpDefinitionSource {
  const snapshot: ActiveAccountSettingsSnapshot = { source: 'none', settings: accountSettingsParse({}), settingsVersion: 0,
    loadedAtMs: 0, settingsSecretsReadKeys: [] };
  const configuredBackend = resolveConfiguredAcpBackendFromAccountSettings(snapshot.settings, definitionId,
    { status: 'ready', record: { v: 1, definitions: [supplied.definition] }, revision: 1 });
  if (!configuredBackend) throw new AcpCatalogUnavailableError('definition-not-found');
  // Another person's definition: it never reads this Machine's own environment.
  return { configuredBackend, assertCurrent: async () => {}, mayReadNativeEnvironment: false,
    prepareLaunch: async () => ({ snapshot, accountId: supplied.accountId,
      savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot) }) };
}

async function readAccountAcpDefinition(
  definitionId: string,
  savedSecretOperationContext?: SavedSecretOperationContextV1,
): Promise<ConfiguredAcpDefinitionSource> {
  if (savedSecretOperationContext?.accountMaterialWithheld) {
    throw new AcpCatalogUnavailableError('encryption-material-unavailable');
  }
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
  return { configuredBackend, assertCurrent: assertAccountCurrent,
    mayReadNativeEnvironment: !savedSecretOperationContext
      || savedSecretOperationContext.machineAdmission !== undefined
        && isCustodianMachineAdmission(savedSecretOperationContext.machineAdmission),
    prepareLaunch: async () => {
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
      const snapshot = readSnapshot()!;
      return { snapshot, credentials,
        accountId: savedSecretOperationContext?.machineAdmission?.actorAccountId ?? readAccountIdFromToken(credentials.token) ?? undefined,
        savedSecretMaterializer: await acquireSavedSecretMaterializerForOperation({ snapshot, references,
          operationContext: savedSecretOperationContext }) };
    },
  };
}

/** The selected definition supplies launch data to the declared Agent's public ACP runtime. */
export async function resolveAccountConfiguredAcpLaunch(
  definitionId: string,
  savedSecretOperationContext?: SavedSecretOperationContextV1,
  supplied?: SessionSuppliedAcpDefinition,
) {
  const source = supplied ? readSuppliedAcpDefinition(definitionId, supplied)
    : await readAccountAcpDefinition(definitionId, savedSecretOperationContext);
  const { configuredBackend } = source;
  const assertAccountCurrent = source.assertCurrent;
  // This launch retains its selected definition; later catalog reads configure
  // the next launch without withdrawing this one's captured configuration.
  type LaunchRequest = Parameters<PublicAcpHostLaunchResolver>[0] & Readonly<{
    processEnv?: NodeJS.ProcessEnv;
    resolveExecutable?: (selection: Readonly<{ accountId?: string; definition: AcpLaunchDefinition; cwd: string }>) =>
      Promise<Readonly<{ spec: AgentCliLaunchSpec; resolved: Extract<AcpLaunchResolution, { kind: 'ready' }> }>>;
  }>;
  const resolveLaunchMaterial = async (request: LaunchRequest) => {
    await assertAccountCurrent();
    const launchInputs = await source.prepareLaunch();
    const processEnv = buildScopedProcessEnv({
      baseEnv: request.processEnv ?? sessionProcessEnvironment(),
      explicitEnv: request.launchEnvironment?.values,
      unsetEnvKeys: request.launchEnvironment?.unset,
    });
    const { env: launchEnv, secretValues } = materializeConfiguredAcpEnvironment({
        processEnv: source.mayReadNativeEnvironment ? processEnv : { ...request.launchEnvironment?.values },
        backend: configuredBackend, accountSettings: launchInputs.snapshot.settings,
        ...(launchInputs.credentials ? { credentials: launchInputs.credentials } : {}),
        savedSecretResources: launchInputs.snapshot.savedSecretResources,
        savedSecretMaterializer: launchInputs.savedSecretMaterializer,
    });
    const selection = {
      accountId: launchInputs.accountId,
      definition: { id: configuredBackend.backendId, title: configuredBackend.title, launch: configuredBackend.launch },
      cwd: request.cwd,
    };
    const native = await request.resolveExecutable?.(selection);
    const resolved = native?.resolved ?? await ensureAcpLaunchForSession({
      ...selection, platform: process.platform, arch: process.arch, env: processEnv, launchEnv,
      settings: launchInputs.snapshot.settings, machineId: await readActiveMachineId() ?? '',
    });
    await assertAccountCurrent();
    return Object.freeze({
      material: projectConfiguredAcpLaunchMaterial(resolved, launchEnv),
      secretValues,
      ...(native ? { nativeSpec: native.spec } : {}),
    });
  };
  const resolveHostLaunch: PublicAcpHostLaunchResolver = async (request) => {
    const { material } = await resolveLaunchMaterial(request);
    const launch = await buildConfiguredAcpHostLaunch(configuredBackend, material, request);
    await assertAccountCurrent();
    return launch;
  };
  const facts = projectConfiguredAcpLaunchFacts(definitionId, configuredBackend);
  /** The daemon's admitted result: non-secret facts for the runner bootstrap and launch material it keeps. */
  const admitLaunch = async (request: LaunchRequest): Promise<AdmittedConfiguredAcpLaunch & Readonly<{ nativeSpec?: AgentCliLaunchSpec }>> => ({
    facts, ...await resolveLaunchMaterial(request),
  });
  await assertAccountCurrent();
  const hostLaunchFromMaterial = (material: ConfiguredAcpLaunchMaterialV1, request: Parameters<PublicAcpHostLaunchResolver>[0]) =>
    buildConfiguredAcpHostLaunch(configuredBackend, material, request);
  return Object.freeze({ ...composeConfiguredAcpLaunch(definitionId, configuredBackend, resolveHostLaunch),
    configuredBackend, facts, admitLaunch, hostLaunchFromMaterial });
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
    delivery: ['newTurn', ...(runtimeDefinition.delivery?.steerByPrompt ? ['steer' as const] : []), 'followUp'], cancel: true, configuration: true,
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
    permissionIndependentLaunch: Object.freeze({ canReopen: backend.capabilities.supportsLoadSession === true }),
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
  /** The daemon's own resolution of a start that brought its definition; its runner gets the admitted result. */
  suppliedDefinition?: SessionSuppliedAcpDefinition;
}>) {
  const definitionId = selectConfiguredAcpDefinitionId(params);
  if (!definitionId) return null;
  return withStartupRuntimeDescriptor(await resolveAccountConfiguredAcpLaunch(definitionId,
    params.savedSecretOperationContext, params.suppliedDefinition), params.startupRuntimeDescriptorV1);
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
