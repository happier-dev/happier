import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ACCOUNT_JSON_KV_PREFIXES } from '../account/accountJsonKv.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { AccountJsonKvCollectionPort } from '../todos/todoActionOperationsV1.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';

export const INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1 = ACCOUNT_JSON_KV_PREFIXES.workspace + 'installed-backup-outcome:v1:';
export const INSTALLED_BACKUP_OPERATION_SLOTS_V1 = ['run', 'verify', 'prune', 'restore'] as const;
export type InstalledBackupOperationSlotV1 = typeof INSTALLED_BACKUP_OPERATION_SLOTS_V1[number];

const timestamp = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const nonEmpty = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const InstalledBackupOutcomeSlotStatusV1Schema = lazyZodSchema(() =>
  z.enum(['succeeded', 'failed', 'cancelled', 'unknown']));
export type InstalledBackupOutcomeSlotStatusV1 = z.infer<typeof InstalledBackupOutcomeSlotStatusV1Schema>;

/** Closed latest-settled backup operation summary; never carries full Action results or repository/snapshot details. */
export const InstalledBackupOutcomeSlotV1Schema = lazyZodSchema(() => z.strictObject({
  operationId: nonEmpty,
  completedAt: timestamp,
  status: InstalledBackupOutcomeSlotStatusV1Schema,
  configRevision: z.optional(revision),
  expectedRevision: z.optional(revision),
  code: z.optional(nonEmpty),
  step: z.optional(nonEmpty),
  level: z.optional(z.enum(['manifestReadBack', 'repositoryCheck'])),
  restoreResultKind: z.optional(z.enum([
    'restored', 'notActivated', 'rolledBack', 'outcome_unknown', 'recoveryRequired', 'superseded',
  ])),
  verified: z.optional(z.boolean()),
}));
export type InstalledBackupOutcomeSlotV1 = z.infer<typeof InstalledBackupOutcomeSlotV1Schema>;

export const InstalledBackupOutcomeEventV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id,
  environmentId: id,
  slot: z.enum(INSTALLED_BACKUP_OPERATION_SLOTS_V1),
  outcome: InstalledBackupOutcomeSlotV1Schema,
}));
export type InstalledBackupOutcomeEventV1 = z.infer<typeof InstalledBackupOutcomeEventV1Schema>;

export const InstalledBackupOutcomesSlotsV1Schema = lazyZodSchema(() => z.strictObject({
  run: z.optional(InstalledBackupOutcomeSlotV1Schema),
  verify: z.optional(InstalledBackupOutcomeSlotV1Schema),
  prune: z.optional(InstalledBackupOutcomeSlotV1Schema),
  restore: z.optional(InstalledBackupOutcomeSlotV1Schema),
}));
export type InstalledBackupOutcomesSlotsV1 = z.infer<typeof InstalledBackupOutcomesSlotsV1Schema>;

export const InstalledBackupOutcomesRecordV1Schema = lazyZodSchema(() => createStoredReadSchema(z.strictObject({
  v: z.literal(1),
  serverId: id,
  environmentId: id,
  slots: InstalledBackupOutcomesSlotsV1Schema,
})));
export type InstalledBackupOutcomesRecordV1 = z.infer<typeof InstalledBackupOutcomesRecordV1Schema>;

export type InstalledBackupOutcomesRowInvalidCodeV1 =
  | 'backup_outcomes_invalid'
  | 'backup_outcomes_target_mismatch';

/** Separates genuinely absent/tombstoned rows from invalid or mismatched nonempty rows. */
export type InstalledBackupOutcomesRowReadV1 =
  | Readonly<{ kind: 'absent' }>
  | Readonly<{ kind: 'record'; record: InstalledBackupOutcomesRecordV1 }>
  | Readonly<{ kind: 'invalid'; code: InstalledBackupOutcomesRowInvalidCodeV1 }>;

export type RetainInstalledBackupOutcomeResultV1 =
  | Readonly<{ status: 'retained' }>
  | Readonly<{ status: 'unchanged' }>
  | Readonly<{ status: 'refused'; reason: 'invalid_existing_record' | 'mismatched_existing_record' }>;

/** Exact Account KV address per Home + Environment, isolated from Machine pressure summaries. */
export function installedBackupOutcomesKvKeyV1(serverId: string, environmentId: string): string {
  return INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1
    + computeCanonicalDomainSeparatedDigest('happier.deployment.installed-backup-outcomes.v1', [serverId, environmentId]);
}

/** Canonical row classifier shared by protocol writer/reader and UI reader. */
export function classifyInstalledBackupOutcomesRowV1(
  value: unknown,
  target: Readonly<{ serverId: string; environmentId: string }>,
  areServerIdsEquivalent: (left: string, right: string) => boolean = (left, right) => left === right,
): InstalledBackupOutcomesRowReadV1 {
  if (value === null || value === undefined) return { kind: 'absent' };
  const parsed = InstalledBackupOutcomesRecordV1Schema.safeParse(value);
  if (!parsed.success) return { kind: 'invalid', code: 'backup_outcomes_invalid' };
  if (!areServerIdsEquivalent(parsed.data.serverId, target.serverId)
    || parsed.data.environmentId !== target.environmentId) {
    return { kind: 'invalid', code: 'backup_outcomes_target_mismatch' };
  }
  return { kind: 'record', record: parsed.data };
}

/**
 * Retains the latest settled outcome for one operation slot without clobbering sibling slots.
 * Preserves an unreadable/invalid or mismatched nonempty existing row untouched rather than overwriting it.
 */
export async function retainInstalledBackupOutcomeSummary(
  transport: Pick<AccountJsonKvCollectionPort, 'read' | 'mutate'>,
  event: InstalledBackupOutcomeEventV1,
): Promise<RetainInstalledBackupOutcomeResultV1> {
  const parsedEvent = InstalledBackupOutcomeEventV1Schema.parse(event);
  const key = installedBackupOutcomesKvKeyV1(parsedEvent.serverId, parsedEvent.environmentId);
  let row = await transport.read(key);
  for (;;) {
    const classified = classifyInstalledBackupOutcomesRowV1(row.value, {
      serverId: parsedEvent.serverId,
      environmentId: parsedEvent.environmentId,
    });
    if (classified.kind === 'invalid') {
      return {
        status: 'refused',
        reason: classified.code === 'backup_outcomes_target_mismatch'
          ? 'mismatched_existing_record'
          : 'invalid_existing_record',
      };
    }
    const current: InstalledBackupOutcomesRecordV1 = classified.kind === 'record'
      ? classified.record
      : { v: 1, serverId: parsedEvent.serverId, environmentId: parsedEvent.environmentId, slots: {} };
    const previous = current.slots[parsedEvent.slot];
    if (previous && (previous.completedAt > parsedEvent.outcome.completedAt
      || (previous.completedAt === parsedEvent.outcome.completedAt && previous.operationId === parsedEvent.outcome.operationId))) {
      return { status: 'unchanged' };
    }
    const next: InstalledBackupOutcomesRecordV1 = {
      v: 1,
      serverId: parsedEvent.serverId,
      environmentId: parsedEvent.environmentId,
      slots: { ...current.slots, [parsedEvent.slot]: parsedEvent.outcome },
    };
    const result = await transport.mutate([{ key, version: row.version, value: next }]);
    if (result.success) return { status: 'retained' };
    const conflict = result.errors.find(candidate => candidate.key === key);
    if (!conflict) throw new Error('Account KV mutation omitted the conflicting installed backup outcome summary');
    row = conflict;
  }
}

/** Batch-reads exact Home + Environment keys without prefix scanning. Absent rows resolve to empty slots `{}`. */
export async function readInstalledBackupOutcomesBatch(
  transport: Pick<AccountJsonKvCollectionPort, 'read'>,
  targets: readonly Readonly<{ serverId: string; environmentId: string }>[],
): Promise<ReadonlyMap<string, InstalledBackupOutcomesSlotsV1>> {
  const unique = new Map<string, Readonly<{ serverId: string; environmentId: string }>>();
  for (const target of targets) {
    if (!unique.has(target.environmentId)) unique.set(target.environmentId, target);
  }
  const entries = await Promise.all([...unique.values()].map(async target => {
    const key = installedBackupOutcomesKvKeyV1(target.serverId, target.environmentId);
    const row = await transport.read(key);
    const classified = classifyInstalledBackupOutcomesRowV1(row.value, target);
    if (classified.kind === 'record') return [target.environmentId, classified.record.slots] as const;
    return [target.environmentId, {} as InstalledBackupOutcomesSlotsV1] as const;
  }));
  return new Map(entries);
}
