import { lazyZodSchema } from '../lazyZodSchema.js';
import { readRecord } from '../inputs/inputRecords.js';
import { LEVELED_SETTINGS_V1 } from '../teams/leveledSettingsV1.js';
import { LeveledSettingDecisionSourceV1Schema, resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '../teams/managedDefaults.js';
import { z } from '../zodRuntimePolicy.js';

const UnappliedWorkStartChoiceV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['unavailable', 'repair_required']),
  source: LeveledSettingDecisionSourceV1Schema,
}));

export const WorkStartPreferencesV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  v: z.literal(1),
  bigWork: z.optional(LEVELED_SETTINGS_V1.coordinationBigWork.schema),
  saveAsTasks: z.optional(LEVELED_SETTINGS_V1.coordinationSaveAsTasks.schema),
  fixedBigWork: z.optional(z.literal(true)),
  fixedSaveAsTasks: z.optional(z.literal(true)),
  unappliedBigWork: z.optional(UnappliedWorkStartChoiceV1Schema),
  unappliedSaveAsTasks: z.optional(UnappliedWorkStartChoiceV1Schema),
})));

export type WorkStartPreferencesV1 = z.infer<typeof WorkStartPreferencesV1Schema>;

/** Capture choices for this admitted input. Absent stored choices use the existing behavior. */
export function resolveWorkStartPreferencesV1(input: Readonly<{
  context: ManagedSessionDefaultsContext;
  nearer?: readonly LeveledSettingNearerLayerV1[];
}>): WorkStartPreferencesV1 | undefined {
  const scope = { ...input.context, nearer: input.nearer };
  const bigWork = resolveLeveledSettingV1({ ...scope, id: 'coordinationBigWork' });
  const saveAsTasks = resolveLeveledSettingV1({ ...scope, id: 'coordinationSaveAsTasks' });
  const chosenBigWork = bigWork.status === 'available' && bigWork.source !== 'default';
  const chosenSaveAsTasks = saveAsTasks.status === 'available' && saveAsTasks.source !== 'default';
  const unappliedBigWork = projectUnappliedChoice(bigWork);
  const unappliedSaveAsTasks = projectUnappliedChoice(saveAsTasks);
  if (!chosenBigWork && !chosenSaveAsTasks && !unappliedBigWork && !unappliedSaveAsTasks) return undefined;
  return Object.freeze({
    v: 1,
    ...(chosenBigWork ? { bigWork: bigWork.value, ...(bigWork.lock ? { fixedBigWork: true as const } : {}) } : {}),
    ...(chosenSaveAsTasks ? { saveAsTasks: saveAsTasks.value, ...(saveAsTasks.lock ? { fixedSaveAsTasks: true as const } : {}) } : {}),
    ...(unappliedBigWork ? { unappliedBigWork } : {}),
    ...(unappliedSaveAsTasks ? { unappliedSaveAsTasks } : {}),
  });
}

function projectUnappliedChoice(decision: LeveledSettingDecisionV1<unknown>) {
  return decision.status === 'available' ? undefined : { status: decision.status, source: decision.source };
}

export function readWorkStartPreferencesV1(meta: unknown): WorkStartPreferencesV1 | undefined {
  return WorkStartPreferencesV1Schema.safeParse(readRecord(meta).workStartPreferencesV1).data;
}
