import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { applyClaudeSessionRetentionSettings, readClaudeLocalHistoryRetention, readClaudeSessionRetentionPolicy, writeClaudeLocalHistoryRetention } from './sessionRetention.js';

describe('Claude persistent session retention', () => {
  it('reads the provider default and writes Never through linked settings', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'claude-local-history-retention-'));
    try {
      const systemDir = join(configDir, 'system');
      await mkdir(systemDir);
      const settings = join(configDir, 'original.json');
      await writeFile(settings, '{"hooks":{"Stop":[]},"model":"sonnet"}', { mode: 0o640 });
      const alias = join(configDir, 'settings.json');
      await symlink(settings, alias);
      const target = { configDir, systemDir };

      await expect(readClaudeLocalHistoryRetention(target)).resolves.toMatchObject({ currentDays: 30, writable: true });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 'never', expectedCurrentDays: 30 })).resolves.toEqual({
        ok: true, value: { currentDays: 36500, never: true },
      });
      expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual({ hooks: { Stop: [] }, model: 'sonnet', cleanupPeriodDays: 36500 });
      expect((await lstat(alias)).isSymbolicLink()).toBe(true);
      const persisted = await readFile(settings, 'utf8');
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 0 })).resolves.toMatchObject({ ok: false });

      await writeFile(join(systemDir, 'managed-settings.json'), '{"cleanupPeriodDays":90}');
      await expect(readClaudeLocalHistoryRetention(target)).resolves.toMatchObject({
        currentDays: 90, writable: false, blockedReason: 'managed',
      });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 30 })).resolves.toMatchObject({ ok: false });
      expect(await readFile(settings, 'utf8')).toBe(persisted);

      await rm(join(systemDir, 'managed-settings.json'));
      const malformed = '{"env":{"CONCEALED_TOKEN":"private-sentinel"}';
      await writeFile(settings, malformed);
      await expect(readClaudeLocalHistoryRetention(target)).resolves.toMatchObject({ writable: false, blockedReason: 'unreadable' });
      const failed = await writeClaudeLocalHistoryRetention({ ...target, days: 30 });
      expect(failed).toMatchObject({ ok: false });
      expect(JSON.stringify(failed)).not.toContain('private-sentinel');
      expect(await readFile(settings, 'utf8')).toBe(malformed);
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it('shortens only against the period the person saw, and lengthens from any', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'claude-retention-review-'));
    try {
      const path = join(configDir, 'settings.json');
      const target = { configDir, systemDir: join(configDir, 'system') };
      const original = '{"model":"sonnet"}';
      await writeFile(path, original);

      // Without the period the person saw, nothing gets shorter.
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 7 })).resolves.toEqual({
        ok: false, code: 'source_invalid', message: 'local_history_policy_changed',
      });
      expect(await readFile(path, 'utf8')).toBe(original);

      // A longer period removes nothing, so it is written although the person saw 90 days, or none, and the settings say 30.
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 180 })).resolves.toEqual({
        ok: true, value: { currentDays: 180, never: false },
      });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 365, expectedCurrentDays: 90 })).resolves.toEqual({
        ok: true, value: { currentDays: 365, never: false },
      });
      // The person saw 30 and chose "longer", but 90 is shorter than today's 365.
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 90, expectedCurrentDays: 30 })).resolves.toMatchObject({
        ok: false, message: 'local_history_policy_changed',
      });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 365 });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 7, expectedCurrentDays: 30 })).resolves.toEqual({
        ok: false, code: 'source_invalid', message: 'local_history_policy_changed',
      });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 7, expectedCurrentDays: 365 })).resolves.toEqual({
        ok: true, value: { currentDays: 7, never: false },
      });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 7 });
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it('lets a counted Machine action shorten to the Account minimum', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'claude-retention-machine-minimum-'));
    try {
      const path = join(configDir, 'settings.json');
      const original = '{"cleanupPeriodDays":730,"model":"sonnet"}';
      await writeFile(path, original);
      const target = { configDir, systemDir: join(configDir, 'system'),
        accountSettings: { claudeSessionRetentionV1: { mode: 'days', days: 365 } } };

      await expect(readClaudeLocalHistoryRetention(target)).resolves.toMatchObject({
        currentDays: 730, minDays: 365, writable: true,
      });
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 30, expectedCurrentDays: 730 })).resolves.toMatchObject({
        ok: false, code: 'invalid_request',
      });
      expect(await readFile(path, 'utf8')).toBe(original);
      await expect(writeClaudeLocalHistoryRetention({ ...target, days: 365, expectedCurrentDays: 730 })).resolves.toEqual({
        ok: true, value: { currentDays: 365, never: false },
      });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ cleanupPeriodDays: 365, model: 'sonnet' });
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it.each([0, '30'])('refuses malformed user retention %j even when the expected value matches the default', async (value) => {
    const configDir = await mkdtemp(join(tmpdir(), 'claude-retention-invalid-days-'));
    try {
      const path = join(configDir, 'settings.json');
      const target = { configDir, systemDir: join(configDir, 'system') };
      const original = JSON.stringify({ cleanupPeriodDays: value, model: 'sonnet' });
      await writeFile(path, original);

      const status = await readClaudeLocalHistoryRetention(target);
      const outcome = await writeClaudeLocalHistoryRetention({ ...target, days: 7, expectedCurrentDays: 30 });
      expect({ status, outcome, settings: await readFile(path, 'utf8') }).toMatchObject({
        status: { currentDays: null, writable: false, blockedReason: 'unreadable' },
        outcome: { ok: false, code: 'source_invalid', message: 'local_history_retention_unreadable' },
        settings: original,
      });
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it('keeps unmanaged settings untouched, including a home that does not exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-retention-'));
    try {
      const path = join(root, 'settings.json');
      const original = '{"cleanupPeriodDays":7,"model":"sonnet"}\n';
      await writeFile(path, original);
      await expect(applyClaudeSessionRetentionSettings({ configDir: root, id: 'native', policy: null }))
        .resolves.toMatchObject({ status: 'unmanaged', currentDays: 7 });
      expect(await readFile(path, 'utf8')).toBe(original);
      const missingHome = join(root, 'absent');
      await applyClaudeSessionRetentionSettings({ configDir: missingHome, id: 'absent', policy: null });
      await expect(lstat(missingHome)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(readClaudeSessionRetentionPolicy({})).toBeNull();
      expect(readClaudeSessionRetentionPolicy({ claudeSessionRetentionV1: { mode: 'days', days: 36500 } }))
        .toEqual({ mode: 'days', days: 36500 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes linked settings through their native authority and preserves permissions and unrelated keys', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-retention-linked-'));
    try {
      const native = join(root, 'native');
      const profile = join(root, 'profile');
      await mkdir(native);
      await mkdir(profile);
      const path = join(native, 'settings.json');
      await writeFile(path, '{"cleanupPeriodDays":7,"model":"sonnet"}');
      await chmod(path, 0o640);
      await symlink(path, join(profile, 'settings.json'));
      await expect(applyClaudeSessionRetentionSettings({ configDir: profile, id: 'profile', policy: { mode: 'days', days: 36500 } }))
        .resolves.toMatchObject({ status: 'applied', currentDays: 36500 });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ cleanupPeriodDays: 36500, model: 'sonnet' });
      expect((await lstat(join(profile, 'settings.json'))).isSymbolicLink()).toBe(true);
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o640);
      const before = await stat(path);
      await applyClaudeSessionRetentionSettings({ configDir: profile, id: 'profile', policy: { mode: 'days', days: 36500 } });
      expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports malformed and dangling linked settings without replacing them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-retention-invalid-'));
    try {
      const path = join(root, 'settings.json');
      await writeFile(path, '{invalid');
      const policy = { mode: 'days', days: 365 } as const;
      await expect(applyClaudeSessionRetentionSettings({ configDir: root, id: 'native', policy }))
        .resolves.toMatchObject({ status: 'error', reason: 'invalid_settings' });
      expect(await readFile(path, 'utf8')).toBe('{invalid');
      await rm(path);
      await symlink(join(root, 'missing', 'settings.json'), path);
      await expect(applyClaudeSessionRetentionSettings({ configDir: root, id: 'native', policy }))
        .resolves.toMatchObject({ status: 'error', reason: 'settings_write_failed' });
      expect((await lstat(path)).isSymbolicLink()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
