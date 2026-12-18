import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { applyClaudeAccountSettings } from './applyAccountSettings.js';

describe('Claude account settings application', () => {
  it('warns about an actionable error without exposing directories or policy values and keeps unmanaged applications quiet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-account-retention-warning-'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const directory = join(root, 'private-home');
      await mkdir(directory);
      await writeFile(join(directory, 'settings.json'), '{');
      const targets = [{ id: 'admitted-home', directory }];
      await applyClaudeAccountSettings({ pluginSettings: { account: {} }, targets }, join(root, 'system'));
      expect(warn).not.toHaveBeenCalled();
      const report = await applyClaudeAccountSettings({
        pluginSettings: { account: { claudeSessionRetentionV1: { mode: 'days', days: 36500 } } }, targets,
      }, join(root, 'system'));
      expect(report.targets).toEqual([{ id: 'admitted-home', status: 'error', currentDays: null, reason: 'invalid_settings' }]);
      expect(warn.mock.calls).toEqual([
        ['[claude] Local session retention could not be applied', { targetId: 'admitted-home', reason: 'invalid_settings' }],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(root);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('36500');
    } finally {
      warn.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('replays an Account minimum against each Machine’s retained native period and respects managed settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-account-retention-'));
    try {
      const first = join(root, 'first');
      const second = join(root, 'second');
      const managed = join(root, 'managed');
      const system = join(root, 'system');
      await Promise.all([first, second, managed, system].map(dir => mkdir(dir)));
      const writeDays = (directory: string, days: number) => writeFile(
        join(directory, 'settings.json'), JSON.stringify({ model: 'sonnet', cleanupPeriodDays: days }),
      );
      const readDays = async (directory: string) => JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'));
      await Promise.all([writeDays(first, 7), writeDays(second, 730), writeDays(managed, 14)]);
      await writeFile(join(system, 'managed-settings.json'), '{"cleanupPeriodDays":21}');
      const replay = (directory: string, id: string, policy: unknown, systemDir = join(root, 'unmanaged')) =>
        applyClaudeAccountSettings({ pluginSettings: { account: { claudeSessionRetentionV1: policy } },
          targets: [{ id, directory }] }, systemDir);

      const minimum = { mode: 'days', days: 365 };
      expect((await replay(first, 'first', minimum)).targets)
        .toEqual([{ id: 'first', status: 'applied', currentDays: 365 }]);
      expect((await replay(second, 'second', minimum)).targets)
        .toEqual([{ id: 'second', status: 'applied', currentDays: 730 }]);
      expect((await replay(managed, 'managed', minimum, system)).targets)
        .toEqual([{ id: 'managed', status: 'managed', currentDays: 21, reason: 'managed_settings_detected' }]);
      await replay(first, 'first', { mode: 'days', days: 30 });
      await replay(second, 'second', { mode: 'providerDefault' });
      expect(await Promise.all([first, second, managed].map(readDays))).toEqual([
        { model: 'sonnet', cleanupPeriodDays: 365 },
        { model: 'sonnet', cleanupPeriodDays: 730 },
        { model: 'sonnet', cleanupPeriodDays: 14 },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
