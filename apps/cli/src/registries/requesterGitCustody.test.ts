import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { checkRegistryUpstreamV1, RegistryFetchResponseV1Schema, type RegistryRemoteSourceDescriptorV1,
  type RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { authorizeMachineRpcRequest, type MachineRpcAdmissionBoundary } from '@/api/machine/machineRpcAuthorization';
import { registerMachineRegistriesRpcHandlers } from '@/api/machine/rpcHandlers.registries';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { startGitSmartHttpFixture, type GitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { createRegistryGitProtocolV1 } from './gitProtocol';
import { createCliRegistryHostV1 } from './createCliRegistryHost';
import { db } from '../../../server/sources/storage/db';
import { inTx } from '../../../server/sources/storage/inTx';
import { resolveMachineAdmission, setMachineAccessGrantInTx } from '../../../server/sources/app/machines/machineAccess';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '../../../server/sources/testkit/shareEligibility.testkit';

const origin = 'https://forge.example.invalid/';
const url = `${origin}repository.git`;
const forbidden = async () => { throw new Error('Git transport must not use registry HTTP'); };
const http = { getJson: forbidden, getText: forbidden, getBytes: forbidden };

describe('registry Git on a Machine that belongs to another Account', () => {
  let database: LightSqliteHarness;
  let forge: GitSmartHttpFixture;
  let hostHeaders: Headers[];

  beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'registry-git-custody-', initAuth: true, initEncrypt: true });
  }, 120_000);
  afterAll(async () => { await database?.close(); });
  async function openForge(authorization?: string) {
    forge = await startGitSmartHttpFixture(authorization ? { authorization } : {});
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    await mkdir(join(forge.sourceRepositoryPath, 'review'));
    await writeFile(join(forge.sourceRepositoryPath, 'review', 'SKILL.md'), '---\nname: review\n---\nReview text\n');
    git(forge.sourceRepositoryPath, 'add', '.');
    git(forge.sourceRepositoryPath, 'commit', '-qm', 'skill');
    git(forge.sourceRepositoryPath, 'push', '-q', forge.bareRepositoryPath, 'HEAD:main');
    git(forge.bareRepositoryPath, 'config', 'uploadpack.allowFilter', 'true');
    git(forge.bareRepositoryPath, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    // The Machine owner's own Git settings: they reach the forge, and sign in as the owner.
    const loopback = new URL('/', forge.url).href;
    const ownerConfig = join(forge.rootDirectory, 'owner.gitconfig');
    await writeFile(ownerConfig, `[url "${loopback}"]\n\tinsteadOf = ${origin}\n`
      + `[http "${loopback}"]\n\textraHeader = Authorization: Basic fixture-owner\n`);
    vi.stubEnv('GIT_CONFIG_GLOBAL', ownerConfig);
    hostHeaders = [];
    const send = globalThis.fetch;
    // Only the public network is replaced: the host's request for the forge lands on the loopback server.
    vi.stubGlobal('fetch', async (target: unknown, init?: RequestInit) => {
      expect(String(target).startsWith(origin)).toBe(true);
      hostHeaders.push(new Headers(init?.headers));
      return send(String(target).replace(origin, loopback), init);
    });
  }
  beforeEach(() => openForge());
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await forge.close();
  });

  /** A request as Home relays it: real grant, real admission check, real RPC dispatch and registry host. */
  async function openMachine(requester: 'owner' | 'use' | 'manage') {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: `registry-git-${owner.id}`, accountId: owner.id, installationId: 'installation', active: true,
      metadata: encodePlainMachineStoredContent({ host: 'registry-host', platform: 'linux', happyCliVersion: 'test', homeDir: forge.rootDirectory,
        happyHomeDir: forge.rootDirectory }),
      daemonState: encodePlainMachineStoredContent({ status: 'running' }),
      dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
    if (requester !== 'owner') {
      await makeShareEligibleForTest(owner.id, member.id);
      expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
        principal: { kind: 'account', accountId: member.id }, level: requester === 'use' ? 'view' : 'admin' }))).toMatchObject({ kind: 'saved' });
    }
    // Only Home's authenticated admission verification crosses a network boundary.
    const boundary: MachineRpcAdmissionBoundary = {
      machineId: machine.id, resolveInstallationId: () => 'installation',
      resolveCustodianAccountId: async () => owner.id, resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async ({ context, method }) => {
        const admitted = await resolveMachineAdmission({ actorAccountId: context.actorAccountId, machineId: context.machineId,
          rpcMethod: method.slice(context.machineId.length + 1) });
        return admitted.kind === 'admitted' && admitted.role === context.role;
      },
    };
    const rpc = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, boundary) });
    registerMachineRegistriesRpcHandlers({ rpcHandlerManager: rpc });
    const machineAdmission = { actorAccountId: requester === 'owner' ? owner.id : member.id, custodianAccountId: owner.id,
      machineId: machine.id, installationId: 'installation', role: requester === 'use' ? 'use' : 'manage', encryptionMode: 'plain' } as const;
    return {
      machineAdmission,
      async fetchRegistry(params: unknown) {
        return RegistryFetchResponseV1Schema.parse(await rpc.handleRequest({
          method: `${machine.id}:${RPC_METHODS.DAEMON_REGISTRIES_FETCH}`, params, machineAdmission,
        }));
      },
    };
  }

  /** Whether each request the forge has seen so far carried an Authorization header. */
  const signedIn = () => [...new Set(forge.requests.map(request => request.hadAuthorizationHeader))];

  async function readSkill(fetchRegistry: Awaited<ReturnType<typeof openMachine>>['fetchRegistry'], expected: Readonly<{ ownerSignIn: boolean }>) {
    expect(await fetchRegistry({ op: 'detect', url })).toMatchObject({ op: 'detect', detected: { format: 'git' } });
    const linked = await fetchRegistry({ op: 'link', url });
    expect(signedIn()).toEqual([expected.ownerSignIn]);
    if (linked.op !== 'link') throw new Error(`Expected linked skills, got ${JSON.stringify(linked)}`);
    const item = linked.items.find(entry => entry.summary.title === 'review');
    if (item?.payload.kind !== 'skill') throw new Error('Expected the linked skill');
    const { ref } = item.payload.skill;
    const files = await fetchRegistry({ op: 'linkFiles', url, itemId: item.summary.itemId, version: item.summary.version, ref });
    if (files.op !== 'files') throw new Error(`Expected skill files, got ${JSON.stringify(files)}`);
    expect(Buffer.from(files.files[0]!.contentBase64, 'base64').toString()).toContain('Review text');
    expect(signedIn()).toEqual([expected.ownerSignIn]);
  }

  it.each(['use', 'manage'] as const)('reads a public repository for a member with %s without the owner’s Git sign-in', async role => {
    await readSkill((await openMachine(role)).fetchRegistry, { ownerSignIn: false });
  });

  it('keeps the owner’s own Git sign-in for the owner', async () => {
    await forge.close();
    vi.unstubAllGlobals();
    await openForge('Basic fixture-owner');
    await readSkill((await openMachine('owner')).fetchRegistry, { ownerSignIn: true });
    expect(hostHeaders).toEqual([]);
  });

  it('reports sign-in required, not an outage, when the forge asks a member to sign in', async () => {
    await forge.close();
    vi.unstubAllGlobals();
    await openForge('Basic fixture-owner');
    const { fetchRegistry } = await openMachine('use');
    expect(await fetchRegistry({ op: 'link', url })).toEqual({ op: 'error', status: { state: 'auth_failed' } });
    expect(signedIn()).toEqual([false]);
  });

  it('keeps sign-in and network failures distinct when checking a member’s Git registry for updates', async () => {
    const { fetchRegistry, machineAdmission } = await openMachine('use');
    const linked = await fetchRegistry({ op: 'link', url });
    if (linked.op !== 'link') throw new Error('Expected to link the public fixture repository');
    const item = linked.items.find(entry => entry.summary.title === 'review');
    if (item?.payload.kind !== 'skill') throw new Error('Expected the linked fixture skill');
    const source: RegistryRemoteSourceDescriptorV1 = { id: item.summary.sourceId, title: 'Member source',
      format: 'git', url, enabled: true, kinds: ['skill'], addedAt: item.fetchedAt, origin: { kind: 'user' }, removable: true };
    const registry = createCliRegistryHostV1({ rpcContext: { signal: new AbortController().signal, callerAuthority: 'present_user', machineAdmission },
      readSources: async () => [source] });
    const ref = item.payload.skill.ref;
    const check = () => checkRegistryUpstreamV1(registry.fetchContext, {
      sources: [source], admitSource: registry.fetchContext.admitSource,
      items: [{ key: 'installed-skill', provenance: { sourceId: source.id, sourceUrl: source.url,
        format: 'git', itemId: item.summary.itemId, ref, importedAt: item.fetchedAt } }],
    }).then(result => result.get('installed-skill'));
    await expect(check()).resolves.toMatchObject({ state: 'current' });

    await forge.close();
    vi.unstubAllGlobals();
    await openForge('Basic fixture-owner');
    expect.soft(await check()).toEqual({ state: 'unchecked', reason: { state: 'auth_failed' } });
    expect(signedIn()).toEqual([false]);

    vi.stubGlobal('fetch', async () => { throw new TypeError('Fixture forge is unreachable'); });
    await expect(check()).resolves.toEqual({ state: 'unchecked', reason: { state: 'unreachable' } });
  });

  it('opens one host Git relay for every read of a member’s repository', async () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    await writeFile(join(forge.sourceRepositoryPath, 'review', 'checklist.md'), 'Checklist text\n');
    git(forge.sourceRepositoryPath, 'add', '.');
    git(forge.sourceRepositoryPath, 'commit', '-qm', 'checklist');
    git(forge.sourceRepositoryPath, 'push', '-q', forge.bareRepositoryPath, 'HEAD:main');
    let relays = 0;
    // Only the OS process boundary is observed; every process still starts for real.
    const source = { ...localWorkspaceSource, spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
      if (request.args?.[0] === 'git-http-transport') relays += 1;
      return localWorkspaceSource.spawn(request);
    } };
    const { fetchRegistry } = await openMachine('use');
    const linked = await runWithWorkspaceSource(source, () => fetchRegistry({ op: 'link', url }));
    if (linked.op !== 'link') throw new Error(`Expected linked skills, got ${JSON.stringify(linked)}`);
    const item = linked.items.find(entry => entry.summary.title === 'review');
    if (item?.payload.kind !== 'skill' || !('skill' in item.payload)) throw new Error('Expected the linked skill');
    const { ref } = item.payload.skill;
    relays = 0;
    const files = await runWithWorkspaceSource(source, () => fetchRegistry({ op: 'linkFiles', url, itemId: item.summary.itemId,
      version: item.summary.version, ref }));
    if (files.op !== 'files') throw new Error(`Expected skill files, got ${JSON.stringify(files)}`);
    expect(files.files).toHaveLength(2);
    expect(relays).toBe(1);
    expect(signedIn()).toEqual([false]);
  });

  it('refuses a member’s content reference that names a folder on the Machine', async () => {
    const { fetchRegistry } = await openMachine('use');
    const revision = (name: string) => execFileSync('git', ['rev-parse', name], { cwd: forge.bareRepositoryPath, encoding: 'utf8' }).trim();
    const commit = revision('main');
    const ref = { kind: 'gitTree', repo: forge.bareRepositoryPath, path: 'review', commit, treeSha: revision('main:review') };
    for (const params of [{ op: 'link', url, ref }, { op: 'linkFiles', url, itemId: '', version: commit, ref }]) {
      expect(await fetchRegistry(params)).toEqual({ op: 'error', status: { state: 'invalid_source' } });
    }
  });

  it('sends a member’s own source token in the header their source names', async () => {
    const source: RegistrySourceV1 = { id: 'member-source', title: 'Member source', format: 'git', url, kinds: ['skill'],
      enabled: true, addedAt: 0, token: { secretRef: 'happier:shared-secret:v1:member', header: { name: 'X-Api-Key' } } };
    const git = createRegistryGitProtocolV1({ anotherAccount: true, resolveToken: async () => 'fixture-member' });
    const listing = git.list({ git, http }, { source, kind: 'skill' });
    await Promise.allSettled([listing]);
    expect(signedIn()).toEqual([false]);
    expect((await listing).items.map(item => item.itemId)).toEqual(['review']);
    expect([...new Set(hostHeaders.map(headers => headers.get('x-api-key')))]).toEqual(['fixture-member']);
  });
});
