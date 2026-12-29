import { readFile } from 'node:fs/promises';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
  computeMachineRepairSetupReceiptDigestV1, MACHINE_REPAIR_SETUP_PATH_V1, MachineRepairCompleteResponseV1Schema,
  MachineRepairPrepareResponseV1Schema, type MachineRepairAccessV1, type MachineRepairNativeInputV1,
} from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ApiMachineClient } from '@/api/apiMachine';
import { resolveDaemonStartupSourceFromEnv } from '@/daemon/ownership/daemonOwnershipMetadata';
import { resolveMachineEffectCli } from '../adminAccess/machineEffectCli';
import { startAttendedMachineTask, waitForAttendedMachineTask } from '../adminAccess/attendedMachineTask';
import { runElevatedMachineRepairAccess } from '../adminAccess/runElevatedEffect';
import type { MachineSetupInstallation } from './machineSetupHomeRequest';

type Attendance = Parameters<typeof startAttendedMachineTask>[0];

async function readInstalledUserService(): Promise<string | undefined> {
  if (process.platform !== 'linux' || resolveDaemonStartupSourceFromEnv() !== 'background-service') return;
  const cgroup = await readFile('/proc/self/cgroup', 'utf8').catch(() => '');
  return /^0::\/user\.slice\/user-\d+\.slice\/user@\d+\.service\/(?:[A-Za-z0-9._@-]+\.slice\/)*([A-Za-z0-9._@-]+\.service)(?:\/[^\n]*)?$/mu.exec(cgroup)?.[1];
}

export async function applyManagedMachineRepair(input: Readonly<{
  repair: MachineRepairAccessV1;
  homeId: string;
  machineId: string;
  operationId: string;
  installation: MachineSetupInstallation;
  admission: Attendance['admission'];
  verifyCurrent: Attendance['verifyCurrent'];
  ownerUpdate: Attendance['ownerUpdate'];
  administrator: ReturnType<ApiMachineClient['captureMachineAdminAccess']>;
  request: (path: string, body: unknown, signal: AbortSignal) => Promise<unknown>;
  signal: AbortSignal;
}>) {
  const { homeId, machineId, operationId, repair, signal } = input;
  const fail = (code: string, reason?: string): ActionExecuteFailure =>
    ({ ok: false, errorCode: code, error: code, ...(reason ? { details: { reason } } : {}) });
  const operation = { homeId, machineId, repair };
  let setup: Extract<ReturnType<typeof MachineRepairPrepareResponseV1Schema.parse>, { ok: true }>['setup'] | undefined;
  let native: MachineRepairNativeInputV1;
  if (repair.kind === 'install') {
    const serviceUnit = await readInstalledUserService();
    if (!serviceUnit || (await input.administrator.readDaemonIdentity()).daemonUsername !== 'happier') {
      return fail('unsupported_repair_service');
    }
    const prepared = MachineRepairPrepareResponseV1Schema.parse(await input.request(
      MACHINE_REPAIR_SETUP_PATH_V1, { ...operation, phase: 'prepare' }, signal,
    ));
    if (!prepared.ok) return fail(prepared.error);
    setup = prepared.setup;
    if (setup.homeId !== homeId || setup.machineId !== machineId || setup.installationId !== input.installation.installationId) {
      return fail('setup_stale');
    }
    native = { kind: 'install', repairPublicKey: setup.publicKey, serviceUnit };
  } else {
    native = { kind: 'remove' };
  }

  let elevated: Awaited<ReturnType<typeof runElevatedMachineRepairAccess>> | undefined;
  const task = await startAttendedMachineTask({
    taskKind: 'machine.setup.apply.v1', homeId, operationId, admission: input.admission,
    ownerUpdate: input.ownerUpdate, verifyCurrent: input.verifyCurrent,
    run: async (context, attendance) => {
      elevated = await runElevatedMachineRepairAccess({ machineId, operationId, repair: native,
        signal: context.signal ? AbortSignal.any([signal, context.signal]) : signal }, {
        ...input.administrator, ...resolveMachineEffectCli(), ...attendance,
        installationId: input.installation.installationId, verifyCurrent: input.verifyCurrent,
      });
      return { operationId };
    },
  });
  const taskResult = await waitForAttendedMachineTask(task, signal);
  const settled = elevated;
  if (!settled) return fail(signal.aborted ? 'cancelled' : taskResult.ok ? 'repair_access_apply_failed' : taskResult.error.code);
  if (settled.outcome === 'not_applied') {
    return fail(settled.preauthorizationIssue?.cause === 'sudo_unavailable' ? 'sudo_unavailable' : settled.reasonCode);
  }
  if (settled.outcome === 'needs_attendance' || settled.outcome === 'outcome_unknown') return fail(settled.outcome);
  if (settled.outcome !== 'repair_access') return fail('repair_access_apply_failed');
  const result = settled.repairAccess;
  if (result.status === 'refused') return fail(result.reason, result.detail);
  if (result.status === 'installed' && setup) {
    const body = { ...setup, hostKey: result.hostPublicKey };
    const proof = signMachineInstallationProof({ privateKey: input.installation.privateKey, payload: {
      version: 1, installationId: body.installationId, machineId, accountId: body.accountId,
      machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) },
    } });
    const completed = MachineRepairCompleteResponseV1Schema.parse(await input.request(
      MACHINE_REPAIR_SETUP_PATH_V1, { ...operation, phase: 'complete', receipt: { body, proof } }, signal,
    ));
    if ('error' in completed) return fail(completed.error);
    if (!completed.ok) return fail(completed.result.outcome);
  } else if (result.status !== 'removed' || repair.kind !== 'remove') {
    return fail('repair_access_apply_failed');
  }
  return { ok: true as const, result: { operationId } };
}
