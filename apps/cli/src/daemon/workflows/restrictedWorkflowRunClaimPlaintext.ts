import { z } from 'zod/mini';
import {
  AutomationAccountCurrentnessWitnessV1Schema,
  type AutomationAccountCurrentnessWitnessV1,
  type AvailableE2eeAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import {
  AutomationArmingResourceV1Schema,
  type AccountArmedWorkflowGrantV1,
  type MachineAutomationRunSecretGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { MachineSessionSecretGrantContentV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
  WorkflowRunRecipientCensusResponseV1Schema,
  WorkflowRunRecipientKeyEnvelopesV1Schema,
} from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  projectWorkflowMaterializationLaunchFacts,
  readWorkflowMaterializationAccountSettings,
  WorkflowMaterializationLaunchFactsSchema,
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

const selectedResourceSchema = z.strictObject({
  resource: AutomationArmingResourceV1Schema,
  content: MachineSessionSecretGrantContentV1Schema,
});

const openedArmSchema = z.strictObject({ v: z.literal(1), resources: z.array(selectedResourceSchema) });
const scopedClaimPlaintextSchema = z.strictObject({
  v: z.literal(1),
  accountId: z.string().check(z.minLength(1)),
  automationId: z.string().check(z.minLength(1)),
  templateVersion: z.number().check(z.int(), z.positive()),
  armingGrantId: z.uuid(),
  runId: z.string().check(z.minLength(1)),
  automationRunId: z.string().check(z.minLength(1)),
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
  triggerEvidence: z.nullable(StrictJsonValueSchema),
  triggerDefinition: z.nullable(StrictJsonValueSchema),
  resources: z.array(selectedResourceSchema),
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  runDataKey: z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) === 32)),
  recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema,
});

export type RestrictedWorkflowFirstStart = Readonly<
  Omit<z.infer<typeof scopedClaimPlaintextSchema>, 'runDataKey'> & { runDataKey: Uint8Array }
>;

/** Called only after the installed registration's origin and X-Wing box have verified. */
export function readRestrictedWorkflowRunClaimPlaintext(
  plaintext: Uint8Array,
  scope: Omit<MachineAutomationRunSecretGrantV1, 'sealedContent' | 'v'>,
): RestrictedWorkflowFirstStart | null {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    return null;
  }
  const parsed = scopedClaimPlaintextSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { runDataKey, ...claim } = parsed.data;
  if (claim.accountId !== scope.accountId || claim.automationId !== scope.automationId
    || claim.templateVersion !== scope.templateVersion || claim.armingGrantId !== scope.armingGrantId
    || claim.runId !== scope.runId || claim.automationRunId !== scope.automationRunId || claim.runId !== claim.automationRunId
    || claim.accountCurrentness.mode !== 'e2ee' || claim.recipientKeyEnvelopes.length !== 1
    || claim.recipientKeyEnvelopes[0]?.recipientAccountId !== scope.accountId) return null;
  return { ...claim, runDataKey: decodeBase64(runDataKey) };
}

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
  const arm = openedArmSchema.safeParse(rawArm);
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
    return new TextEncoder().encode(JSON.stringify(scopedClaimPlaintextSchema.parse({
      v: 1,
      runId, automationRunId, accountId: grant.accountId, automationId: grant.automationId,
      templateVersion: grant.templateVersion, armingGrantId: grant.armingGrantId, accountCurrentness: witness,
      definition: definition.data, triggerEvidence, triggerDefinition, launchFacts, resources: arm.data.resources,
      runDataKey: encodeBase64(prepared.runCrypto.runDataKey),
      recipientKeyEnvelopes: prepared.recipientKeyEnvelopes,
    })));
  } finally {
    prepared.runCrypto.runDataKey.fill(0);
  }
}
