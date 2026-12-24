import {
  openTeamControllerArmedWorkflowGrantV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { AutomationTeamArmedWorkflowStartV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

function rearmRequired(): Error {
  return Object.assign(new Error('automation_rearm_required'), { code: 'automation_rearm_required' });
}

/** Prepare the same scoped first start using only the admitted Team arm and installation keys. */
export async function useTeamArmedWorkflowFirstStart<T>(input: AutomationTeamArmedWorkflowStartV1 & Readonly<{
  installationEd25519SecretKey: Uint8Array;
  installationXWingSeed: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
  use: (start: RestrictedWorkflowFirstStart,
    arm: Parameters<Parameters<typeof openTeamControllerArmedWorkflowGrantV1>[0]['use']>[0]) => Promise<T>;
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
      const { ownerWriteRecipient } = material.runKeyCensus;
      if (material.definition.visibleTeamId != null || ownerWriteRecipient?.kind !== 'other'
        || !sameAutomationAccountContentIdentityV1(material.runKeyCensus.ownerAccountCurrentness, accountCurrentness)) return null;
      signal?.throwIfAborted();
      // The exact occurrence may hold a Run record before its first snapshot.
      // Reopening the same installation arm must reopen that record with the same Run key.
      const runDataKey = triggerOccurrence ? deriveKey(input.installationXWingSeed, 'Happier Team armed Workflow occurrence', [
        grant.homeId, grant.accountId, grant.armingGrantId, runId,
        triggerOccurrence.triggerId, String(triggerOccurrence.triggerRevision), triggerOccurrence.occurrenceKey,
      ]) : input.randomBytes(32);
      try {
        const owner = await sealAccountRecipientDataKey({
          recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(teamController.requesterBinding.binding) },
          purpose: 'workflow-run', dataKey: runDataKey, randomBytes: input.randomBytes,
        });
        signal?.throwIfAborted();
        const { accountId, automationId, templateVersion, armingGrantId } = material.scope;
        return await input.use({ accountId, automationId, templateVersion, armingGrantId, v: 1, runId, automationRunId, accountCurrentness,
          definition: material.definition, launchFacts: material.launchFacts,
          triggerEvidence: trigger?.evidence ?? null, triggerDefinition: trigger?.triggerApproval ?? null,
          resources: [], runDataKey, recipientKeyEnvelopes: [owner], ownerWriteRecipient }, arm);
      } finally {
        runDataKey.fill(0);
      }
    },
  });
}

/** The computer's own sign-in plus the Run key and the person's public key its sealed start brought, exactly as a guest's Run is held. */
export function bindRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  start: Pick<RestrictedWorkflowFirstStart, 'runDataKey' | 'recipientKeyEnvelopes' | 'ownerWriteRecipient' | 'launchFacts'>,
): StoredCredentials {
  const owner = start.recipientKeyEnvelopes[0];
  if (!owner) throw rearmRequired();
  return bindHeldWorkflowRun({ ...credentials, accountXWingPublicKey: decodeBase64(start.ownerWriteRecipient.publicKey) }, { runId, birth: {
    runDataKey: encodeBase64(start.runDataKey), dataEncryptionKey: owner.encryptedDataKey, launchFacts: start.launchFacts } });
}
