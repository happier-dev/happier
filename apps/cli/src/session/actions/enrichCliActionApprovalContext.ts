import type { ActionExecutorContext } from '@happier-dev/protocol';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isOlderHome, OLDER_HOME_CODE, OLDER_HOME_MESSAGE, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Enriches the existing host context without changing its caller or authority. */
export async function enrichCliActionApprovalContext(input: Readonly<{
  context?: ActionExecutorContext;
  serverIdentityId?: string;
  machineId?: string | null;
  fixedServerId: string | null;
  requireCompatibleHome?: boolean;
  resolveServerFeaturesSnapshot(): Promise<CliServerFeaturesSnapshot | undefined>;
}>): Promise<ActionExecutorContext> {
  let serverIdentityId = readNonEmptyString(input.context?.serverIdentityId)
    ?? readNonEmptyString(input.serverIdentityId);
  const knownMachineId = readNonEmptyString(input.context?.defaultSessionMachineId)
    ?? readNonEmptyString(input.machineId);
  // An attached CLI invocation leaves placement to the Session when no Machine was named.
  const attachedCli = input.context?.surface === 'cli' && readNonEmptyString(input.context.defaultSessionId);
  const [snapshot, machineId] = await Promise.all([
    serverIdentityId ? undefined : input.resolveServerFeaturesSnapshot().catch(() => undefined),
    knownMachineId || attachedCli || input.fixedServerId !== null ? knownMachineId : readActiveMachineId().catch(() => null),
  ]);
  if (input.requireCompatibleHome && snapshot && isOlderHome(snapshot)) {
    throw createActionExecuteFailureError({ ok: false, errorCode: OLDER_HOME_CODE, error: OLDER_HOME_MESSAGE });
  }
  if (snapshot?.status === 'ready' && snapshot.provenance === 'authenticated') {
    serverIdentityId = normalizeServerIdentityIdCapability(
      snapshot.features.capabilities.serverIdentity?.serverIdentityId,
    ) ?? null;
  }
  return {
    ...(input.context ?? {}),
    ...(serverIdentityId ? { serverIdentityId } : {}),
    ...(machineId ? { defaultSessionMachineId: machineId } : {}),
  };
}
