import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import {
  McpServersSettingsV1Schema,
  projectMcpServerMaterializationV1,
  resolveSessionCapabilitiesV1,
  type McpServersSettingsV1,
} from '@happier-dev/protocol';

import { materializeMcpServerConfigRecord } from './materializeMcpServerConfigRecord';

function resolveMcpMaterialization(settings: McpServersSettingsV1, directory = '/repo') {
  return projectMcpServerMaterializationV1(resolveSessionCapabilitiesV1({
    context: { machineId: 'machine-1', directory, machinePlatform: null, projectKey: null, agentId: null },
    mcp: settings,
    skills: null,
    selection: {},
    agentAcceptsUserMcp: true,
  }), directory);
}

describe('materializeMcpServerConfigRecord cost contracts (CM-B4 / CM-B1)', () => {
  it('memoizes launcher/bridge command resolution to 1x each and checks assertCurrent only at entry + exit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mcp-perf-memo-'));
    await chmod(root, 0o700);
    const settings = McpServersSettingsV1Schema.parse({
      v: 1,
      strictMode: false,
      servers: [
        {
          id: 's1', name: 's1', transport: 'stdio',
          stdio: { command: 'tool-1', args: ['--a'] },
          env: { KEY: { t: 'literal', v: 'val-1' } },
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 's2', name: 's2', transport: 'stdio',
          stdio: { command: 'tool-2', args: ['--b'] },
          env: { KEY: { t: 'literal', v: 'val-2' } },
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 's3', name: 's3', transport: 'stdio',
          stdio: { command: 'tool-3', args: ['--c'] },
          env: { KEY: { t: 'literal', v: 'val-3' } },
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 'r1', name: 'r1', transport: 'http',
          remote: { url: 'https://r1.example.test/mcp', headers: {} },
          env: {},
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 'r2', name: 'r2', transport: 'sse',
          remote: { url: 'https://r2.example.test/sse', headers: {} },
          env: {},
          createdAt: 1, updatedAt: 1,
        },
      ],
      bindings: ['s1', 's2', 's3', 'r1', 'r2'].map(id => ({
        id: `b-${id}`, serverId: id, enabled: true, target: { t: 'allMachines' as const }, createdAt: 1, updatedAt: 1,
      })),
    });

    const resolveStdioLauncherCommand = vi.fn(async () => ({ command: '/fixture/stdio-launcher', args: ['--stdio'] }));
    const resolveRemoteBridgeCommand = vi.fn(async () => ({ command: '/fixture/remote-bridge', args: ['--remote'] }));
    const assertCurrent = vi.fn(async () => undefined);

    try {
      const result = await materializeMcpServerConfigRecord({
        resolved: resolveMcpMaterialization(settings),
        processEnv: {},
        tmpDir: root,
        assertCurrent,
        deps: { resolveStdioLauncherCommand, resolveRemoteBridgeCommand },
      });
      try {
        expect(resolveStdioLauncherCommand).toHaveBeenCalledTimes(1);
        expect(resolveRemoteBridgeCommand).toHaveBeenCalledTimes(1);
        expect(assertCurrent).toHaveBeenCalledTimes(2);
        expect(Object.keys(result.mcpServers)).toEqual(['s1', 's2', 's3', 'r1', 'r2']);
      } finally {
        result.cleanup();
      }
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('materializes servers concurrently via Promise.all and cleans up sibling files on error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mcp-perf-parallel-'));
    await chmod(root, 0o700);
    const settings = McpServersSettingsV1Schema.parse({
      v: 1,
      strictMode: true,
      servers: [
        {
          id: 's1', name: 's1', transport: 'stdio',
          stdio: { command: 'tool-1', args: [] },
          env: { KEY: { t: 'literal', v: 'val-1' } },
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 'r1', name: 'r1', transport: 'http',
          remote: { url: 'https://r1.example.test/mcp', headers: {} },
          env: {},
          createdAt: 1, updatedAt: 1,
        },
      ],
      bindings: ['s1', 'r1'].map(id => ({
        id: `b-${id}`, serverId: id, enabled: true, target: { t: 'allMachines' as const }, createdAt: 1, updatedAt: 1,
      })),
    });

    // Deterministic 2-party barrier: s1's launcher resolution waits until r1's bridge
    // resolution has ALSO started. Serial materialization deadlocks (times out);
    // parallel Promise.all releases both immediately.
    let releaseStdio!: () => void;
    let releaseRemote!: () => void;
    const stdioEntered = new Promise<void>(resolve => { releaseStdio = resolve; });
    const remoteEntered = new Promise<void>(resolve => { releaseRemote = resolve; });
    let overlapped = false;

    try {
      const result = await Promise.race([
        materializeMcpServerConfigRecord({
          resolved: resolveMcpMaterialization(settings),
          processEnv: {},
          tmpDir: root,
          deps: {
            resolveStdioLauncherCommand: async () => {
              releaseStdio();
              await remoteEntered;
              overlapped = true;
              return { command: '/fixture/stdio-launcher', args: [] };
            },
            resolveRemoteBridgeCommand: async () => {
              releaseRemote();
              await stdioEntered;
              return { command: '/fixture/remote-bridge', args: [] };
            },
          },
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('serial_materialization_deadlock')), 1500)),
      ]);
      try {
        expect(overlapped).toBe(true);
        expect(Object.keys(result.mcpServers)).toEqual(['s1', 'r1']);
      } finally {
        result.cleanup();
      }

      // Now verify cleanup when one server succeeds in writing a file and a sibling throws.
      const failingSettings = McpServersSettingsV1Schema.parse({
        v: 1,
        strictMode: true,
        servers: [
          {
            id: 's1', name: 's1', transport: 'stdio',
            stdio: { command: 'tool-1', args: [] },
            env: { KEY: { t: 'literal', v: 'val-1' } },
            createdAt: 1, updatedAt: 1,
          },
          {
            id: 's2', name: 's2', transport: 'stdio',
            stdio: { command: 'tool-2', args: [] },
            env: { MISSING: { t: 'literal', v: '${MISSING_VAR}' } },
            createdAt: 1, updatedAt: 1,
          },
        ],
        bindings: ['s1', 's2'].map(id => ({
          id: `b-${id}`, serverId: id, enabled: true, target: { t: 'allMachines' as const }, createdAt: 1, updatedAt: 1,
        })),
      });
      await expect(materializeMcpServerConfigRecord({
        resolved: resolveMcpMaterialization(failingSettings),
        processEnv: {},
        tmpDir: root,
        deps: { resolveStdioLauncherCommand: async () => ({ command: '/fixture/stdio-launcher', args: [] }) },
      })).rejects.toThrow('missing env:MISSING');
      expect(existsSync(root)).toBe(true);
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('CM-B1: lazy host-only OAuth enforces resource pinning and retires capability on mismatch', async () => {
    const settings = McpServersSettingsV1Schema.parse({
      v: 1,
      strictMode: false,
      servers: [{
        id: 'oauth', name: 'oauth', transport: 'http',
        remote: { url: 'https://expected.example.test/mcp', headers: {}, auth: { kind: 'oauth' } },
        env: {}, createdAt: 1, updatedAt: 1,
      }],
      bindings: [{ id: 'b1', serverId: 'oauth', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }],
    });
    const dispose = vi.fn(async () => undefined);
    const openLazyRequestAuth = vi.fn(async () => ({
      capability: { capabilityFile: '/private/cap', resource: 'https://different.example.test/mcp' },
      dispose,
    }));
    const result = await materializeMcpServerConfigRecord({
      resolved: resolveMcpMaterialization(settings),
      processEnv: {},
      tmpDir: null,
      sessionConnections: {
        hostOnlyNames: new Set(['oauth']),
        lazyNames: new Set(['oauth']),
        openLazyRequestAuth,
      },
    });
    try {
      expect(openLazyRequestAuth).toHaveBeenCalledTimes(0);
      const conn = result.sessionConnections?.oauth;
      expect(conn?.kind).toBe('lazy');
      if (conn?.kind !== 'lazy') throw new Error('expected lazy connection');
      await expect(conn.resolve(new AbortController().signal)).rejects.toMatchObject({ code: 'mcp_resource_mismatch' });
      expect(openLazyRequestAuth).toHaveBeenCalledTimes(1);
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      result.cleanup();
    }
  });
});
