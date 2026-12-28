import { networkInterfaces } from 'node:os';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { executeRetainedSshTransition, type RetainedSshTransitionInput } from './retainedSshTransition';
import { prepareMachineRecipeProgramV1 } from '@/machines/setup/prepareMachineRecipeProgram';
import { getMachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { mutateMachineMetadataFieldV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { MachineElevatedResultV1, MachineFirewallRecoveryV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeCanonicalDomainSeparatedHexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { accessProviderRefsEqualV1, type AccessProviderMembershipFactsV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { MachineRecipeSelectionV1Schema, type MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { selectPublicSshEndpointsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { machineSetupRecipeInputsAcceptedV1 } from '@happier-dev/protocol/machines/setup/machineSetupPreparationV1';
import { buildMachineReachabilityConfigureInput, MachineReachabilityConfigureFailureDetailsV1Schema, MachineReachabilityPlanV1Schema, type MachineReachabilityChangeV1, type MachineReachabilityInspectInputV1, type MachineReachabilityConfigureInputV1, type MachineReachabilityConfigureResultV1, type MachineReachabilityPlanBasisV1, type MachineReachabilityPlanV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { MachineReachabilityObservationV1 } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { captureNativeCaddyFirewallScope, checkMachineSetupEffectPlan, createMachineSetupEffectPlan, createMachineSetupNativeBackend, findMachineSetupBlockingObservationV1,
  materializeMachineFirewallTransitionV1, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import type { ApiMachineClient } from '@/api/apiMachine';
import { isHostAgentIsolationPolicyUnread, type HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readAgentIsolationNativeIdentity } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import { machineNativeEffectAdmission, MachineNativeEffectAdmissionError } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { readNativeDockerEffectEngines } from '@/daemon/local/services/launch/nativeComposeEngine';
import { buildPluginProjectionFamilyV2 } from '@/plugins/projection/families';
import { machineRecipesProjectionFamily } from '@/plugins/projection/registry/machineRecipes';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createReviewedMachineSetupBackend, prepareMachineSetupPlanV1 } from '@/machines/setup/prepareMachineSetupPlan';
import { resolveMachineSetupNativeEffects, type MachineSetupNativeEffectsInput } from '@/machines/setup/machineSetupNativeEffects';
import { checkElevatedMachineSetupPlan, checkElevatedMachineSetupPlanResult, runElevatedEffect,
  type MachineElevationDependencies } from '@/machines/adminAccess/runElevatedEffect';
import { createReachabilityProviderHost, type HomeRelayRoleTarget } from './reachabilityProviderHost';
import { applyMachineHomeRelayAccess, canReviewMachineHomeRelaySelection, readMachineHomeRelayAccess,
  readMachineHomeRelayDemand } from './machineHomeRelayAccess';
import { inspectMachineReachabilityNativeFirewall } from './inspectMachineReachabilityNativeFirewall';
import { withReachabilityJoinCredential } from './prepareReachabilityJoinCredential';
import { machineConnectorCredentialDirectory as credentialDirectory,
  machineConnectorCredentialFilePath as credentialFilePath } from '@happier-dev/cli-common/machineSetup/credentialFile';
import { SelectedProfileRefusal, readMachineReachabilityMetadata, observeMachineReachability, readObservedInitialPosture,
  reachabilityPostureField, accessProviderSelectionsField, builtinTailscaleMembershipSelection } from './readMachineReachability';

export type MachineReachabilityHostDependencies = Readonly<{
  target: Readonly<{ serverId: string; machineId: string; installationId: string; custodianAccountId: string }>;
  port: MachineMetadataFieldPortV1;
  runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry;
  context: ActionExecutorContext;
  homeRelay?: HomeRelayRoleTarget;
  readPublishedReachability?(): MachineReachabilityObservationV1 | undefined;
  admitTailnetMembershipReconnect?(): ReturnType<ApiMachineClient['admitTailnetMembershipReconnect']> | undefined;
  isCurrent(): Promise<boolean>;
  agentIsolation: HostAgentIsolationLaunchContext;
  happyHomeDir: string;
  elevation: Omit<MachineElevationDependencies, 'verifyCurrent' | 'connectorSecretGrant'>;
  nativeEffects: Omit<MachineSetupNativeEffectsInput, 'signal' | 'scripts' | 'plans'>;
  settleNative?(): Promise<void>;
  runtime?: NonNullable<Awaited<ReturnType<ApiMachineClient['resolveMachineSetupRuntime']>>>;
  machineAdmission?: Readonly<{ actorAccountId: string; custodianAccountId: string }>;
  installationIdentityFile?: string;
  runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
  readNetworkInterfaces?: typeof networkInterfaces;
  readDaemonProof?: RetainedSshTransitionInput['readDaemonProof'];
  publish(observation: MachineReachabilityObservationV1): Promise<MachineReachabilityObservationV1>;
}>;

const refuse = (code: string, details?: unknown, effectAttempted?: boolean): never => {
  throw Object.assign(new Error(code, effectAttempted === undefined ? undefined : {
    cause: { ok: false, errorCode: code, error: code, details, effectAttempted } satisfies ActionExecuteFailure,
  }), { code, ...(details === undefined ? {} : { details }) });
};
const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
  ? error.code : 'machine_reachability_unavailable';

function refuseMembershipElevation(result: Exclude<MachineElevatedResultV1, { outcome: 'applied' }>): never {
  if (result.outcome === 'needs_attendance') return refuse(result.outcome);
  const { failure } = result;
  const code = result.outcome === 'not_applied' ? result.reasonCode : failure?.kind ?? result.outcome;
  return refuse(code, failure?.kind === code && failure.remedy ? { failure, remedy: failure.remedy } : undefined);
}

/** A public role code is a diagnostic, never a host-control exception. */
class NativeRoleFailure extends Error {
  constructor(readonly code: string, readonly refused: boolean, readonly unsettled = false, failure?: ActionExecuteFailure) {
    super(code);
    if (failure) Object.assign(this, createActionExecuteFailureError(failure));
  }
}

function providerHost(deps: MachineReachabilityHostDependencies, actionId: string, isCurrent = deps.isCurrent) {
  const requestId = deps.context.actionRequestId;
  const runNative = deps.runNative;
  if (!requestId) return refuse('admission_unavailable');
  return createReachabilityProviderHost({ runtimeRegistry: deps.runtimeRegistry, target: deps.target,
    parent: { actionId, requestId }, context: deps.context, isCurrent,
    native: { env: process.env, upstreamUrl: null, readNetworkInterfaces: deps.readNetworkInterfaces ?? networkInterfaces,
      ...(runNative ? { runCommand: async request => {
        const result = await runNative({ executable: request.command, args: [...request.args],
          env: Object.fromEntries(Object.entries(request.env ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
        return { command: request.command, args: request.args, exitCode: result.code ?? 1, stdout: result.stdout, stderr: result.stderr };
      } } : {}) } });
}

async function readCredentialPreparation(deps: MachineReachabilityHostDependencies) {
  const readIsolationEnabled = () => {
    const snapshot = deps.agentIsolation.read();
    if (!snapshot || isHostAgentIsolationPolicyUnread(snapshot)
      || (snapshot.enabled && snapshot.status.kind !== 'effective')) return refuse('agent_isolation_unavailable');
    return snapshot.enabled;
  };
  const isolationEnabled = readIsolationEnabled();
  const observation = await deps.elevation.observe();
  if (isolationEnabled) {
    const identity = await readAgentIsolationNativeIdentity(deps.context.signal, undefined, observation.daemonPrimaryGroup ?? undefined);
    if (!observation.daemonUsername || observation.daemonUid === null || !observation.daemonPrimaryGroup
      || identity.agentUid === observation.daemonUid || !identity.groups
      || identity.groups.agentGroupIds.includes(identity.groups.daemonGroupId)) return refuse('agent_isolation_unavailable');
  }
  if (readIsolationEnabled() !== isolationEnabled) return refuse('agent_isolation_unavailable');
  const review: NonNullable<MachineReachabilityPlanBasisV1['credentialFileReview']> = {
    purpose: 'network.join', path: credentialFilePath(deps.target.installationId),
    owner: 'root', group: 'root', mode: 0o600, ownerUid: 0, groupGid: 0,
  };
  return { review, observation };
}

/** Review binds the operation; P20 observes native satisfaction again at execution. */
function reviewedPlanDigest(basis: MachineReachabilityPlanBasisV1) {
  const operation = { ...basis, recipePlans: basis.recipePlans.map(({ plan, ...position }) => {
    const { v: _version, planDigest: _digest, ...contents } = plan;
    return { ...position, planDigest: createMachineSetupEffectPlan(contents).planDigest };
  }) };
  return computeCanonicalDomainSeparatedHexDigest('happier-machine-reachability-plan-v1',
    [createCanonicalJsonSigningInput(operation)]);
}

async function prepare(input: MachineReachabilityInspectInputV1 | MachineReachabilityConfigureInputV1, deps: MachineReachabilityHostDependencies,
  actionId: 'machines.reachability.inspect' | 'machines.reachability.configure') {
  // The Action executor resolves Home aliases; the receiving transport binds
  // that Home's Machine admission. A local profile label is not a Home identity.
  if (input.machineId !== deps.target.machineId) return refuse('target_mismatch');
  if (!await deps.isCurrent()) return refuse('approval_stale');
  const state = await readMachineReachabilityMetadata(deps.port);
  const providers = providerHost(deps, actionId);
  const change = input.change;
  let observation: MachineReachabilityObservationV1 | undefined;
  const occurrences: MachineReachabilityPlanBasisV1['occurrences'] = [];
  const recipePlans: MachineReachabilityPlanBasisV1['recipePlans'] = [];
  let credentialFileReview: MachineReachabilityPlanBasisV1['credentialFileReview'];
  let membershipEntry: MachineReachabilityPlanBasisV1['recipePlans'][number] | undefined;
  let ensureManagedInstall: (() => Promise<unknown>) | undefined;
  let removeSavedSelection = false;
  const nativeProfiles: NonNullable<MachineReachabilityPlanBasisV1['nativeProfiles']> = [];
  if (change?.kind === 'posture') {
    const ingress = change.posture.defaultServiceIngress;
    if (ingress.kind === 'provider') {
      const selected = providers.resolve(ingress.selection, 'domainRoute');
      if (!selected.ok) return { ...selected, effectAttempted: false };
    }
    if (state.posture && !sameStrictJsonValue(change.posture.management.providers, state.posture.management.providers))
      return refuse('machine_reachability_closure_unsupported');
    if (state.posture ? change.posture.revision !== state.posture.revision + 1
      && !sameStrictJsonValue(change.posture, state.posture) : change.posture.revision !== 0) return refuse('plan_changed');
  }
  if (change?.kind === 'privateNetwork') {
    const selected = await providers.prepareRole(change.selection, change.intent,
      change.intent === 'join' && change.selection.credentialRefs.some(ref => ref.purpose === 'network.join')
        ? { setupCredentialFile: credentialFilePath(deps.target.installationId) } : {});
    if (!selected.ok) throw createActionExecuteFailureError(selected);
    if (!selected.definition.capabilities.includes('privateNetwork')) return refuse('access_provider_target_unsupported');
    if (selected.kind === 'plugin' && state.selections.some(selection => accessProviderRefsEqualV1(selection.provider, selected.selection.provider)
      && !sameStrictJsonValue(selection, selected.selection))) return refuse('provider_conflict');
    let membershipFacts: AccessProviderMembershipFactsV1 | undefined;
    try {
      observation = await observeMachineReachability({ state, providers,
        additionalSelection: selected.selection, isCurrent: deps.isCurrent,
        membership: { intent: change.intent, agentIsolationEnabled: deps.agentIsolation.read()?.enabled,
          observe: facts => { membershipFacts = facts; } } });
    } catch (error) {
      if (!(error instanceof SelectedProfileRefusal)) throw error;
      return { ok: false as const, errorCode: error.code, error: error.code, effectAttempted: false };
    }
    if (selected.kind === 'plugin') {
      const occurrenceId = deps.runtimeRegistry.contributes.occurrenceIdsByPluginId?.[selected.contribution.pluginId];
      if (!occurrenceId || deps.runtimeRegistry.readPluginOccurrenceId(selected.contribution.pluginId) !== occurrenceId) return refuse('admission_unavailable');
      occurrences.push({ provider: selected.contribution.identity, occurrenceId });
    }
    let credentialPreparation: Awaited<ReturnType<typeof readCredentialPreparation>> | undefined;
    if (change.intent === 'join') {
      const credential = selected.selection.credentialRefs.find(reference => reference.purpose === 'network.join');
      if (!credential && selected.definition.credentialPurposes.some(({ purpose, required }) => purpose === 'network.join' && required)) {
        return refuse('needsAuth');
      }
      if (credential) {
        if (credential.credentialRef.kind !== 'savedSecret') return refuse('credential_unavailable');
        credentialPreparation = await readCredentialPreparation(deps);
        credentialFileReview = credentialPreparation.review;
      }
    }
    const membership = selected.definition.membership?.[change.intent];
    const network = observation.privateNetworks.find(candidate =>
      accessProviderRefsEqualV1(candidate.provider, selected.selection.provider));
    if (change.intent === 'leave') {
      const saved = state.selections.filter(selection => accessProviderRefsEqualV1(selection.provider, selected.selection.provider));
      removeSavedSelection = saved.length > 0 && saved.every(selection => sameStrictJsonValue(selection, selected.selection));
      const nativeOnly = saved.length === 0 && sameStrictJsonValue(selected.selection, builtinTailscaleMembershipSelection)
        && network?.state === 'ready' && !!membershipFacts?.profileId;
      if (!removeSavedSelection && !nativeOnly) return refuse('provider_conflict');
    }
    if (membershipFacts) nativeProfiles.push({ provider: selected.selection.provider, profileId: membershipFacts.profileId,
      networkIdentity: network?.networkIdentity ?? null });
    const install = change.intent === 'join' ? selected.definition.install : undefined;
    if (install || membership || credentialPreparation) {
      const desired = await getMachineSetupDesiredV1(deps.port);
      if (desired.status !== 'ready') return refuse(`machine_setup_content_${desired.status}`);
      const credentialObservation = credentialPreparation?.observation;
      let capturedIdentity = credentialObservation;
      const requestId = deps.context.actionRequestId;
      const planner = { signal: deps.context.signal, ...(deps.runNative ? { runNative: deps.runNative } : {}),
        ...(requestId ? { firewallObservation: { requestId, elevation: () => ({ ...deps.elevation, verifyCurrent: deps.isCurrent }) } } : {}) };
      let itemIndex = 0;
      const recipeRef = install?.kind === 'recipe' ? install.ref : undefined;
      if (install && install.kind !== 'recipe') {
        if (selected.kind !== 'plugin') return refuse('admission_unavailable', undefined, false);
        const { pluginId } = selected.contribution;
        if (install.kind === 'systemTool') {
          const resolveReady = deps.runtimeRegistry.resolveReadyManagedExecutable;
          if (!resolveReady) return refuse('admission_unavailable', undefined, false);
          try {
            await resolveReady(install, pluginId);
          } catch (error) {
            if (!isPluginError(error)) throw error;
            return { ok: false as const, errorCode: error.code, error: error.code, effectAttempted: false,
              ...(error.data.failureCause ? { failureCause: error.data.failureCause } : {}),
              ...(error.details ? { details: error.details } : {}) };
          }
        } else {
          const owner = deps.runtimeRegistry.managedDependencies?.bind(pluginId);
          if (!owner) return refuse('admission_unavailable', undefined, false);
          const id = typeof install.id === 'string' ? install.id : install.id.localId;
          ensureManagedInstall = () => owner.ensure(id, { signal: deps.context.signal });
        }
      }
      if (recipeRef) {
        const recipeOccurrenceId = deps.runtimeRegistry.contributes.occurrenceIdsByPluginId?.[recipeRef.pluginId];
        if (!recipeOccurrenceId || deps.runtimeRegistry.readPluginOccurrenceId(recipeRef.pluginId) !== recipeOccurrenceId) return refuse('admission_unavailable');
        occurrences.push({ provider: { pluginId: recipeRef.pluginId, localId: recipeRef.recipeId }, occurrenceId: recipeOccurrenceId });
        const planned = await prepareMachineSetupPlanV1({ ...planner, input: { homeId: deps.target.serverId, machineId: deps.target.machineId,
          mode: 'effects', sources: [{ kind: 'direct',
            setup: { items: [{ kind: 'setupRecipe', selection: { ref: recipeRef, inputs: {} } }] } }] },
          current: desired, ...(credentialObservation ? { readAdminAccessObservation: async () => credentialObservation } : {}),
          readRecipes: async () => Object.values(buildPluginProjectionFamilyV2({ registry: deps.runtimeRegistry.contributes,
            generation: deps.runtimeRegistry.generation }, machineRecipesProjectionFamily).entriesById),
        });
        if ('ok' in planned && !planned.ok) throw createActionExecuteFailureError(planned);
        if (!('recipePlans' in planned) || !planned.recipePlans?.length) return refuse('machine_recipe_unavailable');
        if (planned.support.some(fact => fact.status === 'unsupported' || fact.status === 'unavailable')) return refuse('machine_recipe_native_unavailable');
        recipePlans.push(...planned.recipePlans);
        itemIndex = planned.recipePlans.length;
      }
      if (membership) {
        const inputs = { ...selected.input, ...(membershipFacts ? { membership: membershipFacts } : {}) };
        if (!machineSetupRecipeInputsAcceptedV1(membership, inputs)) return refuse('invalid_machine_recipe_inputs');
        const ref = selected.kind === 'plugin'
          ? { pluginId: selected.contribution.pluginId, recipeId: membership.id, revision: membership.revision }
          : undefined;
        if (ref && recipeRef && sameStrictJsonValue(ref, recipeRef)) return refuse('provider_conflict');
        const plan = await prepareMachineRecipeProgramV1({ machineId: deps.target.machineId,
          desiredRevision: desired.policy.revision, recipe: membership, program: 'steps',
          ...(ref ? { selection: MachineRecipeSelectionV1Schema.parse({ ref, inputs }) } : { inputs }),
          backend: createReviewedMachineSetupBackend({ ...planner, machineId: deps.target.machineId,
            desiredRevision: desired.policy.revision }), signal: deps.context.signal,
          readTargetFacts: async () => {
            capturedIdentity ??= await deps.elevation.observe();
            return { 'daemon.username': capturedIdentity.daemonUsername, 'daemon.primaryGroup': capturedIdentity.daemonPrimaryGroup };
          } });
        if (!plan) return refuse('machine_recipe_unavailable');
        membershipEntry = { sourceIndex: 0, itemIndex: itemIndex++, plan };
        recipePlans.push(membershipEntry);
      }
      if (credentialPreparation) {
        const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: deps.target.machineId,
          desiredRevision: desired.policy.revision }, steps: [credentialDirectory],
          backend: createMachineSetupNativeBackend({ signal: deps.context.signal,
            ...(deps.runNative ? { run: deps.runNative } : {}) }) });
        if (plan.nativeFacts.some(fact => fact.status === 'unsupported' || fact.status === 'unavailable')) return refuse('machine_recipe_native_unavailable');
        const membershipPosition = membershipEntry ? recipePlans.indexOf(membershipEntry) : -1;
        recipePlans.splice(membershipPosition < 0 ? recipePlans.length : membershipPosition, 0,
          { sourceIndex: 0, itemIndex, plan });
      }
    }
  }
  if (!await deps.isCurrent()) return refuse('approval_stale');
  observation ??= await observeMachineReachability({ state, providers, isCurrent: deps.isCurrent });
  const inspectCurrentPosture = actionId === 'machines.reachability.inspect' && !change;
  const reviewCurrentPosture = 'reviewCurrentPosture' in input && input.reviewCurrentPosture === true;
  const initialPostureReview = inspectCurrentPosture && state.posture === null;
  let observedInitialChange: MachineReachabilityChangeV1 | undefined;
  let nativeFirewall: MachineReachabilityPlanBasisV1['nativeFirewall'];
  let firewallTransition: MachineReachabilityPlanBasisV1['firewallTransition'];
  const sshChanged = change?.kind === 'posture' && !!state.posture
    && !sameStrictJsonValue(change.posture.management.publicSsh, state.posture.management.publicSsh);
  const settingsOnlyFirstSave = state.posture === null && 'reviewedPlanBasis' in input && !input.reviewedPlanBasis.firewallTransition;
  const reviewedNative = settingsOnlyFirstSave ? input.reviewedPlanBasis.nativeFirewall : undefined;
  const unchangedFirstSave = change?.kind === 'posture' && reviewedNative
    && sameStrictJsonValue(change.posture, readObservedInitialPosture(reviewedNative));
  const reviewFirewall = change?.kind === 'posture'
    && (sshChanged || change.posture.management.publicSsh.kind === 'closed' && !settingsOnlyFirstSave);
  const inspectPrivateNetwork = actionId === 'machines.reachability.inspect' && change?.kind === 'privateNetwork';
  if ((inspectCurrentPosture || inspectPrivateNetwork) && !reviewCurrentPosture || unchangedFirstSave) {
    const published = deps.readPublishedReachability?.();
    const publishedNative = published?.nativeFirewall;
    if (unchangedFirstSave) {
      // The unchanged first save has no native effect. Its digest and metadata
      // CAS still apply, using the protected basis already read by the daemon.
      if (publishedNative?.status !== 'available' || !sameStrictJsonValue(reviewedNative, publishedNative)) {
        return { ok: false as const, errorCode: 'plan_changed', error: 'plan_changed', effectAttempted: false };
      }
      nativeFirewall = publishedNative;
    }
    observation = { ...observation,
      nativeFirewall: publishedNative?.status === 'available' ? publishedNative : {
        status: 'unavailable', requiredFact: 'protectedNativeFirewall',
        remedy: 'Review this Machine’s Network settings to read the protected firewall.',
      },
      management: { ...observation.management, publicSsh: publishedNative?.status === 'available'
        ? published?.management.publicSsh ?? 'unknown' : observation.management.publicSsh },
    };
  } else if (reviewCurrentPosture || change?.kind === 'posture'
    && (actionId === 'machines.reachability.inspect' || !state.posture || reviewFirewall)) {
    const requestId = deps.context.actionRequestId;
    if (!requestId) return refuse('admission_unavailable');
    const setup = await getMachineSetupDesiredV1(deps.port);
    if (setup.status !== 'ready') return refuse(`machine_setup_content_${setup.status}`);
    let bindings: NonNullable<MachineReachabilityPlanBasisV1['firewallTransition']>['intent']['caddy'] = {};
    let dockerEngineIds: string[] = [];
    const native = await inspectMachineReachabilityNativeFirewall({ machineId: deps.target.machineId, requestId,
      signal: deps.context.signal, caddy: bindings,
      // Current/first-save reviews also encounter Caddy's existing permits.
      // Read their owner in the same protected CHECK instead of classifying
      // those Happier-written rules as unmanaged.
      caddyObservation: await captureNativeCaddyFirewallScope(observation.privateNetworks,
        { ...(deps.runNative ? { run: deps.runNative } : {}), signal: deps.context.signal }),
      basis: { kind: 'setup', machineId: deps.target.machineId, desiredRevision: setup.policy.revision } },
    { ...deps.elevation, verifyCurrent: deps.isCurrent });
    if (!native.ok) return native;
    const facts = native.facts;
    if (facts.caddy?.status === 'ready') bindings = facts.caddy.bindings;
    if (reviewFirewall && facts.caddy?.status === 'ready') {
      dockerEngineIds = [...(await readNativeDockerEffectEngines({ io: deps.nativeEffects.environmentIo,
        command: 'docker', prefix: [], cwd: deps.nativeEffects.userHomeDirectory,
        env: Object.fromEntries(Object.entries(deps.nativeEffects.hostEnvironment ?? process.env)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')), signal: deps.context.signal })).dockerEngineIds].sort();
    }
    const publicSsh = facts.status === 'unavailable' ? 'unknown' : selectPublicSshEndpointsV1(facts).length > 0 ? 'open' : 'closed';
    observation = { ...observation, nativeFirewall: facts,
      management: { ...observation.management, publicSsh } };
    if (initialPostureReview) {
      const posture = readObservedInitialPosture(facts);
      if (posture) {
        observedInitialChange = { kind: 'posture', posture };
        nativeFirewall = facts;
      }
    } else if (change?.kind === 'posture' && (!state.posture || reviewFirewall)) {
      if (facts.status === 'unavailable') return { ok: false as const,
        errorCode: 'native_check_unavailable', error: 'native_check_unavailable', details: {
          failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', phase: 'check', requiredFact: facts.requiredFact },
          ...(facts.remedy ? { remedy: facts.remedy } : {}),
        } };
      const enforce = sshChanged || change.posture.management.publicSsh.kind === 'closed'
        && facts.retainedSshEndpoints.some(endpoint => endpoint.sourceCidrs.length > 0);
      // Turning the firewall on is the Firewall step's own review. While it is off this saves the choice.
      const needsTransition = enforce && facts.ownedTable === 'present';
      // A reviewed settings-only save cannot be promoted to a firewall transition by drift.
      if (needsTransition && settingsOnlyFirstSave) return refuse('plan_changed', undefined, false);
      if (needsTransition) nativeFirewall = facts;
      else if (!state.posture || enforce) {
        // Caddy bounds an SSH transition. A settings-only first save uses the
        // same SSH basis as a review of the current posture, without Caddy facts.
        const { caddy: _caddy, ...sshFacts } = facts;
        nativeFirewall = sshFacts;
      }
      if (needsTransition) {
        const intent = { v: 1, kind: 'retainSsh', caddy: bindings, publicSsh: change.posture.management.publicSsh } as const;
        const materialized = materializeMachineFirewallTransitionV1(intent, facts);
        if (materialized.status === 'review_required' && materialized.reason === 'ssh_open_port_conflict') {
          return refuse(materialized.reason);
        }
        firewallTransition = { setupRevision: setup.policy.revision, dockerEngineIds, intent };
      }
    }
  }
  const plannedChange = change ?? observedInitialChange;
  const basis: MachineReachabilityPlanBasisV1 | undefined = plannedChange ? { machineId: deps.target.machineId,
    installationId: deps.target.installationId, currentPostureRevision: state.posture?.revision ?? null,
    currentSelections: state.selections, change: plannedChange, occurrences, recipePlans,
    ...(nativeFirewall ? { nativeFirewall } : {}),
    ...(firewallTransition ? { firewallTransition } : {}),
    ...(nativeProfiles.length ? { nativeProfiles } : {}),
    ...(credentialFileReview ? { credentialFileReview } : {}) } : undefined;
  const plan = basis ? MachineReachabilityPlanV1Schema.parse({ basis, reviewedPlanDigest: reviewedPlanDigest(basis) }) : undefined;
  // Protocol parsing produces the closed review copy. Keep the reference from
  // that same plan, so prerequisite filtering cannot accidentally execute the
  // membership program before its protected credential is materialized.
  const reviewedMembership = membershipEntry && plan?.basis.recipePlans.find(entry => sameStrictJsonValue(entry, membershipEntry));
  return { state, providers, observation, plan, initialPostureReview, membershipEntry: reviewedMembership,
    removeSavedSelection, ensureManagedInstall };
}

async function prepareHomeRelay(input: MachineReachabilityInspectInputV1, deps: MachineReachabilityHostDependencies,
  actionId: 'machines.reachability.inspect' | 'machines.reachability.configure') {
  const target = deps.homeRelay ?? refuse('target_unavailable');
  if (input.machineId !== deps.target.machineId) return refuse('target_mismatch');
  if (!await deps.isCurrent()) return refuse('approval_stale');
  const providers = providerHost(deps, actionId);
  const state = await readMachineReachabilityMetadata(deps.port);
  const observation: MachineReachabilityObservationV1 = deps.readPublishedReachability?.()
    ?? { revision: 0, management: { daemon: 'ready', publicSsh: 'unknown', providers: [] }, ingress: [], privateNetworks: [] };
  const change = input.change?.kind === 'homeRelay' ? input.change : undefined;
  let plan: MachineReachabilityPlanV1 | undefined;
  if (change) {
    if (!canReviewMachineHomeRelaySelection(target.currentSelection) || !canReviewMachineHomeRelaySelection(change.selection)) {
      return refuse('invalid_access_provider_selection');
    }
    if (change.selection && target.currentSelection && (!accessProviderRefsEqualV1(change.selection.provider, target.currentSelection.provider)
      || target.currentRoute && !sameStrictJsonValue(target.route, target.currentRoute))) {
      return refuse('provider_conflict', undefined, false);
    }
    const occurrences: MachineReachabilityPlanBasisV1['occurrences'] = [];
    const selection = change.selection ?? target.currentSelection;
    if (selection) {
      const selected = await providers.prepareRole(selection, change.selection ? 'configure' : 'disable', {
        target: 'homeRelay', route: change.selection ? target.route : target.currentRoute ?? target.route,
      });
      if (!selected.ok) throw createActionExecuteFailureError(selected);
      if (selected.kind === 'plugin') {
        const occurrenceId = deps.runtimeRegistry.contributes.occurrenceIdsByPluginId?.[selected.contribution.pluginId];
        if (!occurrenceId || deps.runtimeRegistry.readPluginOccurrenceId(selected.contribution.pluginId) !== occurrenceId) return refuse('admission_unavailable');
        occurrences.push({ provider: selected.contribution.identity, occurrenceId });
      }
    }
    const basis = { machineId: deps.target.machineId, installationId: deps.target.installationId,
      currentPostureRevision: state.posture?.revision ?? null, currentSelections: state.selections,
      change, occurrences, recipePlans: [], homeRelay: target } satisfies MachineReachabilityPlanBasisV1;
    plan = MachineReachabilityPlanV1Schema.parse({ basis, reviewedPlanDigest: reviewedPlanDigest(basis) });
  }
  return { state, observation, providers, target, plan };
}

export async function inspectMachineReachability(input: MachineReachabilityInspectInputV1, deps: MachineReachabilityHostDependencies) {
  if (readMachineHomeRelayDemand(input)) {
    const { state, observation, providers, target, plan } = await prepareHomeRelay(input, deps, 'machines.reachability.inspect');
    const relayAccess = await readMachineHomeRelayAccess(target, providers);
    return { machineId: deps.target.machineId, ...state, observation, relayAccess, ...(plan ? { plan } : {}) };
  }
  const prepared = await prepare(input, deps, 'machines.reachability.inspect');
  if ('ok' in prepared) return prepared;
  const observation = await deps.publish(prepared.observation);
  return { machineId: deps.target.machineId, ...prepared.state, observation,
    ...(prepared.initialPostureReview ? { initialPostureReview: {
      kind: 'required' as const,
      ...(prepared.plan ? { configureInput: buildMachineReachabilityConfigureInput(
        input.serverId ?? deps.context.serverIdentityId ?? deps.target.serverId, prepared.plan,
      ) } : {}),
    } } : prepared.plan ? { plan: prepared.plan } : {}) };
}

export async function executeMachineReachabilityTransition(input: MachineReachabilityConfigureInputV1, deps: MachineReachabilityHostDependencies) {
  if (input.change.kind === 'homeRelay') {
    const { state, observation, providers, target, plan } = await prepareHomeRelay(input, deps, 'machines.reachability.configure');
    if (!plan || reviewedPlanDigest(input.reviewedPlanBasis) !== input.reviewedPlanDigest
      || plan.reviewedPlanDigest !== input.reviewedPlanDigest) return refuse('plan_changed', undefined, false);
    const operationId = deps.context.operationAcceptance?.operationId;
    if (!operationId || deps.context.operationAcceptance?.actionId !== 'machines.reachability.configure') return refuse('operation_unavailable');
    const selection = input.change.selection;
    return await machineNativeEffectAdmission.run({
      operation: { operationId, kind: 'machines.reachability.configure', signal: deps.context.signal },
      keys: [{ kind: 'machineSetup' }], ...(deps.settleNative ? { settleNative: deps.settleNative } : {}),
    }, async native => {
      const result = await machineNativeEffectAdmission.runStage(native,
        () => applyMachineHomeRelayAccess({ target, selection, providers, homeDir: deps.happyHomeDir }));
      if (!result.ok) {
        if (result.errorCode === 'plugin_exec_termination_incomplete') machineNativeEffectAdmission.markUnsettled(native);
        return result;
      }
      return { machineId: deps.target.machineId, ...state, observation, status: result.status, relayAccess: result.relayAccess,
        ...('errorCode' in result ? { errorCode: result.errorCode } : {}) };
    });
  }
  const machineChange = input.change;
  const prepared = await prepare(input, deps, 'machines.reachability.configure');
  if ('ok' in prepared) return prepared;
  const plan = prepared.plan;
  if (!plan
    || reviewedPlanDigest(input.reviewedPlanBasis) !== input.reviewedPlanDigest
    || plan.reviewedPlanDigest !== input.reviewedPlanDigest) return { ok: false as const,
      errorCode: 'plan_changed', error: 'plan_changed', effectAttempted: false };
  const operationId = deps.context.operationAcceptance?.operationId;
  if (!operationId || deps.context.operationAcceptance?.actionId !== 'machines.reachability.configure') return refuse('operation_unavailable');
  try {
  const scope = await resolveMachineSetupNativeEffects({ ...deps.nativeEffects,
    plans: plan.basis.recipePlans.map(entry => entry.plan), signal: deps.context.signal,
    ...(plan.basis.firewallTransition ? { includeDockerEngine: true } : {}) });
  const keys = [...scope.keys, ...(plan.basis.firewallTransition?.dockerEngineIds ?? [])
    .map(dockerEndpoint => ({ kind: 'dockerEngine' as const, dockerEndpoint }))];
  return await machineNativeEffectAdmission.run({ operation: { operationId, kind: 'machines.reachability.configure', signal: deps.context.signal },
    ...scope, keys,
    ...(deps.settleNative ? { settleNative: deps.settleNative } : {}) }, async native => {
    let currentState = prepared.state;
    const current = deps.isCurrent;
    const providers = providerHost(deps, 'machines.reachability.configure', current);
    let selectionRecordWritten = false;
    let metadataOutcomeUnknown = false;
    let metadataPort = deps.port;
    const write = async (change: Exclude<MachineReachabilityChangeV1, { kind: 'homeRelay' }>, joining = false) => {
      if (!await current()) return refuse('plan_changed');
      if (change.kind === 'posture') {
        const result = await mutateMachineMetadataFieldV1({ expectedMetadataVersion: currentState.metadataVersion,
          expectedPolicy: currentState.posture, policy: change.posture, comparison: 'field' }, metadataPort, reachabilityPostureField,
          { signal: deps.context.signal });
        if (result.status === 'applied' || result.status === 'unchanged' || result.status === 'satisfied') {
          currentState = { ...currentState, metadataVersion: result.metadataVersion, posture: result.policy };
          return result.status;
        }
        if (result.status === 'outcomeUnknown') metadataOutcomeUnknown = true;
        return refuse(result.status === 'conflict' ? 'plan_changed' : 'machine_metadata_unavailable');
      }
      const result = await mutateMachineMetadataFieldV1({ expectedMetadataVersion: currentState.metadataVersion,
          expectedPolicy: currentState.selections, policy: joining
            ? currentState.selections.some(selection => sameStrictJsonValue(selection, change.selection))
              ? currentState.selections : [
                ...currentState.selections.filter(selection => !('kind' in change.selection.provider)
                  || !accessProviderRefsEqualV1(selection.provider, change.selection.provider)), change.selection]
            : currentState.selections.filter(selection => !sameStrictJsonValue(selection, change.selection)), comparison: 'field' },
          metadataPort, accessProviderSelectionsField, { signal: deps.context.signal });
      if (result.status === 'outcomeUnknown') metadataOutcomeUnknown = true;
      if (result.status === 'applied' || result.status === 'unchanged' || result.status === 'satisfied') {
        if (joining && !prepared.state.selections.some(selection => sameStrictJsonValue(selection, change.selection))) selectionRecordWritten = true;
        currentState = { ...currentState, metadataVersion: result.metadataVersion, selections: result.policy };
        return result.status;
      }
      return refuse(result.status === 'conflict' ? 'plan_changed' : 'machine_metadata_unavailable');
    };
    let status: MachineReachabilityConfigureResultV1['status'] = 'applied';
    let confirmedMembership = false;
    let verifiedPublicSsh: 'closed' | undefined;
    let firewallRecovery: MachineFirewallRecoveryV1 | undefined;
    let failureCode: string | undefined;
    let knownFailure: ActionExecuteFailure | undefined;
    let anyNativeEffectPossible = false;
    let setupApplied = false;
    let roleMayHaveChangedMembership = false;
    let cleanupConfirmed = true;
    let tailnetReconnect: ReturnType<ApiMachineClient['admitTailnetMembershipReconnect']>;
    const settleTailnetReconnect = async () => deps.context.signal
      ? await tailnetReconnect?.currentPort(deps.context.signal) : undefined;
    const restorePriorSelection = async () => {
      if (!selectionRecordWritten) return true;
      try {
        if (!await current()) return false;
        const restored = await mutateMachineMetadataFieldV1({ expectedMetadataVersion: currentState.metadataVersion,
          expectedPolicy: currentState.selections, policy: prepared.state.selections, comparison: 'field' }, deps.port,
        accessProviderSelectionsField, { signal: deps.context.signal });
        if (restored.status === 'applied' || restored.status === 'unchanged' || restored.status === 'satisfied') {
          currentState = { ...currentState, metadataVersion: restored.metadataVersion, selections: restored.policy };
          selectionRecordWritten = false;
          return true;
        }
        return false;
      } catch { return false; }
    };
    try {
      if (!await current()) return refuse('plan_changed');
      if (machineChange.kind === 'posture') {
        const transition = plan.basis.firewallTransition;
        if (transition) {
          if (!deps.readDaemonProof) return refuse('machine_unavailable');
          const daemon = await deps.readDaemonProof();
          if (daemon.status !== 'ready') return refuse('required_fact_unavailable', {
            failure: { kind: 'daemon_reachability_unavailable', reason: 'required_fact_unavailable',
              requiredFact: 'homeRoutedDaemonAck', ...(daemon.errorCode ? { errorCode: daemon.errorCode } : {}) },
            remedy: 'Restore this Machine’s daemon RPC route through Home before changing public SSH access.',
          });
          const transitioned = await executeRetainedSshTransition({ machineId: deps.target.machineId,
            installationId: deps.target.installationId, operationId, native,
            postureChange: { port: deps.port, field: reachabilityPostureField, metadataVersion: currentState.metadataVersion,
              current: currentState.posture, desired: machineChange.posture },
            basis: { kind: 'setup', machineId: deps.target.machineId, desiredRevision: transition.setupRevision },
            firewallIntent: transition.intent, elevation: deps.elevation, readDaemonProof: deps.readDaemonProof,
            signal: deps.context.signal });
          currentState = { ...currentState, ...transitioned.postureSettlement };
          anyNativeEffectPossible = transitioned.effectAttempted;
          firewallRecovery = transitioned.recovery;
          if (transitioned.status !== 'applied' && transitioned.status !== 'unchanged') {
            const code = transitioned.errorCode ?? transitioned.status;
            return { ok: false as const, errorCode: code, error: code, effectAttempted: transitioned.effectAttempted,
              details: { status: transitioned.status,
                ...(transitioned.failure ? { failure: transitioned.failure } : {}),
                ...(transitioned.recovery ? { recovery: transitioned.recovery } : {}),
                ...(transitioned.restoration ? { restoration: transitioned.restoration } : {}),
                remedy: transitioned.failure?.requiredFact
                  ? `Required fact ${transitioned.failure.requiredFact} is unavailable. Restore that native observation or the Machine’s daemon RPC route through Home, and inspect the returned restoration before changing public SSH access again.`
                  : 'Public SSH access is unconfirmed. The firewall change may still be installed. Inspect this Machine’s firewall and any returned restoration or recovery instructions before reviewing another public SSH change.' } };
          }
          status = transitioned.status;
          if (transition.intent.publicSsh.kind === 'closed') verifiedPublicSsh = 'closed';
        } else {
          const firstOpenPosture = currentState.posture === null && machineChange.posture.management.publicSsh.kind === 'open';
          const { nativeFirewall } = plan.basis;
          const firewallOff = nativeFirewall?.status === 'available' && nativeFirewall.ownedTable === 'absent'
            && (machineChange.posture.management.publicSsh.kind === 'open'
              || nativeFirewall.retainedSshEndpoints.some(endpoint => endpoint.sourceCidrs.length > 0));
          const written = await write(machineChange);
          if (firstOpenPosture || firewallOff) status = 'saved_not_enforced';
          else status = written === 'applied' ? 'applied' : 'unchanged';
        }
      } else {
        const change = machineChange;
        const membershipEntry = prepared.membershipEntry;
        // A daemon-user role cannot consume a root-only connector file. Native
        // membership must be the descriptor-owned P20 program, never a second
        // privileged plugin dispatcher or a daemon-readable secret copy.
        if (!membershipEntry) return refuse('access_provider_target_unsupported');
        const isBuiltinTailscale = accessProviderRefsEqualV1(change.selection.provider, builtinTailscaleMembershipSelection.provider);
        const tailnetDispatch = isBuiltinTailscale ? { onTailnetMembershipDispatch: async () => {
          tailnetReconnect = deps.admitTailnetMembershipReconnect?.();
        } } : {};
        const inspectSelectedProfile = async () => {
          if (!await current()) return refuse('plan_changed');
          let outcome: Awaited<ReturnType<typeof providers.invoke>>;
          try {
            outcome = await machineNativeEffectAdmission.runStage(native, () =>
              providers.invoke(change.selection, 'inspect'));
          } catch (error) {
            if (isPluginError(error) && error.code === 'plugin_exec_termination_incomplete') {
              machineNativeEffectAdmission.markUnsettled(native);
              throw new NativeRoleFailure(error.code, false, true);
            }
            throw error;
          }
          if (!outcome.ok) {
            if (outcome.errorCode === 'plugin_exec_termination_incomplete') machineNativeEffectAdmission.markUnsettled(native);
            throw new NativeRoleFailure(outcome.errorCode, true, outcome.errorCode === 'plugin_exec_termination_incomplete', outcome);
          }
          if (outcome.result.kind !== 'confirmed') {
            throw new NativeRoleFailure(outcome.result.code, true);
          }
          if (outcome.result.facts.state === 'unknown') throw new NativeRoleFailure('native_status_unknown', true);
        };
        // The original complete plan was admitted before these prerequisites.
        // Do not grant or disclose the connector until the native client exists
        // and its exact selected profile can be checked by the ordinary role.
        if (prepared.ensureManagedInstall) {
          try {
            await machineNativeEffectAdmission.runStage(native, prepared.ensureManagedInstall);
          } catch (error) {
            if (!isPluginError(error)) throw error;
            if (error.code === 'plugin_exec_termination_incomplete') machineNativeEffectAdmission.markUnsettled(native);
            return { ok: false as const, errorCode: error.code, error: error.code,
              ...(error.data.effectAttempted === undefined ? {} : { effectAttempted: error.data.effectAttempted }),
              ...(error.data.failureCause ? { failureCause: error.data.failureCause } : {}),
              ...(error.details ? { details: error.details } : {}) };
          }
          anyNativeEffectPossible = true;
          setupApplied = true;
          deps.context.operationProgress?.update({ phase: 'setup_applied' });
        }
        const prerequisites = plan.basis.recipePlans.filter(entry => entry !== membershipEntry);
        if (prerequisites.length) {
          const previouslyAttempted = anyNativeEffectPossible;
          let prerequisiteEffectsApplied = false;
          const installed = await machineNativeEffectAdmission.runStage(native, async () => {
            anyNativeEffectPossible = true;
            return runElevatedEffect({ machineId: deps.target.machineId, operationId, signal: deps.context.signal,
              onSetupApplied: result => { prerequisiteEffectsApplied = result.completedStepIds.length > 0; },
              effect: { kind: 'setupOperation', plans: prerequisites.map(({ plan }) => ({ plan })) } },
            { ...deps.elevation, verifyCurrent: current });
          });
          if (installed.outcome !== 'applied') {
            if (installed.outcome === 'not_applied' || installed.outcome === 'needs_attendance') anyNativeEffectPossible = previouslyAttempted;
            return refuseMembershipElevation(installed);
          }
          anyNativeEffectPossible = previouslyAttempted || prerequisiteEffectsApplied;
          setupApplied = true;
          deps.context.operationProgress?.update({ phase: 'setup_applied' });
        }
        // Reobserve the captured reviewed native program after installation;
        // do not prepare a second parent or execute a daemon membership Action.
        const refreshedMembership = { ...membershipEntry, plan: await checkMachineSetupEffectPlan({
          basis: membershipEntry.plan.basis, steps: membershipEntry.plan.steps,
          ...(membershipEntry.plan.checks ? { checks: membershipEntry.plan.checks } : {}),
          ...(membershipEntry.plan.selectedCheckIds ? { selectedCheckIds: membershipEntry.plan.selectedCheckIds } : {}),
          backend: createMachineSetupNativeBackend({ signal: deps.context.signal,
            ...(deps.runNative ? { run: deps.runNative } : {}) }),
        }) };
        const blocked = findMachineSetupBlockingObservationV1(refreshedMembership.plan);
        if (blocked) return refuse(blocked.reason ?? 'machine_recipe_native_unavailable');
        // Inspect owns selected-profile refusal without receiving a join key.
        // Only the descriptor's reviewed root P20 program changes membership.
        await inspectSelectedProfile();
        if (change.intent === 'join') {
          const credentialCurrent = current;
          if (!await credentialCurrent()) return refuse('plan_changed');
          const membershipAlreadySatisfied = refreshedMembership.plan.nativeFacts.every(fact => fact.status === 'satisfied');
          if (membershipAlreadySatisfied) {
            await write(change, true);
          } else if (!plan.basis.credentialFileReview) {
            // A provider that supports keyless membership runs its admitted
            // P20 program without acquiring a connector secret.
            await write(change, true);
            const previouslyAttempted = anyNativeEffectPossible;
            let membershipEffectsApplied = false;
            const installed = await machineNativeEffectAdmission.runStage(native, () => {
              anyNativeEffectPossible = true;
              roleMayHaveChangedMembership = true;
              return runElevatedEffect({ machineId: deps.target.machineId, operationId, signal: deps.context.signal,
                ...tailnetDispatch,
                onSetupApplied: result => { membershipEffectsApplied = result.completedStepIds.length > 0; },
                effect: { kind: 'setupOperation', plans: [{ plan: refreshedMembership.plan }] } },
                { ...deps.elevation, verifyCurrent: credentialCurrent });
            });
            if (installed.outcome !== 'applied') {
              if (installed.outcome === 'needs_attendance'
                || installed.outcome === 'not_applied' && installed.failure?.phase !== 'apply') {
                anyNativeEffectPossible = previouslyAttempted;
                roleMayHaveChangedMembership = false;
              }
              return refuseMembershipElevation(installed);
            }
            anyNativeEffectPossible = previouslyAttempted || membershipEffectsApplied;
            roleMayHaveChangedMembership = membershipEffectsApplied;
            setupApplied = true;
            deps.context.operationProgress?.update({ phase: 'setup_applied' });
          } else {
          const review = plan.basis.credentialFileReview;
          if (!deps.runtime || !deps.machineAdmission) return refuse('credential_unavailable');
          await withReachabilityJoinCredential({ selection: change.selection, target: deps.target, runtime: deps.runtime,
            machineAdmission: deps.machineAdmission,
            ...(deps.installationIdentityFile ? { installationIdentityFile: deps.installationIdentityFile } : {}),
            context: deps.context, signal: deps.context.signal ?? new AbortController().signal, isCurrent: credentialCurrent }, async grant => {
            const file: Extract<MachineRecipeStepV1, { kind: 'file' }> = { id: 'access-provider-setup-key', kind: 'file',
              path: review.path, owner: review.owner, group: review.group, mode: review.mode,
              content: { kind: 'secretGrant', grantRef: grant.grantRef } };
            const elevation: MachineElevationDependencies = { ...deps.elevation, verifyCurrent: credentialCurrent,
              connectorSecretGrant: { ...grant.grantRequest, ...(deps.installationIdentityFile ? { installationIdentityFile: deps.installationIdentityFile } : {}) } };
            const setup = await getMachineSetupDesiredV1(deps.port);
            if (setup.status !== 'ready') return refuse('machine_setup_content_unavailable');
            const basis = { kind: 'setup' as const, machineId: deps.target.machineId, desiredRevision: setup.policy.revision };
            const stagingCheck = await checkElevatedMachineSetupPlanResult({ machineId: deps.target.machineId, operationId, basis,
              steps: [file], signal: deps.context.signal }, elevation);
            if (stagingCheck.outcome !== 'checked') return refuseMembershipElevation(stagingCheck);
            const staged = stagingCheck.plan;
            if (staged.nativeFacts.some(fact => fact.status === 'unavailable' && fact.reason === 'required_fact_unavailable')) {
              return refuse('credential_unavailable');
            }
            if (staged.nativeFacts.some(fact => fact.facts.present === true && fact.status !== 'satisfied')) return refuse('foreign_effect_conflict');
            const fileAlreadyPresent = staged.nativeFacts.some(fact => fact.facts.present === true);
            let fileMayExist = fileAlreadyPresent;
            try {
              await write(change, true);
              const previouslyAttempted = anyNativeEffectPossible;
              const plans = [staged, refreshedMembership.plan]
                .map(plan => ({ plan }));
              const installed = await machineNativeEffectAdmission.runStage(native, async () => {
                fileMayExist = true;
                cleanupConfirmed = false;
                anyNativeEffectPossible = true;
                roleMayHaveChangedMembership = true;
                return runElevatedEffect({ machineId: deps.target.machineId, operationId, signal: deps.context.signal,
                  ...tailnetDispatch,
                  effect: { kind: 'setupOperation', plans } }, elevation);
              });
              if (installed.outcome !== 'applied') {
                if (installed.outcome === 'needs_attendance'
                  || installed.outcome === 'not_applied' && installed.failure?.phase !== 'apply') {
                  anyNativeEffectPossible = previouslyAttempted;
                  roleMayHaveChangedMembership = false;
                  fileMayExist = fileAlreadyPresent;
                  cleanupConfirmed = !fileMayExist;
                }
                return refuseMembershipElevation(installed);
              }
              setupApplied = true;
              deps.context.operationProgress?.update({ phase: 'setup_applied' });
            } finally {
              if (fileMayExist) {
                cleanupConfirmed = false;
                try {
                  const { content: _grantContent, ...fileIdentity } = file;
                  const removal = await checkElevatedMachineSetupPlan({ machineId: deps.target.machineId, operationId, basis,
                    steps: [{ ...fileIdentity, state: 'absent', expectedContentDigest: grant.contentDigest }], signal: deps.context.signal }, elevation);
                  if (removal) {
                    const cleaned = await machineNativeEffectAdmission.runStage(native, () => {
                      anyNativeEffectPossible = true;
                      return runElevatedEffect({ machineId: deps.target.machineId, operationId, signal: deps.context.signal,
                        effect: { kind: 'setupOperation', plans: [{ plan: removal }] } }, elevation);
                    });
                    cleanupConfirmed = cleaned.outcome === 'applied';
                  }
                } catch { /* Unconfirmed cleanup is reported alongside the Join result. */ }
              }
            }
          });
          }
        } else {
          const left = await machineNativeEffectAdmission.runStage(native, () => {
            anyNativeEffectPossible = true;
            roleMayHaveChangedMembership = true;
            return runElevatedEffect({ machineId: deps.target.machineId, operationId, signal: deps.context.signal,
              ...tailnetDispatch,
              effect: { kind: 'setupOperation', plans: [{ plan: refreshedMembership.plan }] } }, { ...deps.elevation, verifyCurrent: current });
          });
          if (left.outcome !== 'applied') {
            if (left.outcome === 'not_applied' || left.outcome === 'needs_attendance') {
              anyNativeEffectPossible = false;
              roleMayHaveChangedMembership = false;
            }
            return refuseMembershipElevation(left);
          }
        }
        // A failed first reconnect does not undo the change; the computer itself is asked next.
        await settleTailnetReconnect().catch(() => undefined);
        metadataPort = tailnetReconnect?.port ?? metadataPort;
        const observed = await observeMachineReachability({ state: currentState, providers,
          additionalSelection: change.selection, isCurrent: current, retainUnrelatedFailures: true });
        const network = observed.privateNetworks.find(network => accessProviderRefsEqualV1(network.provider, change.selection.provider));
        const expectedMembership = change.intent === 'join' ? 'ready' : isBuiltinTailscale ? 'needsAuth' : 'stopped';
        if (network?.state !== expectedMembership) return refuse('outcome_unknown');
        confirmedMembership = true;
        if (change.intent === 'leave' && prepared.removeSavedSelection) await write(change);
      }
    } catch (error) {
      failureCode = errorCode(error);
      if (error instanceof NativeRoleFailure && error.unsettled) machineNativeEffectAdmission.markUnsettled(native);
      if (isPluginError(error) && error.code === 'plugin_exec_termination_incomplete') machineNativeEffectAdmission.markUnsettled(native);
      const definiteRefusal = error instanceof NativeRoleFailure ? error.refused
        : !roleMayHaveChangedMembership && (!anyNativeEffectPossible || setupApplied);
      if (!metadataOutcomeUnknown && cleanupConfirmed && definiteRefusal
        && await restorePriorSelection()) {
        let details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
        if (setupApplied) {
          const setup = { setupOutcome: 'applied' as const };
          const combined = details && typeof details === 'object'
            ? MachineReachabilityConfigureFailureDetailsV1Schema.safeParse({ ...details, ...setup }) : undefined;
          details = combined?.success ? combined.data : setup;
        }
        knownFailure = { ...readActionFailureEnvelope(error), ok: false, errorCode: failureCode, error: failureCode, effectAttempted: anyNativeEffectPossible,
          ...(details === undefined ? {} : { details }) };
      } else {
        status = 'outcome_unknown';
        if (cleanupConfirmed && (selectionRecordWritten && (!anyNativeEffectPossible || definiteRefusal) || metadataOutcomeUnknown)) {
          failureCode = 'recoveryRequired';
        }
        // Loss of native confirmation can precede Home's one reconnect. Preserve
        // the native cause and give the observation a chance to reach Home.
        await settleTailnetReconnect().catch(() => undefined);
      }
    }
    const observed = await observeMachineReachability({ state: currentState, providers,
      isCurrent: deps.isCurrent, ...(confirmedMembership ? { retainUnrelatedFailures: true } : {}) }).catch(error => {
        if (isPluginError(error) && error.code === 'plugin_exec_termination_incomplete') {
          machineNativeEffectAdmission.markUnsettled(native);
          if (!knownFailure) {
            status = 'outcome_unknown';
            if (cleanupConfirmed && failureCode !== 'recoveryRequired') failureCode = error.code;
          }
        }
        return { ...prepared.observation,
        management: { ...prepared.observation.management, providers: prepared.observation.management.providers
          .map(provider => ({ provider: provider.provider, state: 'unknown' as const })) },
        privateNetworks: prepared.observation.privateNetworks.map(network => ({ provider: network.provider,
          networkIdentity: null, displayName: null, dnsName: null, addresses: [], interfaceName: null,
          sourceRanges: [], magicDnsEnabled: null, state: 'unknown' as const })),
      };
    });
    let observation: MachineReachabilityObservationV1 = observed;
    const settled = verifiedPublicSsh
      ? { ...observed, management: { ...observed.management, publicSsh: verifiedPublicSsh } }
      : plan.basis.nativeFirewall && !plan.basis.firewallTransition
        ? { ...observed, nativeFirewall: prepared.observation.nativeFirewall,
          management: { ...observed.management, publicSsh: prepared.observation.management.publicSsh } }
        : observed;
    try {
      observation = await deps.publish(settled).catch(async (error: unknown) => {
        // The changed membership can take the Home connection with it only now; the same observation goes out once more.
        if (!await settleTailnetReconnect().catch(() => undefined)) throw error;
        return deps.publish(settled);
      });
    } catch (error) {
      if (knownFailure) return knownFailure;
      // An admitted Join or Leave can move Home's route. Keep its native
      // observation and any file recovery in the unknown receipt when publication fails.
      if (cleanupConfirmed && (!roleMayHaveChangedMembership || status !== 'outcome_unknown')) {
        const code = status === 'outcome_unknown' ? failureCode ?? 'outcome_unknown'
          : 'machine_reachability_publication_unavailable';
        return { ok: false as const, errorCode: code, error: code,
          failureCause: projectActionFailureCauseV1(error, 'machines.reachability.publication'),
          effectAttempted: anyNativeEffectPossible || roleMayHaveChangedMembership || metadataOutcomeUnknown
            || currentState.metadataVersion !== prepared.state.metadataVersion,
          ...(firewallRecovery ? { details: { status: 'recoveryRequired' as const, recovery: firewallRecovery,
            ...(setupApplied ? { setupOutcome: 'applied' as const } : {}),
            remedy: 'Use the independent administrator console to inspect the saved firewall state before restoring access.' } }
            : setupApplied ? { details: { setupOutcome: 'applied' } } : {}) };
      }
      if (status === 'applied') {
        status = 'outcome_unknown';
        failureCode = 'machine_reachability_publication_unavailable';
      }
    } finally { tailnetReconnect?.dispose(); }
    if (knownFailure) return knownFailure;
    return { status, machineId: deps.target.machineId, ...currentState, observation,
      ...(status === 'saved_not_enforced' ? { nextStep: 'apply_firewall_recipe' as const } : {}),
      ...(firewallRecovery ? { recovery: firewallRecovery } : {}),
      ...(!cleanupConfirmed ? { credentialCleanup: 'recoveryRequired' as const,
        credentialCleanupPath: plan.basis.credentialFileReview?.path } : {}),
      ...(failureCode ? { errorCode: failureCode } : {}) };
  });
  } catch (error) {
    if (!(error instanceof MachineNativeEffectAdmissionError)) throw error;
    return { ok: false as const, errorCode: error.code, error: error.code, effectAttempted: false,
      ...(error.details ? { details: error.details } : {}) };
  }
}


/** Asked as the daemon, without root: an address or a share asks for
 * administrator access only when there is a firewall to change. */
export async function isMachineFirewallOn(signal?: AbortSignal): Promise<boolean> {
  return createMachineSetupNativeBackend(signal ? { signal } : {}).isFirewallOn?.() ?? false;
}

/** The deployed Domain supplies the exact new owned Caddy bindings. Root CHECK
 * and the existing retained-SSH transaction remain the only firewall writer.
 * Preserve observed SSH access even if posture metadata declares it closed;
 * Domain setup never authorizes a management-access transition.
 */
export async function settleMachineCaddyFirewallForHost(input: Pick<RetainedSshTransitionInput,
  'machineId' | 'installationId' | 'operationId' | 'basis' | 'native' | 'elevation' | 'readDaemonProof' | 'signal'>
  & Readonly<{ isFirewallOn?: () => Promise<boolean>;
    runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
    caddy: Pick<import('@happier-dev/cli-common/machineSetup').NativeCaddySetupInput, 'privateBinding' | 'publicBindings'>;
    privateWorkloadBindings?: RetainedSshTransitionInput['firewallIntent']['privateWorkloadBindings'];
    caddyObservation?: RetainedSshTransitionInput['firewallIntent']['caddyObservation'] }>) {
  if (!await (input.isFirewallOn ?? (() => isMachineFirewallOn(input.signal)))()) return;
  const transitioned = await executeRetainedSshTransition({ ...input,
    firewallIntent: { v: 1, kind: 'preserveSsh', caddy: {
      ...(input.caddy.privateBinding ? { privateBinding: { ...input.caddy.privateBinding,
        sourceRanges: [...input.caddy.privateBinding.sourceRanges] } } : {}),
      publicBindings: [...(input.caddy.publicBindings ?? [])],
    }, ...(input.caddyObservation ? { caddyObservation: await captureNativeCaddyFirewallScope(input.caddyObservation.privateNetworks,
      { ...(input.runNative ? { run: input.runNative } : {}), signal: input.signal }) } : {}),
    ...(input.privateWorkloadBindings ? { privateWorkloadBindings: input.privateWorkloadBindings } : {}),
    // The V1 operand is required; preserveSsh derives access from live native scopes.
    publicSsh: { kind: 'closed' } } });
  if (transitioned.status !== 'applied' && transitioned.status !== 'unchanged')
    return refuse(transitioned.errorCode ?? transitioned.status, {
      ...(transitioned.failure?.requiredFact ? { requiredFact: transitioned.failure.requiredFact } : {}),
      ...(transitioned.failure ? { failure: transitioned.failure } : {}),
      ...(transitioned.recovery ? { recovery: transitioned.recovery } : {}),
      ...(transitioned.restoration ? { restoration: transitioned.restoration } : {}),
      remedy: transitioned.status === 'outcome_unknown' || transitioned.status === 'recoveryRequired'
        ? 'Inspect and reconcile the Happier firewall rules and service on this Machine before retrying the Domain action.'
        : transitioned.failure?.kind === 'daemon_reachability_unavailable'
          ? 'The required Home-routed daemon ACK (homeRoutedDaemonAck) was not observed. Check this Machine’s connection and daemon RPC route through its Home; if the Home rejects self-routed probes, update the Home server before retrying the Domain action.'
        : transitioned.errorCode === 'cancelled'
          ? 'Firewall staging was cancelled. Retry the Domain action when ready.'
        : transitioned.failure?.requiredFact
          ? `The native firewall could not read the required fact ${transitioned.failure.requiredFact}. Check the retained nftables SSH policy and Happier firewall setup on this Machine, then retry the Domain action.`
          : 'Check nftables and the Happier firewall setup prerequisites on this Machine, then retry the Domain action.',
    }, transitioned.effectAttempted);
}

/** Explicit workload deploys use the same retained-SSH writer as Domains.
 * Network and Domain callers omit the operand, retaining applied workloads. */
export async function settleMachinePrivateWorkloadFirewallForHost(input: Pick<RetainedSshTransitionInput,
  'machineId' | 'installationId' | 'operationId' | 'basis' | 'native' | 'elevation' | 'readDaemonProof' | 'signal'>
  & Readonly<{
    isFirewallOn?: () => Promise<boolean>;
    privateWorkloadBindings: NonNullable<RetainedSshTransitionInput['firewallIntent']['privateWorkloadBindings']>;
    privateNetworks: readonly import('@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1').MachinePrivateNetworkObservationV1[];
    runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
  }>) {
  return settleMachineCaddyFirewallForHost({ ...input, caddy: {},
    caddyObservation: { privateNetworks: [...input.privateNetworks] } });
}
