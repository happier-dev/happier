import { readRecord } from '../inputs/inputRecords.js';
import { SETTINGS_GET_ACTION_ID_V1, isSettingsDeclarationWriteActionIdV1 } from './settingsDeclarationActionIdsV1.js';
import { SESSION_BOT_SETTING_IDS_V1 } from '../sessions/identity/sessionBotV1.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { HELPER_QUIET_REPORT_SETTING_ID, LEVELED_SETTING_IDS_V1, LEVELED_SETTINGS_V1, SESSION_MESSAGE_COLLECT_SETTING_ID, type LeveledSettingIdV1 } from '../teams/leveledSettingsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

function leveledSettingDeclaration<Id extends LeveledSettingIdV1>(id: Id) {
  const { settingsAnchor: anchor, settingsTargets: targetKinds } = LEVELED_SETTINGS_V1[id];
  return { anchor, id, targetKinds };
}

export function acceptsBotSettingTargetV1(id: string): boolean {
  return SESSION_BOT_SETTING_IDS_V1.some(settingId => settingId === id);
}

export function listLeveledSettingActionTargetKindsV1(id: LeveledSettingIdV1) {
  const { settingsTargets } = LEVELED_SETTINGS_V1[id];
  return acceptsBotSettingTargetV1(id) ? [...settingsTargets, 'bot' as const] : settingsTargets;
}

export const HELPER_QUIET_REPORT_SETTING_DECLARATION_V1 = leveledSettingDeclaration(HELPER_QUIET_REPORT_SETTING_ID);
export const SESSION_MESSAGE_COLLECT_SETTING_DECLARATION_V1 = leveledSettingDeclaration(SESSION_MESSAGE_COLLECT_SETTING_ID);
export const BIG_WORK_SETTING_DECLARATION_V1 = leveledSettingDeclaration('coordinationBigWork');
export const SAVE_AS_TASKS_SETTING_DECLARATION_V1 = leveledSettingDeclaration('coordinationSaveAsTasks');
export const WORK_CAPACITY_SETTING_DECLARATION_V1 = leveledSettingDeclaration('coordinationWorkAtOnce');
export const HELPER_QUIET_REPORT_SETTING_ANCHOR = HELPER_QUIET_REPORT_SETTING_DECLARATION_V1.anchor;
export type LeveledSettingDeclarationV1 = ReturnType<typeof leveledSettingDeclaration<LeveledSettingIdV1>>;

export function readLeveledSettingDeclarationV1(anchor: string): LeveledSettingDeclarationV1 | undefined {
  const id = LEVELED_SETTING_IDS_V1.find(id => {
    const { settingsAnchor, settingsTargets } = LEVELED_SETTINGS_V1[id];
    return settingsAnchor && settingsAnchor === anchor && settingsTargets.length;
  });
  return id === undefined ? undefined : leveledSettingDeclaration(id);
}

export const AnchorSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SettingKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const OperationIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SettingsDeclarationTargetKindV1Schema = lazyZodSchema(() => z.enum(['home', 'team', 'group', 'team_identity_connection', 'project', 'public_profile_draft', 'bot']));
/** Resource identity only; caller Account and authority come from Action admission. */
export const SettingsDeclarationTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home'), serverId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('bot'), serverId: OperationIdSchema, sessionId: asProtocolZod(SessionIdSchema) }),
  z.strictObject({ kind: z.literal('project'), serverId: OperationIdSchema, projectKey: OperationIdSchema,
    scope: z.optional(z.enum(['personal', 'shared'])), sourceId: z.optional(OperationIdSchema),
  }).check(z.refine(target => target.scope === 'shared' ? target.sourceId !== undefined
    : target.scope === 'personal' || target.sourceId === undefined)),
  // The answering host supplies the captured draft; callers name only its Home.
  z.strictObject({ kind: z.literal('public_profile_draft'), serverId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('team'), serverId: OperationIdSchema, teamId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('group'), serverId: OperationIdSchema, teamId: OperationIdSchema, groupId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('team_identity_connection'), serverId: OperationIdSchema, teamId: OperationIdSchema, connectionId: OperationIdSchema }),
]));
export type SettingsDeclarationTargetV1 = z.infer<typeof SettingsDeclarationTargetV1Schema>;
export type SettingsDeclarationTargetKindV1 = SettingsDeclarationTargetV1['kind'];
export const SettingsDeclarationGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  anchor: AnchorSchema,
  key: z.optional(SettingKeySchema),
  target: z.optional(SettingsDeclarationTargetV1Schema),
  includeVersion: z.optional(z.literal(true)),
}));

/** Exact Bot selector carried by the existing signed Session target. */
export function readBotSettingActionTargetV1(actionId: string, input: unknown): Extract<SettingsDeclarationTargetV1, { kind: 'bot' }> | undefined {
  if (actionId !== SETTINGS_GET_ACTION_ID_V1 && !isSettingsDeclarationWriteActionIdV1(actionId)) return undefined;
  const raw = readRecord(input);
  const target = SettingsDeclarationTargetV1Schema.safeParse(raw.target);
  if (!target.success || target.data.kind !== 'bot') return undefined;
  const anchor = AnchorSchema.safeParse(raw.anchor);
  const declaration = anchor.success ? readLeveledSettingDeclarationV1(anchor.data) : undefined;
  return declaration && acceptsBotSettingTargetV1(declaration.id) ? target.data : undefined;
}
