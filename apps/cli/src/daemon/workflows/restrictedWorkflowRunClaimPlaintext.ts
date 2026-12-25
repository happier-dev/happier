import {
  openTeamControllerArmedWorkflowGrantV1, useArmedWorkflowRunClaimV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { ArmedWorkflowRunFrozenInputsV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';

import { bindHeldWorkflowRun, preserveStoredCredentialsHostContext, type StoredCredentials } from '@/persistence';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

function rearmRequired(): Error {
  return Object.assign(new Error('automation_rearm_required'), { code: 'automation_rearm_required' });
}

type ArmOpening = Parameters<typeof openTeamControllerArmedWorkflowGrantV1>[0];

/** Prepare the same scoped first start using only the admitted arm and this computer's installation keys. */
export async function useTeamArmedWorkflowFirstStart<T>(input: Readonly<{
  frozenInputs: ArmedWorkflowRunFrozenInputsV1;
  teamController: Pick<ArmOpening, 'presetId' | 'installation' | 'requesterBinding'>;
  grant: ArmOpening['grant'];
  installationEd25519SecretKey: Uint8Array;
  installationXWingSeed: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
  use: (start: RestrictedWorkflowFirstStart,
    arm: Parameters<ArmOpening['use']>[0]) => Promise<T>;
}>): Promise<T | null> {
  const { grant, frozenInputs, teamController, signal } = input;
  const { runId, automationRunId, triggerOccurrence, triggerEvidenceEnvelope, accountCurrentness } = frozenInputs;
  if (runId !== automationRunId || accountCurrentness.mode !== 'e2ee'
    || (triggerOccurrence === undefined) !== (triggerEvidenceEnvelope === null)
    || (triggerOccurrence === undefined && frozenInputs.triggerDefinitionEnvelope !== null)) return null;
  let envelope: unknown;
  if (triggerEvidenceEnvelope !== null) {
    try { envelope = JSON.parse(triggerEvidenceEnvelope); } catch { return null; }
  }
  signal?.throwIfAborted();
  return await openTeamControllerArmedWorkflowGrantV1({ ...teamController, grant,
    installationEd25519SecretKey: input.installationEd25519SecretKey, installationXWingSeed: input.installationXWingSeed,
    ...(triggerOccurrence ? { trigger: { envelope, occurrence: triggerOccurrence } } : {}),
    use: async arm => {
      const { material, trigger } = arm;
      signal?.throwIfAborted();
      // The exact occurrence may hold a Run record before its first snapshot.
      // Reopening the same installation arm must reopen that record with the same Run key.
      const runDataKey = triggerOccurrence && deriveKey(input.installationXWingSeed, 'Happier Team armed Workflow occurrence', [
        grant.homeId, grant.accountId, grant.armingGrantId, runId,
        triggerOccurrence.triggerId, String(triggerOccurrence.triggerRevision), triggerOccurrence.occurrenceKey,
      ]);
      return await useArmedWorkflowRunClaimV1({ material, runId, accountCurrentness, trigger, runDataKey, randomBytes: input.randomBytes,
        use: async claim => {
          signal?.throwIfAborted();
          return await input.use(claim, arm);
        } });
    },
  });
}

/** One Run's key and the public key it answers to, beside a sign-in that stays otherwise unchanged. */
export function bindHeldRunKey(credentials: StoredCredentials, { accountXWingPublicKey, ...run }: Parameters<typeof bindHeldWorkflowRun>[1]
  & Readonly<{ accountXWingPublicKey: Uint8Array }>): StoredCredentials {
  return bindHeldWorkflowRun(preserveStoredCredentialsHostContext(credentials, { ...credentials, accountXWingPublicKey }), run);
}

/** The computer's own sign-in plus the Run key and the person's public key its sealed start brought, exactly as a guest's Run is held. */
export function bindRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  start: Pick<RestrictedWorkflowFirstStart, 'runDataKey' | 'recipientKeyEnvelopes' | 'ownerWriteRecipient' | 'launchFacts' | 'signIns' | 'stepApprovalAccountMlDsa65Pk'>,
  namedSessions?: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['namedSessions'],
): StoredCredentials {
  const owner = start.recipientKeyEnvelopes[0];
  if (!owner) throw rearmRequired();
  return bindHeldRunKey(credentials, { runId, accountXWingPublicKey: decodeBase64(start.ownerWriteRecipient.publicKey),
    ...(start.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: start.stepApprovalAccountMlDsa65Pk } : {}), birth: {
    runDataKey: encodeBase64(start.runDataKey), dataEncryptionKey: owner.encryptedDataKey, launchFacts: start.launchFacts,
    ...(start.signIns ? { signIns: start.signIns } : {}), ...(namedSessions ? { namedSessions } : {}) } });
}
