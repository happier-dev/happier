import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionsResult, AgentLocalHistoryContribution } from '@happier-dev/plugin-sdk/sessions/external';
import {
  CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS,
  CLAUDE_SESSION_RETENTION_SETTING_ID,
  ClaudeSessionRetentionPolicyV1Schema,
  type ClaudeSessionRetentionPolicyV1,
  type ClaudeSessionRetentionReportV1,
} from '../../protocol/sessionRetention.js';

import { resolveClaudeSettingsFilePath, withClaudeSettingsWriteLock } from '../runtime/terminal/unified/tuiControls/settingsGuard.js';
import { readClaudeManagedRetention } from './managedRetention.js';
import { claudeManagedSettingsPaths } from './nativeSettingsFiles.js';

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
  policy: Extract<ClaudeSessionRetentionPolicyV1, { mode: 'days' }> | null;
  extendOnly?: boolean;
  /** The effective period the person saw; compared under the settings lock before any write. */
  expectedCurrentDays?: number | null;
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
    if (params.expectedCurrentDays !== undefined
      && (currentDays ?? CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS) !== params.expectedCurrentDays) {
      // The Action's typed cause: the host reports it as the Local History code it already uses for a moved period.
      return result('error', currentDays, 'local_history_policy_changed');
    }
    if (!params.policy) return result('unmanaged', currentDays);
    const effectiveDays = currentDays ?? CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS;
    if (effectiveDays === params.policy.days || (params.extendOnly && effectiveDays > params.policy.days)) {
      return result('applied', effectiveDays);
    }
    settings.cleanupPeriodDays = params.policy.days;
    params.signal?.throwIfAborted();
    await writeAtomicTextFile({
      path,
      contents: `${JSON.stringify(settings, null, 2)}\n`,
      mode: 0o600,
      ...(existingMode === undefined ? {} : { preserveMode: existingMode }),
    });
    return result('applied', params.policy.days);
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
  return { currentDays, never: currentDays !== null && currentDays >= CLAUDE_NEVER_CLEANUP_PERIOD_DAYS };
}

type LocalHistoryRetentionRead = NonNullable<AgentLocalHistoryContribution['retention']>['read'];
type LocalHistoryRetention = Extract<Awaited<ReturnType<LocalHistoryRetentionRead>>, { ok: true }>['value'];

export async function readClaudeLocalHistoryRetention(
  target: LocalHistoryRetentionTarget,
): Promise<LocalHistoryRetention & Readonly<{ neverDays: number }>> {
  const managed = await readClaudeManagedRetention(target.systemDir);
  const nativeSettings = resolve(target.configDir, 'settings.json');
  const nativeTarget = await resolveClaudeSettingsFilePath(target.configDir).catch(() => nativeSettings);
  const { settingsFile, dropInsDir } = claudeManagedSettingsPaths(target.systemDir);
  const facts = {
    defaultDays: CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS,
    minDays: 1,
    presets: CLAUDE_RETENTION_PRESETS,
    neverDays: CLAUDE_NEVER_CLEANUP_PERIOD_DAYS,
    watchPaths: [...new Set([nativeSettings, resolve(nativeTarget), resolve(settingsFile), resolve(dropInsDir)])],
  };
  if (managed.status === 'present') {
    return { ...facts, ...retentionValue(readClaudeCleanupPeriodDays(managed.rawDays) ?? null),
      writable: false, blockedReason: 'managed' };
  }
  const userSettings = managed.status === 'absent'
    ? await applyClaudeSessionRetentionSettings({ configDir: target.configDir, id: 'local_history', policy: null })
    : null;
  if (userSettings?.status !== 'unmanaged') {
    return { ...facts, ...retentionValue(null), writable: false, blockedReason: 'unreadable' };
  }
  const effective = { ...facts, ...retentionValue(userSettings.currentDays ?? facts.defaultDays) };
  if (target.accountSettings === null) return { ...effective, writable: false, blockedReason: 'unreadable' };
  const policy = readClaudeSessionRetentionPolicy(target.accountSettings ?? {});
  if (policy?.mode !== 'days') return { ...effective, writable: true };
  return {
    ...effective,
    minDays: policy.days,
    neverDays: Math.max(facts.neverDays, policy.days),
    presets: [policy.days, ...facts.presets.filter(days => days > policy.days)],
    writable: true,
  };
}

export async function writeClaudeLocalHistoryRetention(target: LocalHistoryRetentionTarget & Readonly<{
  days: number | 'never';
  expectedCurrentDays?: number | null;
  signal?: AbortSignal;
}>): Promise<AgentExternalSessionsResult<ReturnType<typeof retentionValue>>> {
  const numericDays = target.days === 'never' ? null : readClaudeCleanupPeriodDays(target.days);
  if (numericDays === undefined) return { ok: false, code: 'invalid_request', message: 'local_history_retention_invalid_days' };
  if (target.days !== 'never' && target.expectedCurrentDays === undefined) {
    return { ok: false, code: 'source_invalid', message: 'local_history_retention_review_required' };
  }
  const current = await readClaudeLocalHistoryRetention(target);
  if (current.blockedReason === 'managed') {
    return { ok: false, code: 'not_authorized', message: 'local_history_retention_managed' };
  }
  if (current.blockedReason === 'unreadable') {
    return { ok: false, code: 'source_invalid', message: 'local_history_retention_unreadable' };
  }
  const days = numericDays ?? current.neverDays;
  if (days < current.minDays) return { ok: false, code: 'invalid_request', message: 'local_history_retention_invalid_days' };
  // Claude removes logs older than this period at its next start, Kept ones too, and Happier deletes nothing itself.
  // A numeric period is written only against the period the person saw, re-read under the settings lock; a shorter
  // one reaches here only after the person approved the count of logs it would remove (the setRetention Action review).
  const updated = await applyClaudeSessionRetentionSettings({
    configDir: target.configDir, id: 'local_history', policy: { mode: 'days', days }, signal: target.signal,
    ...(target.days === 'never' ? { extendOnly: true } : { expectedCurrentDays: target.expectedCurrentDays ?? null }),
  });
  return updated.status === 'applied'
    ? { ok: true, value: retentionValue(updated.currentDays) }
    : { ok: false, code: 'source_invalid', message: updated.reason ?? 'local_history_retention_unreadable' };
}
