import axios from 'axios';
import * as fs from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { encodeTerminalStreamBytes } from '@happier-dev/protocol/terminal/stream';

import { createHappierMcpServer } from './createHappierMcpServer';
import {
  hasProjectComputeConfigurationForSession,
  MAX_PROJECT_MANIFEST_BYTES,
  resetProjectComputeToolExposureCachesForTests,
} from './server/projectComputeToolExposure';
import * as actionToolCatalog from '@/agent/tools/happierTools/actionToolCatalog';
import { createSessionDaemonAuthorityFixture } from './runtime/sessionDaemonAuthority.testkit';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import {
  readProjectAccountRows,
  withdrawActiveProjectAccountRowsSnapshot,
} from '@/workspaces/projectAccountRows';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

const tempDirs: string[] = [];

afterEach(async () => {
  withdrawActiveProjectAccountRowsSnapshot();
  resetProjectComputeToolExposureCachesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFixtureRetainedAgent() {
  return createAgentSessionRunnerFactoryBinding({
    v: 1,
    pluginId: 'acme.plugin',
    pluginVersion: '1.2.3',
    agentId: 'acme-agent',
    localAgentId: 'acme-agent',
    sourceCustody: { kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
    locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    normalizedModulePath: '/immutable/acme/runtime.mjs',
    loadMode: 'immutable-js',
  });
}

describe('MCP project compute ergonomics (lazy workspace hydration & conditional tool exposure)', () => {
  it('exposes zero extra compute tools in tools/list on an unconfigured single-machine session', async () => {
    const dir = await makeTempDir('happier-mcp-unconfigured-');
    const serverHttpBaseUrl = 'https://unconfigured-mcp.test';
    const runtime = createHappierMcpServer({
      sessionId: 'session-unconfigured',
      getServerBinding: () => ({ serverId: 'home-1', serverUrl: serverHttpBaseUrl }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-unconfigured', encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-1', path: dir }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: dir }),
      getServerFeaturesSnapshot: () => ({
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    }, {
      happierToolsEnabled: true,
      credentials: { token: 'tok', encryption: null },
      pluginToolCatalog: [],
    });

    const client = new Client({ name: 'test-unconfigured', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(st);
      await client.connect(ct);
      const { tools } = await client.listTools();
      const names = tools.map(tool => tool.name);
      expect(names).not.toContain('projects_script_run');
      expect(names).not.toContain('projects_compute_exec');
      expect(names).not.toContain('action_operations_get');
      expect(names).not.toContain('projects_execution_output_read');
    } finally {
      await client.close();
      await runtime.mcp.close();
    }
  });

  it('starts before projectAccountRows hydrates with a local profile serverId, drops required workspace after hydration, and executes projects_compute_exec omitting workspace', async () => {
    const dir = await makeTempDir('happier-mcp-cold-hydrate-');
    const envScope = createEnvKeyScope(['HAPPIER_ACTIVE_SERVER_ID']);
    envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: 'stack_qa__id_default' });
    reloadConfiguration();

    const canonicalServerId = 'srv_canonical_home_123';
    const profileServerId = 'stack_qa__id_default';
    const serverHttpBaseUrl = 'https://cold-hydrate-mcp.test';
    const credentials = { token: 'cold-hydrate-token', encryption: null };
    const policy = createDefaultWorkspaceContentPolicyV1();

    const primaryRef = {
      id: 'ws-primary',
      serverId: canonicalServerId,
      machineId: 'machine-primary',
      rootPath: dir,
      createdAtMs: 1,
      projectKey: 'proj-1',
    };
    const workerRef = {
      id: 'ws-worker',
      serverId: canonicalServerId,
      machineId: 'machine-worker',
      rootPath: '/worker/repo',
      createdAtMs: 2,
      projectKey: 'proj-1',
    };
    const relationship = {
      v: 1,
      relationshipId: 'rel-worker-1',
      controllerMachineId: 'machine-primary',
      alphaWorkspaceRefId: 'ws-primary',
      betaWorkspaceRefId: 'ws-worker',
      mode: 'keep_synced',
      contentPolicy: policy,
      enabled: true,
      createdAtMs: 3,
      updatedAtMs: 3,
    };
    const rows = [
      { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: primaryRef.id }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: primaryRef.id }, value: primaryRef } } },
      { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: workerRef.id }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: workerRef.id }, value: workerRef } } },
      { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { v: 1, relationships: [relationship] } } } },
    ];

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      throw new Error(`Unexpected GET ${String(url)}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => (
      projectAccountRowsReadHttpResponse(rows, String(url), body)
    ));

    const settings = {
      getActionsSettings: () => normalizeActionsSettingsV1({
        v: 1,
        approvalWaivedSurfaces: { 'projects.compute.exec': ['agent'] },
      }),
      getAccountSettings: () => null,
    };

    const daemonOperations: Array<{ actionId: string; input: unknown }> = [];
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'session-cold',
      retainedAgent: createFixtureRetainedAgent(),
      execute: async (operation) => {
        daemonOperations.push({ actionId: operation.actionId, input: operation.input });
        if (operation.actionId === 'projects.compute.exec') {
          return {
            ok: true,
            result: {
              operation: {
                version: 1,
                operationId: 'op-cold-1',
                revision: 1,
                actionId: 'projects.compute.exec',
                state: 'accepted',
                scope: { accountId: 'acct-1', machineId: 'machine-primary' },
                title: 'Run command',
                createdAt: 1000,
                domainRef: {
                  kind: 'projectCommand',
                  purpose: 'exec',
                  serverId: canonicalServerId,
                  machineId: 'machine-primary',
                  workspaceRefId: 'ws-primary',
                  cwd: `${dir}/subdir`,
                },
                cancellation: 'supported',
              },
            },
          };
        }
        throw new Error(`Unexpected daemon action: ${operation.actionId}`);
      },
    });

    // Start MCP server BEFORE projectAccountRows hydrates, and without serverIdentityId in features!
    const runtime = createHappierMcpServer({
      sessionId: 'session-cold',
      getServerBinding: () => ({ serverId: profileServerId, serverUrl: serverHttpBaseUrl }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-cold', encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-primary', path: dir }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-primary', path: dir }),
      getPermissionMode: () => 'yolo',
      getActiveTurnPermissionWitness: () => ({
        turnId: 'turn-1',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getActiveTurnAdmissionWitness: () => ({
        inputId: 'input-1',
        turnId: 'turn-1',
        userMessageSeq: 1,
        userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getServerFeaturesSnapshot: () => ({
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    }, {
      happierToolsEnabled: true,
      credentials,
      actionsSettingsProvider: settings,
      pluginToolCatalog: [],
    });

    const client = new Client({ name: 'test-cold-hydrate', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(st);
      await client.connect(ct);

      // Before hydration: no compute tools exposed yet.
      const beforeTools = (await client.listTools()).tools;
      expect(beforeTools.map(tool => tool.name)).not.toContain('projects_compute_exec');

      // Hydrate projectAccountRows AFTER server startup!
      await readProjectAccountRows({
        credentials,
        serverId: profileServerId,
        publication: 'installed',
      });

      // After hydration: compute tools are exposed AND workspace is omitted from required!
      const afterTools = (await client.listTools()).tools;
      const computeExecTool = afterTools.find(tool => tool.name === 'projects_compute_exec');
      expect(computeExecTool).toBeDefined();
      expect((computeExecTool!.inputSchema as { required?: string[] }).required ?? []).not.toContain('workspace');
      expect(afterTools.map(tool => tool.name)).toContain('projects_script_run');
      expect(afterTools.map(tool => tool.name)).toContain('action_operations_get');
      expect(afterTools.map(tool => tool.name)).toContain('projects_execution_output_read');

      // Execute projects_compute_exec omitting `workspace` and passing relative `cwd: 'subdir'`!
      const callResult = await client.callTool({
        name: 'projects_compute_exec',
        arguments: { executable: 'pnpm', argv: ['test'], cwd: 'subdir', choice: { kind: 'primary' } },
      });
      expect(callResult.isError, JSON.stringify(callResult)).toBe(false);
      expect(daemonOperations).toContainEqual(expect.objectContaining({
        actionId: 'projects.compute.exec',
        input: expect.objectContaining({
          workspace: {
            serverId: canonicalServerId,
            workspaceId: 'ws-primary',
            machineId: 'machine-primary',
            rootPath: dir,
          },
          cwd: `${dir}/subdir`,
          executable: 'pnpm',
          argv: ['test'],
        }),
      }));
    } finally {
      await client.close();
      await runtime.mcp.close();
      await daemon.close();
      envScope.restore();
      reloadConfiguration();
    }
  });

  it('directly exposes compute tools for portable-script projects and includes decoded UTF-8 text on projects_execution_output_read', async () => {
    const dir = await makeTempDir('happier-mcp-portable-');
    await mkdir(join(dir, '.happier'), { recursive: true });
    await writeFile(join(dir, '.happier', 'project.json'), JSON.stringify({
      version: 1,
      scripts: {
        'qa-witness': { source: { kind: 'command', command: 'echo ok' }, execution: 'portable' },
      },
    }), 'utf8');

    const serverId = 'srv_portable_1';
    const serverHttpBaseUrl = 'https://portable-mcp.test';
    const credentials = { token: 'portable-token', encryption: null };
    const outBytes = Buffer.from('hello-utf8-output\n', 'utf8');

    const settings = {
      getActionsSettings: () => normalizeActionsSettingsV1({
        v: 1,
        approvalWaivedSurfaces: { 'projects.script.run': ['agent'] },
      }),
      getAccountSettings: () => null,
    };

    const daemonOperations: Array<{ actionId: string; input: unknown }> = [];
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'session-portable',
      retainedAgent: createFixtureRetainedAgent(),
      execute: async (operation) => {
        daemonOperations.push({ actionId: operation.actionId, input: operation.input });
        if (operation.actionId === 'projects.script.run') {
          return {
            ok: true,
            result: {
              operation: {
                version: 1,
                operationId: 'op-script-1',
                revision: 1,
                actionId: 'projects.script.run',
                state: 'accepted',
                scope: { accountId: 'acct-1', machineId: 'machine-1' },
                title: 'Run qa-witness',
                createdAt: 1000,
                domainRef: {
                  kind: 'projectCommand',
                  purpose: 'script',
                  serverId,
                  machineId: 'machine-1',
                  workspaceRefId: 'ws-portable',
                  cwd: dir,
                },
                cancellation: 'supported',
              },
            },
          };
        }
        if (operation.actionId === 'projects.execution.output.read') {
          return {
            ok: true,
            result: {
              terminalId: 'term-portable-1',
              frames: [{
                t: 'bytes',
                terminalId: 'term-portable-1',
                seq: 0,
                byteOffset: 0,
                byteLength: outBytes.byteLength,
                encoding: 'base64',
                data: encodeTerminalStreamBytes(outBytes),
              }],
              nextByteOffset: outBytes.byteLength,
              availableByteOffset: outBytes.byteLength,
              droppedBeforeByteOffset: 0,
              done: true,
            },
          };
        }
        throw new Error(`Unexpected daemon action: ${operation.actionId}`);
      },
    });

    const runtime = createHappierMcpServer({
      sessionId: 'session-portable',
      getServerBinding: () => ({ serverId, serverUrl: serverHttpBaseUrl }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-portable', encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-1', path: dir, workspaceId: 'ws-portable' }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: dir }),
      getPermissionMode: () => 'yolo',
      getActiveTurnPermissionWitness: () => ({
        turnId: 'turn-1',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getActiveTurnAdmissionWitness: () => ({
        inputId: 'input-1',
        turnId: 'turn-1',
        userMessageSeq: 1,
        userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getServerFeaturesSnapshot: () => ({
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    }, {
      happierToolsEnabled: true,
      credentials,
      actionsSettingsProvider: settings,
      pluginToolCatalog: [],
    });

    const client = new Client({ name: 'test-portable', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(st);
      await client.connect(ct);

      const { tools } = await client.listTools();
      const names = tools.map(tool => tool.name);
      expect(names).toContain('projects_script_run');
      expect(names).toContain('projects_compute_exec');
      expect(names).toContain('action_operations_get');
      expect(names).toContain('projects_execution_output_read');

      // Execute projects_script_run omitting workspace!
      const scriptRes = await client.callTool({
        name: 'projects_script_run',
        arguments: { selection: { kind: 'named', name: 'qa-witness' } },
      });
      expect(scriptRes.isError, JSON.stringify(scriptRes)).toBe(false);
      expect(daemonOperations).toContainEqual(expect.objectContaining({
        actionId: 'projects.script.run',
        input: expect.objectContaining({
          workspace: {
            serverId,
            workspaceId: 'ws-portable',
            machineId: 'machine-1',
            rootPath: dir,
          },
          selection: { kind: 'named', name: 'qa-witness' },
        }),
      }));

      // Execute projects_execution_output_read and verify decoded UTF-8 `text` alongside base64 `frames`!
      const readRes = await client.callTool({
        name: 'projects_execution_output_read',
        arguments: { serverId, machineId: 'machine-1', operationId: 'op-script-1', byteOffset: 0 },
      });
      expect(readRes.isError, JSON.stringify(readRes)).toBe(false);
      const textBlock = (readRes.content as Array<{ type: string; text?: string }>).find(item => item.type === 'text')!.text!;
      const parsed = JSON.parse(textBlock) as { text?: string; frames?: unknown[] };
      expect(parsed.text).toBe('hello-utf8-output\n');
      expect(Array.isArray(parsed.frames)).toBe(true);
    } finally {
      await client.close();
      await runtime.mcp.close();
      await daemon.close();
    }
  });

  it('H1: rejects symlinked and oversized .happier/project.json manifests without reading them, and caches negative probes & tool catalog builds', async () => {
    // 1. Symlinked .happier/project.json fails closed without readFileSync.
    const symlinkFileRoot = await makeTempDir('happier-mcp-symlink-file-');
    const outsideDir = await makeTempDir('happier-mcp-outside-');
    const outsideManifest = join(outsideDir, 'secret-project.json');
    await writeFile(outsideManifest, JSON.stringify({
      version: 1,
      scripts: { build: { source: { kind: 'command', command: 'echo ok' }, execution: 'portable' } },
    }), 'utf8');
    await mkdir(join(symlinkFileRoot, '.happier'), { recursive: true });
    await symlink(outsideManifest, join(symlinkFileRoot, '.happier', 'project.json'));

    const readSpy = vi.spyOn(fs, 'readFileSync');
    expect(hasProjectComputeConfigurationForSession({ sessionRootPath: symlinkFileRoot })).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();

    // 2. Symlinked .happier directory fails closed without readFileSync.
    const symlinkDirRoot = await makeTempDir('happier-mcp-symlink-dir-');
    const externalHappierDir = join(outsideDir, 'external-happier');
    await mkdir(externalHappierDir, { recursive: true });
    await writeFile(join(externalHappierDir, 'project.json'), JSON.stringify({
      version: 1,
      scripts: { build: { source: { kind: 'command', command: 'echo ok' }, execution: 'portable' } },
    }), 'utf8');
    await symlink(externalHappierDir, join(symlinkDirRoot, '.happier'));

    readSpy.mockClear();
    expect(hasProjectComputeConfigurationForSession({ sessionRootPath: symlinkDirRoot })).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();

    // 3. Oversized manifest (> MAX_PROJECT_MANIFEST_BYTES) fails closed without readFileSync.
    const hugeRoot = await makeTempDir('happier-mcp-huge-');
    await mkdir(join(hugeRoot, '.happier'), { recursive: true });
    await writeFile(join(hugeRoot, '.happier', 'project.json'), ' '.repeat(MAX_PROJECT_MANIFEST_BYTES + 1024), 'utf8');
    readSpy.mockClear();
    expect(hasProjectComputeConfigurationForSession({ sessionRootPath: hugeRoot })).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();

    // 4. Cost contract: repeated tools/list + tools/call on an unconfigured session perform <= 1 manifest stat and 1 catalog build.
    const unconfiguredRoot = await makeTempDir('happier-mcp-cost-');
    resetProjectComputeToolExposureCachesForTests();
    const statSpy = vi.spyOn(fs, 'statSync');
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    const catalogSpy = vi.spyOn(actionToolCatalog, 'createActionToolCatalog');
    const nameMapSpy = vi.spyOn(actionToolCatalog, 'createActionToolNameToIdMap');

    const runtime = createHappierMcpServer({
      sessionId: 'session-cost',
      getServerBinding: () => ({ serverId: 'home-1', serverUrl: 'https://cost-mcp.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-cost', encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-1', path: unconfiguredRoot }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: unconfiguredRoot }),
      getServerFeaturesSnapshot: () => ({
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    }, {
      happierToolsEnabled: true,
      credentials: { token: 'tok', encryption: null },
      pluginToolCatalog: [],
    });

    const client = new Client({ name: 'test-cost', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(st);
      await client.connect(ct);
      await client.listTools();
      await client.listTools();
      await client.listTools();
      await client.callTool({ name: 'action_spec_search', arguments: { query: 'session' } });
      await client.callTool({ name: 'action_spec_search', arguments: { query: 'project' } });

      const manifestStatCalls = [...statSpy.mock.calls, ...lstatSpy.mock.calls]
        .filter(([p]) => String(p).startsWith(unconfiguredRoot));
      expect(manifestStatCalls.length).toBeLessThanOrEqual(1);
      expect(catalogSpy.mock.calls.length).toBeLessThanOrEqual(1);
      expect(nameMapSpy.mock.calls.length).toBe(0);
    } finally {
      await client.close();
      await runtime.mcp.close();
    }
  });

  it('H2 + H3 + M1: diff-based syncDynamicTools avoids notification storms & unchanged-tool churn, rejects out-of-root cwd pre-approval, and isolates cross-Home worker relationships', async () => {
    const dir = await makeTempDir('happier-mcp-h2-');
    const envScope = createEnvKeyScope(['HAPPIER_ACTIVE_SERVER_ID']);
    envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: 'stack_h2__id_default' });
    reloadConfiguration();

    const canonicalServerId = 'srv_h2_home';
    const otherServerId = 'srv_other_home';
    const profileServerId = 'stack_h2__id_default';
    const credentials = { token: 'h2-token', encryption: null };
    const policy = createDefaultWorkspaceContentPolicyV1();

    // M1: Enabled relationship on a DIFFERENT Home with same workspaceId must NOT enable compute tools.
    expect(hasProjectComputeConfigurationForSession({
      sessionRootPath: dir,
      sessionWorkspace: { serverId: canonicalServerId, workspaceId: 'ws-shared', machineId: 'm1', rootPath: dir },
      projectAccountRows: {
        workspaceRefs: [
          { id: 'ws-shared', serverId: otherServerId, machineId: 'm1', rootPath: dir, createdAtMs: 1, projectKey: 'p1' },
          { id: 'ws-worker-other', serverId: otherServerId, machineId: 'm2', rootPath: '/w', createdAtMs: 2, projectKey: 'p1' },
        ],
        relationships: [{
          v: 1, relationshipId: 'rel-other', controllerMachineId: 'm1',
          alphaWorkspaceRefId: 'ws-shared', betaWorkspaceRefId: 'ws-worker-other',
          mode: 'keep_synced', contentPolicy: policy, enabled: true, createdAtMs: 3, updatedAtMs: 3,
        }],
      },
    })).toBe(false);

    const primaryRef = { id: 'ws-primary', serverId: canonicalServerId, machineId: 'machine-primary', rootPath: dir, createdAtMs: 1, projectKey: 'proj-1' };
    const workerRef = { id: 'ws-worker', serverId: canonicalServerId, machineId: 'machine-worker', rootPath: '/worker/repo', createdAtMs: 2, projectKey: 'proj-1' };
    const relationship = {
      v: 1, relationshipId: 'rel-1', controllerMachineId: 'machine-primary',
      alphaWorkspaceRefId: 'ws-primary', betaWorkspaceRefId: 'ws-worker',
      mode: 'keep_synced', contentPolicy: policy, enabled: true, createdAtMs: 3, updatedAtMs: 3,
    };
    const rows = [
      { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: primaryRef.id }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: primaryRef.id }, value: primaryRef } } },
      { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: workerRef.id }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId: canonicalServerId, id: workerRef.id }, value: workerRef } } },
      { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { v: 1, relationships: [relationship] } } } },
    ];
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => (
      projectAccountRowsReadHttpResponse(rows, String(url), body)
    ));

    const daemonOperations: unknown[] = [];
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'session-h2',
      retainedAgent: createFixtureRetainedAgent(),
      execute: async (operation) => {
        daemonOperations.push(operation);
        return { ok: true, result: { ok: true } };
      },
    });

    const runtime = createHappierMcpServer({
      sessionId: 'session-h2',
      getServerBinding: () => ({ serverId: profileServerId, serverUrl: 'https://h2-mcp.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-h2', encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-primary', path: dir }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-primary', path: dir }),
      getPermissionMode: () => 'yolo',
      getActiveTurnPermissionWitness: () => ({
        turnId: 'turn-1',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getActiveTurnAdmissionWitness: () => ({
        inputId: 'input-1', turnId: 'turn-1', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
      getServerFeaturesSnapshot: () => ({
        status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    }, {
      happierToolsEnabled: true,
      credentials,
      actionsSettingsProvider: {
        getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'projects.compute.exec': ['agent'] } }),
        getAccountSettings: () => null,
      },
      pluginToolCatalog: [],
    });

    const listChangedNotifications: unknown[] = [];
    const client = new Client({ name: 'test-h2', version: '1' });
    client.setNotificationHandler(ToolListChangedNotificationSchema, (notification) => {
      listChangedNotifications.push(notification);
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(st);
      await client.connect(ct);

      const initialTools = (await client.listTools()).tools;
      expect(initialTools.map(t => t.name)).not.toContain('projects_compute_exec');

      // Spy on registerTool after initial registration to prove zero churn on unchanged tools!
      const registerToolSpy = vi.spyOn(runtime.mcp, 'registerTool');

      // Hydrate projectAccountRows and call tools/list.
      await readProjectAccountRows({ credentials, serverId: profileServerId, publication: 'installed' });
      const hydratedTools = (await client.listTools()).tools;
      expect(hydratedTools.map(t => t.name)).toContain('projects_compute_exec');

      // H2: 0 notification storms when triggered inside tools/list, and ONLY the newly added tools registered (never all 20+ unchanged tools!).
      expect(listChangedNotifications).toHaveLength(0);
      const newlyRegisteredNames = (registerToolSpy.mock.calls as unknown as ReadonlyArray<readonly [string, ...unknown[]]>)
        .map(([name]) => name)
        .sort();
      expect(newlyRegisteredNames).toEqual([
        'action_operations_get',
        'projects_compute_exec',
        'projects_execution_output_read',
        'projects_script_run',
      ]);

      // H3: Calling projects_compute_exec with out-of-root cwd fails closed pre-approval!
      for (const badCwd of ['../secret', '/etc/passwd']) {
        const res = await client.callTool({
          name: 'projects_compute_exec',
          arguments: { executable: 'pwd', argv: [], cwd: badCwd, choice: { kind: 'primary' } },
        });
        expect(res.isError, badCwd).toBe(true);
        const text = (res.content as Array<{ type: string; text?: string }>).find(c => c.type === 'text')?.text ?? '';
        expect(text, badCwd).toContain('outside_root');
      }
      expect(daemonOperations).toEqual([]);

      // H2: When dynamic sync triggers outside beforeListTools (e.g., on tools/call after projectAccountRows withdrawal),
      // it emits at most 1 coalesced notifications/tools/list_changed (never 2 * N).
      withdrawActiveProjectAccountRowsSnapshot();
      await client.callTool({ name: 'action_spec_search', arguments: { query: 'session' } });
      expect(listChangedNotifications.length).toBeLessThanOrEqual(1);
    } finally {
      await client.close();
      await runtime.mcp.close();
      await daemon.close();
      envScope.restore();
      reloadConfiguration();
    }
  });
});
