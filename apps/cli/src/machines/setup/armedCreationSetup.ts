import { homedir } from 'node:os';
import type { RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { RestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createEmptyMachineSetupDesiredV1, type MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import { buildPluginProjectionFamilyV2 } from '@/plugins/projection/families';
import { machineRecipesProjectionFamily } from '@/plugins/projection/registry/machineRecipes';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createProjectNativeInvocationCustody } from '@/workspaces/projectSetup/projectSetupExecution';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { logger } from '@/ui/logger';
import { resolveMachineEffectCli } from '../adminAccess/machineEffectCli';
import { observeOwnDaemonReachability } from '../reachability/observeOwnDaemonReachability';
import { applyMachineSetup } from './applyMachineSetup';
import { prepareMachineSetupPlanV1 } from './prepareMachineSetupPlan';

/** What the setup of a Preset needs from the computer it runs on. */
export type OwnCreationSetupHost = Pick<ApiMachineClient, 'getFiniteTerminalSessions' | 'captureMachineAdminAccess' | 'getMachineReachabilitySnapshot'
  | 'callConnectedClientRpc' | 'isMachineControlRegistrationReady'>;

/** The Home reads the reason of a Run. A code from a program, a plugin or an error could hold what setup said, so none of them goes there. */
const SETUP_FAILED = 'machine_setup_setup_failed';

/**
 * The end of a creation, as `finishOwnCreationSetup`, where the Home may not read the setup: it came sealed, inside the start of the Run this
 * computer was made for. The box is the whole admission, so the Home isn't asked and isn't told: no setup request, no
 * record on the Machine, no operation with its steps, output or names. Returns one of its own codes, or null when done.
 */
export async function finishArmedCreationSetup(input: Readonly<{
  creationSetup: NonNullable<RestrictedWorkflowFirstStart['creationSetup']>;
  delegation: Pick<RestrictedArmingDelegationV1, 'presetId'>;
  homeId: string; machineId: string; accountId: string; installationId: string; requestId: string; signal: AbortSignal;
  host: OwnCreationSetupHost;
}>): Promise<string | null> {
  const { creationSetup: { preset, setup }, homeId, machineId, accountId, installationId, requestId, signal, host } = input;
  if (preset.id !== input.delegation.presetId) return 'intent_changed';
  // An app is a deployment with records at the Home.
  if (setup.items?.some(item => item.kind === 'app')) return 'machine_setup_app_preparation_unavailable';
  const terminalSessions = host.getFiniteTerminalSessions();
  if (!terminalSessions) return 'machine_setup_operation_unavailable';
  const operation = { actionRequestId: requestId, signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } };
  const custody = createProjectNativeInvocationCustody(operation);
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | undefined;
  const readRegistry = async () => (lease ??= await acquireAuthoritativePluginRuntimeRegistryLease()).registry;
  // The start of the Run installs the Agents its steps use.
  const items = setup.items?.filter(item => item.kind !== 'agent');
  const sources: MachineSetupSourceV1 = [{ kind: 'accountPreset', presetId: preset.id, presetRevision: preset.revision,
    setupRevision: preset.setupRevision, contentEncryptionMode: 'e2ee', setup: { ...setup, ...(items ? { items } : {}) } },
  { kind: 'direct', setup: {} }];
  const isCurrent = async () => !signal.aborted;
  let needsCredential = false;
  try {
    const elevation = { ...host.captureMachineAdminAccess(), installationId, ...resolveMachineEffectCli(), verifyCurrent: isCurrent };
    const planned = await prepareMachineSetupPlanV1({ input: { homeId, machineId, sources, mode: 'effects' }, installationId, signal,
      // Nothing was set up on a computer made for this Run.
      current: { status: 'ready', policy: createEmptyMachineSetupDesiredV1(), source: 'default', metadataVersion: 0 },
      readAdminAccessObservation: elevation.readDaemonIdentity,
      firewallObservation: { requestId, elevation: () => elevation },
      privateNetworks: host.getMachineReachabilitySnapshot()?.privateNetworks,
      onCredentialSelection: () => { needsCredential = true; },
      readRecipes: async () => {
        const registry = await readRegistry();
        return Object.values(buildPluginProjectionFamilyV2({ registry: registry.contributes, generation: registry.generation },
          machineRecipesProjectionFamily).entriesById);
      } });
    if ('errorCode' in planned) return SETUP_FAILED;
    if (needsCredential) return 'credential_unavailable';
    const applied = await applyMachineSetup({ homeId, machineId, preset, requesterAccountId: accountId, userHomeDirectory: homedir(),
      setup: sources.map(source => source.setup), recipePlans: planned.recipePlans, operation, terminalSessions, isCurrent, elevation,
      readDaemonProof: () => observeOwnDaemonReachability({ client: host, custodianAccountId: accountId, signal }),
      settleNative: () => custody.release(),
      environmentIo: createProjectNativeIo().environmentIo.createInvocation({ signal, retainCapture: custody.retain }),
      resolveSetupScriptServiceEffects: async serviceIds => (await readRegistry()).projectManagedServices
        .resolveSetupScriptServiceEffects({ serverId: homeId, machineId, serviceIds, signal }) });
    return applied.ok ? null : SETUP_FAILED;
  } catch {
    return SETUP_FAILED;
  } finally {
    // What setup returned stands. A cleanup that fails is noted here only, without a name or output of setup.
    await custody.release().catch(() => logger.warnLocalFile('[MACHINE SETUP] Cleanup after setup failed'));
    custody.dispose();
    await lease?.release().catch(() => logger.warnLocalFile('[MACHINE SETUP] Plugin release after setup failed'));
  }
}
