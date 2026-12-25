import { expect, it } from 'vitest';
import { createClaudeSessionSkillCatalog } from './skillCatalog.js';

it("reads the skills of a Session on a Provider connection only with that connection's key", async () => {
  const started: string[][] = [];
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
        run: async ({ args }: { args: string[] }) => { started.push(args); throw new Error('Not needed'); },
      },
    } } as never);
  } finally { binding.dispose(); }
  const args = started[0] ?? [];
  expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')).toMatchObject({ apiKeyHelper: '',
    env: { ANTHROPIC_BASE_URL: 'https://vendor.example.test', ANTHROPIC_AUTH_TOKEN: 'connection-key', ANTHROPIC_API_KEY: '' } });
});
