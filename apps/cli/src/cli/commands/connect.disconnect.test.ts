import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

import type { ConnectedAccountDaemonClient } from './connect/connectedAccountDaemonClient';

type ControlCommand = Parameters<ConnectedAccountDaemonClient['control']>[0];
type RevokeCommand = Extract<ControlCommand, { operation: 'revokeAccount' }>;

const { client, session } = vi.hoisted(() => ({ client: {} as Record<string, unknown>, session: { signedIn: false } }));
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => session.signedIn ? { token: 'test-token', encryption: null } : null }));
vi.mock('@/ui/auth', async importOriginal => ({ ...await importOriginal<typeof import('@/ui/auth')>(),
  ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }) }));
// The Home and its daemon are the boundary. The services and Agents are the ones the plugins declare.
vi.mock('./connect/connectedAccountDaemonClient', () => ({ createConnectedAccountDaemonClient: () => client }));

const SUBSCRIPTION = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
let directory: string;
let accounts: QualifiedConnectedAccountProfileV4[] = [];
let revoke: (command: RevokeCommand) => unknown;
const revoked: RevokeCommand[] = [];

function account(service: { pluginId: string; localId: string }, accountId: string, providerEmail: string, revision = 'a') {
  return { ref: { service, accountId }, status: 'connected', providerIdentity: { email: providerEmail },
    revisionSemantics: 'revisioned', credentialRevision: `csr_${revision.repeat(22)}` } as unknown as QualifiedConnectedAccountProfileV4;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'connect-disconnect-'));
  const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const registry = await resolveMergedContributionRegistry({ happyHomeDir: directory });
  session.signedIn = true;
  Object.assign(client, {
    readContributions: async () => registry,
    control: async (command: ControlCommand) => {
      if (command.operation === 'revokeAccount') { revoked.push(command); return revoke(command); }
      if (command.operation !== 'describeService') throw new Error(`Unexpected ${command.operation}`);
      const { service } = command;
      const descriptor = registry.connectedAccountDescriptors?.find(candidate => candidate.pluginId === service.pluginId
        && candidate.definition.id === service.localId)?.definition;
      return { status: 'described', service, descriptor, accounts: accounts.filter(({ ref }) =>
        ref.service.pluginId === service.pluginId && ref.service.localId === service.localId) };
    },
    authenticate: async () => { throw new Error('disconnect must not start a sign-in'); },
    dispose: async () => undefined,
  });
}, 60_000);
afterAll(async () => await rm(directory, { recursive: true, force: true }));
beforeEach(async () => {
  revoked.length = 0;
  revoke = command => ({ status: 'revoked', account: command.account, remoteStatus: 'remoteRevoked' });
  const { projectConnectTargets } = await import('./connect/help');
  const registry = await (client.readContributions as ConnectedAccountDaemonClient['readContributions'])();
  const anthropic = projectConnectTargets(registry as never).find(target => target.commandId === 'anthropic')!.service;
  accounts = [account(SUBSCRIPTION, 'default', 'work@example.com', 'a'), account(SUBSCRIPTION, 'second', 'home@example.com', 'b'),
    account(anthropic, 'default', 'keys@example.com', 'c')];
});

async function disconnect(...args: string[]): Promise<{ failure: string | null; shown: string }> {
  const output = captureConsoleLogAndMuteStdout();
  try {
    const { handleConnectCommand } = await import('./connect');
    const failure = await handleConnectCommand(['disconnect', ...args]).then(() => null, (reason: unknown) => (reason as Error).message);
    return { failure, shown: output.logs.join('\n') };
  } finally { output.restore(); }
}

it.each(['--account', '--profile'])('removes the one account that %s names, at the revision that was shown', async flag => {
  const { failure, shown } = await disconnect('claude-subscription', flag, 'Home@example.com');
  expect(failure).toBeNull();
  expect(revoked).toEqual([{ operation: 'revokeAccount', account: { service: SUBSCRIPTION, accountId: 'second' },
    cleanupGroupReferences: false, expectedCredentialRevision: `csr_${'b'.repeat(22)}` }]);
  expect(shown).toContain('home@example.com');
});

it('finds the account behind an Agent name, whichever of its services holds it', async () => {
  expect((await disconnect('claude', '--account', 'keys@example.com')).failure).toBeNull();
  expect(revoked.map(({ account: ref }) => ref)).toEqual([accounts[2]!.ref]);
});

it('shows how to revoke a manually entered key after disconnecting it', async () => {
  const revocationInstruction = 'Revoke the Acme key at https://acme.example/keys.';
  revoke = command => ({ status: 'revoked', account: command.account, remoteStatus: 'remoteUnsupported', revocationInstruction });
  const { failure, shown } = await disconnect('anthropic', '--account', 'keys@example.com');
  expect(failure).toBeNull();
  expect(shown).toContain(revocationInstruction);
});

it('removes nothing when the id fits accounts of two services, and shows the command for each', async () => {
  const { failure } = await disconnect('claude', '--profile', 'default');
  expect(revoked).toEqual([]);
  expect(failure).toContain('happier connect disconnect claude-subscription --account default');
  expect(failure).toContain('happier connect disconnect anthropic --account default');
  expect((await disconnect('claude', '--profile', 'default', '--api-key')).failure).toBeNull();
  expect(revoked.map(({ account: ref }) => ref)).toEqual([accounts[2]!.ref]);
});

it.each([
  [['claude'], '--account'],
  [['claude', '--account', 'nobody@example.com'], 'work@example.com'],
  [[], 'Name the service'],
  [['no-such-service', '--account', 'x'], 'no-such-service'],
])('removes nothing for %j and says what to type', async (args, told) => {
  const { failure } = await disconnect(...args);
  expect(failure).toContain(told);
  expect(revoked).toEqual([]);
});

it('keeps an account that a pool uses until the person asks to take it out of the pool', async () => {
  revoke = command => command.cleanupGroupReferences ? { status: 'revoked', account: command.account, remoteStatus: 'remoteRevoked' }
    : { status: 'conflict', code: 'connect_credential_referenced_by_group' };
  const args = ['claude-subscription', '--account', 'second'];
  expect((await disconnect(...args)).failure).toContain('--remove-from-pools');
  expect((await disconnect(...args, '--remove-from-pools')).failure).toBeNull();
});

it.each([
  [{ status: 'outcomeUnknown' }, 'happier connect status'],
  [{ status: 'unavailable', code: 'daemon_unavailable' }, 'daemon_unavailable'],
  [{ status: 'removalReviewRequired', resources: [] }, 'Settings'],
  [{ status: 'conflict', code: 'connect_credential_mutation_superseded' }, 'again'],
])('does not report %j as a removal', async (answer, told) => {
  revoke = () => answer;
  const { failure, shown } = await disconnect('claude-subscription', '--account', 'second');
  expect(failure).toContain(told);
  expect(shown).not.toContain('disconnected');
});

it('only shows help for --help, whatever else was typed', async () => {
  expect((await disconnect('claude-subscription', '--account', 'second', '--help')).shown).toContain('happier connect disconnect');
  expect(revoked).toEqual([]);
});
