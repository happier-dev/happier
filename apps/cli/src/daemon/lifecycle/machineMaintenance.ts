import { MACHINE_RESTART_BLOCKED_ERROR_CODE_V1 } from '@happier-dev/protocol/actions/specs/machine/reboot';
import { randomUUID } from 'node:crypto';

import { machineSetupPlansRequireAdministratorV1 } from '@happier-dev/cli-common/machineSetup';
import type { MachineRebootInputV1 } from '@happier-dev/protocol';
import type { CliUpdateFacts } from '@happier-dev/protocol/machines/cliUpdateFacts';
import {
  admitMachineMaintenanceJobV1,
  type MachineMaintenanceJobKindV1,
  type MachineMaintenancePolicyV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import type { runRemoteCliUpdateTask } from '@happier-dev/protocol/system/tasks/spec';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';

import type { ApiMachineClient } from '@/api/apiMachine';
import type { OwnerRemainderPort } from '@/daemon/processes/endOwnerRemainder';
import type { MachineSetupInstallation } from '@/machines/setup/machineSetupHomeRequest';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { logger } from '@/ui/logger';
import { readMachineMaintenanceAdmission, type ManagedActivityInventory } from './managedActivity';

type MachineMaintenanceInput = Readonly<{
  /** The installed Machine client; null until this daemon is connected. */
  getMachine(): ApiMachineClient | null;
  target(): Readonly<{ serverId: string; machineId: string; installationId: string; custodianAccountId: string }> | null;
  homeId(): string | null;
  installation: MachineSetupInstallation | null;
  ownerRemainder?: OwnerRemainderPort;
  inventory: Pick<ManagedActivityInventory, 'read'>;
  bootedAt(): number | undefined;
  reboot(request: Readonly<{ input: MachineRebootInputV1; context: RpcActionExecutorContext; signal: AbortSignal }>): Promise<unknown>;
  happier: Readonly<{
    readFacts(): CliUpdateFacts | undefined;
    /** Starts the existing daily check when its cached answer is stale. */
    refreshFacts(): void;
    /** The same `cli.update.v1` start a person's press runs; an accepted updater then restarts this daemon. */
    startUpdate(): ReturnType<typeof runRemoteCliUpdateTask>;
  }>;
  notifyUpdateFailed(failure: Readonly<{ what: 'security' | 'happier'; reason: string }>): Promise<void>;
  signal: AbortSignal;
  now?: () => number;
}>;

const readFailureCode = (result: unknown): string | null => result && typeof result === 'object'
  && 'ok' in result && result.ok === false
  ? 'errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : 'machine_setup_apply_failed' : null;

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Carries out this Machine's "Automatically" maintenance choices inside its window: security updates,
 * then a restart when the system asks for one, then Happier itself (last, because it restarts this daemon).
 * The Home only stores the choices. Attempts are kept in memory: after a restart the boot time and the
 * recorded update outcome say what this window already did, and a repeated update check finds nothing to do.
 */
export function createMachineMaintenance(input: MachineMaintenanceInput): Readonly<{ tick(): Promise<void> }> {
  const now = input.now ?? Date.now;
  const attempted = new Map<MachineMaintenanceJobKindV1, string>();
  let reportedUpdateAt: number | null = null;
  let startedUpdateAt: number | null = null;
  let running = false;

  const run = async (): Promise<void> => {
    const machine = input.getMachine();
    const target = input.target();
    const homeId = input.homeId();
    if (!machine || !target || !homeId || !input.installation) return;
    const policy: MachineMaintenancePolicyV1 = await machine.readMachineMaintenancePolicy(input.signal);
    if (!policy.window) return;

    const occurrenceAt = (job: MachineMaintenanceJobKindV1, atMs: number) => {
      const admission = admitMachineMaintenanceJobV1({ policy, job, atMs });
      return admission.admitted ? admission.occurrenceStartDate : null;
    };
    /** The current window of a job this Machine may still do; reads live work only for such a job. */
    const admit = async (job: MachineMaintenanceJobKindV1, doneAtMs?: number | null): Promise<string | null> => {
      const already = attempted.get(job);
      const before = doneAtMs == null ? null : occurrenceAt(job, doneAtMs);
      const admission = admitMachineMaintenanceJobV1({ policy, job, atMs: now(),
        consumedOccurrenceStartDates: [...already ? [already] : [], ...before ? [before] : []] });
      if (!admission.admitted || input.signal.aborted) return null;
      // Work is running: this window is not used up, the next tick asks again.
      return (await readMachineMaintenanceAdmission(input.inventory)).kind === 'eligible' ? admission.occurrenceStartDate : null;
    };
    const failed = async (what: 'security' | 'happier', reason: string) => {
      logger.warn('[machineMaintenance] Update failed', { what, reason });
      try { await input.notifyUpdateFailed({ what, reason }); }
      catch (error) { logger.warn('[machineMaintenance] The failed update could not be notified', { error: errorMessage(error) }); }
    };
    const context = (): RpcActionExecutorContext => ({
      surface: 'rpc', actionRequestId: randomUUID(), signal: input.signal, serverId: homeId,
      machineAdmission: { actorAccountId: target.custodianAccountId, custodianAccountId: target.custodianAccountId,
        machineId: target.machineId, installationId: target.installationId, role: 'manage',
        encryptionMode: machine.getMachineEncryptionMode() },
      verifyMachineAdmissionCurrent: async () => !input.signal.aborted && input.getMachine() === machine,
    });
    // Nobody is there to type a password during a window.
    const administratorReady = async () => (await machine.captureMachineAdminAccess().readPolicy()).mode === 'preauthorized';

    const security = await admit('osUpdates');
    if (security) {
      attempted.set('osUpdates', security);
      try {
        const { createMachineSetupUpdatesAction, prepareMachineSetupUpdatesPlanV1 } = await import('@/machines/setup/machineSetupUpdatesAction');
        const { observation, plan } = await prepareMachineSetupUpdatesPlanV1({ machineId: target.machineId, scope: 'security', signal: input.signal });
        if (!plan) {
          if (observation.status !== 'unsupported') await failed('security', observation.reason ?? 'required_fact_unavailable');
        } else if (plan.steps.length > 0) {
          if (machineSetupPlansRequireAdministratorV1([plan]) && !await administratorReady()) await failed('security', 'not_preauthorized');
          else {
            const code = readFailureCode(await createMachineSetupUpdatesAction({ apiMachine: machine, machineId: target.machineId,
              homeId, installation: input.installation, ownerRemainder: input.ownerRemainder, standingGrant: true,
            })({ input: { homeId, machineId: target.machineId, scope: 'security', plan }, context: context() }));
            if (code && !input.signal.aborted) await failed('security', code);
          }
        }
      } catch (error) {
        if (!input.signal.aborted) await failed('security', errorMessage(error));
      }
    }

    const reboot = await admit('reboot', input.bootedAt());
    if (reboot) {
      const updates = await machine.refreshMachineSetupUpdates({ signal: input.signal });
      if (!updates.rebootNeeded) {
        if (updates.rebootNeeded === false || updates.status !== 'unavailable') attempted.set('reboot', reboot);
      }
      else if (!await administratorReady()) {
        attempted.set('reboot', reboot);
        logger.warn('[machineMaintenance] A restart is needed, but Happier may not restart this computer without a password');
      } else {
        const result = await input.reboot({ input: { serverId: homeId, machineId: target.machineId,
          expectedInstallationId: target.installationId }, context: context(), signal: input.signal });
        const kind = result && typeof result === 'object' && 'kind' in result ? result.kind : null;
        // Work that started meanwhile only delays the restart to a later tick.
        const code = readFailureCode(result);
        if (code !== MACHINE_RESTART_BLOCKED_ERROR_CODE_V1) attempted.set('reboot', reboot);
        logger.info('[machineMaintenance] Restart requested', { kind, code });
        if (kind === 'accepted') return;
      }
    }

    const facts = input.happier.readFacts();
    if (!facts) return;
    const last = facts.lastUpdate;
    // The update this daemon started may end after its window; one read after a restart counts only inside it.
    const ownUpdateEnded = last != null && startedUpdateAt !== null && last.at >= startedUpdateAt;
    if (ownUpdateEnded) startedUpdateAt = null;
    if (last && (last.outcome === 'failed' || last.outcome === 'rolledBack') && last.at !== reportedUpdateAt
      && (ownUpdateEnded || (occurrenceAt('happierUpdates', last.at) !== null
        && occurrenceAt('happierUpdates', last.at) === occurrenceAt('happierUpdates', now())))) {
      reportedUpdateAt = last.at;
      await failed('happier', last.message ?? last.outcome);
    }
    const happier = await admit('happierUpdates', last?.at);
    if (!happier) return;
    if (!facts.latestVersion || compareSemVer(facts.currentVersion, facts.latestVersion) !== -1) {
      input.happier.refreshFacts();
      return;
    }
    attempted.set('happierUpdates', happier);
    startedUpdateAt = now();
    const started = await input.happier.startUpdate();
    if (started.kind === 'failed') {
      startedUpdateAt = null;
      await failed('happier', started.message);
    }
  };

  return {
    tick: async () => {
      if (running || input.signal.aborted) return;
      running = true;
      try { await run(); } finally { running = false; }
    },
  };
}
