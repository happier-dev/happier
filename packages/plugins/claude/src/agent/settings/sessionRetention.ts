import { readFile, stat } from 'node:fs/promises';

import { writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import {
  CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS,
  CLAUDE_SESSION_RETENTION_SETTING_ID,
  ClaudeSessionRetentionPolicyV1Schema,
  type ClaudeSessionRetentionPolicyV1,
  type ClaudeSessionRetentionReportV1,
} from '../../protocol/sessionRetention.js';

import { resolveClaudeSettingsFilePath, withClaudeSettingsWriteLock } from '../runtime/terminal/unified/tuiControls/settingsGuard.js';
import { readClaudeManagedRetention } from './managedRetention.js';

const CLAUDE_NEVER_CLEANUP_PERIOD_DAYS = 36500;
const CLAUDE_RETENTION_PRESETS = [30, 90, 365, 3650] as const;

export function readClaudeCleanupPeriodDays(value: unknown): number | undefined {
  const parsed = ClaudeSessionRetentionPolicyV1Schema.safeParse({ mode: 'days', days: value });
  return parsed.success && parsed.data.mode === 'days' ? parsed.data.days : undefined;
}

/** Values are resolved by the host's existing Account-scoped plugin Settings owner. */
export function readClaudeSessionRetentionPolicy(values: Readonly<Record<string, unknown>>): ClaudeSessionRetentionPolicyV1 | null {
  const parsed = ClaudeSessionRetentionPolicyV1Schema.safeParse(values[CLAUDE_SESSION_RETENTION_SETTING_ID]);
  return parsed.success ? parsed.data : null;
}

type RetentionTarget = ClaudeSessionRetentionReportV1['targets'][number];

/** Persist only Claude's retention key, following linked settings and the native settings guard. */
export async function applyClaudeSessionRetentionSettings(params: Readonly<{
  configDir: string;
  id: string;
  policy: ClaudeSessionRetentionPolicyV1 | null;
  expectedCurrentDays?: number | null;
  requireExpectedCurrentDaysWhenShortening?: true;
  signal?: AbortSignal;
}>): Promise<RetentionTarget> {
  const result = (status: RetentionTarget['status'], currentDays: number | null, reason?: string): RetentionTarget => ({
    id: params.id, status, currentDays, ...(reason ? { reason } : {}),
  });
  const edit = async (): Promise<RetentionTarget> => {
    const path = await resolveClaudeSettingsFilePath(params.configDir);
    let settings: Record<string, unknown> = {};
    let existingMode: number | undefined;
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result('error', null, 'invalid_settings');
      settings = parsed as Record<string, unknown>;
      if (params.policy) existingMode = (await stat(path)).mode & 0o777;
    } catch (error) {
      if (error instanceof SyntaxError) return result('error', null, 'invalid_settings');
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const currentDays = readClaudeCleanupPeriodDays(settings.cleanupPeriodDays) ?? null;
    if (settings.cleanupPeriodDays != null && currentDays === null) return result('error', null, 'invalid_settings');
    const effectiveDays = currentDays ?? CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS;
    if (params.expectedCurrentDays !== undefined && params.expectedCurrentDays !== effectiveDays) {
      return result('error', currentDays, 'local_history_retention_changed');
    }
    if (params.requireExpectedCurrentDaysWhenShortening && params.expectedCurrentDays === undefined
      && params.policy?.mode === 'days' && params.policy.days < effectiveDays) {
      return result('error', currentDays, 'local_history_retention_review_required');
    }
    if (!params.policy) return result('unmanaged', currentDays);
    if (params.policy.mode === 'providerDefault') {
      if (!Object.hasOwn(settings, 'cleanupPeriodDays')) return result('applied', null);
      delete settings.cleanupPeriodDays;
    } else {
      if (currentDays === params.policy.days) return result('applied', currentDays);
      settings.cleanupPeriodDays = params.policy.days;
    }
    params.signal?.throwIfAborted();
    await writeAtomicTextFile({
      path,
      contents: `${JSON.stringify(settings, null, 2)}\n`,
      mode: 0o600,
      ...(existingMode === undefined ? {} : { preserveMode: existingMode }),
    });
    return result('applied', params.policy.mode === 'days' ? params.policy.days : null);
  };
  try {
    // An upgraded unmanaged Account must not create a Claude home or settings guard.
    return params.policy ? await withClaudeSettingsWriteLock(params.configDir, edit) : await edit();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return result('error', null, code === 'EACCES' || code === 'EPERM' ? 'settings_permission_denied' : 'settings_write_failed');
  }
}

type LocalHistoryRetentionTarget = Readonly<{
  configDir: string;
  systemDir: string;
  accountSettings?: Readonly<Record<string, unknown>> | null;
}>;

function retentionValue(currentDays: number | null) {
  return { currentDays, never: currentDays === CLAUDE_NEVER_CLEANUP_PERIOD_DAYS };
}

export async function readClaudeLocalHistoryRetention(target: LocalHistoryRetentionTarget) {
  const managed = await readClaudeManagedRetention(target.systemDir);
  const facts = {
    defaultDays: CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS,
    minDays: 1,
    presets: CLAUDE_RETENTION_PRESETS,
    neverDays: CLAUDE_NEVER_CLEANUP_PERIOD_DAYS,
  };
  if (managed.status === 'present') {
    return { ...facts, ...retentionValue(readClaudeCleanupPeriodDays(managed.rawDays) ?? null),
      writable: false, blockedReason: 'managed' as const };
  }
  const userSettings = managed.status === 'absent'
    ? await applyClaudeSessionRetentionSettings({ configDir: target.configDir, id: 'local_history', policy: null })
    : null;
  if (userSettings?.status !== 'unmanaged') {
    return { ...facts, ...retentionValue(null), writable: false, blockedReason: 'unreadable' as const };
  }
  const effective = { ...facts, ...retentionValue(userSettings.currentDays ?? facts.defaultDays) };
  if (target.accountSettings === null) return { ...effective, writable: false, blockedReason: 'unreadable' as const };
  if (readClaudeSessionRetentionPolicy(target.accountSettings ?? {})) {
    return { ...effective, writable: false, blockedReason: 'managed' as const };
  }
  return { ...effective, writable: true };
}

export async function writeClaudeLocalHistoryRetention(target: LocalHistoryRetentionTarget & Readonly<{
  days: number | 'never';
  expectedCurrentDays?: number | null;
  signal?: AbortSignal;
}>): Promise<AgentExternalSessionsResult<ReturnType<typeof retentionValue>>> {
  const days = target.days === 'never' ? CLAUDE_NEVER_CLEANUP_PERIOD_DAYS : readClaudeCleanupPeriodDays(target.days);
  if (days === undefined) return { ok: false, code: 'invalid_request', message: 'local_history_retention_invalid_days' };
  const managed = await readClaudeManagedRetention(target.systemDir);
  if (managed.status === 'present') return { ok: false, code: 'not_authorized', message: 'local_history_retention_managed' };
  if (managed.status === 'unreadable' || target.accountSettings === null) {
    return { ok: false, code: 'source_invalid', message: 'local_history_retention_unreadable' };
  }
  if (readClaudeSessionRetentionPolicy(target.accountSettings ?? {})) {
    return { ok: false, code: 'not_authorized', message: 'local_history_retention_managed' };
  }
  const outcome = await applyClaudeSessionRetentionSettings({
    configDir: target.configDir,
    id: 'local_history',
    expectedCurrentDays: target.expectedCurrentDays,
    requireExpectedCurrentDaysWhenShortening: true,
    policy: { mode: 'days', days },
    signal: target.signal,
  });
  if (outcome.status === 'applied') return { ok: true, value: retentionValue(outcome.currentDays) };
  switch (outcome.reason) {
    case 'local_history_retention_changed':
    case 'local_history_retention_review_required':
      return { ok: false, code: 'source_invalid', message: outcome.reason };
    case 'invalid_settings':
      return { ok: false, code: 'source_invalid', message: 'local_history_retention_unreadable' };
    case 'settings_permission_denied':
      return { ok: false, code: 'not_authorized', message: 'local_history_retention_permission_denied' };
    default:
      return { ok: false, code: 'agent_error', message: 'local_history_retention_write_failed' };
  }
}
