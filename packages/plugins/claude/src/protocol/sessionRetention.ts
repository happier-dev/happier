import { array as zArray, discriminatedUnion as zDiscriminatedUnion, enum as zEnum, int as zInt, lazy as zLazy, literal as zLiteral, minLength as zMinLength, minimum as zMinimum, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, optional as zOptional, strictObject as zStrictObject, string as zString, toJSONSchema as zToJSONSchema, type infer as ZodInfer } from 'zod/mini';

import { PluginSettingFieldSchemaV2Schema } from '@happier-dev/plugin-sdk/settings';

export const CLAUDE_SESSION_RETENTION_SETTING_ID = 'claudeSessionRetentionV1';
export const CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS = 30;

export const ClaudeSessionRetentionPolicyV1Schema = zLazy(() => zDiscriminatedUnion('mode', [
  zStrictObject({ mode: zLiteral('providerDefault') }),
  zStrictObject({ mode: zLiteral('days'), days: zNumber().check(zInt(), zMinimum(1)) }),
]));
export type ClaudeSessionRetentionPolicyV1 = ZodInfer<typeof ClaudeSessionRetentionPolicyV1Schema>;

export const ClaudeSessionRetentionSettingV1Schema = zLazy(() => zNullable(ClaudeSessionRetentionPolicyV1Schema));

/** The declarative plugin field and runtime editor consume the same policy schema. */
export function claudeSessionRetentionSettingJsonSchema() {
  const { $schema: _dialect, ...schema } = zToJSONSchema(ClaudeSessionRetentionSettingV1Schema);
  return PluginSettingFieldSchemaV2Schema.parse(schema);
}

export const ClaudeSessionRetentionReportV1Schema = zLazy(() => zStrictObject({
  policy: ClaudeSessionRetentionSettingV1Schema,
  targets: zArray(zStrictObject({
    id: zString().check(zMinLength(1)),
    status: zEnum(['applied', 'unmanaged', 'error', 'managed']),
    currentDays: zNullable(zNumber().check(zInt(), zNonnegative())),
    reason: zOptional(zString()),
  })),
}));
export type ClaudeSessionRetentionReportV1 = ZodInfer<typeof ClaudeSessionRetentionReportV1Schema>;
