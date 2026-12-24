import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { MachineOwnerShareChangeRequestV1Schema, type MachineOwnerShareIdentityV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementSchemaV1';
import { readMachineOwnerShareRemainingV1, updateMachineOwnerShareStatementV1, type MachineOwnerShareMaterialV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { logger } from '@/ui/logger';

/**
 * Lets somebody with Manage share an encrypted computer they don't own. Machine admission has already checked that
 * caller against the owner's record. It admits the owner without the record, and the owner's App and CLI write the
 * record themselves, so a call in the owner's name is refused. Home's saved grants must show the same change, so a
 * caller Home refused (an API token without the right, an Agent without permission) changes nothing here either.
 */
export function registerDaemonMachineOwnerShareRpcHandlers(rpc: RpcHandlerRegistrar, options: Readonly<{
  machineId: string;
  randomBytes: (length: number) => Uint8Array;
  /** Null when this computer's Happier doesn't hold the owner's Account key. */
  readOwner: (signal: AbortSignal) => Promise<Readonly<{ identity: MachineOwnerShareIdentityV1 }> & Omit<MachineOwnerShareMaterialV1, 'accountId'> | null>;
  captureMetadataPort: () => MachineMetadataFieldPortV1;
  readGrants: (signal: AbortSignal) => Promise<unknown>;
  deliverKeys: (signal: AbortSignal) => Promise<void>;
}>): void {
  rpc.registerHandler(RPC_METHODS.MACHINES_OWNER_SHARE_CHANGE, async (raw: unknown, context?: RpcHandlerContext) => {
    const { machineId, ...change } = MachineOwnerShareChangeRequestV1Schema.parse(raw);
    const { principal, role } = change;
    const admission = context?.machineAdmission;
    if (!context || admission?.role !== 'manage' || machineId !== options.machineId || admission.machineId !== machineId
      || admission.actorAccountId === admission.custodianAccountId
      || principal.kind === 'account' && principal.accountId === admission.custodianAccountId) {
      throw new RpcError('Sharing this computer requires Manage access', RPC_ERROR_CODES.FORBIDDEN);
    }
    const { signal } = context;
    const owner = await options.readOwner(signal);
    if (!owner) return { status: 'locked' };
    const readSaved = async () => readMachineOwnerShareRemainingV1(await options.readGrants(signal), machineId, owner.identity.accountId);
    const saved = await readSaved();
    if (!saved) return { status: 'unavailable' };
    const has = (level: 'use' | 'manage') => saved[level].some(grant => sameStrictJsonValue(grant, principal));
    if (role ? !has(role) : has('use') || has('manage')) return { status: 'grant_not_saved' };
    const status = await updateMachineOwnerShareStatementV1({ ...owner, port: options.captureMetadataPort(), change,
      randomBytes: options.randomBytes, readRemaining: readSaved, signal });
    if (role && (status === 'applied' || status === 'unchanged' || status === 'satisfied')) {
      // The change is recorded. A key that couldn't be delivered now stays pending for the next delivery pass.
      await options.deliverKeys(signal).catch(error => logger.warn('[machine sharing] Key delivery will be retried', {
        code: error instanceof Error && 'code' in error ? error.code : 'unknown' }));
    }
    return { status };
  });
}
