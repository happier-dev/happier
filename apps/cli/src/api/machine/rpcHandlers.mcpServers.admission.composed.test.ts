import { readFile, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { createInstalledMachineRpcRelay } from '@/daemon/testkit/installedMachineRpcRelay.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { registerMachineMcpServersRpcHandlers } from './rpcHandlers.mcpServers';

// Real server socket registration/forwarding reads its own persistence boundary.
// The installed receiver retains actual Home signatures/currentness verification.
vi.mock('../../../../server/sources/storage/db', () => ({ db: { machine: {
  findFirst: async () => ({ revokedAt: null, replacedByMachineId: null }),
  findUnique: async () => ({ id: 'machine-1', kind: 'persistent', accountId: 'account-1', installationId: null }),
} } }));

const child = String.raw`
const fs = require('node:fs');
fs.writeFileSync(process.argv[1], 'started');
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {
    protocolVersion:request.params.protocolVersion, capabilities:{tools:{}},
    serverInfo:{name:'admitted-probe',version:'1'}
  } : {tools:[{name:'useful_owner_tool',inputSchema:{type:'object'}}]};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});
`;

describe('Machine MCP Test through Home relay and installed admission', () => {
  it('detects useful native configuration for the owner but discloses none to a member', async () => {
    const f = await createInstalledFilesystemMachineFixture();
    const env = createEnvKeyScope(['CODEX_HOME']);
    env.patch({ CODEX_HOME: f.directory });
    onTestFinished(() => env.restore());
    const configPath = join(f.directory, 'config.toml');
    await writeFile(configPath, '[mcp_servers.admitted_native]\ncommand = "native-config-only"\nargs = []\nenv = { PRIVATE_VALUE = "synthetic-private-value" }\n');
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    onTestFinished(() => runtime.dispose());
    await runtime.registry.activateContributionsOnDemand((runtime.registry.contributes.mcpDiscoverySources ?? []).flatMap(source =>
      source.pluginId ? [{ pluginId: source.pluginId, family: 'mcp.discoverySources' as const, localId: source.definition.id }] : []));
    registerMachineMcpServersRpcHandlers({ rpcHandlerManager: f.rpcHandlerManager, deps: {
      hostHomeServerIdentityId: f.homeServerIdentityId, serverHttpBaseUrl: f.serverHttpBaseUrl,
      env: { CODEX_HOME: f.directory },
    } });
    let nativeReads = 0;
    // The actual native filesystem boundary is observed; discovery, plugin
    // admission and Home authority verification remain production logic.
    const readNativeFile = fs.readFileSync;
    // Codex's actual config reader uses synchronous builtin IO. Synchronize the
    // builtin named export too for the admitted native plugin loader.
    const readBoundary = vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      const bytes = readNativeFile(...args);
      if (args[0] === configPath) {
        nativeReads++;
      }
      return bytes;
    });
    syncBuiltinESMExports();
    onTestFinished(() => { readBoundary.mockRestore(); syncBuiltinESMExports(); });
    const relay = await createInstalledMachineRpcRelay({ manager: f.rpcHandlerManager,
      machineId: f.machineId, transportOwnerAccountId: 'account-1', methods: [RPC_METHODS.DAEMON_MCP_SERVERS_DETECT] });
    const invoke = (actorAccountId = 'requester') => relay.invoke(RPC_METHODS.DAEMON_MCP_SERVERS_DETECT,
      { machineId: f.machineId, providers: ['codex'] },
      { callerAuthority: 'present_user', machineAdmission: { actorAccountId, custodianAccountId: 'requester',
        machineId: f.machineId, installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' } });
    try {
      const positive = await invoke();
      expect(positive).toMatchObject({ ok: true, servers: expect.arrayContaining([
        expect.objectContaining({ name: 'admitted_native', envKeys: ['PRIVATE_VALUE'] }),
      ]) });
      expect(JSON.stringify(positive)).not.toContain('synthetic-private-value');
      expect(nativeReads).toBeGreaterThan(0);
      const readsAfterPositive = nativeReads;
      await expect(invoke('member')).resolves.toMatchObject({ code: 'agent_isolation_unavailable' });
      expect(nativeReads).toBe(readsAfterPositive);
    } finally { await relay.close(); }
  });

  it.each(['present_user', 'account_automation'] as const)(
    'preserves useful %s probes and refuses a member before the actual child', async callerAuthority => {
      const f = await createInstalledFilesystemMachineFixture();
      const marker = join(f.directory, 'mcp-probe-started');
      let credentialReads = 0;
      registerMachineMcpServersRpcHandlers({ rpcHandlerManager: f.rpcHandlerManager, deps: {
        hostHomeServerIdentityId: f.homeServerIdentityId, serverHttpBaseUrl: f.serverHttpBaseUrl,
        env: { PATH: process.env.PATH },
        // The admitted fixture's original credentials are the persistent-file
        // boundary result. No internal catalog/material/launch owner is mocked.
        readCredentials: async () => {
          credentialReads++;
          return f.bootstrap.credentials;
        },
      } });
      const relay = await createInstalledMachineRpcRelay({ manager: f.rpcHandlerManager,
        machineId: f.machineId, transportOwnerAccountId: 'account-1', methods: [RPC_METHODS.DAEMON_MCP_SERVERS_TEST] });
      const invoke = (actorAccountId = 'requester', role: 'use' | 'manage' = 'manage') => relay.invoke(
        RPC_METHODS.DAEMON_MCP_SERVERS_TEST, { t: 'draft', machineId: f.machineId, directory: f.directory,
          binding: null, server: { id: 'probe', name: 'probe', transport: 'stdio',
            stdio: { command: process.execPath, args: ['-e', child, marker] }, env: {}, createdAt: 1, updatedAt: 1 } },
        { callerAuthority, machineAdmission: { actorAccountId, custodianAccountId: 'requester',
          machineId: f.machineId, installationId: f.installation.installationId, role, encryptionMode: 'plain' } });
      try {
        await expect(invoke()).resolves.toMatchObject({ ok: true, toolNamesSample: ['useful_owner_tool'] });
        expect(await readFile(marker, 'utf8')).toBe('started');
        await writeFile(marker, 'settled-before-next-probe');
        const readsAfterPositive = credentialReads;
        for (const role of ['use', 'manage'] as const) {
          await expect(invoke('member', role)).resolves.toMatchObject({ code: 'agent_isolation_unavailable' });
        }
        expect(credentialReads).toBe(readsAfterPositive);
        expect(await readFile(marker, 'utf8')).toBe('settled-before-next-probe');
        expect(f.admissionChecks()).toBeGreaterThan(0);
      } finally { await relay.close(); }
    });
});
