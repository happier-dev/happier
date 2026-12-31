import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { CONNECTED_SERVICE_PROFILE_MISSING_CODE } from '@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { createMemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { readLaunchValuesPresetIdV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { SPAWN_SESSION_ERROR_DETAIL_KINDS, type SpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { hasStoredSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountStartRoleSelection } from '@/session/roles/roleSources';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildInactiveSessionResumeSpawnOptions } from '../sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { PersistedProviderResumeBindingError, readPersistedProviderResumeState } from '@/providers/lifecycle/readPersistedResumeSelection';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { resolveNativeAgentSessionNativeHomeService } from '@/agent/runtime/nativeHomeFileService';
import { bindAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { readAccountLaunchProfiles, readProfileSettingsFromAccountSnapshot } from '@/settings/profiles/readProfilesFromAccountSettings';
import { LaunchSecretReferenceOverlayError, createLaunchSecretReferenceOverlayProviderErrorV1,
  resolveLaunchProfileSavedSecretEnvironment } from '../agentRuntime/resolveForegroundProfileSavedSecretEnvironment';
import { readConnectedServiceChildSelectionsFromEnv } from '../connectedServices/connectedServiceChildEnvironment';
import { scopeConnectedAccountPurposeBindingLease } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { activateConnectedAccountRequestAuthForSpawn } from '../connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import type { ConnectedAccountRequestAuthSubjectRegistry } from '../connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { isLegacyServiceKeyedCompatibilityCatalogAgent } from '@/agent/catalog/registry';
import { prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';
import { prepareDaemonSpawnChildEnvironment } from './prepareDaemonSpawnChildEnvironment';
import { allowsNativeAccountCredentials } from './scopedSessionLaunch';
import { projectAdmittedSpawnProfileValues, resolveSpawnLaunchProfileDefaults } from './resolveSpawnLaunchProfileDefaults';
import {
  InactiveSessionControlLaunchInputError,
  InactiveSessionControlLaunchRefusal,
  InactiveSessionControlProviderError,
  type InactiveSessionControlLaunchScope,
  type ResolveInactiveSessionControlLaunchScope,
} from './inactiveSessionControlLaunchScope';
import { createAgentIsolationOperationContext, selectManagedHappierBinaryPath } from '../agentIsolation/agentIsolationSessionContext';
import { projectMemberNativeOperationSnapshot } from '../agentIsolation/agentIsolationLaunchPolicy';
import type { PreparedRequesterNativeIdentity } from '../agentIsolation/prepareNativeOperation';

type ConnectedAdmission = Parameters<typeof prepareDaemonConnectedServices>[0];
type ProviderAdmission = Parameters<typeof prepareDaemonProviderLaunch>[0];

export type InactiveSessionControlLaunchAdmission = Pick<ConnectedAdmission,
  'credentials' | 'api' | 'activeServerDir' | 'connectedServicesMaterializationBaseDir'
  | 'connectedServiceRefreshCoordinator' | 'qualifiedConnectedAccountApi'
  | 'activatePurposeBindings' | 'processEnv' | 'serverContract' | 'prepareAgentIsolationMember'
  | 'providerAccountUsageStore' | 'createConnectedServiceLaunchAuthGroupCoordinator' | 'predictiveSwitchGuard'> & Pick<ProviderAdmission,
  'savedSecretOperationContext' | 'providerRuntimeHomeDir' | 'resolveProvidersFeatureEnabled'
  | 'resolveManagedPurposeBindingIntent' | 'resolveManagedPurposeBindingIntentSelection' | 'managedProviderAccountAuthority' | 'readModelProjection'> & Readonly<{
    connectedAccountsOwner?: InactiveSessionControlLaunchScope['connectedAccountsOwner'];
    agentIsolation?: import('../agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
    assertCurrent(): Promise<void>;
    readAccountSettingsSnapshot: NonNullable<ProviderAdmission['readAccountSettingsSnapshot']>;
    readAccountLaunchProfiles?: () => ReturnType<typeof readAccountLaunchProfiles>;
    requesterSessionBootstrap?: import('../sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap;
    connectedAccountRequestAuthRegistry?: Pick<ConnectedAccountRequestAuthSubjectRegistry, 'activate' | 'retire'>;
    connectedAccountRequestAuthHttpPort?: number;
  }>;

function unavailable(cause?: unknown): never {
  throw new PluginError({ code: 'inactive_agent_launch_scope_unavailable', message: 'The Session launch binding could not be admitted' }, { cause });
}

function throwProfileRefusal(detail: SpawnSessionErrorDetail | undefined, cause: unknown): void {
  if (detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR && detail.profileRefusal) {
    throw new InactiveSessionControlLaunchInputError(
      { code: detail.code, message: detail.message, profileRefusal: detail.profileRefusal }, { cause });
  }
}

/** A short-lived consumer of ordinary spawn admission; never a Session launcher. */
export async function prepareInactiveSessionControlLaunchScope(
  input: Parameters<ResolveInactiveSessionControlLaunchScope>[0],
  admission: InactiveSessionControlLaunchAdmission,
): Promise<InactiveSessionControlLaunchScope> {
  const { adapterParams, runtimeRegistryLease, agentId, signal } = input;
  const registry = runtimeRegistryLease.registry;
  const resources = createProviderLaunchResourceScope();
  const redaction = createProviderRedactionLease({ values: [] });
  resources.register(redaction.close);
  resources.setSanitizer(redaction.redact);
  const assertCurrent = async () => { signal.throwIfAborted(); await admission.assertCurrent(); signal.throwIfAborted(); };
  try {
    await assertCurrent();
    if (!adapterParams.cwd) throw new InactiveSessionControlLaunchInputError('missing_directory');
    const backendTarget = resolveBackendTargetFromSessionMetadata(adapterParams.metadata);
    if (!backendTarget) throw new InactiveSessionControlLaunchInputError('missing_backend_target');
    if (resolveAgentIdFromSessionMetadata(adapterParams.metadata) !== agentId) {
      throw new InactiveSessionControlLaunchInputError('agent_mismatch');
    }
    // Malformed stored selections must not disappear into snapshot omission.
    // The same strict ingress used by ordinary spawn validates them below.
    if (adapterParams.metadata.connectedServices !== undefined
      && !ConnectedServiceBindingsV2IngressSchema.safeParse(adapterParams.metadata.connectedServices).success) {
      throw new InactiveSessionControlLaunchInputError('invalid_connected_services');
    }
    let options = buildInactiveSessionResumeSpawnOptions(adapterParams);
    if (!options) unavailable();
    if (admission.requesterSessionBootstrap) options = { ...options, requesterSessionBootstrap: admission.requesterSessionBootstrap };
    // A live target carries no Session record, so nothing here says whose it is.
    if (!('id' in adapterParams.rawSession)) unavailable();
    const allowNativeAccountCredentials = allowsNativeAccountCredentials(options, {
      token: admission.credentials.token, storedSession: adapterParams.rawSession });
    const admittedRecipe = options.sessionCreationCorrespondence?.recipe;
    const valuesPresetId = readLaunchValuesPresetIdV1({
      admittedPreset: admittedRecipe?.admittedPresetSecretBindingsV1, profileId: options.profileId });
    const profiles = valuesPresetId && !readBuiltInSessionPreset(valuesPresetId)
      ? await (admission.readAccountLaunchProfiles?.() ?? readAccountLaunchProfiles(admission.readAccountSettingsSnapshot()?.settings, admission.credentials))
      : undefined;
    await assertCurrent();
    let snapshot = admission.readAccountSettingsSnapshot();
    const profile = admittedRecipe
      ? projectAdmittedSpawnProfileValues(options, admittedRecipe.admittedPresetSecretBindingsV1, profiles)
      : await resolveSpawnLaunchProfileDefaults({ options, effectiveBackendTarget: backendTarget,
          rawSettings: readProfileSettingsFromAccountSnapshot(snapshot), profileCatalog: snapshot?.profileCatalog,
          retainedSourceSettings: snapshot?.rawSettings,
          artifactsById: profiles?.artifactsById, profilesSnapshot: profiles,
          hasStoredSessionRole: hasStoredSessionRolesV1(adapterParams.metadata),
          readRole: roleId => readAccountStartRoleSelection({
            roleId, credentials: admission.credentials, scopeKey: snapshot?.scopeKey, rawSettings: snapshot?.rawSettings,
            operationContext: admission.savedSecretOperationContext,
            serverUrl: admission.savedSecretOperationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), signal,
          }),
        });
    if (!profile.ok) {
      const detail = profile.result.type === 'error' ? profile.result.errorDetail : undefined;
      const refusal = detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR ? detail : undefined;
      throwProfileRefusal(refusal, profile.result);
      if (refusal) throw new PluginError({ code: refusal.code, message: refusal.message }, { cause: profile.result });
      unavailable(profile.result);
    }
    options = profile.options;
    if (profile.admittedEnvironment) redaction.add(profile.admittedEnvironment.literalSecretValues);
    let profileEnvironment = profile.environment ?? options.environmentVariables ?? {};
    let savedSecretEnvironmentNames: readonly string[] = [];
    if (profile.admittedPreset) {
      const secrets = await resolveLaunchProfileSavedSecretEnvironment({ admitted: profile.admittedPreset,
        expectedScopeKey: snapshot?.scopeKey ?? '', operationContext: admission.savedSecretOperationContext, signal,
        secretSources: registry.secretSources, foregroundSatisfiedSecretRequirementNames: [],
        ...(allowNativeAccountCredentials ? { machineEnvironment: admission.processEnv } : {}),
      });
      snapshot = admission.readAccountSettingsSnapshot();
      redaction.add(Object.values(secrets));
      profileEnvironment = { ...profileEnvironment, ...secrets };
      savedSecretEnvironmentNames = Object.keys(secrets);
    }
    const catalogEntry = await registry.acquireAgentCatalogEntry?.(agentId);
    if (!catalogEntry) unavailable();
    const daemonSpawnHooks = await catalogEntry.getDaemonSpawnHooks?.() ?? null;
    const persisted = readPersistedProviderResumeState(adapterParams.metadata);
    const provider = await prepareDaemonProviderLaunch({
      ...admission, accountSettingsSnapshot: snapshot ?? undefined,
      options, effectiveBackendTarget: backendTarget, catalogAgentId: agentId,
      modelSelection: persisted.selection ?? options.modelSelection,
      profileEnvironmentVariables: profileEnvironment, savedSecretEnvironmentNames, allowNativeAccountCredentials, launchProfileArtifacts: profiles?.artifactsById,
      admittedPresetEnvironment: profile.admittedEnvironment,
      daemonSpawnHooks, persistedProviderBinding: persisted.binding, normalizedExistingSessionId: adapterParams.sessionId,
      // The inactive adapter already retains this exact registry through cleanup.
      pluginRuntimeLease: { currentRegistry: registry, projectRefusals: undefined, acquire: async () => runtimeRegistryLease, async release() {} },
      launchResourceScope: resources, signal,
    });
    if (!provider.ok) {
      const { errorDetail, errorMessage } = provider.result;
      throwProfileRefusal(errorDetail, provider.result);
      if (errorDetail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.PROVIDER_ERROR) {
        throw new InactiveSessionControlProviderError(errorDetail.providerError, errorMessage);
      }
      unavailable(provider.result);
    }
    // Managed endpoints are resolved by the running Session's managed-service
    // owner. Without that final scope, a control cannot borrow native defaults.
    if (provider.attempt && !('materializeAfterHooks' in provider.attempt)) unavailable();
    await assertCurrent();
    let nativeIdentity: PreparedRequesterNativeIdentity | undefined;
    const { activatePurposeBindings } = admission;
    let purposeBindingLease: ReturnType<NonNullable<typeof activatePurposeBindings>> | undefined;
    const connected = await prepareDaemonConnectedServices({
      ...admission, signal, accountSettingsSnapshot: snapshot ?? undefined, options: provider.options, allowNativeAccountCredentials,
      inactiveSessionControl: true,
      prepareAgentIsolationMember: async request => {
        nativeIdentity = await admission.prepareAgentIsolationMember?.(request);
        return nativeIdentity;
      },
      ...(activatePurposeBindings ? { activatePurposeBindings: request => {
        purposeBindingLease = activatePurposeBindings(request);
        return purposeBindingLease;
      } } : {}),
      normalizedExistingSessionId: adapterParams.sessionId, requestedSessionId: '',
      effectiveResume: options.resume ?? '', catalogAgentId: agentId, pluginRuntimeRegistry: registry,
      isAccountRuntimeCurrent: async () => { await assertCurrent(); return true; },
    });
    if (!connected.ok) {
      const detail = connected.result.errorDetail;
      if (detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_UX_DIAGNOSTIC) {
        const { uxDiagnostic } = detail;
        throw new PluginError({ code: uxDiagnostic.code, retryable: uxDiagnostic.retryable, details: { uxDiagnostic } });
      }
      if (detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR && detail.code === CONNECTED_SERVICE_PROFILE_MISSING_CODE) {
        throw new InactiveSessionControlLaunchRefusal({ code: detail.code, message: detail.message });
      }
      if (detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR && detail.teamCredential) {
        throw new InactiveSessionControlLaunchRefusal({
          code: detail.code, message: detail.message, details: { teamCredential: detail.teamCredential }, retryable: false,
        });
      }
      const failureCause = detail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR ? detail.failureCause : undefined;
      if (failureCause?.code === 'usage_limit') {
        throw new PluginError({ code: failureCause.code, retryable: true, details: { failureCause } });
      }
      unavailable();
    }
    const auth = connected.auth;
    resources.register({ onFailure: async () => { await auth?.cleanupOnFailure?.(); },
      onExit: async () => { await auth?.cleanupOnExit?.(); } });
    resources.register(() => auth?.materializationPurposeLease?.dispose());
    const purposes = connected.qualifiedPurposeBindingSnapshot;
    const exactPurposeBindingSubjectId = auth?.materializationPurposeLease?.subjectId;
    if (purposes?.purposes.length) {
      const lease = auth?.materializationPurposeLease && purposeBindingLease;
      if (!lease) {
        // The snapshot lists every purpose the Agent declares. A native login selects none, so it has no
        // lease to hold; any other saved selection without one must not fall back to the Machine's login.
        const saved = ConnectedServiceBindingsV2IngressSchema.safeParse(connected.effectiveBindings);
        if (!saved.success || Object.values(saved.data.bindingsByServiceId).some(selection => selection.source !== 'native')) unavailable();
      } else if (purposes.requestAuthUses?.length) {
        const root = auth?.requestAuthMaterializedRoot;
        const port = admission.connectedAccountRequestAuthHttpPort;
        if (!root || !port || !admission.connectedAccountRequestAuthRegistry) unavailable();
        await activateConnectedAccountRequestAuthForSpawn({ materializationId: connected.materializationKey,
          materializedRootDir: root, httpPort: port, registry: admission.connectedAccountRequestAuthRegistry,
          launchResourceScope: resources, subject: scopeConnectedAccountPurposeBindingLease({
            lease, subjectId: lease.subjectId, parentSessionId: adapterParams.sessionId, uses: purposes.requestAuthUses,
            ...(isLegacyServiceKeyedCompatibilityCatalogAgent(catalogEntry) ? { legacyServiceKeyedCompatibility: true } : {}),
            registerRedaction: redaction.add,
          }) });
      }
    }
    const child = await prepareDaemonSpawnChildEnvironment({
      providerToolPrerequisitesAdmitted: provider.providerToolPrerequisitesAdmitted,
      memberAgentCliLaunch: createMemberAgentCliLaunchContext({ material: connected.agentLaunchMaterials,
        managedHappierBinaryPath: selectManagedHappierBinaryPath(admission.agentIsolation,
          connected.agentLaunchMaterials?.memberIdentity, admission.agentIsolation?.managedHappierBinaryPath), signal }),
      savedSecretOperationContext: admission.savedSecretOperationContext,
      options: connected.options, existingSessionMetadata: adapterParams.metadata, resolvedAgentId: agentId,
      effectiveModelSelection: persisted.selection ?? options.modelSelection, terminal: options.terminal,
      profileEnvironmentVariables: profileEnvironment, admittedPresetEnvironment: profile.admittedEnvironment ?? undefined,
      savedSecretEnvironmentNames, daemonSpawnHooks, pluginRuntimeRegistry: registry,
      processEnv: admission.processEnv, allowNativeAccountCredentials,
      // This scope owns cleanup from materialization onward, including a
      // refusal before child-environment preparation. Avoid double custody.
      connectedServiceAuth: auth ? { ...auth, cleanupOnFailure: null, cleanupOnExit: null } : null,
      connectedServiceMaterializationIdentity: connected.materializationIdentity,
      providerBindingAttempt: provider.attempt, providerAgentTargetKey: provider.agentTargetKey,
      providerDiagnosticRedactionLease: redaction, launchResourceScope: resources,
    });
    if (!child.ok) {
      throwProfileRefusal(child.result.errorDetail, child.result);
      if (child.result.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) {
        throw new InactiveSessionControlLaunchRefusal({ code: child.result.errorCode, message: child.result.errorMessage,
          details: { agentId: child.result.agentId ?? agentId } });
      }
      if (child.result.errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED
        && child.result.errorMessage === 'agent_cli_not_runnable') {
        throw new PluginError({ code: child.result.errorMessage, retryable: false,
          message: readSessionStartupFailurePreview(child.result.errorMessage, resolveAgentDisplayTitle(agentId))!,
          details: { agentId, remedy: 'install_managed_runtime' } });
      }
      unavailable();
    }
    if (provider.attempt && !(await provider.attempt.revalidateBeforeEffect(signal)).ok) unavailable();
    await assertCurrent();
    const selections = readConnectedServiceChildSelectionsFromEnv(child.extraEnvForChild);
    const connectedAccounts = (purposes?.bindings ?? []).map(binding => {
      if (binding.target.kind === 'account') return { purpose: binding.purpose.purpose, account: binding.target.account };
      const service = binding.target.service;
      const selected = selections?.get(buildQualifiedPluginContributionKey(service));
      if (!selected) unavailable();
      return { purpose: binding.purpose.purpose, account: { service,
        accountId: selected.kind === 'group' ? selected.activeProfileId : selected.profileId } };
    });
    const environment = resolveNativeAgentLaunchEnvironment({ processEnv: admission.processEnv,
      environmentVariables: child.extraEnvForChild, unsetEnvironmentVariables: child.spawnEnvironment.unsetEnvKeys }).values;
    const identity = registry.contributes.agentDefinitionsById.get(agentId)?.identity;
    if (!identity) unavailable();
    const agentCliLaunch = child.spawnEnvironment.agentCliLaunchSpec
      ? bindAgentCliLaunchSpec({ localAgentId: identity.localId, spec: child.spawnEnvironment.agentCliLaunchSpec }) : undefined;
    let nativeOperation: InactiveSessionControlLaunchScope['nativeOperation'];
    if (nativeIdentity) {
      const preparedIdentity = nativeIdentity;
      const machine = admission.agentIsolation;
      const target = child.agentLaunchMaterials;
      const managedHappierBinaryPath = selectManagedHappierBinaryPath(machine,
        preparedIdentity.kind === 'member' ? preparedIdentity.identity : undefined, machine?.managedHappierBinaryPath);
      if (!machine || !managedHappierBinaryPath || !target) unavailable();
      const material = { materializationKey: connected.materializationKey, environment: { ...environment, ...target.environment },
        selectedMaterials: target.selectedMaterials,
        ...(target.accountSettingsApplication ? { accountSettingsApplication: target.accountSettingsApplication } : {}) };
      const operation = { machine: { ...machine, read: () => preparedIdentity.kind === 'member'
          ? projectMemberNativeOperationSnapshot(preparedIdentity.snapshot)
          : preparedIdentity.snapshot },
        managedHappierBinaryPath,
        requesterIdentity: nativeIdentity.requesterIdentity, signal, readMaterial: () => material, readTarget: () => target };
      nativeOperation = createAgentIsolationOperationContext(nativeIdentity.kind === 'member'
        ? { ...operation, memberIdentity: nativeIdentity.identity, daemonObservation: nativeIdentity.daemonObservation }
        : { ...operation, nativeIdentity: nativeIdentity.identity });
    }
    const nativeHome: InactiveSessionControlLaunchScope['nativeHome'] = nativeIdentity?.kind === 'member' ? undefined : {
      async readFiles(fileIds) {
        const home = await resolveNativeAgentSessionNativeHomeService({ agent: { catalogEntry }, sourceEnvironment: environment });
        return await home?.readFiles(fileIds) ?? {};
      },
    };
    resources.register(provider.attempt?.takeCleanupOnExit());
    const dispose = resources.transfer();
    return { environment, connectedAccounts, ...(exactPurposeBindingSubjectId ? { exactPurposeBindingSubjectId } : {}),
      ...(nativeOperation ? { nativeOperation } : {}),
      ...(nativeHome ? { nativeHome } : {}),
      ...(agentCliLaunch ? { agentCliLaunch } : {}), providerBindingActive: provider.attempt !== null,
      ...(admission.connectedAccountsOwner ? { connectedAccountsOwner: admission.connectedAccountsOwner } : {}),
      assertCurrent,
      dispose: async () => { await dispose?.(); } };
  } catch (error) {
    await resources.retire();
    signal.throwIfAborted();
    if (error instanceof InactiveSessionControlLaunchInputError || error instanceof InactiveSessionControlProviderError) throw error;
    if (error instanceof PersistedProviderResumeBindingError) {
      throw new InactiveSessionControlProviderError(error.providerError, 'The Session Provider binding could not be admitted', error);
    }
    if (isPluginError(error)) throw error;
    if (error instanceof LaunchSecretReferenceOverlayError) {
      const providerError = createLaunchSecretReferenceOverlayProviderErrorV1(error);
      throw new InactiveSessionControlProviderError(providerError, 'The Session Profile Saved Secret could not be admitted', error);
    }
    unavailable(error);
  }
}
