import {
  OpenedAutomationArmV1Schema, projectWorkflowMaterializationLaunchFacts, serializeRestrictedWorkflowRunClaimPlaintext,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
  type AutomationAccountCurrentnessWitnessV1,
  type AvailableE2eeAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import {
  type AccountArmedWorkflowGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
  WorkflowRunRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  readWorkflowMaterializationAccountSettings,
} from '@/session/actions/workflowMaterializationHost';
import { createAutomationAccountEncryptionMaterialSnapshotV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';

import { openAutomationStoredContent } from './openAutomationStoredContent';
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
  if (!material || convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint)
    !== accountCurrentness.contentKeyFingerprint) throw rearmRequired();
  const witness = { ...accountCurrentness, mode: 'e2ee' as const, contentKeyFingerprint: accountCurrentness.contentKeyFingerprint };
  const encryption: AvailableE2eeAutomationAccountEncryptionV1 = { kind: 'available', witness, material };
  const definition = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(openAutomationStoredContent({
    serialized: frozenInputs.definitionEnvelope,
    kind: 'automation_template_payload',
    encryption,
  }));
  const triggerEvidence = frozenInputs.triggerEvidenceEnvelope === null ? null : openAutomationStoredContent({
    serialized: frozenInputs.triggerEvidenceEnvelope, kind: 'automation_trigger_evidence', encryption,
  });
  const triggerDefinition = frozenInputs.triggerDefinitionEnvelope === null ? null : openAutomationStoredContent({
    serialized: frozenInputs.triggerDefinitionEnvelope, kind: 'automation_trigger_definition', encryption,
  });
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
