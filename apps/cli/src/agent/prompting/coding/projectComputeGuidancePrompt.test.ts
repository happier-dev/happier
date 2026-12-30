import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatProjectComputeAgentGuidanceV1 } from '@happier-dev/protocol/workspaces/projectAgentGuidanceV1';
import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1, WorkspaceExecutionConfigReadRequestV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import type { DaemonAgentRuntimeTurnContributionsBridge } from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { saveHttpHomeIdentityId, type StoredCredentials } from '@/persistence';
import { addServerProfile } from '@/server/serverProfiles';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createAccountEncryptionCurrentnessFixture, createApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { resolveEffectiveCodingPromptPlan } from './resolveEffectiveCodingPrompt';
import { resolveSessionProjectComputeGuidance } from './resolveProjectComputeGuidance';
import { createSessionProjectPromptStackPreparation } from './sessionProjectPromptStack';
import { createSessionPromptPlanResolver } from './sessionPromptPlan';
import { resolveCodingToolDeliveryBlocks } from './toolDeliveryPromptRegistry';

const workspace = {
  serverId: 'home-1',
  workspaceId: 'ws-1',
  machineId: 'laptop-1',
  rootPath: '/repo',
} as const;

function makePlainCredentials(token = 'test-plain-token'): StoredCredentials {
  return {
    token,
    encryption: null,
  } as unknown as StoredCredentials;
}

// Only the prompt contribution request crosses the daemon boundary in these cases.
const daemonBridge: DaemonAgentRuntimeTurnContributionsBridge = {
  resolvePrompt: async () => ({ kind: 'prompt', promptAssetBlocks: [], toolPromptContributions: [] }),
  resolveAgentComposition: async () => { throw new Error('Unexpected composition request'); },
  resolveComposerReference: async () => { throw new Error('Unexpected reference request'); },
  resolveComposerAttachment: async () => { throw new Error('Unexpected attachment request'); },
  afterComposerAttachmentMessageAccepted: async () => { throw new Error('Unexpected attachment acceptance'); },
  transformAgentContext: async () => { throw new Error('Unexpected context transform'); },
  transformSessionInput: async () => { throw new Error('Unexpected input transform'); },
  transformAgentRequest: async () => { throw new Error('Unexpected request transform'); },
};

afterEach(() => {
  withdrawActiveProjectAccountRowsSnapshot();
});

async function withStubHttpServer<T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral HTTP server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('project compute guidance coding prompt injection', () => {
  it.each(['native_mcp', 'native_extension', 'shell_bridge'] as const)(
    'injects the canonical project compute guidance block through %s when workers or portable scripts are configured',
    async (toolDelivery) => {
      const guidanceInput = {
        workspace,
        portableScripts: [{ name: 'test', description: 'Run unit tests' }],
        workerPreferences: {
          enabled: true,
          allowAdHoc: true,
          destinationLabel: 'nl1-worker',
        },
      } as const;
      const expected = formatProjectComputeAgentGuidanceV1(guidanceInput);
      expect(expected).not.toBeNull();

      const plan = await resolveEffectiveCodingPromptPlan({
        toolDelivery,
        settings: {},
        profileId: null,
        memoryRecallGuidanceEnabled: false,
        toolDeliverySessionId: 'session-1',
        toolDeliveryDirectory: '/repo',
        projectComputeGuidance: guidanceInput,
      });

      expect(plan.plan.blocks.some((block) => block.id === 'tool_delivery.project_compute_guidance')).toBe(true);
      expect(plan.text).toContain(expected!.promptBlock);
    },
  );

  it.each(['native_mcp', 'native_extension', 'shell_bridge'] as const)(
    'adds zero extra lines through %s when the checkout is unconfigured (no portable scripts and workers disabled)',
    async (toolDelivery) => {
      const baseline = await resolveEffectiveCodingPromptPlan({
        toolDelivery,
        settings: {},
        profileId: null,
        memoryRecallGuidanceEnabled: false,
        toolDeliverySessionId: 'session-1',
        toolDeliveryDirectory: '/repo',
      });
      const unconfigured = await resolveEffectiveCodingPromptPlan({
        toolDelivery,
        settings: {},
        profileId: null,
        memoryRecallGuidanceEnabled: false,
        toolDeliverySessionId: 'session-1',
        toolDeliveryDirectory: '/repo',
        projectComputeGuidance: {
          workspace,
          portableScripts: [],
          workerPreferences: { enabled: false, allowAdHoc: false },
        },
      });

      expect(unconfigured.plan.blocks.some((block) => block.id === 'tool_delivery.project_compute_guidance')).toBe(false);
      expect(unconfigured.text).toBe(baseline.text);
    },
  );

  it('tells an Agent that works on a server folder from this computer where the Project is', () => {
    const serverFolder = { v: 2, kind: 'managed', serverId: 'home-1', workspaceId: 'ws-1', managedId: 'managed-1',
      controller: { machineId: 'laptop-1', installationId: 'installation-1' }, rootPath: '/home/dev/site' } as const;
    const read = (agent: 'controller' | 'workspace') => resolveCodingToolDeliveryBlocks({
      delivery: 'native_mcp', sessionId: 'session-1', directory: '/own/session-directory',
      sessionMetadata: { sessionCreationCorrespondenceV1: {
        v: 1, sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'server-folder' }),
        recipe: {
          execution: { machineId: 'laptop-1', directory: { kind: 'path', path: '/home/dev/site' } },
          organization: { folderId: null, tagIds: [] }, inPlaceWorkspace: { ...serverFolder, agent },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
          configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
          terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
        },
      } },
    }).find(block => block.id === 'tool_delivery.server_folder')?.text;
    expect(read('controller')).toContain('/home/dev/site');
    expect(read('controller')).toContain('workspace.files.exec');
    expect(read('workspace')).toBeUndefined();
  });

  it('omits compute guidance when Happier tools are disabled on the session', () => {
    const blocks = resolveCodingToolDeliveryBlocks({
      delivery: 'native_mcp',
      sessionId: 'session-1',
      directory: '/repo',
      sessionMetadata: { mcpSelectionV1: { happierToolsEnabled: false } },
      projectComputeGuidance: {
        workspace,
        portableScripts: [{ name: 'test' }],
        workerPreferences: { enabled: true, allowAdHoc: true, destinationLabel: 'nl1' },
      },
    });
    expect(blocks).toEqual([]);
  });

  it('collects portable scripts from a checkout manifest and returns null when unconfigured', async () => {
    const emptyDir = await createTempDir('compute-guidance-empty-');
    const configuredDir = await createTempDir('compute-guidance-configured-');
    try {
      expect(await resolveSessionProjectComputeGuidance({
        directory: emptyDir,
        serverId: 'home-1',
        machineId: 'laptop-1',
      })).toBeNull();

      await mkdir(join(configuredDir, '.happier'), { recursive: true });
      await writeFile(join(configuredDir, '.happier', 'project.json'), JSON.stringify({
        version: 1,
        scripts: {
          test: { source: { kind: 'command', command: 'pnpm test' }, execution: 'portable' },
          lint: { source: { kind: 'command', command: 'pnpm lint' }, execution: 'primary' },
        },
      }));

      const collected = await resolveSessionProjectComputeGuidance({
        directory: configuredDir,
        serverId: 'home-1',
        machineId: 'laptop-1',
        workspaceRef: {
          id: 'ws-1',
          serverId: 'home-1',
          machineId: 'laptop-1',
          rootPath: configuredDir,
          createdAtMs: 1,
          label: null,
          lastOpenedAtMs: null,
        },
      });
      expect(collected).toEqual({
        workspace: {
          serverId: 'home-1',
          workspaceId: 'ws-1',
          machineId: 'laptop-1',
          rootPath: configuredDir,
        },
        portableScripts: [{ name: 'test' }],
        workerPreferences: { enabled: false, allowAdHoc: false },
      });
    } finally {
      await removeTempDir(emptyDir);
      await removeTempDir(configuredDir);
    }
  });

  it('reads worker preferences from Home when available and settles promptly on Home timeout, failure, or abort', async () => {
    const emptyDir = await createTempDir('compute-guidance-home-');
    try {
      // 1. Successful Home read
      await withStubHttpServer((req, res) => {
        if (req.url === '/v1/account/encryption/currentness') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(createAccountEncryptionCurrentnessFixture()));
          return;
        }
        if (req.url === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            status: 'present',
            revision: 2,
            content: {
              t: 'plain',
              v: {
                enabled: true,
                destination: { kind: 'machine', machineId: 'nl1-worker' },
                unavailable: 'ask',
                allowAdHoc: true,
                scriptOverrides: {},
                services: {},
              },
            },
          }));
          return;
        }
        res.writeHead(404).end();
      }, async (baseUrl) => {
        const result = await runWithServerHttpBaseUrl(baseUrl, () => resolveSessionProjectComputeGuidance({
          directory: emptyDir,
          serverId: 'home-1',
          machineId: 'laptop-1',
          workspaceId: 'ws-1',
          credentials: makePlainCredentials('token-ok'),
          timeoutMs: 2_000,
        }));
        expect(result).toEqual({
          workspace: {
            serverId: 'home-1',
            workspaceId: 'ws-1',
            machineId: 'laptop-1',
            rootPath: emptyDir,
          },
          portableScripts: [],
          workerPreferences: {
            enabled: true,
            allowAdHoc: true,
            destinationLabel: 'nl1-worker',
            unavailable: 'ask',
          },
        });
      });

      // 2. Hung Home endpoint settles promptly on timeout without throwing or hanging
      await withStubHttpServer((_req, _res) => {
        // Intentionally hang without responding.
      }, async (baseUrl) => {
        const startedAt = Date.now();
        const result = await runWithServerHttpBaseUrl(baseUrl, () => resolveSessionProjectComputeGuidance({
          directory: emptyDir,
          serverId: 'home-1',
          machineId: 'laptop-1',
          workspaceId: 'ws-1',
          credentials: makePlainCredentials('token-hung'),
          timeoutMs: 60,
        }));
        expect(result).toBeNull();
        expect(Date.now() - startedAt).toBeLessThan(1_500);
      });

      // 3. Aborted signal resolves immediately as null without issuing network calls
      const aborted = new AbortController();
      aborted.abort();
      expect(await resolveSessionProjectComputeGuidance({
        directory: emptyDir,
        serverId: 'home-1',
        machineId: 'laptop-1',
        workspaceId: 'ws-1',
        credentials: makePlainCredentials('token-aborted'),
        signal: aborted.signal,
      })).toBeNull();
    } finally {
      await removeTempDir(emptyDir);
    }
  });

  it('includes admitted checkout compute guidance without reading Account content in the Session', async () => {
    const directory = await createTempDir('compute-guidance-admitted-');
    try {
      const admitted = { readAdmittedWorkerPreferences: async () => ({
        enabled: true, allowAdHoc: false, destinationLabel: 'machine-2',
      }) };
      const guidance = await resolveSessionProjectComputeGuidance({
        directory, serverId: 'home-1', machineId: 'laptop-1', workspaceId: 'admitted-checkout', ...admitted,
      });
      expect(guidance).toMatchObject({
        workspace: { workspaceId: 'admitted-checkout' },
        portableScripts: [],
        workerPreferences: { enabled: true, allowAdHoc: false, destinationLabel: 'machine-2' },
      });
    } finally {
      await removeTempDir(directory);
    }
  });

  it('integrates with createSessionPromptPlanResolver without blocking startup and omits guidance when tools are disabled', async () => {
    const dir = await createTempDir('compute-guidance-plan-');
    try {
      await mkdir(join(dir, '.happier'), { recursive: true });
      await writeFile(join(dir, '.happier', 'project.json'), JSON.stringify({
        version: 1,
        scripts: {
          test: { source: { kind: 'command', command: 'pnpm test' }, execution: 'portable' },
        },
      }));

      const makeResolver = (happierToolsEnabled: boolean) => createSessionPromptPlanResolver({
        opts: {} as never,
        session: {
          sessionId: 'session-plan-1',
          getMetadataSnapshot: () => ({
            ...(happierToolsEnabled ? {} : { mcpSelectionV1: { happierToolsEnabled: false } }),
          } as never),
          enqueueSessionEventCommitted: async () => undefined as never,
        },
        agentId: 'claude',
        machineId: 'laptop-1',
        directory: dir,
        serverId: 'home-1',
        memoryRecallGuidanceEnabled: false,
        readNativeSessionId: () => null,
        daemonBridge,
      });

      const enabledPrompt = await makeResolver(true)();
      expect(enabledPrompt).toContain('projects_script_run');
      expect(enabledPrompt).toContain('"test"');

      const disabledPrompt = await makeResolver(false)();
      expect(disabledPrompt).not.toContain('projects_script_run');
    } finally {
      await removeTempDir(dir);
    }
  });

  it.each(['checkout root', 'subfolder'] as const)('uses the admitted Project for a Session in the %s', async location => {
    const rootPath = await createTempDir('compute-guidance-checkout-');
    try {
      const subfolder = join(rootPath, 'package');
      for (const [directory, name] of [[rootPath, 'root-check'], [subfolder, 'subfolder-check']]) {
        await mkdir(join(directory, '.happier'), { recursive: true });
        await writeFile(join(directory, '.happier', 'project.json'), JSON.stringify({
          version: 1,
          scripts: { [name]: { source: { kind: 'command', command: 'pnpm test' }, execution: 'portable' } },
        }));
      }
      const suffix = location === 'subfolder' ? 'nested' : 'root';
      const profileUrl = `https://compute-${suffix}.example.test`;
      const profile = await addServerProfile({ name: `compute-${suffix}`, serverUrl: profileUrl, webappUrl: profileUrl });
      const ref = {
        serverId: `srv_compute_${suffix}`, id: 'checkout', machineId: 'laptop-1', rootPath,
        projectKey: 'compute-project', createdAtMs: 1, label: null, lastOpenedAtMs: null,
      };
      await saveHttpHomeIdentityId({ serverId: profile.id, serverUrl: profileUrl, homeServerIdentityId: ref.serverId });
      expect(profile.id).not.toBe(ref.serverId);
      const address = { serverId: ref.serverId, refId: ref.id };
      const rows = [createPlainProjectAccountRefRow(ref)];
      const preferenceReads: unknown[] = [];

      await withStubHttpServer(async (req, res) => {
        let response: unknown;
        if (req.url === '/v1/account/encryption') {
          response = { mode: 'plain', updatedAt: 0 };
        } else if (req.url === '/v1/account/encryption/currentness') {
          response = createAccountEncryptionCurrentnessFixture();
        } else if (req.url?.startsWith(PROJECT_ACCOUNT_ROWS_ROUTE_V1) || req.url === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (req.url === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
            const requested = WorkspaceExecutionConfigReadRequestV1Schema.parse(body).address;
            preferenceReads.push(requested);
            response = requested.serverId === address.serverId && requested.refId === address.refId
              ? { status: 'present', revision: 1, content: { t: 'plain', v: {
                  enabled: true, destination: { kind: 'machine', machineId: 'project-worker' },
                  unavailable: 'ask', allowAdHoc: true, scriptOverrides: {}, services: {},
                } } }
              : { status: 'absent' };
          } else {
            response = projectAccountRowsReadHttpResponse(rows, req.url, body).data;
          }
        } else {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }, async baseUrl => {
        const directory = location === 'subfolder' ? subfolder : rootPath;
        const prompt = await runWithServerHttpBaseUrl(baseUrl, () => createSessionPromptPlanResolver({
          opts: { credentials: makePlainCredentials(`compute-${suffix}-token`) },
          session: Object.assign(createApiSessionClientFixture(), {
            sessionId: `project-session-${suffix}`,
            getMetadataSnapshot: () => createTestMetadata({ path: directory, workspaceId: ref.id, projectId: ref.projectKey }),
            getProjectKey: () => ref.projectKey,
          }),
          agentId: 'claude', machineId: ref.machineId, directory, serverId: profile.id,
          memoryRecallGuidanceEnabled: false, readNativeSessionId: () => null,
          daemonBridge,
        })());
        expect(prompt).toContain('"root-check"');
        expect(prompt).not.toContain('"subfolder-check"');
        expect(preferenceReads).toEqual([address]);
        expect(prompt.match(/destination: project-worker/g)).toEqual(['destination: project-worker']);
      });
    } finally {
      await removeTempDir(rootPath);
    }
  });

  it('never aliases workspaceRef across two checkouts of the same projectKey in createSessionProjectPromptStackPreparation', async () => {
    const refA = {
      id: 'ws-checkout-a',
      serverId: 'home-1',
      machineId: 'laptop-1',
      rootPath: '/repos/happier-main',
      projectKey: 'proj-shared',
      createdAtMs: 1,
      label: null,
      lastOpenedAtMs: null,
    };
    const refB = {
      id: 'ws-checkout-b',
      serverId: 'home-1',
      machineId: 'laptop-1',
      rootPath: '/repos/happier-worktree',
      projectKey: 'proj-shared',
      createdAtMs: 2,
      label: null,
      lastOpenedAtMs: null,
    };

    await withStubHttpServer((req, res) => {
      if (req.url === '/v1/account/encryption') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ mode: 'plain', updatedAt: 0 }));
        return;
      }
      if (req.url === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          status: 'listed',
          coverage: 'complete',
          rows: [
            createPlainProjectAccountRefRow(refA, 1),
            createPlainProjectAccountRefRow(refB, 1),
          ],
        }));
        return;
      }
      if (req.url === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'absent' }));
        return;
      }
      res.writeHead(404).end();
    }, async (baseUrl) => {
      await runWithServerHttpBaseUrl(baseUrl, async () => {
        const prep = createSessionProjectPromptStackPreparation({
          credentials: makePlainCredentials('token-prep'),
          serverId: 'home-1',
        });
        const first = await prep.resolve({
          metadata: { workspaceId: refA.id, machineId: 'laptop-1', path: refA.rootPath },
          machineId: 'laptop-1',
          directory: refA.rootPath,
        });
        const second = await prep.resolve({
          metadata: { workspaceId: refB.id, machineId: 'laptop-1', path: refB.rootPath },
          machineId: 'laptop-1',
          directory: refB.rootPath,
        });
        expect(first.projectKey).toBe('proj-shared');
        expect(second.projectKey).toBe('proj-shared');
        expect(first.workspaceRef?.id).toBe(refA.id);
        expect(first.workspaceRef?.rootPath).toBe(refA.rootPath);
        expect(second.workspaceRef?.id).toBe(refB.id);
        expect(second.workspaceRef?.rootPath).toBe(refB.rootPath);
      });
    });
  });
});
