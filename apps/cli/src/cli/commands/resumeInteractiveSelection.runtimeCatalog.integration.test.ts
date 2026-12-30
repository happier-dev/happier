import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node-pty';

import type { Credentials, StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { fetchSessionsPage } from '@/session/transport/http/sessionsHttp';
import {
  createAccountEncryptionCurrentnessFixture,
  createCompactSessionListRowFixture,
  createSessionNotificationContextFixture,
  createSessionReadBatchResponseFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { reloadConfiguration } from '@/configuration';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createTerminalScreen, loadTerminalScreenModel } from '@/terminal/pty/terminalScreen';
import { accountSettingsParse, createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1 } from '@happier-dev/protocol';

import { buildContinueSelectionModel, buildResumeSelectionModel, formatResumeSelectionFooter } from './resumeInteractiveSelection';
import { handleResumeCommand } from './resume';

const credentials: Credentials = {
  token: 'token-1',
  encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
};

const plaintextCredentials: StoredCredentials = { token: 'token-plain', encryption: null };

describe('buildContinueSelectionModel', () => {
  it('lets the terminal picker select an older running session after a full recent page', async () => {
    const stopped = createSessionRecordFixture({
      id: 'sid-stopped', active: false, encryptionMode: 'plain',
      metadata: JSON.stringify({ host: 'local-host', path: '/p', flavor: 'claude', claudeSessionId: 'vendor-id' }),
    });
    const recent = Array.from({ length: 200 }, (_, index) => ({
      ...stopped, id: `sid-recent-${index}`, updatedAt: stopped.updatedAt - index,
    }));
    const terminal = {
      mode: 'herdr' as const, requested: 'herdr' as const,
      herdr: { sessionName: 'main', socketPath: '/tmp/herdr.sock', terminalId: 'term-1' },
    };
    const running = createSessionRecordFixture({
      id: 'sid-older-running', active: true, encryptionMode: 'plain', updatedAt: stopped.updatedAt - 200,
      metadata: JSON.stringify({ host: 'local-host', machineId: 'machine-local', path: '/p', flavor: 'claude', terminal }),
    });
    const model = await buildContinueSelectionModel({
      credentials, accountSettings: accountSettingsParse({}), accountEncryptionMode: 'plain',
      contributionRegistry: null, currentMachineId: 'machine-local', currentMachineHost: 'local-host',
      fetchSessionsPageFn: async ({ activeOnly }) => ({
        sessions: activeOnly ? [running] : recent, nextCursor: null, hasNext: false,
      }),
      readTerminalAttachmentInfoFn: async ({ sessionId }) => sessionId === running.id
        ? { version: 1, sessionId, terminal, updatedAt: Date.now() }
        : null,
      isTmuxAvailableFn: async () => true,
    });
    expect(model.rows.at(-1)).toMatchObject({ sessionId: running.id, disabled: false });

    const screen = createTerminalScreen(await loadTerminalScreenModel(), { cols: 80, rows: 24 });
    const child = spawn(process.execPath, [
      '--conditions=happier-source',
      '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
      '--input-type=module', '-e', `
        import { runSessionActionSelector } from './src/ui/ink/runSessionActionSelector.tsx';
        const result = await runSessionActionSelector({
          title: 'Resume a Session', actionVerb: 'resume', rows: JSON.parse(process.argv[1]),
        });
        console.log('Selection: ' + result.sessionId);
      `,
      JSON.stringify(model.rows),
    ], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      // Ink buffers frames in CI mode, but this test drives a live terminal.
      env: { ...process.env, CI: 'false', CONTINUOUS_INTEGRATION: 'false' },
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
    });
    const data = child.onData(chunk => screen.write(chunk));
    let exited = false;
    const exit = new Promise<number>(resolve => child.onExit(({ exitCode }) => {
      exited = true;
      resolve(exitCode);
    }));
    const waitFor = async (pattern: RegExp) => {
      await vi.waitFor(async () => expect((await screen.capture()).text).toMatch(pattern), { timeout: 30_000 });
    };
    try {
      await waitFor(/Use ↑\/↓ to select/);
      expect.soft((await screen.capture()).text).toMatch(/Showing \d+-\d+ of 201/);
      child.write('\x1b[A');
      await waitFor(/Showing \d+-(200|201) of (200|201)/);
      child.write('\r');
      expect(await exit).toBe(0);
      await waitFor(/Selection: sid-/);
      expect((await screen.capture()).text).toContain(`Selection: ${running.id}`);
    } finally {
      if (!exited) {
        child.kill();
        await exit;
      }
      data.dispose();
      screen.dispose();
    }
  });

  it.each([true, false])('reconciles recent active=%s with the active feed without losing older running sessions or stopped eligibility', async (recentActive) => {
    const terminal = {
      mode: 'herdr' as const, requested: 'herdr' as const,
      herdr: { sessionName: 'main', socketPath: '/tmp/herdr.sock', terminalId: 'term-1' },
    };
    const active = createSessionRecordFixture({
      id: 'sid-active', active: true, encryptionMode: 'plain',
      metadata: JSON.stringify({
        host: 'local-host', machineId: 'machine-local', path: '/p', flavor: 'claude',
        terminal,
      }),
    });
    const stopped = createSessionRecordFixture({
      id: 'sid-stopped', active: false, encryptionMode: 'plain',
      metadata: JSON.stringify({ host: 'local-host', path: '/p', flavor: 'claude', claudeSessionId: 'vendor-id' }),
    });
    const recentVersion = { ...active, active: recentActive };
    const olderActive = { ...active, id: 'sid-older-active', updatedAt: active.updatedAt - 1000 };
    const missingVendorId = createSessionRecordFixture({
      id: 'sid-no-vendor-id', active: false, encryptionMode: 'plain',
      metadata: JSON.stringify({ host: 'local-host', path: '/p', flavor: 'claude' }),
    });
    // Only the other computer knows the Agent's own conversation, and it reopens the Session.
    const onAnotherComputer = createSessionRecordFixture({
      id: 'sid-another-computer', active: false, encryptionMode: 'plain', updatedAt: active.updatedAt - 2000,
      metadata: JSON.stringify({ machineId: 'machine-shared', path: '/p', agentPresentation: { agentId: 'claude' } }),
    });
    const model = await buildContinueSelectionModel({
      credentials,
      accountSettings: accountSettingsParse({}),
      accountEncryptionMode: 'plain',
      contributionRegistry: null,
      currentMachineId: 'machine-local',
      currentMachineHost: 'local-host',
      fetchSessionsPageFn: async ({ activeOnly }) => ({
        sessions: activeOnly ? [active, olderActive] : [recentVersion, stopped, missingVendorId, onAnotherComputer],
        nextCursor: null,
        hasNext: false,
      }),
      readTerminalAttachmentInfoFn: async ({ sessionId }) => sessionId === active.id || sessionId === olderActive.id
        ? { version: 1, sessionId, terminal, updatedAt: Date.now() }
        : null,
      isTmuxAvailableFn: async () => true,
    });
    expect(model.rows.map((row) => row.sessionId)).toEqual(['sid-active', 'sid-stopped', 'sid-older-active', 'sid-another-computer', 'sid-no-vendor-id']);
    expect(model.rows.find((row) => row.sessionId === 'sid-another-computer')).toMatchObject({ disabled: false, annotation: 'stopped' });
    expect(model.rows.find((row) => row.sessionId === 'sid-active')).toMatchObject({ disabled: false, annotation: 'running' });
    expect(model.rows.find((row) => row.sessionId === 'sid-stopped')).toMatchObject({ disabled: false, annotation: 'stopped' });
    expect(model.rows.find((row) => row.sessionId === 'sid-no-vendor-id')).toMatchObject({ disabled: true });
    expect(model.footerHint).toMatch(/1 session cannot be resumed/i);
  });
});

describe('buildResumeSelectionModel', () => {
  it.each(['empty', 'mixed'] as const)('shows metadata upgrade guidance for an %s resume selection page', async (kind) => {
    const ownerMetadata = createSessionOwnerMetadataV1({
      metadata: {
        flavor: 'claude',
        path: '/tmp/claude-workspace',
        claudeSessionId: 'claude-vendor-1',
        claudeTranscriptPath: '/tmp/claude-workspace/claude-vendor-1.jsonl',
      },
    });
    if (!ownerMetadata.ok) throw new Error('Resume fixture owner metadata is invalid');
    const readable = {
      ...createSessionNotificationContextFixture('sid_readable'),
      encryptionMode: 'plain' as const,
      metadataLayoutVersion: 1,
      metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
    };
    const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        sessions: kind === 'mixed' ? [createCompactSessionListRowFixture(readable)] : [],
        nextCursor: null,
        hasNext: false,
        metadataUpgradeRequiredCount: 1,
      },
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, request) => {
      expect(url).toBe('https://home.example.test/v2/sessions/read-batch');
      expect(request).toMatchObject({ sessionIds: [readable.id] });
      return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: [readable] }) };
    });
    try {
      // HTTP is the only substituted boundary; the real parser, row model and footer run.
      const model = await runWithServerHttpBaseUrl('https://home.example.test', () => buildResumeSelectionModel({
        credentials: plaintextCredentials,
        accountEncryptionMode: 'plain',
        accountSettings: accountSettingsParse({}),
        contributionRegistry: null,
        fetchSessionsPageFn: fetchSessionsPage,
      }));

      expect(model.rows.map((row) => row.sessionId)).toEqual(kind === 'mixed' ? ['sid_readable'] : []);
      if (kind === 'mixed') expect(model.rows[0]?.path).toBe('/tmp/claude-workspace');
      else expect(post).not.toHaveBeenCalled();
      expect(formatResumeSelectionFooter(model.hint)).toEqual(expect.stringMatching(/incomplete.*owner.*upgrade/i));
    } finally {
      post.mockRestore();
      get.mockRestore();
    }
  });

  it('prints metadata upgrade guidance from the empty interactive resume command', async () => {
    const taskHome = await mkdtemp(join(tmpdir(), 'happier-resume-metadata-omission-'));
    vi.stubEnv('HAPPIER_HOME_DIR', taskHome);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    reloadConfiguration();
    resetInMemoryAccountSettingsContextForTests();
    const output = captureConsoleText();
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (path === '/v2/sessions' || path === '/v2/sessions/active') return { status: 200, data: {
        sessions: [], nextCursor: null, hasNext: false, metadataUpgradeRequiredCount: 1,
      } };
      throw new Error(`Unexpected HTTP request: ${path}`);
    });
    try {
      await runWithServerHttpBaseUrl('https://home.example.test', () => handleResumeCommand([], {
        // Credential storage and raw TTY detection are the only non-HTTP adapters.
        readCredentialsFn: async () => plaintextCredentials,
        canUseInkSelectorFn: () => true,
      }));

      expect(output.text()).toContain('No sessions available to continue from here.');
      expect(output.text()).toMatch(/incomplete.*owner.*upgrade/i);
    } finally {
      get.mockRestore();
      output.restore();
      resetInMemoryAccountSettingsContextForTests();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(taskHome, { recursive: true, force: true });
    }
  });

  it('shows stopped non-resumable sessions as disabled rows', async () => {
    const rawSession = createSessionRecordFixture({
      id: 'sid_stopped_opencode_1',
      active: false,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        flavor: 'opencode',
        path: '/tmp/opencode-workspace',
      }),
    });

    const model = await buildResumeSelectionModel({
      credentials,
      accountEncryptionMode: 'plain',
      accountSettings: accountSettingsParse({}),
      contributionRegistry: null,
      fetchSessionsPageFn: vi.fn(async () => ({
        sessions: [rawSession],
        nextCursor: null,
        hasNext: false,
      })),
    });

    expect(model.rows).toHaveLength(1);
    expect(model.rows[0]).toMatchObject({
      sessionId: 'sid_stopped_opencode_1',
      disabled: true,
    });
    expect(model.rows[0]?.disabledReason).toMatch(/resume/i);
    expect(model.hint.ineligibleCount).toBe(1);
  });

  it('sorts resumable rows ahead of disabled rows', async () => {
    const resumable = createSessionRecordFixture({
      id: 'sid_resumable_1',
      active: false,
      updatedAt: 10,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        flavor: 'claude',
        path: '/tmp/claude-workspace',
        claudeSessionId: 'claude-vendor-1',
        claudeTranscriptPath: '/tmp/claude-workspace/claude-vendor-1.jsonl',
      }),
    });
    const disabled = createSessionRecordFixture({
      id: 'sid_disabled_1',
      active: false,
      updatedAt: 20,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        flavor: 'opencode',
        path: '/tmp/opencode-workspace',
      }),
    });

    const model = await buildResumeSelectionModel({
      credentials,
      accountEncryptionMode: 'plain',
      accountSettings: accountSettingsParse({}),
      contributionRegistry: null,
      fetchSessionsPageFn: vi.fn(async () => ({
        sessions: [disabled, resumable],
        nextCursor: null,
        hasNext: false,
      })),
    });

    expect(model.rows.map((row) => row.sessionId)).toEqual(['sid_resumable_1', 'sid_disabled_1']);
  });
});

describe('formatResumeSelectionFooter', () => {
  it('points active sessions at attach and summarizes disabled rows', () => {
    expect(formatResumeSelectionFooter({
      activeRunningCount: 1,
      ineligibleCount: 2,
      resumableCount: 0,
    })).toMatch(/happier attach/i);
  });
});
