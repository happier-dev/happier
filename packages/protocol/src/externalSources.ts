import { z } from 'zod';
import { lazySchema } from './lazySchema.js';

export const EXTERNAL_SOURCES_RPC_METHODS = Object.freeze({
  GET_SNAPSHOT: 'externalSources.getSnapshot',
  OPEN_SESSION: 'externalSources.openSession',
  MARK_READ: 'externalSources.markRead',
  MANUAL_END: 'externalSources.manualEnd',
  CLEAR_MANUAL_END: 'externalSources.clearManualEnd',
  GET_DIAGNOSTICS: 'externalSources.getDiagnostics',
  LIST_BACKUPS: 'externalSources.listBackups',
  RESTORE_BACKUP: 'externalSources.restoreBackup',
  SAVE_NOTIFICATIONS: 'externalSources.saveNotifications',
});

export const ExternalSourcePresentationKindV1Schema = lazySchema(() => z.enum([
  'started',
  'waiting',
  'resumed',
  'completed',
  'failed',
  'cancelled',
  'unconfirmed',
  'tracking-ended',
]));
export type ExternalSourcePresentationKindV1 = z.infer<typeof ExternalSourcePresentationKindV1Schema>;

export const ExternalSourceConfigV1Schema = lazySchema(() => z
  .object({
    id: z.string().min(1).max(1024),
    name: z.string().min(1).max(200),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    adapter: z.string().min(1).max(200),
    enabled: z.boolean(),
  })
  .strict());
export type ExternalSourceConfigV1 = z.infer<typeof ExternalSourceConfigV1Schema>;

export const ExternalSourceSessionV1Schema = lazySchema(() => z
  .object({
    id: z.string().min(1).max(1024),
    sourceId: z.string().min(1).max(1024),
    sourceName: z.string().min(1).max(200),
    sourceColor: z.string().regex(/^#[0-9a-f]{6}$/i),
    sourceAdapter: z.string().min(1).max(200),
    sessionId: z.string().min(1).max(1024),
    runId: z.string().min(1).max(1024),
    sequence: z.number().int().positive(),
    kind: z.enum(['started', 'waiting', 'resumed', 'completed', 'failed', 'cancelled']),
    presentation: ExternalSourcePresentationKindV1Schema,
    presentationReason: z.enum(['manual', 'unavailable', 'clock-skew', 'stale']).optional(),
    updatedAtMs: z.number().finite().nonnegative(),
    title: z.string().min(1).max(200),
    unread: z.boolean(),
    waiting: z.boolean(),
  })
  .strict());
export type ExternalSourceSessionV1 = z.infer<typeof ExternalSourceSessionV1Schema>;

export const ExternalSourcesSnapshotRequestV1Schema = lazySchema(() => z.object({}).strict());
export type ExternalSourcesSnapshotRequestV1 = z.infer<typeof ExternalSourcesSnapshotRequestV1Schema>;

export const ExternalSourcesSnapshotResponseV1Schema = lazySchema(() => z.union([
  z
    .object({
      ok: z.literal(true),
      v: z.literal(1),
      generatedAtMs: z.number().finite().nonnegative(),
      sources: z.array(ExternalSourceConfigV1Schema).max(1000),
      sessions: z.array(ExternalSourceSessionV1Schema).max(1000),
      notifications: z.object({
        enabled: z.boolean(),
        attention: z.boolean(),
        terminal: z.boolean(),
        showTitles: z.boolean(),
      }).strict(),
      configurationIssues: z.array(z.object({
        file: z.enum(['preferences', 'sources']),
        code: z.enum(['invalid', 'future-version', 'io']),
        backups: z.array(z.string()),
      }).strict()).max(10),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      errorCode: z.enum(['invalid_request', 'rate_limited', 'not_found', 'internal_error']),
      error: z.string().min(1),
    })
    .passthrough(),
]));
export type ExternalSourcesSnapshotResponseV1 = z.infer<typeof ExternalSourcesSnapshotResponseV1Schema>;

export const ExternalSourceSessionActionRequestV1Schema = lazySchema(() => z
  .object({
    sourceId: z.string().min(1).max(1024),
    sessionId: z.string().min(1).max(1024),
    runId: z.string().min(1).max(1024).optional(),
  })
  .strict());
export type ExternalSourceSessionActionRequestV1 = z.infer<typeof ExternalSourceSessionActionRequestV1Schema>;

export const ExternalSourceSessionActionResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourceSessionActionResponseV1 = z.infer<typeof ExternalSourceSessionActionResponseV1Schema>;

export const ExternalSourceSessionOpenResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true), opened: z.enum(['session', 'application']) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'launch_failed', 'unsupported', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourceSessionOpenResponseV1 = z.infer<typeof ExternalSourceSessionOpenResponseV1Schema>;

export const ExternalSourcesDiagnosticsResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    report: z.object({
      schemaVersion: z.literal(1),
      generatedAt: z.string(),
      version: z.string(),
      platform: z.string(),
      arch: z.string(),
      sources: z.array(z.record(z.string(), z.unknown())).max(1000),
      sessions: z.array(z.record(z.string(), z.unknown())).max(1000),
      counts: z.record(z.string(), z.number().int().nonnegative()),
      errors: z.array(z.string()).max(100),
    }).strict(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesDiagnosticsResponseV1 = z.infer<typeof ExternalSourcesDiagnosticsResponseV1Schema>;

export const ExternalConfigurationBackupV1Schema = lazySchema(() => z.object({
  id: z.string().min(1).max(500),
  createdAt: z.string().min(1).max(100),
}).strict());
export type ExternalConfigurationBackupV1 = z.infer<typeof ExternalConfigurationBackupV1Schema>;

export const ExternalSourcesBackupsResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    preferences: z.array(ExternalConfigurationBackupV1Schema).max(1000),
    sources: z.array(ExternalConfigurationBackupV1Schema).max(1000),
  }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesBackupsResponseV1 = z.infer<typeof ExternalSourcesBackupsResponseV1Schema>;

export const ExternalSourcesRestoreBackupRequestV1Schema = lazySchema(() => z.object({
  file: z.enum(['preferences', 'sources']),
  id: z.string().min(1).max(1000),
}).strict());
export type ExternalSourcesRestoreBackupRequestV1 = z.infer<typeof ExternalSourcesRestoreBackupRequestV1Schema>;

export const ExternalSourcesSaveNotificationsRequestV1Schema = lazySchema(() => z.object({
  notifications: z.object({
    enabled: z.boolean(),
    attention: z.boolean(),
    terminal: z.boolean(),
    showTitles: z.boolean(),
  }).strict(),
}).strict());
export type ExternalSourcesSaveNotificationsRequestV1 = z.infer<typeof ExternalSourcesSaveNotificationsRequestV1Schema>;

export const ExternalSourcesConfigMutationResponseV1Schema = lazySchema(() => z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({
    ok: z.literal(false),
    errorCode: z.enum(['invalid_request', 'not_found', 'internal_error']),
    error: z.string().min(1),
  }).strict(),
]));
export type ExternalSourcesConfigMutationResponseV1 = z.infer<typeof ExternalSourcesConfigMutationResponseV1Schema>;
