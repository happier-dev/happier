import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

import { KIRO_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/kiro/src/agent/acp/runtimeDefinition';
import { createAntigravityManagedHookFiles } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/managedHookFiles';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession } from './createPublicAcpSession';

it.each(['kiro', 'antigravity'] as const)('uses the %s Session launch scope to edit one existing hook', async agentId => {
  await withTempDir('acp-hook-files-', async directory => {
    const cwd = join(directory, 'session');
    const home = join(directory, 'account');
    const name = 'check';
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'hook-files-agent.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const {id, method} = JSON.parse(line);
        if (id === undefined) continue;
        const result = method === 'initialize' ? {protocolVersion:1, agentCapabilities:{}}
          : method === 'session/new' ? {sessionId:'native-session'} : {};
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
      }
    ` });
    const relative = agentId === 'kiro' ? '.kiro/hooks/check.json' : '.agents/hooks.json';
    const path = join(cwd, relative);
    const foreign = join(directory, 'other-session', relative);
    const accountPath = agentId === 'kiro' ? join(home, '.kiro/hooks/account.json') : join(home, 'profile', 'config/hooks.json');
    const config = (hookName: string, enabled?: boolean) => agentId === 'kiro'
      ? { version: 'v1', hooks: [{ name: hookName, trigger: 'Stop', action: { type: 'command', command: 'secret-command' }, enabled }] }
      : { [hookName]: { Stop: [{ command: 'secret-command' }], enabled } };
    for (const [file, hookName] of [[path, name], [foreign, 'foreign'], [accountPath, 'account']] as const) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(config(hookName)));
    }
    const signal = new AbortController().signal;
    const sessionId = 'happier-session';
    const session = await createPublicAcpSession({ kind: 'create', sessionId, cwd,
      launchEnvironment: { values: { HOME: home, USERPROFILE: home }, unset: [] },
    }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: agentId } },
      definition: agentId === 'kiro' ? KIRO_ACP_RUNTIME_DEFINITION
        : { mcp: { policy: 'pass_through' }, managedHookFiles: createAntigravityManagedHookFiles(join(home, 'profile')) },
    }, {
      pluginId: agentId, agentId, signal, isCurrent: () => true,
      systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script],
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    try {
      if (!session.managedSessionHooks) throw new Error('Managed hooks are unavailable');
      const control = createManagedSessionHookControl({ sessionId, operations: session.managedSessionHooks });
      const inventory = await control({ operation: 'list' });
      expect(inventory).toMatchObject({ ok: true, sessionId, hooks: [
        { name, event: 'Stop', scope: 'workspace', enabled: true, restartRequired: true },
        { name: 'account', event: 'Stop', scope: 'user', enabled: true, restartRequired: true },
      ] });
      expect(JSON.stringify(inventory)).not.toContain('secret-command');
      if (!inventory.ok || inventory.operation !== 'list' || !inventory.hooks[0]) throw new Error('Missing workspace hook');
      await expect(control({ operation: 'set_enabled', hookId: inventory.hooks[0].id, enabled: false }))
        .resolves.toMatchObject({ ok: true, enabled: false, restartRequired: true });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(config(name, false));
      expect(await readFile(foreign, 'utf8')).toBe(JSON.stringify(config('foreign')));
      expect(await readFile(accountPath, 'utf8')).toBe(JSON.stringify(config('account')));
    } finally { await session.dispose(); }
  });
});
