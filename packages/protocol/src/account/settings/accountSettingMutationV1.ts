import { lazyZodSchema } from '../../lazyZodSchema.js';
import { migrateAccountSettingsFeaturePreferences } from './featurePreferenceMigration.js';
import { z } from '../../zodRuntimePolicy.js';

import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { resetStoredAccountLeveledSettingV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '../../teams/leveledSettingsV1.js';
import {
  ACCOUNT_SETTING_DEFINITIONS,
  clearRetainedMachineTerminalHostAliases,
  migrateLegacyScmCommitMessageRunner,
  parseRetainedAccountSettingsEntitySourceV1,
  type AccountSettingKey,
  type AccountSettings,
  type AccountSettingsPersistedObject,
} from './accountSettings.js';
import {
  ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES,
  inspectAccountSettingJsonStructuralBounds,
} from './catalog/accountSettingBounds.js';

export const AccountSettingsMutationInvalidResultSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('invalid'),
  reason: z.enum(['unknownKey', 'invalidValue', 'duplicateKey', 'tooLarge', 'tooDeep']),
}));
export type AccountSettingsMutationInvalidReason = z.infer<typeof AccountSettingsMutationInvalidResultSchema>['reason'];

export type AccountSettingsMutationResult =
  | Readonly<{ status: 'applied'; version: number; settings: AccountSettings }>
  | Readonly<{ status: 'satisfied'; version: number; settings: AccountSettings }>
  | Readonly<{ status: 'unchanged'; version: number; settings: AccountSettings }>
  | Readonly<{ status: 'conflict'; currentVersion: number }>
  | Readonly<{ status: 'outcomeUnknown'; lastKnownVersion: number }>
  | Readonly<{ status: 'cancelled'; submitted: false }>
  | Readonly<{
    status: 'locked';
    reason: 'encryptionMaterialUnavailable' | 'modeMismatch' | 'contentUnreadable';
  }>
  | Readonly<{ status: 'invalid'; reason: AccountSettingsMutationInvalidReason }>
  | Readonly<{
    status: 'unavailable';
    retryable: boolean;
    /**
     * The boundary's own stable refusal code when it supplied one, so a caller
     * that degrades instead of failing can still name the cause. `locked` and
     * `invalid` already report their cause this way; `unavailable` used to drop
     * it, which left an operator with an unexplained outage.
     */
    reason?: string;
  }>;

const AccountSettingMutationOperationInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set'),
    key: z.string().check(z.minLength(1)),
    value: StrictJsonValueSchema,
  }),
  z.strictObject({
    op: z.literal('reset'),
    key: z.string().check(z.minLength(1)),
  }),
]));

const AccountSettingMutationInputV1Schema = lazyZodSchema(() => z.strictObject({
  operations: z.array(AccountSettingMutationOperationInputV1Schema).check(z.minLength(1), z.maxLength(64)),
}));

function isAccountSettingKey(value: string): value is AccountSettingKey {
  return Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, value);
}

const AccountSettingKeySchema = lazyZodSchema(() => z.custom<AccountSettingKey>(
  (value) => typeof value === 'string' && isAccountSettingKey(value),
  'Unknown Account Setting key',
));

const AccountSettingMutationOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set'),
    key: AccountSettingKeySchema,
    value: StrictJsonValueSchema,
  }),
  z.strictObject({
    op: z.literal('reset'),
    key: AccountSettingKeySchema,
  }),
]));

export const AccountSettingMutationV1Schema = lazyZodSchema(() => z.strictObject({
  operations: z.array(AccountSettingMutationOperationV1Schema).check(z.minLength(1), z.maxLength(64)),
}).check(z.superRefine((mutation, context) => {
    const seen = new Set<string>();
    for (const [index, operation] of mutation.operations.entries()) {
      if (seen.has(operation.key)) {
        context.addIssue({
          code: "custom",
          path: ['operations', index, 'key'],
          message: 'Duplicate Account Setting key',
        });
        continue;
      }
      seen.add(operation.key);
      if (operation.op === 'set') {
        const parsed = ACCOUNT_SETTING_DEFINITIONS[operation.key].parseMutationValue(operation.value);
        if (!parsed.success) {
          context.addIssue({
            code: "custom",
            path: ['operations', index, 'value'],
            message: 'Invalid Account Setting value',
          });
        }
      }
    }
  })));

export type AccountSettingMutationV1 = z.infer<typeof AccountSettingMutationV1Schema>;

export type AccountSettingMutationApplicationV1 =
  | Readonly<{
    status: 'applied' | 'unchanged';
    raw: AccountSettingsPersistedObject;
  }>
  | Readonly<{
    status: 'invalid';
    reason: AccountSettingsMutationInvalidReason;
  }>;

/**
 * The mutation envelope itself (operation count, shape) is refused by Zod, which
 * reports a typed issue code. Classifying it by code keeps an oversized
 * operation list a size refusal without depending on Zod's message wording.
 * Per-key value refusals are already classified by the catalog definition.
 */
function classifyMutationEnvelopeIssues(
  issues: readonly Readonly<{ code: string }>[],
): AccountSettingsMutationInvalidReason {
  return issues.some((issue) => issue.code === 'too_big') ? 'tooLarge' : 'invalidValue';
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => valuesEqual(value, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && valuesEqual(left[key], right[key]));
}

function documentFits(raw: Readonly<Record<string, unknown>>): boolean {
  try {
    const serialized = JSON.stringify(raw);
    return serialized !== undefined
      && new TextEncoder().encode(serialized).byteLength <= ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES;
  } catch {
    return false;
  }
}

function inspectResultingRoots(
  raw: Readonly<Record<string, unknown>>,
): AccountSettingsMutationInvalidReason | null {
  for (const [key, value] of Object.entries(raw)) {
    const retainedSource = parseRetainedAccountSettingsEntitySourceV1(key, value);
    if (retainedSource) {
      if (!retainedSource.success) return retainedSource.reason;
      continue;
    }
    const definition = isAccountSettingKey(key) ? ACCOUNT_SETTING_DEFINITIONS[key] : null;
    if (definition?.structuralBoundsOwner !== 'domainOwned') {
      const structuralIssue = inspectAccountSettingJsonStructuralBounds(value);
      if (structuralIssue) return structuralIssue.reason;
    }
    if (definition) {
      const parsed = definition.parseStoredValue(value);
      if (!parsed.success) return parsed.reason;
    }
  }
  return null;
}

function invalid(reason: AccountSettingsMutationInvalidReason): AccountSettingMutationApplicationV1 {
  return Object.freeze({ status: 'invalid', reason });
}

export function applyAccountSettingMutationV1(
  raw: Readonly<Record<string, unknown>>,
  mutationValue: unknown,
): AccountSettingMutationApplicationV1 {
  const mutation = AccountSettingMutationInputV1Schema.safeParse(mutationValue);
  if (!mutation.success) {
    return invalid(classifyMutationEnvelopeIssues(mutation.error.issues));
  }

  const seen = new Set<string>();
  let next = migrateAccountSettingsFeaturePreferences(raw);
  migrateLegacyScmCommitMessageRunner(next);
  // These creation defaults have an explicit tolerant stored-read contract.
  // Repair only retained malformed values; incoming writes below remain strict.
  for (const key of ['memoryUseInNewSessions', 'memoryUseInNewBots'] as const) {
    const definition = ACCOUNT_SETTING_DEFINITIONS[key];
    if (Object.hasOwn(next, key) && !definition.parseMutationValue(next[key]).success) {
      next[key] = definition.default;
    }
  }
  for (const operation of mutation.data.operations) {
    if (!isAccountSettingKey(operation.key)) return invalid('unknownKey');
    if (seen.has(operation.key)) return invalid('duplicateKey');
    seen.add(operation.key);

    if (operation.op === 'reset') {
      if (operation.key === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID) {
        next = resetStoredAccountLeveledSettingV1(next, operation.key);
      } else {
        delete next[operation.key];
        if (operation.key === 'sessionTerminalHostByMachineId') clearRetainedMachineTerminalHostAliases(next);
      }
      continue;
    }

    if (Object.hasOwn(next, operation.key)) {
      const current = ACCOUNT_SETTING_DEFINITIONS[operation.key].parseStoredValue(next[operation.key]);
      if (!current.success) {
        return invalid(current.reason);
      }
    }

    const definition = ACCOUNT_SETTING_DEFINITIONS[operation.key];
    // Older Actions writers omit newer policy roots and the defaults migration
    // marker. Keep omitted roots; explicit policy clears and full resets still apply.
    const currentActions = next.actionsSettingsV1;
    let value: unknown = operation.value;
    if (operation.key === 'actionsSettingsV1' && isRecord(value) && isRecord(currentActions)) {
      let retained: Record<string, unknown> = value;
      for (const key of [
        'scopedApprovalPreferences', 'callerSurfacePolicies', 'machineApprovalProfiles', 'defaultsMigration',
      ] as const) {
        if (!Object.hasOwn(retained, key) && Object.hasOwn(currentActions, key)) retained = { ...retained, [key]: currentActions[key] };
      }
      value = retained;
    }
    const parsedValue = definition.parseMutationValue(value);
    if (!parsedValue.success) {
      return invalid(parsedValue.reason);
    }
    next[operation.key] = parsedValue.data;
  }

  const resultingRootIssue = inspectResultingRoots(next);
  if (resultingRootIssue) return invalid(resultingRootIssue);
  if (!documentFits(next)) return invalid('tooLarge');
  const resultRaw = Object.freeze(next);
  return Object.freeze({
    status: valuesEqual(raw, resultRaw) ? 'unchanged' : 'applied',
    raw: resultRaw,
  });
}
