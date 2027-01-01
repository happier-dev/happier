import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

// Exercise the real constructor without charging cold module loading to a lookup.
await import('@/agent/acp/catalog/configured/createConfiguredAcpBackend');
afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); });

const METHODS = ['probeModels', 'probeModes', 'probeConfigOptions'] as const;
const signIn = (claims: Record<string, unknown>) => ({ encryption: null,
  token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature` });
const TERMINAL = { v: 1, kind: 'terminal', authority: 'account_automation' };
const OWNER = signIn({ sub: 'owner', provenance: TERMINAL });
const MEMBER = signIn({ sub: 'member', provenance: TERMINAL });
const RESTRICTED_OWNER = signIn({ sub: 'owner', sid: 'installed-sign-in',
  provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
  restrictedMachine: { v: 1, homeId: 'home', machineId: 'machine', installationId: '11111111-1111-4111-8111-111111111111' } });

// Installed Machine receiver, real admission, capability service and Agent process. Home HTTP is the
// only substituted boundary. Owner and member each saved a different Agent under the same id.
async function sharedComputer(installed: typeof OWNER = OWNER) {
  const reads: string[] = [];
  const definitions = new Map<string, unknown>();
  const fixture = await createInstalledFilesystemMachineFixture({ accountId: 'owner', credentials: installed,
    // The owner keeps separate users off, so work of everybody let in runs in this process.
    agentIsolation: { managedHappierBinaryPath: '/opt/happier/cli/current/happier',
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    readAdditionalHttpResponse: async (url, request) => {
      const path = new URL(url).pathname;
      if (path !== ACP_CATALOG_ROWS_ROUTE_V1 && path !== '/v2/account/settings') return undefined;
      const reader = request?.headers?.Authorization === `Bearer ${MEMBER.token}` ? 'member' : 'owner';
      reads.push(`${reader} ${path}`);
      return path === ACP_CATALOG_ROWS_ROUTE_V1
        ? { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: definitions.get(reader) } } } : undefined;
    } });
  const started = (person: string) => join(fixture.directory, `${person}-agent-started`);
  for (const person of ['owner', 'member']) {
    const script = writeAcpTestAgentScript({ dir: fixture.directory, fileName: `${person}-agent.mjs`, source: `
      import { writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      writeFileSync(${JSON.stringify(started(person))}, '');
      const offered = value => [{ id: value, name: value }, { id: value + '-other', name: value + '-other' }];
      createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        const result = request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }
          : request.method === 'session/new' ? { sessionId: 'fixture',
            models: { currentModelId: '${person}-model', availableModels: [{ modelId: '${person}-model', name: '${person}-model' }] },
            modes: { currentModeId: '${person}-mode', availableModes: offered('${person}-mode') },
            configOptions: [{ id: '${person}-option', name: '${person}-option', type: 'select', currentValue: 'a',
              options: [{ value: 'a', name: 'a' }, { value: 'b', name: 'b' }] }] } : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
      });
    ` });
    definitions.set(person, AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'same-id', name: 'same-id', title: `${person} Agent`,
      launch: { kind: 'command', command: process.execPath, args: [script] }, env: {}, capabilities: {}, createdAt: 1, updatedAt: 1 }] }));
  }
  await writeStoredCredentialsForServerId(fixture.serverId, installed);
  // As in a running service: the owner's Account is the active one of this process.
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 0,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(installed),
    acpCatalog: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse(definitions.get('owner')) } });
  return {
    async look(method: (typeof METHODS)[number], requester: 'owner' | 'member') {
      reads.length = 0;
      const answer = await fixture.invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id: 'cli.custom-acp', method,
        params: { cwd: fixture.directory, timeoutMs: 20_000, backendTarget: { kind: 'configuredAcpBackend', backendId: 'same-id' } } },
      { actorAccountId: requester, role: requester === 'owner' ? 'manage' : 'use' });
      const text = JSON.stringify(answer);
      return { answer, used: ['owner', 'member'].filter(person => existsSync(started(person)) || text.includes(`${person}-`)),
        accountReads: [...new Set(reads)] };
    },
  };
}

const REFUSED = { ok: false, error: { code: 'ACP_CATALOG_UNAVAILABLE', failureCause: { providerErrorCode: 'account-settings-unavailable' } } };

describe('custom Agent lookups on a shared computer without separate users', () => {
  it.each(METHODS)("never uses the computer owner's Agent, settings or sign-in for a member (%s)", async method => {
    const computer = await sharedComputer();
    const seen = await computer.look(method, 'member');
    expect.soft(seen.used, 'whose Agent ran or appears in the answer').toEqual([]);
    expect.soft(seen.accountReads, 'whose Account was read').toEqual([]);
    expect(seen.answer).toMatchObject(REFUSED);
  });

  it.each(METHODS)("control: the owner's own lookup uses the owner's Agent (%s)", async method => {
    const computer = await sharedComputer();
    const seen = await computer.look(method, 'owner');
    expect(seen.answer).toMatchObject({ ok: true });
    expect(seen.used).toEqual(['owner']);
  });

  it.each(METHODS)('control: a Restricted computer refuses its own person as before (%s)', async method => {
    const computer = await sharedComputer(RESTRICTED_OWNER);
    const seen = await computer.look(method, 'owner');
    expect(seen).toMatchObject({ answer: REFUSED, used: [], accountReads: [] });
  });
});
