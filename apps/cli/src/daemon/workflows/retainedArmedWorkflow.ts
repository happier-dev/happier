import { randomBytes as nodeRandomBytes } from 'node:crypto';

import { openRetainedArmedWorkflowV1, useArmedWorkflowRunClaimV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealWorkflowStartEnvironmentsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { readKeptSignInsForStart } from '../connectedServices/sessionGrants/lendConnectedAccounts';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { WorkflowClaimCoordinationResult } from './production';
import { openKeptWorkflowSession } from './keptWorkflowSession';
import { readHeldWorkflowRun } from './requesterCustody';
import { bindHeldRunKey, bindRestrictedStartToCredentials } from './restrictedWorkflowRunClaimPlaintext';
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
  if (kept && claim.acceptedEnvelope !== undefined) return await input.run(claim, bindHeldRunKey(credentials, { runId, ...kept }));
  if (!automationId || !cause || (cause.kind === 'trigger' && cause.triggerId !== triggerId)) return saveRequired;
  const { accountId, machineId, installationId } = attribution;
  const material = await openRetainedArmedWorkflowV1({ sealedStart, installationXWingSeed,
    holder: { homeId, accountId, automationId, triggerId, machineId, installationId } });
  const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));
  // The Session comes from the person's device; one that only the Home names is not theirs to write into.
  if (!material || (material.session?.id ?? null) !== (claim.scopeSessionId ?? null)) return saveRequired;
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
      let signIns = opened.signIns && readKeptSignInsForStart(opened.signIns, Date.now(), ownMachine);
      const keptEnvironment = kept?.birth.signIns?.startEnvironments;
      if (signIns && typeof keptEnvironment === 'string') {
        signIns = { ...signIns, startEnvironments: keptEnvironment };
      } else if (signIns && Array.isArray(signIns.startEnvironments)) {
        const recipient = await createXWingDraft11Recipient(installationXWingSeed);
        try {
          signIns = { ...signIns, startEnvironments: await sealWorkflowStartEnvironmentsV1({ environments: signIns.startEnvironments,
            scope: { homeId, accountId, runId, installationId }, recipientXWingPublicKey: recipient.publicKey, randomBytes }) };
        } finally { recipient.secretKey.fill(0); }
      }
      const start = { ...opened, signIns, ...(kept ? { recipientKeyEnvelopes: opened.recipientKeyEnvelopes.map(envelope => ({ ...envelope,
        encryptedDataKey: kept.birth.dataEncryptionKey })) } : {}) };
      return await input.run(claim.acceptedEnvelope === undefined
        ? { ...claim, restrictedFirstStart: { ...start, retainedTriggerId: triggerId } } : claim,
      bindRestrictedStartToCredentials(credentials, runId, start, sessions.length > 0 ? sessions : undefined));
    } }) ?? saveRequired;
}
