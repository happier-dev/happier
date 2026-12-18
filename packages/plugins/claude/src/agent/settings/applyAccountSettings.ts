import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ClaudeSessionRetentionReportV1 } from '../../protocol/sessionRetention.js';

import { resolveClaudeManagedConfigDir } from '../environment.js';
import { readClaudeManagedRetention } from './managedRetention.js';
import { applyClaudeSessionRetentionSettings, readClaudeCleanupPeriodDays, readClaudeSessionRetentionPolicy } from './sessionRetention.js';

/** The host owns home inventory; this leaf owns Claude's settings meaning and edit. */
export async function applyClaudeAccountSettings(input: Readonly<{
  pluginSettings: AgentCliSessionCommandPluginSettingsV1;
  targets: readonly Readonly<{ id: string; directory: string }>[];
}>, systemSettingsDir = resolveClaudeManagedConfigDir()): Promise<ClaudeSessionRetentionReportV1> {
  const policy = readClaudeSessionRetentionPolicy(input.pluginSettings.account ?? {});
  // Legacy providerDefault now carries no minimum. Replaying it must preserve the native file.
  const minimum = policy?.mode === 'days' ? policy : null;
  const managed = await readClaudeManagedRetention(systemSettingsDir);
  const targets: ClaudeSessionRetentionReportV1['targets'] = [];
  for (const target of input.targets) {
    if (managed.status === 'present') {
      targets.push({ id: target.id, status: 'managed',
        currentDays: readClaudeCleanupPeriodDays(managed.rawDays) ?? null, reason: 'managed_settings_detected' });
    } else if (managed.status === 'unreadable') {
      targets.push({ id: target.id, status: 'error', currentDays: null, reason: 'managed_settings_unreadable' });
    } else {
      targets.push(await applyClaudeSessionRetentionSettings({
        configDir: target.directory, id: target.id, policy: minimum, extendOnly: true,
      }));
    }
  }
  const report: ClaudeSessionRetentionReportV1 = { policy, targets };
  if (minimum) {
    for (const target of report.targets) {
      if (target.status !== 'error') continue;
      console.warn('[claude] Local session retention could not be applied', {
        targetId: target.id,
        reason: target.reason ?? 'settings_write_failed',
      });
    }
  }
  return report;
}
