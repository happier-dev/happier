import axios from 'axios';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkflowRepositoryDefinitionGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { createCliWorkflowFamily, type CliWorkflowFamilyHost } from './workflowFamily';
import type { CliWorkflowRunStorage } from './workflowRunStorage';

const workflowPath = '.happier/workflows/review.yaml';
const workflowRef = `repo:${workflowPath}`;
const validYaml = [
  'kind: happier.workflow',
  'version: 1',
  'definition:',
  '  version: 1',
  '  blocks:',
  '    - kind: wait',
  '      id: review',
  '      document: { text: Review, references: [], attachments: [] }',
  '',
].join('\n');

const roots: string[] = [];

function makeJwt(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  return `header.${payload}.signature`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('workflowFamily addressed repository definitions', () => {
  it('admits an addressed repository workspace without an executionTargetKind and returns strict DTO or invalid_input refusal', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-wf-family-repo-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, '.happier/workflows'), { recursive: true });
    await writeFile(join(rootPath, workflowPath), validYaml);

    const accountId = 'acct-repo-wf';
    const token = makeJwt(accountId);
    const serverId = 'srv-repo-wf';
    const machineId = 'machine-repo-wf';
    const workspaceRefId = 'ws-ref-1';

    const workspaceRef = {
      id: workspaceRefId,
      serverId,
      machineId,
      rootPath,
      label: 'Repo',
      createdAtMs: 1,
      lastOpenedAtMs: 1,
      projectKey: 'project-repo-wf',
    };
    const rowKey = { kind: 'workspace-ref' as const, serverId, id: workspaceRefId };

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (target.includes('/v1/account/encryption')) {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      return { status: 404, data: {} };
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const target = String(url);
      if (target.includes('/v1/account/project-rows/read')) {
        return {
          status: 200,
          data: {
            status: 'present',
            row: {
              key: rowKey,
              revision: 1,
              content: { t: 'plain', v: { v: 1, key: rowKey, value: workspaceRef } },
            },
          },
        };
      }
      if (target.includes('/read')) {
        return { status: 200, data: { status: 'absent' } };
      }
      return { status: 404, data: { body } };
    });

    const enabledFeatures = {
      status: 'ready' as const,
      features: {
        features: {
          workflows: { enabled: true },
          automations: { enabled: true },
        },
        capabilities: {
          serverIdentity: { serverId },
        },
      },
    };

    const unused = (name: string) => () => {
      throw new Error(`unexpected_call:${name}`);
    };

    const host: CliWorkflowFamilyHost = {
      readLocalActionSpec: unused('readLocalActionSpec'),
      deploymentAction: unused('deploymentAction'),
      executeFilesystem: ({ actionId, input, context }) =>
        executeConfiguredFilesystemEffect(
          { workingDirectory: rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } },
          { actionId, input },
          context.signal,
        ),
      roleArtifactStore: undefined,
      readRoleSources: unused('readRoleSources'),
      projectHomeId: serverId,
      actionHomeId: serverId,
      callMachineAction: unused('callMachineAction'),
      sessionList: unused('sessionList'),
      approvalsStore: null,
      readCurrentSessionMetadata: async () => null,
      resolveAgentStartContext: unused('resolveAgentStartContext'),
      isSameActionHomeId: (id: string) => id === serverId,
      resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
      resolveCurrentSessionValue: async () => null,
      resolveProjectHomeIdentity: async () => serverId,
      readServerFeaturesSnapshot: async () => enabledFeatures as never,
      resolveActionCallerSession: async () => null,
      resolveSessionAgentIdentity: async () => undefined,
      invokeSessionPullRequestBinding: unused('invokeSessionPullRequestBinding'),
      resolveTransportForSession: unused('resolveTransportForSession'),
      readTransportSessionOwnerMetadata: unused('readTransportSessionOwnerMetadata'),
      callSessionRpcForTransport: unused('callSessionRpcForTransport'),
      callDetachedExecutionRunRpc: unused('callDetachedExecutionRunRpc'),
      accountCallerContext: context => context,
      callerSessionResolution: unused('callerSessionResolution'),
      normalizeStringValue: value => (typeof value === 'string' && value.trim() ? value.trim() : null),
      readExecutionRunTransportMachineId: () => null,
    };

    const runStorage: CliWorkflowRunStorage = {
      workflowRunServerHttpBaseUrl: 'https://home.example',
      createWorkflowRunStorage: () => ({} as never),
      workflowRunStorage: { execute: unused('workflowRunStorage') },
    };

    const family = createCliWorkflowFamily(
      {
        token,
        credentials: { token, encryption: null },
        serverId,
        serverIdentityId: serverId,
        serverHttpBaseUrl: 'https://home.example',
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
      },
      host,
      runStorage,
    );

    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      runtimeAccountId: accountId,
      externalActionTarget: {
        kind: 'machine' as const,
        machineId,
        project: { machineId, directory: rootPath, workspaceRefId },
      },
    };

    const validResult = await family.workflowActionPort({
      actionId: 'workflow.definition.get',
      input: { workflow: workflowRef },
      context,
    });
    expect(validResult, JSON.stringify(validResult)).not.toHaveProperty('ok', false);
    const parsed = WorkflowRepositoryDefinitionGetResultV1Schema.parse(validResult);
    expect(parsed.workflow).toBe(workflowRef);
    expect(parsed.yaml).toBe(validYaml);
    expect(parsed.consent).toBe('review_required');

    await writeFile(join(rootPath, workflowPath), 'not: [valid: yaml');
    const invalidResult = await family.workflowActionPort({
      actionId: 'workflow.definition.get',
      input: { workflow: workflowRef },
      context,
    });
    expect(invalidResult).toMatchObject({
      ok: false,
      errorCode: 'invalid_input',
    });
  });
});
