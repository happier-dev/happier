import { homedir } from 'node:os';
import type { ManagedMachineForegroundCreationSetupV1, ManagedMachinePrivateCreationSetupV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { readPrivateCreationSetupRefusalV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { RestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createEmptyMachineSetupDesiredV1, type MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { installMissingAgent } from '@/daemon/workflows/missingAgentInstall';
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
export type OwnCreationSetupHost = Pick<ApiMachineClient, 'captureMachineAdminAccess' | 'getMachineReachabilitySnapshot'
  | 'callConnectedClientRpc' | 'isMachineControlRegistrationReady'> & Readonly<{
  getFiniteTerminalSessions(): NonNullable<Parameters<typeof applyMachineSetup>[0]['terminalSessions']> | null;
  invokeLocalMachineAction?: ApiMachineClient['invokeLocalMachineAction'];
}>;

type PrivateCreationSetup = Readonly<{
  creationSetup: ManagedMachinePrivateCreationSetupV1;
  homeId: string; machineId: string; accountId: string; installationId: string; requestId: string; signal: AbortSignal;
  host: OwnCreationSetupHost;
}>;

type ForegroundCreationSetup = Omit<PrivateCreationSetup, 'creationSetup'> & Readonly<{
  creationSetup: ManagedMachineForegroundCreationSetupV1;
  agentInstallAdmission?: Pick<RpcHandlerContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent' | 'callerInputAuthorization'>;
}>;

/** The Home reads the reason of a Run. A code from a program, a plugin or an error could hold what setup said, so none of them goes there. */
const SETUP_FAILED = 'machine_setup_setup_failed';

export async function finishArmedCreationSetup(input: PrivateCreationSetup & Readonly<{
  delegation: Pick<RestrictedArmingDelegationV1, 'presetId'>;
}>): Promise<string | null> {
  const { creationSetup: { preset, setup }, delegation, ...scope } = input;
  if (preset.id !== delegation.presetId) return 'intent_changed';
  // The start of the Run installs the Agents its steps use.
  const items = setup.items?.filter(item => item.kind !== 'agent');
  return await finishPrivateCreationSetup({ ...scope, creationSetup: { preset, setup: { ...setup, ...(items ? { items } : {}) } } });
}

/** Complete the sealed setup on the enrolled computer. Setup content and native output stay here. */
export async function finishPrivateCreationSetup(input: ForegroundCreationSetup): Promise<string | null> {
  const { creationSetup: { preset, setup, savedSecrets }, homeId, machineId, accountId, installationId, requestId, signal, host, agentInstallAdmission } = input;
  const refusal = readPrivateCreationSetupRefusalV1(setup);
  if (refusal) return refusal;
  const terminalSessions = host.getFiniteTerminalSessions();
  if (!terminalSessions) return 'machine_setup_operation_unavailable';
  const operation = { actionRequestId: requestId, signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } };
  const custody = createProjectNativeInvocationCustody(operation);
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | undefined;
  const readRegistry = async () => (lease ??= await acquireAuthoritativePluginRuntimeRegistryLease()).registry;
  const sources: MachineSetupSourceV1 = [{ kind: 'accountPreset', presetId: preset.id, presetRevision: preset.revision,
    setupRevision: preset.setupRevision, contentEncryptionMode: 'e2ee', setup },
  { kind: 'direct', setup: {} }];
  const isCurrent = async () => !signal.aborted;
  let needsCredential = false;
  try {
    const elevation = { ...host.captureMachineAdminAccess(), installationId, ...resolveMachineEffectCli(), verifyCurrent: isCurrent };
    const planned = await prepareMachineSetupPlanV1({ input: { homeId, machineId, sources, mode: 'effects' }, installationId, signal,
      // This computer's sealed setup is the source of its initial desired state.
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
    const invokeLocalMachineAction = host.invokeLocalMachineAction?.bind(host);
    for (const item of setup.items ?? []) {
      if (item.kind !== 'agent') continue;
      if (!invokeLocalMachineAction || !agentInstallAdmission) return 'install_unavailable';
      const installed = await installMissingAgent({ agentId: item.agentId, signal, transport: { machineId,
        invoke: (method, request, options) => invokeLocalMachineAction(method, request, { ...options, rpcContext: agentInstallAdmission }),
      } });
      if (!installed.ok) return installed.errorCode;
    }
    const sealedSecrets = savedSecrets && new Map(savedSecrets.map(secret => [secret.ref, secret]));
    const applied = await applyMachineSetup({ homeId, machineId, preset, requesterAccountId: accountId, userHomeDirectory: homedir(),
      setup: sources.map(source => source.setup), recipePlans: planned.recipePlans, operation, terminalSessions, isCurrent, elevation,
      readDaemonProof: () => observeOwnDaemonReachability({ client: host, custodianAccountId: accountId, signal }),
      ...(sealedSecrets ? { secretEnvironment: { accountSettings: {}, settingsSecretsReadKeys: [], savedSecretMaterializer: {
        readSharedResourceRevisionRefusal: (ref, revision) => sealedSecrets.get(ref)?.revision === revision ? null : 'reference_stale',
        resolve: ref => {
          const material = sealedSecrets.get(ref);
          return material ? { status: 'ready', value: material.value } : { status: 'missing' };
        },
      } } } : {}),
      settleNative: () => custody.release(),
      environmentIo: createProjectNativeIo().environmentIo.createInvocation({ signal, retainCapture: custody.retain }),
      resolveSetupScriptServiceEffects: async serviceIds => (await readRegistry()).projectManagedServices
        .resolveSetupScriptServiceEffects({ serverId: homeId, machineId, serviceIds, signal }) });
    return applied.ok ? null : applied.errorCode === 'saved_secret_unavailable' ? applied.errorCode : SETUP_FAILED;
  } catch {
    return SETUP_FAILED;
  } finally {
    // What setup returned stands. A cleanup that fails is noted here only, without a name or output of setup.
    await custody.release().catch(() => logger.warnLocalFile('[MACHINE SETUP] Cleanup after setup failed'));
    custody.dispose();
    await lease?.release().catch(() => logger.warnLocalFile('[MACHINE SETUP] Plugin release after setup failed'));
  }
}
