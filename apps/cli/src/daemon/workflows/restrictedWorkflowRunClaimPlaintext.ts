import {
  OpenedAutomationArmV1Schema, openTeamControllerArmedWorkflowGrantV1, projectWorkflowMaterializationLaunchFacts,
  serializeRestrictedWorkflowRunClaimPlaintext, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
  sameAutomationAccountContentIdentityV1,
  type AutomationAccountCurrentnessWitnessV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import {
  type AccountArmedWorkflowGrantV1, type AutomationTeamArmedWorkflowStartV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
  WorkflowRunRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  readWorkflowMaterializationAccountSettings,
} from '@/session/actions/workflowMaterializationHost';
import { createAutomationAccountEncryptionMaterialSnapshotV1, isAvailableE2eeAutomationAccountEncryptionV1,
  resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';

import { createAutomationStoredContentReader } from './openAutomationStoredContent';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';

export type RestrictedWorkflowRunFrozenInputs = Readonly<{
  runId: string;
  automationRunId: string;
  definitionEnvelope: string;
  triggerEvidenceEnvelope: string | null;
  triggerDefinitionEnvelope: string | null;
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}>;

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
      if (material.definition.visibleTeamId != null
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
          resources: [], runDataKey, recipientKeyEnvelopes: [owner] }, arm);
      } finally {
        runDataKey.fill(0);
      }
    },
  });
}

/** Controller-only preparation. The result is sealed before it leaves the controller. */
export async function prepareRestrictedWorkflowRunClaimPlaintext(input: Readonly<{
  credentials: StoredCredentials;
  grant: AccountArmedWorkflowGrantV1;
  openedArm: Uint8Array;
  frozenInputs: RestrictedWorkflowRunFrozenInputs;
  randomBytes: (length: number) => Uint8Array;
  serverHttpBaseUrl: string;
  readRunKeyCensus?: (runId: string, signal?: AbortSignal) => Promise<unknown>;
  signal?: AbortSignal;
  readLaunchSettings?: (credentials: StoredCredentials, signal?: AbortSignal) =>
    Promise<Parameters<typeof projectWorkflowMaterializationLaunchFacts>[0]>;
}>): Promise<Uint8Array> {
  const { frozenInputs, grant } = input;
  const { runId, automationRunId, accountCurrentness } = frozenInputs;
  if (runId !== automationRunId || accountCurrentness.mode !== 'e2ee' || !accountCurrentness.contentKeyFingerprint) {
    throw rearmRequired();
  }
  let rawArm: unknown;
  try {
    rawArm = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.openedArm));
  } catch {
    throw rearmRequired();
  }
  const arm = OpenedAutomationArmV1Schema.safeParse(rawArm);
  if (!arm.success
    || !sameStrictJsonValue(arm.data.resources.map(item => item.resource), grant.resources)
    || arm.data.resources.some(({ resource, content }) =>
      resource.ownerAccountId !== grant.accountId || resource.kind !== content.kind
      || (resource.kind === 'connectedService' && content.kind === 'connectedService'
        && resource.credentialRevision !== content.credentialRevision))) throw rearmRequired();

  const material = createAutomationAccountEncryptionMaterialSnapshotV1(input.credentials);
  if (!material?.contentPublicKeyFingerprint
    || convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint)
      !== accountCurrentness.contentKeyFingerprint) throw rearmRequired();
  const witness = { ...accountCurrentness, mode: 'e2ee' as const, contentKeyFingerprint: accountCurrentness.contentKeyFingerprint };
  const credentials = input.credentials;
  const encryption = { kind: 'available' as const, witness, material,
    ...(credentials.encryption?.type === 'legacy' && credentials.encryption.recoveryLocator ? {
      readPredecessorHistory: async () => {
        const admitted = await resolveAutomationWorkerAccountEncryption({ token: credentials.token,
          credentials, serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal });
        if (admitted.kind !== 'available' || !isAvailableE2eeAutomationAccountEncryptionV1(admitted)
          || !sameAutomationAccountContentIdentityV1(admitted.witness, witness)) return null;
        return await admitted.readPredecessorHistory?.() ?? null;
      },
    } : {}),
  };
  const reader = createAutomationStoredContentReader(encryption, input.signal);
  const { definition, triggerEvidence, triggerDefinition } = await (async () => {
    try {
      return {
        definition: AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(
          await reader.open(frozenInputs.definitionEnvelope, 'automation_template_payload')),
        triggerEvidence: frozenInputs.triggerEvidenceEnvelope === null ? null
          : await reader.open(frozenInputs.triggerEvidenceEnvelope, 'automation_trigger_evidence'),
        triggerDefinition: frozenInputs.triggerDefinitionEnvelope === null ? null
          : await reader.open(frozenInputs.triggerDefinitionEnvelope, 'automation_trigger_definition'),
      };
    } finally {
      reader.dispose();
    }
  })();
  if (!definition.success || definition.data.visibleTeamId != null
    || (frozenInputs.triggerEvidenceEnvelope !== null && triggerEvidence === null)
    || (frozenInputs.triggerDefinitionEnvelope !== null && triggerDefinition === null)) throw rearmRequired();

  const launchSettings = input.readLaunchSettings
    ? await input.readLaunchSettings(input.credentials, input.signal)
    : await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
      const { current } = await readWorkflowMaterializationAccountSettings({
        credentials: input.credentials, signal: input.signal, forceSettingsRefresh: true,
      });
      if (current.source !== 'network') throw rearmRequired();
      return current.settings;
    });
  const launchFacts = projectWorkflowMaterializationLaunchFacts(launchSettings);
  const rawCensus = input.readRunKeyCensus ? await input.readRunKeyCensus(runId, input.signal)
    : await createWorkflowRunStorageClient({ token: input.credentials.token, serverHttpBaseUrl: input.serverHttpBaseUrl })
      .execute({ operation: 'run-key.census', runId, sourceArtifactId: null, visibleTeamId: null }, { signal: input.signal });
  const census = WorkflowRunRecipientCensusResponseV1Schema.safeParse(rawCensus);
  if (!census.success || census.data.runId !== runId || census.data.ownerAccountId !== grant.accountId
    || census.data.access !== 'owner' || census.data.visibleTeamId !== null || census.data.encryptionMode !== 'e2ee'
    || !sameStrictJsonValue(census.data.ownerAccountCurrentness, witness)
    || census.data.dataEncryptionKey !== null || census.data.callerDataEncryptionKey !== null
    || census.data.recipients.some(recipient => recipient.recipientAccountId !== grant.accountId)) throw rearmRequired();
  const prepared = await prepareWorkflowRunDataKeyV1({ accountId: grant.accountId, encryption,
    census: census.data, randomBytes: input.randomBytes });
  if (prepared.runCrypto.mode !== 'e2ee') throw rearmRequired();
  try {
    return serializeRestrictedWorkflowRunClaimPlaintext({
      v: 1,
      runId, automationRunId, accountId: grant.accountId, automationId: grant.automationId,
      templateVersion: grant.templateVersion, armingGrantId: grant.armingGrantId, accountCurrentness: witness,
      definition: definition.data, triggerEvidence, triggerDefinition, launchFacts, resources: arm.data.resources,
      runDataKey: prepared.runCrypto.runDataKey,
      recipientKeyEnvelopes: prepared.recipientKeyEnvelopes,
    });
  } finally {
    prepared.runCrypto.runDataKey.fill(0);
  }
}

/** The computer's own sign-in plus the one Run key its sealed start brought, exactly as a guest's Run is held. */
export function bindRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  start: Pick<RestrictedWorkflowFirstStart, 'runDataKey' | 'recipientKeyEnvelopes' | 'launchFacts'>,
): StoredCredentials {
  const owner = start.recipientKeyEnvelopes[0];
  if (!owner) throw rearmRequired();
  return bindHeldWorkflowRun({ ...credentials }, { runId, birth: {
    runDataKey: encodeBase64(start.runDataKey), dataEncryptionKey: owner.encryptedDataKey, launchFacts: start.launchFacts } });
}
