import { installDaemonService, uninstallDaemonService, type DaemonServiceInstallOutcome } from '@/daemon/service/installer';
import { assertDaemonServiceCommandsAvailable } from '@/daemon/service/apply';
import { planDaemonServiceLifecycle, planDaemonServiceUninstall } from '@/daemon/service/plan';

import type {
  BackgroundServiceRepairAction,
  BackgroundServiceRepairApplyRuntime,
  BackgroundServiceRepairPlan,
} from './types';

type BackgroundServiceRepairRemovedService = Extract<BackgroundServiceRepairAction, Readonly<{ kind: 'remove-service' }>>['service'];
type BackgroundServiceRepairDefaultInstall = Extract<BackgroundServiceRepairAction, Readonly<{ kind: 'install-default-following-service' }>>;
type AttemptedDefaultInstall = Readonly<{
  action: BackgroundServiceRepairDefaultInstall;
  rollbackUninstall: boolean;
}>;

function hasPreexistingExactDefaultTarget(
  plan: BackgroundServiceRepairPlan,
  action: BackgroundServiceRepairDefaultInstall,
): boolean {
  return plan.existingServices.some((service) =>
    service.serverId === 'default'
    && service.targetMode === 'default-following'
    && service.releaseChannel === action.releaseChannel
    && service.mode === action.mode);
}

export async function applyBackgroundServiceRepairPlan(
  plan: BackgroundServiceRepairPlan,
  runtime: BackgroundServiceRepairApplyRuntime,
): Promise<Readonly<{ executedActions: readonly string[] } & DaemonServiceInstallOutcome>> {
  let installed: DaemonServiceInstallOutcome = {};
  const executedActions: string[] = [];
  const removedServices: BackgroundServiceRepairRemovedService[] = [];
  const attemptedDefaultInstalls: AttemptedDefaultInstall[] = [];

  for (const action of plan.actions) {
    const serviceParams = {
      platform: runtime.platform,
      mode: action.kind === 'remove-service' ? action.service.mode : action.mode,
      channel: action.kind === 'remove-service' ? action.service.releaseChannel : action.releaseChannel,
      targetMode: action.kind === 'remove-service' ? action.service.targetMode : 'default-following',
      instanceId: action.kind === 'remove-service' ? action.service.instanceId : 'default',
      userHomeDir: runtime.userHomeDir,
      happierHomeDir: runtime.happierHomeDir,
      uid: runtime.uid ?? undefined,
    } as const;
    const commands = action.kind === 'remove-service'
      ? planDaemonServiceUninstall({ ...serviceParams, installedPath: action.service.installedPath }).commands
      : planDaemonServiceLifecycle({ ...serviceParams, action: 'restart' }).commands;
    assertDaemonServiceCommandsAvailable(commands);
  }

  try {
    for (const action of plan.actions) {
      if (action.kind === 'remove-service') {
        await uninstallDaemonService({
          platform: runtime.platform,
          uid: runtime.uid ?? undefined,
          userHomeDir: runtime.userHomeDir,
          happierHomeDir: runtime.happierHomeDir,
          mode: action.service.mode,
          channel: action.service.releaseChannel,
          targetMode: action.service.targetMode,
          instanceId: action.service.instanceId,
          installedPath: action.service.installedPath,
          runCommands: true,
        });
        removedServices.push(action.service);
        executedActions.push(`remove:${action.service.label}`);
        continue;
      }

      const hadPreexistingExactDefaultTarget = hasPreexistingExactDefaultTarget(plan, action);
      if (!hadPreexistingExactDefaultTarget) {
        attemptedDefaultInstalls.push({
          action,
          rollbackUninstall: true,
        });
      }
      installed = await installDaemonService({
        platform: runtime.platform,
        uid: runtime.uid ?? undefined,
        userHomeDir: runtime.userHomeDir,
        happierHomeDir: runtime.happierHomeDir,
        mode: action.mode,
        systemUser: runtime.systemUser || undefined,
        channel: action.releaseChannel,
        targetMode: 'default-following',
        strategy: 'add',
        irohRelayConfig: action.irohRelayConfig,
        homeCarrierEligibility: action.homeCarrierEligibility,
        extraCaCertificatesPath: action.extraCaCertificatesPath,
        autostart: action.autostart,
        bundleId: action.bundleId ?? undefined,
        managedBy: action.managedBy ?? undefined,
        enablement: action.enablement,
        preserveRunningWhenDisabled: action.preserveRunningWhenDisabled,
        commandFailureMode: 'strict',
        runCommands: true,
      });
      if (hadPreexistingExactDefaultTarget) {
        attemptedDefaultInstalls.push({
          action,
          rollbackUninstall: false,
        });
      }
      executedActions.push(`install-default:${action.releaseChannel}`);
    }

    return { executedActions, ...installed };
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const attemptedInstall of [...attemptedDefaultInstalls].reverse()) {
      if (!attemptedInstall.rollbackUninstall) {
        continue;
      }
      try {
        await uninstallDaemonService({
          platform: runtime.platform,
          uid: runtime.uid ?? undefined,
          userHomeDir: runtime.userHomeDir,
          happierHomeDir: runtime.happierHomeDir,
          mode: attemptedInstall.action.mode,
          channel: attemptedInstall.action.releaseChannel,
          targetMode: 'default-following',
          instanceId: 'default',
          runCommands: true,
        });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    for (const service of [...removedServices].reverse()) {
      try {
        await installDaemonService({
          platform: runtime.platform,
          uid: runtime.uid ?? undefined,
          userHomeDir: runtime.userHomeDir,
          happierHomeDir: runtime.happierHomeDir,
          mode: service.mode,
          systemUser: runtime.systemUser || undefined,
          channel: service.releaseChannel,
          targetMode: service.targetMode,
          instanceId: service.instanceId,
          strategy: 'add',
          irohRelayConfig: service.irohRelayConfig,
          homeCarrierEligibility: service.homeCarrierEligibility,
          extraCaCertificatesPath: service.extraCaCertificatesPath,
          autostart: service.autostart,
          bundleId: service.bundleId ?? undefined,
          managedBy: service.managedBy ?? undefined,
          enablement: service.enablement,
          preserveRunningWhenDisabled: service.preserveRunningWhenDisabled,
          commandFailureMode: 'strict',
          runCommands: true,
        });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors], 'Background service repair failed and rollback could not restore every removed service');
    }

    throw error;
  }
}
