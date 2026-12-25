import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';

const sessionId = 'c111111111111111111111111';

describe('Git for a Session in a folder inside its repository', () => {
  let root = '';
  let folder = '';
  let elsewhere = '';
  const git = (...args: string[]) => runScmExecutable(root, 'git', args);
  const changes = () => git('status', '--porcelain', '-uall').split('\n').map(line => line.trim()).filter(Boolean);
  const all = ['M outside.txt', 'M packages/x/inside.txt', '?? new.txt'];

  beforeEach(async () => {
    root = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-session-subfolder-' }).rootPath;
    folder = join(root, 'packages', 'x');
    elsewhere = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-elsewhere-' }).rootPath;
    await mkdir(folder, { recursive: true });
    await writeFile(join(root, 'outside.txt'), 'base\n'); await writeFile(join(folder, 'inside.txt'), 'base\n');
    await writeFile(join(elsewhere, 'theirs.txt'), 'theirs\n');
    git('add', '.'); git('commit', '-m', 'base');
    await writeFile(join(root, 'outside.txt'), 'mine\n'); await writeFile(join(folder, 'inside.txt'), 'mine\n'); await writeFile(join(root, 'new.txt'), 'new\n');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const path of [root, elsewhere]) await rm(path, { recursive: true, force: true });
  });

  /** The computer that holds the repository, as it receives a request the Home admitted for this person. */
  function computer({ sender = 'owner' as 'owner' | 'guest' | 'unproven', accessPolicy = undefined as FilesystemAccessPolicy | undefined } = {}) {
    const machineAdmission = sender === 'unproven' ? undefined : { actorAccountId: sender, custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const manager = createRpcHandlerManager({ scopePrefix: 'machine', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy', logger: () => undefined,
      authorizeRequest: async () => ({ ok: true as const, ...(machineAdmission ? { machineAdmission } : {}) }) });
    registerScmHandlers(manager, '/', { registry: createTestGitScmBackendRegistry(), machineId: 'machine', ...(accessPolicy ? { accessPolicy } : {}) });
    return (method: string, request: unknown) => manager.invokeLocal(method, request, { rpcContext: { machineAdmission } });
  }

  /** Voice, the command line and an Agent all name only the Session; its folder goes along as the target. */
  function person(call: ReturnType<typeof computer>, surface: 'voice' | 'cli' | 'agent') {
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).includes(`/sessions/${sessionId}`)
      ? { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', machineId: 'machine',
        metadata: JSON.stringify({ path: folder, machineId: 'machine' }), share: null }) }
      : { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }));
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(({ method, request }) => call(method, request));
    const token = 'scm-token';
    const asked: ApprovalRequest[] = [];
    const executor = createActionExecutor({
      ...createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: (method, payload) => call(method, payload) } }),
      actionAutomations: createEmptyActionAutomationPort(),
      approvalsCreate: async args => { asked.push(args.request); return { artifactId: 'question' }; },
      approvalsGet: async () => asked.at(-1)!,
      approvalsUpdate: async args => { asked.push(args.request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      prepareApprovalExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', defaultSessionMachineId: 'machine' }),
    });
    const context = { authority: 'account_automation', serverId: configuration.activeServerId, runtimeAccountId: 'owner', defaultSessionId: sessionId,
      ...(surface === 'voice' ? { voiceActionTransport: 'mounted_client' as const } : {}),
      ...(surface === 'agent' ? { actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 }, defaultSessionMachineId: 'machine' } : {}),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'scm.change.discard': { approvalRequiredSurfaces: [surface] } } }) } satisfies ActionExecutorContext;
    return {
      asked,
      asks: (input: unknown) => executor.execute('scm.change.discard', input, { ...context, surface, actionRequestId: 'asked' }),
      saysYes: () => executor.execute('approval.request.decide', { artifactId: 'question', decision: 'approve' }, { surface: 'ui', authority: 'present_user',
        serverId: configuration.activeServerId, serverIdentityId: 'srv_home', runtimeAccountId: 'owner', actionCaller: { kind: 'host' }, actionRequestId: 'yes' }),
    };
  }
  const everything = { scope: { kind: 'all-pending' } };

  it.each(['voice', 'cli', 'agent'] as const)('discards for its owner all the files the question named (%s)', async surface => {
    const { asks, saysYes, asked } = person(computer(), surface);
    const question = await asks(everything);
    expect(question, JSON.stringify(question)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect((asked[0]!.actionArgs as { entries: { path: string }[] }).entries.map(entry => entry.path).sort()).toEqual(['new.txt', 'outside.txt', 'packages/x/inside.txt']);
    expect(changes()).toEqual(all);
    await saysYes();
    expect(asked.at(-1), JSON.stringify(asked.at(-1))).toMatchObject({ status: 'executed', execution: { result: { success: true } } });
    expect(changes()).toEqual([]);
  });

  it.each([
    { sender: 'guest', surface: 'voice' }, { sender: 'guest', surface: 'agent' }, { sender: 'unproven', surface: 'voice' },
  ] as const)('asks nothing about files the sender may not change: $sender, $surface', async ({ sender, surface }) => {
    const { asks, asked } = person(computer({ sender }), surface);
    for (const input of [everything, { entries: [{ path: 'outside.txt', kind: 'modified' }] }]) {
      const refused = await asks(input);
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'INVALID_PATH',
        details: { explanation: 'Not every one of these files is in a folder you may change, so nothing was discarded.' } });
    }
    expect(asked).toEqual([]);
    expect(changes()).toEqual(all);
    // Their own folder is theirs.
    expect(await asks({ entries: [{ path: 'packages/x/inside.txt', kind: 'modified' }] })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  });

  const inFolder = (input: object) => ({ v: 1, kind: 'targeted_action_rpc', target: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: folder } }, input });

  it('stages, unstages and commits for its owner a named file outside the folder', async () => {
    const call = computer();
    expect(await call(RPC_METHODS.SCM_CHANGE_INCLUDE, inFolder({ paths: ['outside.txt'] }))).toMatchObject({ success: true });
    expect(changes()).toContain('M  outside.txt');
    expect(await call(RPC_METHODS.SCM_CHANGE_EXCLUDE, inFolder({ paths: ['outside.txt'] }))).toMatchObject({ success: true });
    expect(await call(RPC_METHODS.SCM_COMMIT_CREATE, inFolder({ message: 'one', scope: { kind: 'paths', include: ['outside.txt'] } }))).toMatchObject({ success: true });
    expect(git('show', '--name-only', '--format=').trim()).toBe('outside.txt');
  });

  it.each(['a path that climbs out', 'a link that leads out', 'a folder the owner closed on this computer'])('refuses its owner too: %s', async why => {
    const call = computer(why.startsWith('a folder') ? { accessPolicy: { kind: 'restrictedRoots', roots: [folder] } } : {});
    await symlink(elsewhere, join(folder, 'link'));
    const path = why.startsWith('a path') ? `../${elsewhere.split('/').at(-1)}/theirs.txt` : why.startsWith('a link') ? 'packages/x/link/theirs.txt' : 'outside.txt';
    expect(await call(RPC_METHODS.SCM_CHANGE_DISCARD, inFolder({ entries: [{ path, kind: 'untracked' }] })))
      .toMatchObject({ success: false, errorCode: why.startsWith('a path') ? 'INVALID_REQUEST' : 'INVALID_PATH' });
    expect(await call(RPC_METHODS.SCM_STATUS_SNAPSHOT, inFolder({ detail: 'facts', mayWrite: [path] }))).toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
    expect(await call(RPC_METHODS.SCM_COMMIT_CREATE, inFolder({ message: 'x', scope: { kind: 'paths', include: [path] } }))).toMatchObject({ success: false });
    expect(await readFile(join(elsewhere, 'theirs.txt'), 'utf8')).toBe('theirs\n');
    expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('mine\n');
  });

  it('does what the Git pane asks, which sends only the folder', async () => {
    const call = computer();
    const inPane = (input: object) => ({ cwd: folder, ...input });
    expect(await call(RPC_METHODS.SCM_CHANGE_INCLUDE, inPane({ paths: ['outside.txt'] }))).toMatchObject({ success: true });
    expect(await call(RPC_METHODS.SCM_CHANGE_EXCLUDE, inPane({ paths: ['outside.txt'] }))).toMatchObject({ success: true });
    expect(await call(RPC_METHODS.SCM_CHANGE_DISCARD, inPane({ entries: [{ path: 'outside.txt', kind: 'modified' }] }))).toMatchObject({ success: true });
    expect(await call(RPC_METHODS.SCM_COMMIT_CREATE, inPane({ message: 'one', scope: { kind: 'paths', include: ['new.txt'] } }))).toMatchObject({ success: true });
    expect(changes()).toEqual(['M packages/x/inside.txt']);
  });
});
