import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createDeferred } from '@/testkit/async/deferred';

import { claudeRemote } from '../claudeRemote';
import { claudeRemoteAgentSdk } from '../remote/claudeRemoteAgentSdk';
import { makeMode } from '../remote/claudeRemoteAgentSdk.testkit';
import { startAnthropicSseBoundary } from '../sdk/anthropicSseBoundary.testkit';
import { ClaudeSdkAgentBackend } from '../sdkAgentBackend/ClaudeSdkAgentBackend';

function installedClaudePath(): string | undefined {
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  if (process.platform !== 'linux' || !report.header.glibcVersionRuntime) return process.env.HAPPIER_TEST_NATIVE_CLAUDE_PATH;
  return createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-linux-${process.arch}/claude`);
}

const claudePath = installedClaudePath();

// The installed Claude itself runs here; only the addresses it talks to are local.
describe.runIf(Boolean(claudePath && existsSync(claudePath)))('Claude on the address of a profile', () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  it.each([
    ['agentSdk', 'ANTHROPIC_AUTH_TOKEN'], ['agentSdk', 'ANTHROPIC_API_KEY'],
    ['legacy', 'ANTHROPIC_AUTH_TOKEN'], ['run', 'ANTHROPIC_AUTH_TOKEN'],
  ] as const)('%s sends only the key of the profile (%s) there', async (runtime, keyName) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-profile-endpoint-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const profile = await startAnthropicSseBoundary();
    const own = await startAnthropicSseBoundary();
    cleanups.push(profile.close, own.close);
    const configDir = join(root, 'claude');
    const project = join(root, 'project');
    const launchDir = join(root, 'launch');
    for (const dir of [configDir, project, launchDir]) await mkdir(dir);
    await writeFile(join(configDir, 'settings.json'), JSON.stringify({
      apiKeyHelper: 'echo own-helper-key', env: {
        ANTHROPIC_BASE_URL: own.url, ANTHROPIC_AUTH_TOKEN: 'own-token',
        CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: own.url, CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1',
      },
    }));
    const hookSettingsPath = join(launchDir, 'hooks.json');
    await writeFile(hookSettingsPath, '{}');
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('HAPPIER_CLAUDE_PATH', claudePath);
    vi.stubEnv('ANTHROPIC_BASE_URL', profile.url);
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    vi.stubEnv(keyName, 'profile-key');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'own-login');
    vi.stubEnv('CLAUDECODE', undefined);
    vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
    vi.stubEnv('HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON', JSON.stringify(['ANTHROPIC_BASE_URL', keyName]));

    if (runtime === 'run') {
      const backend = new ClaudeSdkAgentBackend({
        cwd: project, modelId: 'default', settingsPath: hookSettingsPath,
        permissionHandler: createExecutionRunPermissionHandler({ backendId: 'claude', permissionMode: 'no_tools' }),
      });
      const { sessionId } = await backend.startSession();
      await backend.sendPrompt(sessionId, 'ping');
      await backend.waitForResponseComplete(60_000);
      await backend.dispose();
      // A Run that can be continued keeps its folder; the key must not stay in it.
      expect(await readdir(launchDir)).toEqual(['hooks.json']);
    } else {
      const finished = createDeferred<void>();
      let sent = false;
      const options = {
        sessionId: null, transcriptPath: null, path: project, claudeExecutablePath: claudePath, hookSettingsPath,
        canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
        nextMessage: async () => {
          if (sent) { await finished.promise; return null; }
          sent = true;
          return { message: 'ping', mode: makeMode({ claudeRemoteAgentSdkEnabled: runtime === 'agentSdk' }) };
        },
        onReady: () => { finished.resolve(); }, onSessionFound() {}, onMessage() {},
      } satisfies Parameters<typeof claudeRemoteAgentSdk>[0];
      await (runtime === 'agentSdk' ? claudeRemoteAgentSdk(options) : claudeRemote(options));
    }

    expect(own.requestedCredentials).toEqual([]);
    expect(profile.requestedCredentials.length).toBeGreaterThan(0);
    for (const { authorization, apiKey } of profile.requestedCredentials) {
      // Older Claude versions send the word "Bearer" alone when there is no token.
      expect({ token: authorization?.replace(/^Bearer\s*/u, '') || undefined, apiKey }).toEqual(
        keyName === 'ANTHROPIC_API_KEY' ? { token: undefined, apiKey: 'profile-key' } : { token: 'profile-key', apiKey: undefined });
    }
    // Nothing is left beside the generated settings file, which its owner removes.
    expect((await readdir(launchDir)).filter((name) => !['hooks.json', 'hooks.overlay.json'].includes(name))).toEqual([]);
  }, 90_000);
});
