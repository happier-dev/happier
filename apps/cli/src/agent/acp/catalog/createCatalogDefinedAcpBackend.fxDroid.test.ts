import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/runtime/managedTools/requireProviderCliLaunchSpec', () => ({
  requireProviderCliLaunchSpec: (agentId: string) => ({ command: `/resolved/${agentId}`, args: [] }),
}));

import { createCatalogDefinedAcpBackend } from './createCatalogDefinedAcpBackend';
import { AcpBackend } from '@/agent/acp/AcpBackend';
import { writeFx014AcpAgentScript } from '@/agent/acp/testkit/fx014';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

/** Droid 1.40.0 opens and loads every session in `auto-medium`; the mode in use is written to `modePath`. */
function writeDroidAcpAgentScript(dir: string, modePath: string, takesModes = true): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'droid-acp-agent.mjs',
    source: `
      import { writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const availableModes = ['normal', 'spec', 'auto-low', 'auto-medium', 'auto-high'].map((id) => ({ id, name: id }));
      let mode;
      const setMode = (id) => { mode = id; writeFileSync(${JSON.stringify(modePath)}, id); };
      const configOptions = () => [
        { id: 'autonomy_level', name: 'Autonomy Level', category: 'mode', type: 'select', currentValue: mode,
          options: availableModes.map(({ id, name }) => ({ value: id, name })) },
        { id: 'reasoning_effort', name: 'Reasoning Effort', type: 'select', currentValue: 'low',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
      ];
      const send = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\\n');
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id == null) continue;
        if (method === 'initialize') send(id, { result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
        else if (method === 'session/new' || method === 'session/load') {
          setMode('auto-medium');
          send(id, { result: { sessionId: 'droid-session', modes: { currentModeId: 'auto-medium', availableModes }, configOptions: configOptions() } });
        } else if (method === 'session/set_mode' && !${JSON.stringify(takesModes)}) {
          send(id, { error: { code: -32602, message: 'Invalid params' } });
        } else if (method === 'session/set_config_option') {
          if (params.configId === 'autonomy_level') setMode(params.value);
          send(id, { result: { configOptions: configOptions() } });
        } else {
          if (method === 'session/set_mode') setMode(params.modeId);
          send(id, { result: {} });
        }
      }
    `,
  });
}

describe('catalog-defined FX and Factory Droid ACP backends', () => {
  // 0.0.14 live payload: E-fx-live-probe.md §3, 2026-10-27, revision 1a070af32cdf.
  // 0.0.13: 4d966e272cfc4296cdf703f409480088cf2e72ba builtins/modes.zig code => auto.
  it.each([
    { modeIds: ['auto', 'ask', 'full-access'], expected: 'auto' },
    { modeIds: ['code', 'ask'], expected: 'code' },
    { modeIds: ['code', 'auto', 'ask', 'full-access'], expected: 'auto' },
    { modeIds: ['ask', 'full-access'], expected: null },
  ])('resolves safe-yolo against advertised FX modes $modeIds', async ({ modeIds, expected }) => {
    await withTempDir('happier-fx-permission-', async (dir) => {
      for (const resume of [false, true]) {
        const backend = createCatalogDefinedAcpBackend('fx', {
          cwd: dir, permissionMode: 'safe-yolo',
          launch: { command: process.execPath, args: [writeFx014AcpAgentScript({ dir, modeIds })] },
        });
        if (!(backend instanceof AcpBackend)) throw new Error('Expected the real ACP backend');
        try {
          const open = () => resume ? backend.loadSession('fx-fixture-session') : backend.startSession();
          if (expected === null) {
            await expect(open()).rejects.toThrow(/advertised.*mode|Unknown mode/);
            expect(backend.getSessionModeState()?.currentModeId).toBe('ask');
          } else {
            await open();
            expect(backend.getSessionModeState()?.currentModeId).toBe(expected);
          }
        } finally {
          await backend.dispose();
        }
      }
    });
  });

  it('reaches FX full access only through Happier YOLO and resolves persisted mode overrides through permissions', async () => {
    await withTempDir('happier-fx-yolo-', async (dir) => {
      let permissionMode: 'yolo' | 'read-only' = 'yolo';
      const backend = createCatalogDefinedAcpBackend('fx', {
        cwd: dir, getPermissionMode: () => permissionMode,
        launch: { command: process.execPath, args: [writeFx014AcpAgentScript({ dir })] },
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected the real ACP backend');
      try {
        const { sessionId } = await backend.startSession();
        expect(backend.getSessionModeState()?.currentModeId).toBe('full-access');
        // A raw FX preset persisted as a Mode override by older builds is not an agent mode.
        permissionMode = 'read-only';
        await backend.setSessionMode(sessionId, 'full-access');
        expect(backend.getSessionModeState()?.currentModeId).toBe('ask');
      } finally {
        await backend.dispose();
      }
    });
  });

  it.each([
    [undefined, 'auto-medium'], ['default', 'auto-medium'], ['read-only', 'normal'],
    ['safe-yolo', 'auto-medium'], ['yolo', 'auto-high'], ['plan', 'spec'],
  ] as const)('opens and reopens Droid under %s in its own %s mode', async (permissionMode, expected) => {
    await withTempDir('happier-droid-permission-', async (dir) => {
      const modePath = join(dir, 'mode');
      const args = [writeDroidAcpAgentScript(dir, modePath)];
      for (const resume of [false, true]) {
        const backend = createCatalogDefinedAcpBackend('droid', {
          cwd: dir, permissionMode, launch: { command: process.execPath, args },
        });
        try {
          await (resume ? backend.loadSession!('droid-session') : backend.startSession());
          expect(readFileSync(modePath, 'utf8')).toBe(expected);
        } finally {
          await backend.dispose();
        }
      }
    });
  });

  it('follows a permission change in a running Droid session', async () => {
    await withTempDir('happier-droid-permission-change-', async (dir) => {
      const modePath = join(dir, 'mode');
      let permissionMode: 'yolo' | 'read-only' = 'yolo';
      const backend = createCatalogDefinedAcpBackend('droid', {
        cwd: dir, getPermissionMode: () => permissionMode,
        launch: { command: process.execPath, args: [writeDroidAcpAgentScript(dir, modePath)] },
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected the real ACP backend');
      try {
        const { sessionId } = await backend.startSession();
        permissionMode = 'read-only';
        const { applyPermissionModeInPlace } = backend as { applyPermissionModeInPlace?: (id: string) => Promise<boolean> };
        await expect(applyPermissionModeInPlace?.(sessionId)).resolves.toBe(true);
        expect(readFileSync(modePath, 'utf8')).toBe('normal');
      } finally {
        await backend.dispose();
      }
    });
  });

  it.each([false, true])('neither offers nor sends the option that repeats the mode of Droid (reopened: %s)', async (reopened) => {
    await withTempDir('happier-droid-autonomy-', async (dir) => {
      const modePath = join(dir, 'mode');
      const backend = createCatalogDefinedAcpBackend('droid', {
        cwd: dir, permissionMode: 'read-only',
        launch: { command: process.execPath, args: [writeDroidAcpAgentScript(dir, modePath)] },
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected the real ACP backend');
      try {
        const { sessionId } = await (reopened ? backend.loadSession('droid-session') : backend.startSession());
        await backend.setSessionConfigOption(sessionId, 'autonomy_level', 'auto-high');
        expect(readFileSync(modePath, 'utf8')).toBe('normal');
        await backend.setSessionConfigOption(sessionId, 'reasoning_effort', 'high');
        expect(backend.getSessionConfigOptionsState()?.map(({ id }) => id)).toEqual(['reasoning_effort']);
      } finally {
        await backend.dispose();
      }
    });
  });

  it('does not start Droid when it refuses the mode of the chosen permission', async () => {
    await withTempDir('happier-droid-permission-refused-', async (dir) => {
      const backend = createCatalogDefinedAcpBackend('droid', {
        cwd: dir, permissionMode: 'read-only',
        launch: { command: process.execPath, args: [writeDroidAcpAgentScript(dir, join(dir, 'mode'), false)] },
      });
      try {
        await expect(backend.startSession()).rejects.toThrow();
      } finally {
        await backend.dispose();
      }
    });
  });

  it.each([
    ['fx', '/resolved/fx', ['acp']],
    ['droid', '/resolved/droid', ['exec', '--output-format', 'acp']],
  ] as const)('launches %s through its official ACP command', (agentId, command, args) => {
    const backend = createCatalogDefinedAcpBackend(agentId as never, { cwd: '/workspace' });

    expect(backend).toMatchObject({ options: { command, args, declaredSessionLoadSupport: true } });
    expect(backend.loadSession).toBeTypeOf('function');
  });
});
