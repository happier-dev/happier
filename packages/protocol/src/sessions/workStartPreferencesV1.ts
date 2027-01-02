import { lazyZodSchema } from '../lazyZodSchema.js';
import { readRecord } from '../inputs/inputRecords.js';
import { LEVELED_SETTINGS_V1, type LeveledSettingValueV1 } from '../teams/leveledSettingsV1.js';
import { createLeveledSettingStartErrorV1, LeveledSettingDecisionSourceV1Schema, readLeveledSettingStartValueV1, resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '../teams/managedDefaults.js';
import { z } from '../zodRuntimePolicy.js';

export const WORK_START_SETTING_IDS = ['coordinationBigWork', 'coordinationSaveAsTasks'] as const;

/** Only the root Preset's two job choices travel when no step needs the Preset itself. */
export const WorkflowJobPresetWorkSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  coordinationBigWork: z.optional(z.nullable(LEVELED_SETTINGS_V1.coordinationBigWork.schema)),
  coordinationSaveAsTasks: z.optional(z.nullable(LEVELED_SETTINGS_V1.coordinationSaveAsTasks.schema)),
}));

export type WorkflowJobPresetWorkSettingsV1 = z.infer<typeof WorkflowJobPresetWorkSettingsV1Schema>;

const WorkStartSettingNoticeV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.enum(WORK_START_SETTING_IDS),
  status: z.enum(['unavailable', 'repair_required']),
  source: LeveledSettingDecisionSourceV1Schema,
}));

export const WorkStartPreferencesV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  v: z.literal(1),
  bigWork: z.optional(LEVELED_SETTINGS_V1.coordinationBigWork.schema),
  saveAsTasks: z.optional(LEVELED_SETTINGS_V1.coordinationSaveAsTasks.schema),
  bigWorkSource: z.optional(LeveledSettingDecisionSourceV1Schema),
  saveAsTasksSource: z.optional(LeveledSettingDecisionSourceV1Schema),
  fixedBigWork: z.optional(z.literal(true)),
  fixedSaveAsTasks: z.optional(z.literal(true)),
  notices: z.optional(z.readonly(z.array(WorkStartSettingNoticeV1Schema))),
})));

export type WorkStartPreferencesV1 = z.infer<typeof WorkStartPreferencesV1Schema>;

/** Capture choices for this admitted input. Absent stored choices use the existing behavior. */
export function resolveWorkStartPreferencesV1(input: Readonly<{
  context: ManagedSessionDefaultsContext;
  nearer?: readonly LeveledSettingNearerLayerV1[];
  includeBigWork?: boolean;
}>): WorkStartPreferencesV1 | undefined {
  const { context, nearer, includeBigWork = true } = input;
  return projectWorkStartPreferencesV1(includeBigWork
    ? resolveWorkStartSettingDecisionsV1(context, nearer)
    : { coordinationSaveAsTasks: resolveLeveledSettingV1({ ...context, nearer, id: 'coordinationSaveAsTasks' }) });
}

export function resolveWorkStartSettingDecisionsV1(
  context: ManagedSessionDefaultsContext, nearer?: readonly LeveledSettingNearerLayerV1[],
): WorkStartSettingDecisionsV1 {
  const scope = { ...context, nearer };
  return {
    coordinationBigWork: resolveLeveledSettingV1({ ...scope, id: 'coordinationBigWork' }),
    coordinationSaveAsTasks: resolveLeveledSettingV1({ ...scope, id: 'coordinationSaveAsTasks' }),
  };
}

export type WorkStartSettingDecisionsV1 = {
  readonly [Id in typeof WORK_START_SETTING_IDS[number]]: LeveledSettingDecisionV1<LeveledSettingValueV1<Id>>;
};

export function projectWorkStartPreferencesV1(
  decisions: Pick<WorkStartSettingDecisionsV1, 'coordinationSaveAsTasks'> & Partial<Pick<WorkStartSettingDecisionsV1, 'coordinationBigWork'>>,
): WorkStartPreferencesV1 | undefined {
  const { coordinationBigWork: bigWork, coordinationSaveAsTasks: saveAsTasks } = decisions;
  const notices: z.infer<typeof WorkStartSettingNoticeV1Schema>[] = [];
  for (const id of WORK_START_SETTING_IDS) {
    const decision = decisions[id];
    if (!decision) continue;
    const read = readLeveledSettingStartValueV1<unknown>(decision, LEVELED_SETTINGS_V1[id].defaultValue);
    if (!read.ok) throw createLeveledSettingStartErrorV1(read.issue, id);
    if (read.issue) notices.push({ id, source: read.issue.source, status: read.issue.status });
  }
  const chosenBigWork = bigWork?.status === 'available' && bigWork.source !== 'default';
  const chosenSaveAsTasks = saveAsTasks.status === 'available' && saveAsTasks.source !== 'default';
  if (!chosenBigWork && !chosenSaveAsTasks && !notices.length) return undefined;
  return Object.freeze({
    v: 1,
    ...(chosenBigWork ? { bigWork: bigWork.value, bigWorkSource: bigWork.source, ...(bigWork.lock ? { fixedBigWork: true as const } : {}) } : {}),
    ...(chosenSaveAsTasks ? { saveAsTasks: saveAsTasks.value, saveAsTasksSource: saveAsTasks.source, ...(saveAsTasks.lock ? { fixedSaveAsTasks: true as const } : {}) } : {}),
    ...(notices.length ? { notices: Object.freeze(notices) } : {}),
  });
}

export function readWorkStartPreferencesV1(meta: unknown): WorkStartPreferencesV1 | undefined {
  return WorkStartPreferencesV1Schema.safeParse(readRecord(meta).workStartPreferencesV1).data;
}
