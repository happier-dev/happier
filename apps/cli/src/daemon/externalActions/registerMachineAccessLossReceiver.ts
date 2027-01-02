import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { logger } from '@/ui/logger';
import {
  MachineAccessLossCustodyRequestV1Schema,
  MachineAccessLossCustodyResponseV1Schema,
  SocketRpcMachineAdmissionContextV1Schema,
  type MachineAccessLossCustodyResponseV1,
  type MachineAccessLossRequesterCensusResponseV1,
} from '@happier-dev/protocol/machines/machineAccessV1';
import { isSocketRpcMachineAccessLossServerOriginAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import type { LiveWorkInventoryV1 } from '../lifecycle/managedActivity';
import type { AgentIsolationMemberOperations } from '../agentIsolation/createAgentIsolationMemberOperations';
import { listStoredRequesterSignIns } from '../sessionEncryption/storedRequesterSignIns';
import { listWorkflowRequesterCredentialScopes, retireWorkflowTriggerRequesterCredentials } from '../workflows/requesterCustody';

export type CleanupRequesterMachineTerminals = (input: Readonly<{
  requesterAccountId: string;
  machineId: string;
  installationId: string;
  remainingRole?: 'use';
  signal: AbortSignal;
  /** Local installation custody, never transported or caller supplied. */
  isCurrentInstallation: () => boolean;
}>) => Promise<MachineAccessLossCustodyResponseV1>;

/**
 * The Home owns effective access loss; this receiver only proves current host
 * custody and delegates exact requester cleanup to the existing lifecycle owners.
 * `settled` covers the registered scopes, not unregistered whole-Machine work.
 */
export function registerMachineAccessLossReceiver(rpc: RpcHandlerRegistrar, options: Readonly<{
  serverId: string;
  machineId: string;
  readLiveWorkInventory?: () => Promise<LiveWorkInventoryV1>;
  readRequesterMachineResourceAccountIds?: () => readonly string[];
  resolveInstallationId: () => string | null;
  /** Where this Machine keeps other people's sign-ins; theirs end with their access, or when it becomes Restricted. */
  happyHomeDir?: string;
  readHomeServerIdentityId?: () => Promise<string | null>;
  cleanupRequesterMachineTerminals?: CleanupRequesterMachineTerminals;
  /** Computer selections hold this Machine's display open-endedly, like a terminal;
   * they end with the access that admitted them (full loss or Manage narrowed to Use). */
  releaseRequesterComputerSelections?: CleanupRequesterMachineTerminals;
  /** Same P11 owner for admitted retirement and retained-binding reconciliation. */
  memberOperations?: AgentIsolationMemberOperations;
  /** Open-ended host resources close on access loss, before member retirement
   * waits for already-admitted finite work to finish. */
  cleanupRequesterMachineResources?: CleanupRequesterMachineTerminals;
  /** Full loss ends that person's Sessions here at their natural boundary (idle at once,
   * a running turn when it finishes) and deletes what is stored of their sign-in. Restricted ends
   * those that work with it; Use narrowing never reaches it. */
  endRequesterSessions?: (input: Readonly<{ requesterAccountId: string; machineId: string;
    installationId: string; remainingClass?: 'restricted'; signal: AbortSignal; runsEnded: Promise<boolean> }>) => Promise<MachineAccessLossCustodyResponseV1>;
}>): void {
  rpc.registerHandler(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS, async (raw: unknown, context) => {
    const forbidden = { error: RPC_ERROR_MESSAGES.FORBIDDEN, errorCode: RPC_ERROR_CODES.FORBIDDEN };
    if (!isSocketRpcMachineAccessLossServerOriginAuthorizationContext(context?.authorization)) return forbidden;
    const request = MachineAccessLossCustodyRequestV1Schema.safeParse(raw);
    const admission = SocketRpcMachineAdmissionContextV1Schema.safeParse(context?.machineAdmission);
    if (!request.success || !admission.success || !context) return forbidden;
    const custody = admission.data;
    const isCurrentInstallation = () => custody.installationId === options.resolveInstallationId();
    try {
      if (context.signal.aborted
        || custody.actorAccountId !== custody.custodianAccountId
        || custody.machineId !== options.machineId
        || !isCurrentInstallation()) return forbidden;
    } catch (error) { return recordFailureCause(error, 'machine_access_loss.admission', forbidden); }

    try {
      const stillCurrent = () => !context.signal.aborted && isCurrentInstallation();
      // The Home records only `cleanup_incomplete`; name the unsettled phase here (closed codes only).
      const incomplete = (phase: 'terminals' | 'selections' | 'currentness' | 'resources' | 'sessions' | 'triggers' | 'members') => {
        logger.warn('[DAEMON RUN] Machine access-loss cleanup incomplete', { phase });
        return { kind: 'incomplete' as const };
      };
      if ('kind' in request.data) {
        if (!options.readLiveWorkInventory) return { kind: 'incomplete' as const };
        const listStoredSignIns = async (happyHomeDir: string) => await listStoredRequesterSignIns({ happyHomeDir,
          serverId: options.serverId, machineId: custody.machineId, installationId: custody.installationId,
          homeServerIdentityId: await options.readHomeServerIdentityId?.() ?? null });
        // Capture the retained target before either read can yield. An admitted
        // census completes on that pin; replacement refuses the next request.
        const [retained, inventory, triggers, stored] = await Promise.all([
          options.memberOperations?.readProvisionedRequesterAccounts({ rpcContext: context }),
          options.readLiveWorkInventory(),
          options.happyHomeDir ? listWorkflowRequesterCredentialScopes({ happyHomeDir: options.happyHomeDir, serverId: options.serverId,
            machineId: custody.machineId, installationId: custody.installationId }) : null,
          options.happyHomeDir ? listStoredSignIns(options.happyHomeDir) : null,
        ]);
        const accountIds = new Set(options.readRequesterMachineResourceAccountIds?.() ?? []);
        let coverage = inventory.coverage;
        if (retained) {
          for (const accountId of retained.accountIds) accountIds.add(accountId);
          if (retained.coverage !== 'complete') coverage = 'unknown';
        }
        if (triggers) {
          if (triggers.status === 'ready') {
            for (const scope of triggers.bindings) accountIds.add(scope.attribution.accountId);
          }
          if (triggers.status !== 'ready' || triggers.unreadable) coverage = 'unknown';
        }
        if (stored) {
          for (const binding of stored.bindings) accountIds.add(binding.attribution.accountId);
          if (!stored.complete) coverage = 'unknown';
        }
        for (const item of inventory.items) {
          if (item.category === 'service' && item.serviceIdentity?.kind === 'deployment') continue;
          // A settled Session item is a still-hosted idle runtime, not a dead process.
          if (item.state === 'settled' && item.category !== 'session') continue;
          const attribution = item.attribution;
          if ('kind' in attribution || attribution.serverId !== options.serverId
            || attribution.machineId !== custody.machineId || attribution.installationId !== custody.installationId) {
            coverage = 'unknown';
            continue;
          }
          accountIds.add(attribution.accountId);
        }
        if (context.signal.aborted) return { kind: 'incomplete' as const };
        return { kind: 'requesters', accountIds: [...accountIds], coverage } satisfies MachineAccessLossRequesterCensusResponseV1;
      }
      const restricted = request.data.remainingClass === 'restricted';
      const input = Object.freeze({
        requesterAccountId: request.data.subjectAccountId,
        machineId: custody.machineId,
        installationId: custody.installationId,
        ...(request.data.remainingRole ? { remainingRole: request.data.remainingRole } : {}),
        signal: context.signal,
        isCurrentInstallation,
      });
      // Open-ended interactive work closes on loss. Admitted finite work stays
      // with its incumbent owner and is awaited by the same member operation.
      const settled = { kind: 'settled' as const };
      const keepsManage = restricted && request.data.remainingRole !== 'use';
      const closeInteractive = async (
        close: CleanupRequesterMachineTerminals | undefined,
        phase: 'terminals' | 'selections',
      ): Promise<MachineAccessLossCustodyResponseV1> => {
        if (!close || keepsManage) return settled;
        try {
          const result = MachineAccessLossCustodyResponseV1Schema.safeParse(await close(input));
          return result.success && result.data.kind === 'settled' ? settled : incomplete(phase);
        } catch (error) {
          recordFailureCause(error, `machine_access_loss.${phase}`);
          return incomplete(phase);
        }
      };
      const [terminal, selections] = await Promise.all([
        closeInteractive(options.cleanupRequesterMachineTerminals, 'terminals'),
        closeInteractive(options.releaseRequesterComputerSelections, 'selections'),
      ]);
      const interactiveIncomplete = terminal.kind !== 'settled' || selections.kind !== 'settled';
      if (!stillCurrent()) return incomplete('currentness');
      // Use retains Project/Session execution and its member identity.
      if (request.data.remainingRole === 'use' && !restricted) {
        return interactiveIncomplete ? { kind: 'incomplete' } : settled;
      }
      const cleanupOwnedWork = async (): Promise<MachineAccessLossCustodyResponseV1> => {
        if (!options.cleanupRequesterMachineResources || !stillCurrent()) return { kind: 'incomplete' };
        const result = MachineAccessLossCustodyResponseV1Schema.safeParse(await options.cleanupRequesterMachineResources(input));
        return { kind: result.success && result.data.kind === 'settled' && stillCurrent() ? 'settled' : 'incomplete' };
      };
      const runsEnded: Promise<boolean> = options.happyHomeDir
        ? retireWorkflowTriggerRequesterCredentials({ happyHomeDir: options.happyHomeDir, serverId: options.serverId,
          machineId: input.machineId, installationId: input.installationId, accountId: input.requesterAccountId, signal: input.signal })
          .then(() => true, error => {
          recordFailureCause(error, 'machine_access_loss.triggers');
          return false;
        }) : Promise.resolve(true);
      const resources = restricted ? settled : await cleanupOwnedWork();
      // Sessions end before member retirement, which waits for their exit.
      const sessions = options.endRequesterSessions
        ? MachineAccessLossCustodyResponseV1Schema.safeParse(await options.endRequesterSessions({ ...input, runsEnded,
          ...(restricted ? { remainingClass: 'restricted' as const } : {}) })) : null;
      if (sessions && (!sessions.success || sessions.data.kind !== 'settled')) return incomplete('sessions');
      const outcome = restricted ? settled : options.memberOperations
        ? await options.memberOperations.retire({ accountId: input.requesterAccountId,
          rpcContext: context, isCurrentInstallation, cleanupOwnedWork: async () => resources })
        : options.cleanupRequesterMachineResources ? resources : settled;
      const parsed = MachineAccessLossCustodyResponseV1Schema.safeParse(outcome);
      if (!parsed.success || parsed.data.kind !== 'settled') return incomplete(options.memberOperations ? 'members' : 'resources');
      if (!await runsEnded) return incomplete('triggers');
      if (!stillCurrent()) return incomplete('currentness');
      return interactiveIncomplete ? { kind: 'incomplete' } : settled;
    } catch (error) { return recordFailureCause(error, 'machine_access_loss.cleanup', { kind: 'incomplete' as const }); }
  });
}
