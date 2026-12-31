import { randomBytes as nodeRandomBytes } from 'node:crypto';

import { deriveKeptWorkflowObservationKeyV1, openRetainedArmedWorkflowV1, useArmedWorkflowRunClaimV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { readKeptSignInsForStart } from '../connectedServices/sessionGrants/lendConnectedAccounts';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { WorkflowClaimCoordinationResult } from './production';
import { openKeptWorkflowSession } from './keptWorkflowSession';
import { readHeldWorkflowRun } from './requesterCustody';
import { bindHeldRunKey, bindRestrictedStartToCredentials, sealKeptRunStartEnvironments } from './restrictedWorkflowRunClaimPlaintext';
import type { WorkflowClaimForCoordination } from './worker';

/** The schedule a kept Workflow belongs to: a due start names it, "Run now" doesn't. */
export type RetainedArmedWorkflowCustody = Readonly<{ triggerId: string; sealedStart: string }>;

/**
 * An encrypted person's schedule on somebody else's computer. Their device left the Workflow here, sealed for this
 * installation; it is opened for one due Run and gets a key for that Run alone. From there the Run is held like one
 * the person starts here themselves.
 */
export async function runRetainedArmedWorkflow<T, C extends WorkflowClaimForCoordination>(input: Readonly<{
  claim: C;
  requester: Readonly<{ credentials: StoredCredentials; attribution: RequesterWorkAttributionV1; armedWorkflow: RetainedArmedWorkflowCustody }>;
  homeId: string;
  /** The Home connection of this computer itself, for a schedule of the person's own Session here. */
  home: Parameters<typeof openKeptWorkflowSession>[0]['home'];
  happyHomeDir: string;
  installationXWingSeed: Uint8Array;
  run: (claim: C, credentials: StoredCredentials) => Promise<T>;
}>): Promise<T | WorkflowClaimCoordinationResult> {
  const { claim, homeId, installationXWingSeed } = input;
  const { credentials, attribution, armedWorkflow: { triggerId, sealedStart } } = input.requester;
  const { runId, automationId, automationCause: cause } = claim;
  const saveRequired = { state: 'failed', reason: WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1, admission: 'refused' } as const;
  // A Run that began before a restart keeps its first key, also when the person saved the schedule again since.
  const kept = await readHeldWorkflowRun({ ...attribution, happyHomeDir: input.happyHomeDir, scopeId: runId });
  const resumesHeldRun = kept !== undefined && claim.acceptedEnvelope !== undefined;
  const scheduled = cause?.kind === 'trigger' && cause.triggerKind === 'schedule';
  const { accountId, machineId, installationId } = attribution;
  const openedArm = automationId && cause && (cause.kind !== 'trigger' || cause.triggerId === triggerId)
    && (!resumesHeldRun || scheduled)
    ? await openRetainedArmedWorkflowV1({ sealedStart, installationXWingSeed,
      holder: { homeId, accountId, automationId, triggerId, machineId, installationId } }) : null;
  // The Session comes from the person's device; one that only the Home names is not theirs to write into.
  const material = openedArm && (openedArm.session?.id ?? null) === (claim.scopeSessionId ?? null) ? openedArm : null;
  const workflow = material && scheduled
    ? { ...claim, deriveObservationReservationKey: () => deriveKeptWorkflowObservationKeyV1(material.runKeySeed, { ...material.scope, triggerId }) }
    : claim;
  if (resumesHeldRun) return await input.run(workflow, bindHeldRunKey(credentials, { runId, ...kept }));
  if (!material) return saveRequired;
  const firstScheduledStart = scheduled && workflow.acceptedEnvelope === undefined;
  if (firstScheduledStart && !material.savedWorkSettings) return saveRequired;
  const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));
  // `null` when the person's Account key changed since they saved it: their device seals the next copy.
  return await useArmedWorkflowRunClaimV1({ material, runId, accountCurrentness: claim.accountCurrentness,
    randomBytes,
    use: async (opened): Promise<T | WorkflowClaimCoordinationResult> => {
      const [session, ...named] = await Promise.all([material.session, ...material.namedSessions ?? []].map(kept =>
        kept && openKeptWorkflowSession({ session: kept, home: input.home, place: { homeId, accountId, machineId, installationId } })));
      if (typeof session === 'string') return { state: 'failed', reason: session, admission: 'refused' };
      // A step whose Session is no longer here says so itself; the others go on.
      const sessions = [session, ...named].filter(opened => typeof opened === 'object');
      const ownMachine = readAccountIdFromToken(input.home.token) === accountId;
      let signIns = kept?.birth.signIns;
      if (!kept && opened.signIns) {
        // A step resolves its own pools when it starts.
        const saved = readKeptSignInsForStart(opened.signIns, Date.now(), ownMachine);
        signIns = await sealKeptRunStartEnvironments(saved, installationXWingSeed, { homeId, accountId, runId, installationId }, randomBytes);
      }
      const start = { ...opened, signIns, ...(kept ? { recipientKeyEnvelopes: opened.recipientKeyEnvelopes.map(envelope => ({ ...envelope,
        encryptedDataKey: kept.birth.dataEncryptionKey })) } : {}) };
      const keptWorkSettings = firstScheduledStart && material.savedWorkSettings
        ? await (await import('@/session/actions/workflowMaterializationHost')).readRetainedWorkflowWorkSettings({
          credentials, homeId, serverId: input.home.serverId, serverHttpBaseUrl: input.home.serverHttpBaseUrl,
          saved: material.savedWorkSettings, signal: claim.signal,
        })
        : undefined;
      return await input.run(workflow.acceptedEnvelope === undefined
        ? { ...workflow, restrictedFirstStart: { ...start, retainedTriggerId: triggerId },
          ...(keptWorkSettings ? { keptWorkSettings } : {}) } : workflow,
      bindRestrictedStartToCredentials(credentials, runId, start, sessions.length > 0 ? sessions : undefined));
    } }) ?? saveRequired;
}
