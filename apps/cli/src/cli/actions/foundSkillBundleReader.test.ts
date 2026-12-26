import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerMachinePromptAssetTransferRpcHandlers } from '@/api/machine/rpcHandlers.promptAssetTransfers';
import { scanNativeSkillRoots } from '@/prompts/skills/native/scanNativeSkillRoots';
import { createFoundSkillBundleReader } from './foundSkillBundleReader';

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });

async function fixture(rpcHandlerManager?: RpcHandlerRegistrar) {
  const home = await mkdtemp(join(tmpdir(), 'happier-found-reader-')); homes.push(home);
  const path = join(home, '.skills', 'fixture');
  await mkdir(join(path, 'scripts'), { recursive: true });
  await writeFile(join(path, 'SKILL.md'), '---\nname: fixture\ndescription: Fixture\n---\nBody');
  await writeFile(join(path, 'scripts', 'run.sh'), '#!/bin/sh\necho fixture');
  await chmod(join(path, 'scripts', 'run.sh'), 0o755);
  const agents = [{ agentId: 'test.skill-reader', nativeRoots: { user: [['.skills']] } }];
  const scan = await scanNativeSkillRoots({ purpose: 'found', home, agents });
  expect(scan.items).toHaveLength(1);
  const handlers = new Map<string, (data: unknown) => unknown | Promise<unknown>>();
  const registrar: RpcHandlerRegistrar = { registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
    // The transport presents unknown input; the real handler owns decoding.
    handlers.set(method, data => handler(data as TRequest));
  } };
  const registration = registerMachinePromptAssetTransferRpcHandlers({ rpcHandlerManager: rpcHandlerManager ?? registrar,
    foundSkills: { home, agents } });
  const invoke = async (_machineId: string, method: string, input: unknown) => await handlers.get(method)!(input);
  return { home, path: scan.items[0]!.path, agents, registration, invoke };
}

it('reads its Home-bound own machine directly and another machine through the registered classic transfer', async () => {
  const f = await fixture();
  try {
    const direct = createFoundSkillBundleReader({ machineId: 'local', home: f.home, agents: f.agents,
      machineRPC: async () => { throw new Error('Local read must not open RPC'); } });
    const local = await direct('local', f.path);
    const remote = createFoundSkillBundleReader({ machineId: 'local', machineRPC: f.invoke });
    expect(await remote('remote', f.path)).toEqual(local);
    expect(local.files.map(file => file.path)).toEqual(['SKILL.md', 'scripts/run.sh']);
    if (process.platform !== 'win32') expect(local.files[1]?.unixMode).toBe(0o755);
    expect(f.registration.downloadStore.listDownloadSessionIds()).toEqual([]);
  } finally { await f.registration.dispose(); }
});

it('aborts an acknowledged remote download when its caller cancels or a response contains malformed base64', async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    const cancelled = createFoundSkillBundleReader({ machineId: null, machineRPC: async (machineId, method, input, signal) => {
      const result = await f.invoke(machineId, method, input);
      if (method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK) controller.abort();
      if (method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_ABORT) expect(signal).toBeUndefined();
      return result;
    } });
    await expect(cancelled('remote', f.path, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(f.registration.downloadStore.listDownloadSessionIds()).toEqual([]);
    const malformed = createFoundSkillBundleReader({ machineId: null, machineRPC: async (machineId, method, input) => {
      const result = await f.invoke(machineId, method, input);
      if (method !== RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK) return result;
      if (!result || typeof result !== 'object' || !('contentBase64' in result) || typeof result.contentBase64 !== 'string') {
        throw new Error('Fixture did not get a download chunk');
      }
      return { ...result, contentBase64: `${result.contentBase64}\n` };
    } });
    await expect(malformed('remote', f.path)).rejects.toMatchObject({ code: 'invalid_transfer_response' });
    expect(f.registration.downloadStore.listDownloadSessionIds()).toEqual([]);
  } finally { await f.registration.dispose(); }
});


it('seals classic Found skill download requests and replies on exact Machine RPC', async () => {
  const [{ RpcHandlerManager }, { createCliMachineActionTransport }] = await Promise.all([
    import('@/api/rpc/RpcHandlerManager'), import('@/session/actions/cliActionDeps/machineTransport'),
  ]);
  const machineId = 'machine-found';
  const accountKey = new Uint8Array(32).fill(11);
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
  const machineKey = new Uint8Array(32).fill(29);
  const receiver = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'e2ee', encryptionKey: machineKey,
    encryptionVariant: 'dataKey', logger: () => {} });
  const f = await fixture(receiver);
  const row = { machine: { id: machineId, storageMode: 'e2ee', dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'machine', suite: 'legacy', dataKey: machineKey, recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes,
  })) } };
  const home = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== `/v1/machines/${machineId}`) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(row));
  });
  const io = new SocketServer(home, { path: '/v1/updates' });
  const wire: { method: string; params: unknown; result: unknown }[] = [];
  io.on('connection', socket => {
    socket.on(SOCKET_RPC_EVENTS.CALL, (packet: Parameters<typeof receiver.handleRequest>[0], acknowledge: (result: unknown) => void) => {
      void receiver.handleRequest(packet, undefined, 'authenticated_home_socket').then((result: unknown) => {
        wire.push({ method: packet.method, params: packet.params, result });
        acknowledge({ ok: true, result });
      }, () => acknowledge({ ok: false, error: 'Fixture receiver failed' }));
    });
  });
  try {
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const { callMachineAction } = createCliMachineActionTransport({ serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
      credentials: { token: 'fixture-token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } } });
    const read = createFoundSkillBundleReader({ machineId: null,
      machineRPC: (machineId, method, request, signal) => callMachineAction({ machineId, method, request, signal,
        exactMachine: true, effectActionId: 'skills.found.read' }),
    });
    const bundle = await read(machineId, f.path);
    expect(bundle).toEqual(await createFoundSkillBundleReader({ machineId, home: f.home, agents: f.agents,
      machineRPC: async () => { throw new Error('Local read must not open RPC'); },
    })(machineId, f.path));
    expect(wire.map(({ method }) => method)).toEqual([
      RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_INIT,
      RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK,
      RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_FINALIZE,
    ].map(method => `${machineId}:${method}`));
    for (const { params, result } of wire) {
      expect(typeof params).toBe('string');
      expect(typeof result).toBe('string');
    }
    expect(f.registration.downloadStore.listDownloadSessionIds()).toEqual([]);
  } finally {
    await io.close();
    await f.registration.dispose();
  }
});
