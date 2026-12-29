import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readManagedMachinePresetPreparationPreferenceV1, type ManagedMachinePresetPreparationBindingV1, type ManagedMachinePresetPreparedV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import type { ManagedNativeOperationReferenceV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { splitMachineSetupForPreparationV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

type PreparationIdentity = Readonly<{ cliIdentity: string;
  credentialConfigurations: ManagedMachinePresetPreparationBindingV1['credentialConfigurations'] }>;

type PreparationContent = Pick<ManagedMachinePresetContentV1, 'setup' | 'authorEffectReview'> & {
  launch: NonNullable<ManagedMachinePresetContentV1['launch']>;
};

function readPreparationConfiguration(content: PreparationContent): ManagedMachinePresetPreparationBindingV1['configuration'] {
  const { name: _name, ...launch } = content.launch;
  return { launch, ...(content.setup === undefined ? {} : { setup: content.setup }),
    ...(content.authorEffectReview === undefined ? {} : { reviewedEffectDigest: content.authorEffectReview.reviewedEffectDigest }) };
}

export function createManagedMachinePresetPreparationBindingV1(params: PreparationIdentity & Readonly<{
  content: PreparationContent;
  machineId: string;
}>): ManagedMachinePresetPreparationBindingV1 {
  return { configuration: readPreparationConfiguration(params.content),
    cliIdentity: params.cliIdentity,
    machineId: params.machineId,
    credentialConfigurations: params.credentialConfigurations };
}

type PreparedImage = Readonly<{ artifact: ManagedNativeOperationReferenceV1; binaryPath: string;
  bakedSetup?: MachineSetupV1; deferredSetup?: MachineSetupV1 }>;

type PreparedImageDecision = PreparedImage & (Readonly<{ kind: 'warm'; updateCli?: true }> | Readonly<{ kind: 'rebuild' }>);
type ColdDecision = Readonly<{ kind: 'cold'; reason: 'disabled' | 'unprepared' | 'stale' | 'building' | 'failed' | 'cancelled' }>;
export type ManagedMachinePresetPreparationDecisionV1 = PreparedImageDecision | ColdDecision;

type PreparationSelection = Pick<PreparationIdentity, 'credentialConfigurations'> & Readonly<{
  content: ManagedMachinePresetContentV1;
  preparationDefaults?: Parameters<typeof readManagedMachinePresetPreparationPreferenceV1>[2];
}>;

type PreparedCandidate = Readonly<{ kind: 'candidate'; image: PreparedImage; boundCliIdentity: string; rebuildForCliChange: boolean; attemptedCliIdentity?: string }>;

function readPreparedCandidate(params: PreparationSelection): PreparedCandidate | ColdDecision {
  const { content } = params;
  const preference = readManagedMachinePresetPreparationPreferenceV1(content.launch?.provider, content.preparation, params.preparationDefaults);
  if (preference?.enabled !== true) return { kind: 'cold', reason: 'disabled' };
  const prepared = content.prepared;
  if (prepared === undefined) return { kind: 'cold', reason: 'unprepared' };
  if (content.launch === undefined || !sameStrictJsonValue({ configuration: prepared.binding.configuration,
    credentialConfigurations: prepared.binding.credentialConfigurations },
    { configuration: readPreparationConfiguration({ ...content, launch: content.launch }),
      credentialConfigurations: params.credentialConfigurations },
    { omitUndefinedObjectMembers: true })) return { kind: 'cold', reason: 'stale' };
  const { status } = prepared;
  const previous = status !== 'ready' ? prepared.previousImage : undefined;
  if (status !== 'ready' && !previous) return { kind: 'cold', reason: status };
  const selected = previous ?? prepared;
  if (selected.cliBinaryPath === undefined) return { kind: 'cold', reason: 'unprepared' };
  const deferredSetup = content.setup === undefined ? undefined
    : splitMachineSetupForPreparationV1(content.setup, selected.bakedSetup?.items?.length ?? 0).deferredSetup;
  // The private schema establishes that ready always has an artifact.
  const image = { artifact: selected.artifact!, binaryPath: selected.cliBinaryPath,
    ...(selected.bakedSetup === undefined ? {} : { bakedSetup: selected.bakedSetup }),
    ...(deferredSetup === undefined ? {} : { deferredSetup }) };
  return { kind: 'candidate', image, boundCliIdentity: previous?.cliIdentity ?? prepared.binding.cliIdentity,
    ...(previous ? { attemptedCliIdentity: prepared.binding.cliIdentity } : {}),
    rebuildForCliChange: preference.whenHappierUpdates === 'rebuild-automatically' };
}

function selectPreparedCli(candidate: PreparedCandidate, cliIdentity: string): PreparedImageDecision {
  const cliChanged = candidate.boundCliIdentity !== cliIdentity;
  if (cliChanged && candidate.rebuildForCliChange && candidate.attemptedCliIdentity !== cliIdentity) return { kind: 'rebuild', ...candidate.image };
  return { kind: 'warm', ...candidate.image, ...(cliChanged ? { updateCli: true } : {}) };
}

/** A ready replacement can still have a failed retirement recorded alongside it. */
export function hasManagedMachinePresetPreviousImageCleanupFailureV1(prepared: ManagedMachinePresetPreparedV1 | null | undefined): boolean {
  return prepared?.status === 'ready' && prepared.previousImage !== undefined
    && (prepared.code !== undefined || prepared.nativeCause !== undefined);
}

/** Image freshness follows authored configuration; CLI changes follow the author's update policy. */
export function readManagedMachinePresetPreparationV1(params: PreparationSelection & Pick<PreparationIdentity, 'cliIdentity'>): ManagedMachinePresetPreparationDecisionV1 {
  const candidate = readPreparedCandidate(params);
  return candidate.kind === 'cold' ? candidate : selectPreparedCli(candidate, params.cliIdentity);
}

/** Resolve the supplier only when the saved configuration has an eligible image. */
export async function resolveManagedMachinePresetPreparationV1(params: PreparationSelection & Readonly<{
  readCliIdentity(): Promise<string>;
}>): Promise<ColdDecision | PreparedImageDecision & Readonly<{ cliIdentity: string }>> {
  const candidate = readPreparedCandidate(params);
  if (candidate.kind === 'cold') return candidate;
  const cliIdentity = await params.readCliIdentity();
  return { ...selectPreparedCli(candidate, cliIdentity), cliIdentity };
}
