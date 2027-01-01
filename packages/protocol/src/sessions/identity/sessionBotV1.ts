import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { LeveledSettingChoicesV1Schema, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingChoicesV1.js';
import { HELPER_QUIET_REPORT_SETTING_ID, LEVELED_SETTINGS_V1, SESSION_MESSAGE_COLLECT_SETTING_ID, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '../../teams/leveledSettingsV1.js';
import { SessionIdSchema } from '../idsV1.js';
import { SessionBotFaceV1AuthoringSchema } from './sessionBotFaceV1.js';
export * from './sessionBotFaceV1.js';

/** Reversible display identity on the ordinary Session; never execution intent. */
export const SessionBotV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('bot') }));
export type SessionBotV1 = z.infer<typeof SessionBotV1Schema>;
export const SessionBotV1StoredSchema = createStoredReadSchema(SessionBotV1Schema);

export function readSessionBotV1(value: unknown): SessionBotV1 | null {
  if (value == null) return null;
  const parsed = SessionBotV1StoredSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Birth facts belong to spawn and are never changed by promotion or demotion. */
export const SessionIdentityAdditionsV1Schema = lazyZodSchema(() => z.strictObject({
  bot: z.optional(SessionBotV1Schema),
  botFace: z.optional(SessionBotFaceV1AuthoringSchema),
  createdAsBot: z.optional(z.literal(true)),
  /** The person left out the weekly memory upkeep this Bot would get. Creation reads it once; no Session keeps it. */
  skipMemoryUpkeep: z.optional(z.literal(true)),
}));
export type SessionIdentityAdditions = z.infer<typeof SessionIdentityAdditionsV1Schema>;
export const SessionIdentityAdditionsV1StoredSchema = createStoredReadSchema(SessionIdentityAdditionsV1Schema);

/** Person-authored intake pause time on the owning Session, in epoch milliseconds. */
export const SessionBotPausedAtV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

export function readSessionBotFromMetadataV1(metadata: unknown): SessionBotV1 | null {
  const view = readRecord(metadata);
  return readSessionBotV1(view.bot ?? readRecord(view.work).bot);
}

/** Read the private choices of an actual Bot from its admitted owner metadata view. */
export function readSessionBotSettingsV1(metadata: unknown): LeveledSettingChoicesV1 | undefined {
  const view = readRecord(metadata);
  const work = readRecord(view.work);
  if (!readSessionBotFromMetadataV1(view)) return undefined;
  const settings = LeveledSettingChoicesV1Schema.safeParse(work.settings);
  return settings.success ? settings.data : undefined;
}

export const SESSION_BOT_SETTING_IDS_V1 = [
  HELPER_QUIET_REPORT_SETTING_ID,
  SESSION_MESSAGE_COLLECT_SETTING_ID,
  USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID,
  'coordinationBigWork',
  'coordinationSaveAsTasks',
  'automaticFixRounds',
  'coordinationAutonomousCheckIn',
  'coordinationWorkAtOnce',
] as const;

export const SessionBotSettingsChangeV1Schema = lazyZodSchema(() => z.union(
  SESSION_BOT_SETTING_IDS_V1.map(id => z.strictObject({ [id]: z.nullable(LEVELED_SETTINGS_V1[id].schema) })),
));
export type SessionBotSettingsWriteV1 = Readonly<{
  settings: z.infer<typeof SessionBotSettingsChangeV1Schema>;
}>;

/** Apply an admitted one-key edit to the current owner work during its metadata CAS. */
export function writeSessionBotSettingsV1<T extends Readonly<Record<string, unknown>>>(
  metadata: T, write: SessionBotSettingsWriteV1,
): T {
  const currentWork = readRecord(metadata.work);
  const settings = { ...readRecord(currentWork.settings) };
  for (const [id, value] of Object.entries(write.settings)) {
    if (value === null) delete settings[id];
    else settings[id] = value;
  }
  const { settings: _previousSettings, ...work } = currentWork;
  return { ...metadata, work: { ...work, ...(Object.keys(settings).length ? { settings } : {}) } };
}

/** The first birth inherits template choices; an existing recipient choice wins. */
export function seedSessionBotSettingsV1<T extends Readonly<Record<string, unknown>>>(
  metadata: T, settings: LeveledSettingChoicesV1 | undefined,
): T {
  const work = readRecord(metadata.work);
  return settings && Object.keys(settings).length
    ? { ...metadata, work: { ...work, settings: { ...settings, ...readRecord(work.settings) } } }
    : metadata;
}

export const BotSetInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  bot: z.nullable(SessionBotV1Schema),
  expectedBot: z.optional(z.nullable(SessionBotV1Schema)),
  pausedAt: z.optional(z.nullable(SessionBotPausedAtV1Schema)),
  settings: z.optional(SessionBotSettingsChangeV1Schema),
  expectedMetadataRevision: z.optional(z.number().check(z.int(), z.nonnegative())),
}).check(z.refine(input => input.bot !== null || input.pausedAt == null, {
  path: ['pausedAt'], message: 'Only a Bot can be paused',
}), z.refine(input => input.expectedMetadataRevision === undefined || input.settings !== undefined, {
  path: ['expectedMetadataRevision'], message: 'A metadata revision applies to a Bot setting edit',
}), z.refine(input => input.settings === undefined || (
  input.bot !== null && input.expectedBot != null && input.pausedAt === undefined
), { path: ['settings'], message: 'Change the settings of an existing Bot separately from its pause' })));
export type BotSetInput = z.infer<typeof BotSetInputSchema>;
