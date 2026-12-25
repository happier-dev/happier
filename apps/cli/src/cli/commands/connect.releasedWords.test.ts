import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConnectedAccountDaemonClient } from './connect/connectedAccountDaemonClient';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

const { client, account } = vi.hoisted(() => ({ client: {} as Record<string, unknown>, account: { signedIn: false } }));
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => account.signedIn ? { token: 'test-token', encryption: null } : null }));
vi.mock('@/ui/auth', async importOriginal => ({ ...await importOriginal<typeof import('@/ui/auth')>(),
  ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }) }));
// The Home and its daemon are the boundary. The accounts and Agents below are the ones the plugins declare.
vi.mock('./connect/connectedAccountDaemonClient', () => ({ createConnectedAccountDaemonClient: () => client }));

let directory: string;
let registry: ResolvedContributionRegistry;
const begun: unknown[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'connect-words-'));
  const { createResolvedContributionRegistry, resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const { projectAccountContributionRegistry } = await import('@/plugins/runtime/accountContributionProjection');
  const host = await resolveMergedContributionRegistry({ happyHomeDir: directory });
  // What the runtime for an Account hands to the command: every service, but no Agents and so no Agent catalog.
  registry = createResolvedContributionRegistry(projectAccountContributionRegistry({ host, accountScopeKey: 'test',
    selected: (host.pluginDeclarations ?? []).map(declaration => ({ declaration, custodyId: declaration.pluginId })) }));
  // Signed in only now: an Account's own plugin choice would need a Home, and this test wants every bundled plugin.
  account.signedIn = true;
  Object.assign(client, {
    readContributions: async () => registry,
    control: async (command: Parameters<ConnectedAccountDaemonClient['control']>[0]) => {
      if (command.operation !== 'describeService') throw new Error(`Unexpected ${command.operation}`);
      const descriptor = registry.connectedAccountDescriptors?.find(candidate => candidate.pluginId === command.service.pluginId
        && candidate.definition.id === command.service.localId)?.definition;
      return { status: 'described', service: command.service, descriptor, generation: 'g', immutableGenerationId: 'i', accounts: [] };
    },
    authenticate: async (command: unknown) => { begun.push(command); return { status: 'cancelled', attemptId: 'attempt' }; },
    dispose: async () => undefined,
  });
}, 60_000);
afterAll(async () => await rm(directory, { recursive: true, force: true }));
beforeEach(() => { begun.length = 0; });

async function connect(words: string): Promise<string> {
  const output = captureConsoleLogAndMuteStdout();
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const { handleConnectCommand } = await import('./connect');
    const failure = await handleConnectCommand(words.split(' ')).then(() => null, (reason: unknown) => String(reason));
    const first = begun[0] as { service: { localId: string }; modeId: string } | undefined;
    return first ? `${first.service.localId}: ${first.modeId}` : String(failure);
  } finally { error.mockRestore(); output.restore(); }
}

// What each of these did in 0.2.
it.each([
  ['claude', 'claude-subscription: setup-token'],
  ['claude --setup-token', 'claude-subscription: setup-token'],
  ['claude --paste', 'claude-subscription: setup-token'],
  ['claude --oauth', 'claude-subscription: oauth'],
  ['claude --oauth --paste', 'claude-subscription: oauth'],
  ['claude --api-key', 'anthropic: api-key'],
  ['claude --import', 'claude-subscription: native-import'],
  ['Codex', 'openai-codex: oauth'],
  ['codex --oauth', 'openai-codex: oauth'],
  ['codex --paste', 'openai-codex: oauth'],
  ['codex --device', 'openai-codex: device'],
  ['codex --oauth --device', 'openai-codex: device'],
  ['codex --api-key', 'openai: api-key'],
  ['codex --import --source native', 'openai-codex: native-import'],
  ['github', 'github-account: fine-grained-pat'],
  ['github --token', 'github-account: fine-grained-pat'],
  ['agy', 'antigravity-account: oauth-personal'],
  ['antigravity', 'antigravity-account: oauth-personal'],
])('connect %s starts what it started in 0.2', async (words, started) => {
  expect(await connect(words)).toBe(started);
});

// 0.2 refused these too, or signed in in a way that no longer exists: the refusal names an option that works.
it.each([
  ['claude --device', '--setup-token'],
  ['claude --token', '--setup-token'],
  ['claude --oauth --api-key', 'only one'],
  ['codex --setup-token', '--api-key'],
  ['codex --token', '--api-key'],
  ['codex --oauth --api-key', 'only one'],
  ['gemini --oauth', '--api-key'],
  ['gemini --setup-token', '--api-key'],
  ['antigravity --api-key', '--oauth'],
  ['github --api-key', '--token'],
  ['github --setup-token', '--token'],
])('connect %s is refused and says what to type', async (words, told) => {
  expect(await connect(words)).toContain(told);
  expect(begun).toEqual([]);
});
