import { HELPER_QUIET_REPORT_SETTING_ID, LEVELED_SETTINGS_V1, SESSION_MESSAGE_COLLECT_SETTING_ID, type LeveledSettingIdV1 } from '../teams/leveledSettingsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

function leveledSettingDeclaration<Anchor extends string, Id extends LeveledSettingIdV1>(anchor: Anchor, id: Id) {
  return { anchor, id, targetKinds: LEVELED_SETTINGS_V1[id].settingsTargets } as const;
}

export const HELPER_QUIET_REPORT_SETTING_DECLARATION_V1 =
  leveledSettingDeclaration('coordination.helperQuietReport', HELPER_QUIET_REPORT_SETTING_ID);
export const SESSION_MESSAGE_COLLECT_SETTING_DECLARATION_V1 =
  leveledSettingDeclaration('coordination.sessionMessageCollect', SESSION_MESSAGE_COLLECT_SETTING_ID);
export const BIG_WORK_SETTING_DECLARATION_V1 = leveledSettingDeclaration('coordination.bigWork', 'coordinationBigWork');
export const SAVE_AS_TASKS_SETTING_DECLARATION_V1 = leveledSettingDeclaration('coordination.saveAsTasks', 'coordinationSaveAsTasks');
export const HELPER_QUIET_REPORT_SETTING_ANCHOR = HELPER_QUIET_REPORT_SETTING_DECLARATION_V1.anchor;

const leveledSettingDeclarations = [
  HELPER_QUIET_REPORT_SETTING_DECLARATION_V1,
  SESSION_MESSAGE_COLLECT_SETTING_DECLARATION_V1,
  BIG_WORK_SETTING_DECLARATION_V1,
  SAVE_AS_TASKS_SETTING_DECLARATION_V1,
] as const;
export type LeveledSettingDeclarationV1 = typeof leveledSettingDeclarations[number];

export function readLeveledSettingDeclarationV1(anchor: string): LeveledSettingDeclarationV1 | undefined {
  return leveledSettingDeclarations.find(setting => setting.anchor === anchor);
}

export const AnchorSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SettingKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const OperationIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SettingsDeclarationTargetKindV1Schema = lazyZodSchema(() => z.enum(['home', 'team', 'group', 'team_identity_connection', 'project', 'public_profile_draft']));
/** Resource identity only; caller Account and authority come from Action admission. */
export const SettingsDeclarationTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home'), serverId: OperationIdSchema }),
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
