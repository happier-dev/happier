import { execFileSync } from 'node:child_process';
import { Agent } from 'node:http';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-local-rpc-leak-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
  return home;
});

const peerHelper = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/subprocess/supervision/processCustody', async (original) => ({
  ...(await original<typeof import('@/subprocess/supervision/processCustody')>()),
  resolveProcessCustodyPeerIdentityExecutable: () => peerHelper.path,
}));

import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import {
  enableLocalSessionRpcCalls,
  registerLocalSessionRpcTarget,
  resolveLocalSessionRpcRoute,
  retireGoneLocalSessionRpcHost,
} from './localSessionRpcChannel';

function resolvePeerHelper(): string {
  const staged = resolveProcessCustodySupportExecutable(process.platform);
  if (staged) {
    try {
      execFileSync(staged, ['peer-identity'], { stdio: 'ignore', timeout: 10_000 });
      return staged;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOEXEC' && code !== 'EACCES' && code !== 'ENOENT') return staged;
    }
  }
  const out = join(testHome, 'happier-process-custody-test');
  execFileSync('go', ['build', '-o', out, '.'], {
    cwd: resolve(__dirname, '../../../../native/processcustody'),
    stdio: 'ignore',
    timeout: 600_000,
  });
  return out;
}

function fakeAccountToken(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId, kind: 'account' })).toString('base64url');
  return `e30.${payload}.sig`;
}

describe.skipIf(process.platform === 'win32')('localSessionRpcChannel keep-alive Agent leak contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await rm(testHome, { recursive: true, force: true });
  });

  it('destroys and evicts keep-alive http.Agent entries when runners exit cleanly and remove their own descriptors', async () => {
    peerHelper.path ??= resolvePeerHelper();
    enableLocalSessionRpcCalls();
    const token = fakeAccountToken('acct-leak');
    const destroySpy = vi.spyOn(Agent.prototype, 'destroy');

    const cycles = 15;
    for (let i = 0; i < cycles; i += 1) {
      const sessionId = `clean-exit-session-${i}`;
      const retire = await registerLocalSessionRpcTarget({
        sessionId,
        credentialToken: token,
        handleRequest: async () => ({ ok: true, result: { i } }),
        cancelRequest: () => {},
        readTrustedCaller: () => captureProcessBirthWitness(process.pid),
      });
      const route = resolveLocalSessionRpcRoute({
        sessionId,
        method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`,
        token,
      });
      expect(route).not.toBeNull();
      await route!.socket.emitWithAck!('rpc-call', {
        method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`,
        params: {},
      });

      // Clean exit removes the descriptor file BEFORE the daemon's liveness owner runs retireGoneLocalSessionRpcHost.
      await retire();
      await retireGoneLocalSessionRpcHost({ sessionId, pid: process.pid });
    }

    // Cost contract: every single retired runner's keep-alive http.Agent must be destroyed (0 leaked Agents).
    expect(destroySpy).toHaveBeenCalledTimes(cycles);
  }, 60_000);

  it('preserves a shared host keep-alive Agent while sibling sessions remain active and destroys it once the last sibling retires', async () => {
    peerHelper.path ??= resolvePeerHelper();
    enableLocalSessionRpcCalls();
    const token = fakeAccountToken('acct-shared');
    const destroySpy = vi.spyOn(Agent.prototype, 'destroy');

    const retireA = await registerLocalSessionRpcTarget({
      sessionId: 'shared-a',
      credentialToken: token,
      handleRequest: async () => ({ ok: true, result: { s: 'a' } }),
      cancelRequest: () => {},
      readTrustedCaller: () => captureProcessBirthWitness(process.pid),
    });
    const retireB = await registerLocalSessionRpcTarget({
      sessionId: 'shared-b',
      credentialToken: token,
      handleRequest: async () => ({ ok: true, result: { s: 'b' } }),
      cancelRequest: () => {},
      readTrustedCaller: () => captureProcessBirthWitness(process.pid),
    });

    try {
      const routeA = resolveLocalSessionRpcRoute({
        sessionId: 'shared-a',
        method: `shared-a:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`,
        token,
      });
      const routeB = resolveLocalSessionRpcRoute({
        sessionId: 'shared-b',
        method: `shared-b:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`,
        token,
      });
      await routeA!.socket.emitWithAck!('rpc-call', { method: `shared-a:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: {} });
      await routeB!.socket.emitWithAck!('rpc-call', { method: `shared-b:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: {} });

      await retireA();
      await retireGoneLocalSessionRpcHost({ sessionId: 'shared-a', pid: process.pid });
      expect(destroySpy).toHaveBeenCalledTimes(0);

      await retireB();
      await retireGoneLocalSessionRpcHost({ sessionId: 'shared-b', pid: process.pid });
      expect(destroySpy).toHaveBeenCalledTimes(1);
    } finally {
      await retireA();
      await retireB();
    }
  }, 60_000);
});
