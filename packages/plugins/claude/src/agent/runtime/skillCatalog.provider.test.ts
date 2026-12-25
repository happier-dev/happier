import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createClaudeSessionSkillCatalog } from './skillCatalog.js';

it("reads the skills of a Session on a Provider connection only with that connection's key", async () => {
  const started: { args: string[]; settingsPath: string; settings: unknown }[] = [];
  const catalog = createClaudeSessionSkillCatalog();
  const binding = catalog.bind({ kind: 'create', sessionId: 'provider-skills', cwd: '/repo',
    launchEnvironment: { values: { ANTHROPIC_BASE_URL: 'https://vendor.example.test', ANTHROPIC_AUTH_TOKEN: 'connection-key' }, unset: [] },
    providerBinding: { upstream: { protocol: 'anthropic', normalizedUrl: 'https://vendor.example.test', credential: 'bearer' } } } as never);
  try {
    // The settings read and the process start are the boundaries here; only the start's arguments matter.
    await catalog.control.list({ kind: 'skills' } as never, { session: { id: 'provider-skills' }, signal: new AbortController().signal, services: {
      settings: { forScope: () => ({ snapshot: async () => ({ values: {} }) }) },
      exec: {
        readEnvironment: () => ({}), systemTools: { resolve: async () => ({ executable: '/usr/bin/claude' }) },
        run: async ({ args }: { args: string[] }) => {
          const settingsPath = args[args.indexOf('--settings') + 1] ?? '';
          started.push({ args, settingsPath, settings: JSON.parse(readFileSync(settingsPath, 'utf8')) });
          throw new Error('Not needed');
        },
      },
    } } as never);
  } finally { binding.dispose(); }
  // Other people on the computer can read a command line, so the key travels in a private file for this start only.
  expect(started[0]?.args.join(' ')).not.toContain('connection-key');
  expect(existsSync(started[0]!.settingsPath)).toBe(false);
  expect(started[0]?.settings).toMatchObject({ apiKeyHelper: '',
    env: { ANTHROPIC_BASE_URL: 'https://vendor.example.test', ANTHROPIC_AUTH_TOKEN: 'connection-key', ANTHROPIC_API_KEY: '' } });
});
