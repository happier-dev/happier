import type { ActionExecutorContext, WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationApiV3';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { admitAcceptedWorkflowRunAuthorization } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { prepareApiTokenDeploymentAccountProjection, readRequesterTokenAccountKvCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { StoredCredentials } from '@/persistence';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';

type Authorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
type Admitted = Readonly<{ runId: string; accepted: Pick<WorkflowAcceptedSnapshotV1, 'machineId'>
  & Readonly<{ definition: Pick<WorkflowAcceptedSnapshotV1['definition'], 'purpose' | 'automaticLocatorRepair'> }>; authorization?: Authorization }>;

/** One Run's own copy of the Account content its token start was admitted with. It lives only in this process. */
export type RunFollowUpContent = Readonly<{
  /** Opens the content for a follow-up of this exact Run and token. The caller disposes what it opened. */
  open: (runId: string, authorization: Authorization | undefined, signal?: AbortSignal) =>
    Promise<Readonly<{ authorization: Authorization; dispose: () => void }> | null>;
  dispose: () => void;
}>;

/** Runs admitted here whose claim hasn't begun. The claim takes its entry out and then owns it. */
const unclaimed = new Map<string, RunFollowUpContent>();

function readEncryptedTokenStart(authorization: Authorization | undefined) {
  const binding = authorization?.binding;
  return binding && 'credentialId' in binding && binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    && binding.accountEncryptionMode === 'e2ee' ? binding : undefined;
}

/** A Full token's suite on its own Account's computer may search for a moved control after the start request has ended. */
export function keepRunFollowUpContent(machineId: string | undefined, { runId, accepted, authorization }: Admitted): (() => void) | undefined {
  const binding = readEncryptedTokenStart(authorization);
  const { purpose, automaticLocatorRepair } = accepted.definition;
  // Only a claim on this computer takes the copy and drops it again.
  if (!machineId || accepted.machineId !== machineId) return undefined;
  if (!authorization || !binding || binding.custodianAccountId !== binding.accountId || isApiTokenGrantRestrictedV1(binding.grant)
    || purpose !== 'suite' || automaticLocatorRepair === false || unclaimed.has(runId)) return undefined;
  const admitted = readRequesterTokenAccountKvCredentials(authorization)?.encryption;
  if (!admitted) return undefined;
  const encryption: NonNullable<StoredCredentials['encryption']> = structuredClone(admitted);
  const { token } = authorization;
  let live = true;
  const content: RunFollowUpContent = {
    open: async (requestedRunId, root, signal) => {
      if (!live || requestedRunId !== runId || root?.token !== token || !sameStrictJsonValue(root.binding, binding)) return null;
      // The projection is attached to this follow-up's own carrier, so it ends with the follow-up's signal.
      const carrier: Authorization = admitAcceptedWorkflowRunAuthorization(
        Object.defineProperties({ ...root }, Object.getOwnPropertyDescriptors(root)), runId);
      const opened = await prepareApiTokenDeploymentAccountProjection(carrier, signal, { openedOwnAccountRoot: { encryption } });
      return opened && { authorization: carrier, dispose: opened.dispose };
    },
    dispose: () => {
      live = false;
      for (const value of Object.values(encryption)) if (value instanceof Uint8Array) value.fill(0);
    },
  };
  unclaimed.set(runId, content);
  return () => { if (unclaimed.get(runId) === content) releaseUnclaimedRunFollowUpContent(runId); };
}

export function takeRunFollowUpContent(runId: string): RunFollowUpContent | undefined {
  const content = unclaimed.get(runId);
  unclaimed.delete(runId);
  return content;
}

/** One Run's copy, or every one that waits for a claim when this daemon stops. */
export function releaseUnclaimedRunFollowUpContent(runId?: string): void {
  for (const id of runId === undefined ? [...unclaimed.keys()] : [runId]) takeRunFollowUpContent(id)?.dispose();
}

/** A Run that ends before its claim reaches this computer only as a changed Run, or not at all while it is offline. */
export async function releaseEndedRunFollowUpContent(home: Readonly<{ token: string; serverHttpBaseUrl: string; signal: AbortSignal }>,
  changedRunIds?: readonly string[]): Promise<void> {
  const runIds = [...unclaimed.keys()].filter(runId => changedRunIds?.includes(runId) ?? true);
  if (runIds.length === 0) return;
  const storage = createWorkflowRunStorageClient(home);
  await Promise.all(runIds.map(async runId => {
    const response = await storage.execute({ operation: 'get', runId, projection: 'control' }, { signal: home.signal });
    const run = typeof response === 'object' && response !== null && 'run' in response ? response.run : undefined;
    const state = typeof run === 'object' && run !== null && 'state' in run ? run.state : undefined;
    if (typeof state === 'string' && isTerminalAutomationRunStateV3(state)) releaseUnclaimedRunFollowUpContent(runId);
  }));
}

/** The reason an encrypted token Run can't search for a moved control, known before the Run is settled. */
export function readRunFollowUpContentRefusal(accepted: Pick<WorkflowAcceptedSnapshotV1, 'authorization'>,
  content: RunFollowUpContent | undefined): string | undefined {
  return !content && readEncryptedTokenStart(accepted.authorization.externalActionExecutionAuthorization)
    ? 'encryption_material_unavailable' : undefined;
}
