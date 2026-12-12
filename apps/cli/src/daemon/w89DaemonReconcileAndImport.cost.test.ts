import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol';
import { ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { createWorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { WorkspaceSyncController } from '@/workspaces/sync/workspaceSyncController';
import { createWorkspaceSyncMutagenAdapter } from '@/workspaces/sync/workspaceSyncMutagenAdapter';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { importConnectedServiceSessionFiles } from './connectedServices/stateSharing/importConnectedServiceSessionFiles';
import {
  createWorkspaceSyncSourceCredentialCustody,
  type RequesterSessionMachineAdmissionBoundary,
} from './sessionEncryption/requesterSessionCredentials';
import { recoverPrivateWorkspaceSyncExecutions } from './startup/recoverPrivateWorkspaceSyncExecutions';

vi.mock('socket.io-client', () => ({ io: () => { throw new Error('Unexpected runner socket'); } }));

const tempDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('W89 Daemon Reconciliation, Import & Recovery cost contracts', () => {
  it('W10: importConnectedServiceSessionFiles deduplicates mkdir and eliminates redundant lstat on fresh imports', async () => {
    const root = await makeTempDir('happier-w89-import-');
    const sourceRoot = join(root, 'src');
    const destinationRoot = join(root, 'dst');
    for (let d = 0; d < 8; d += 1) {
      const sub = join(sourceRoot, `dir-${d}`);
      await fs.mkdir(sub, { recursive: true });
      for (let f = 0; f < 6; f += 1) {
        await fs.writeFile(join(sub, `file-${f}.txt`), `payload-${d}-${f}`);
      }
    }

    const mkdirSpy = vi.spyOn(fs, 'mkdir');
    const lstatSpy = vi.spyOn(fs, 'lstat');
    let result: Awaited<ReturnType<typeof importConnectedServiceSessionFiles>>;
    try {
      result = await importConnectedServiceSessionFiles({
        roots: [{ sourceRoot, destinationRoot }],
      });
    } finally {
      const mkdirCalls = mkdirSpy.mock.calls.length;
      const destLstatCalls = lstatSpy.mock.calls.filter(([p]) => String(p).startsWith(destinationRoot)).length;
      mkdirSpy.mockRestore();
      lstatSpy.mockRestore();
      // 48 files across 8 subdirs: unmodified code calls mkdir 48 times and lstat on destination 48 times.
      expect(mkdirCalls).toBeLessThanOrEqual(10);
      expect(destLstatCalls).toBe(0);
    }

    expect(result.imported).toBe(48);
    expect(result.skippedIdentical).toBe(0);
    expect(result.conflicted).toBe(0);
  });

  it('W12: recoverPrivateWorkspaceSyncExecutions overlaps custody and project-row HTTP reads across relationships', async () => {
    const happyHomeDir = await makeTempDir('happier-w89-sync-recover-');
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const rowsByBearer = new Map<string, unknown[]>();
    const accountsByBearer = new Map<string, string>();

    let inFlight = 0;
    let peakInFlight = 0;

    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      const accountId = accountsByBearer.get(String(config?.headers?.Authorization));
      if (!accountId) throw new Error('Unknown bearer');
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (url.endsWith('/v1/machines/machine')) {
        return {
          status: 200,
          data: {
            machine: {
              id: 'machine', metadata: 'opaque', metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
              installationId: 'installation', revokedAt: null, replacedByMachineId: null,
              access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
            },
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      const rows = rowsByBearer.get(String(config?.headers?.Authorization));
      if (!rows) throw new Error('Unknown project rows');
      return projectAccountRowsReadHttpResponse(rows, url, body);
    });

    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({
        resolveWorkspaceRef: () => null,
        send: async () => { throw new Error('Unexpected engine'); },
      }),
      lifecycle: { start: async () => { throw new Error('Unexpected spawn'); }, stop: async () => undefined },
      localServerId: 'home',
      localMachineId: 'machine',
      resolveWorkspaceRef: () => null,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(happyHomeDir, 'locks') }),
    });
    const adapter = createWorkspaceSyncHandoffAdapter({
      sync: controller as unknown as Parameters<typeof createWorkspaceSyncHandoffAdapter>[0]['sync'],
      bootstrap: async () => { throw new Error('Unexpected bootstrap'); },
    });
    const boundary: RequesterSessionMachineAdmissionBoundary = {
      machineId: 'machine',
      daemonToken: 'custodian-token',
      isHomeCurrent: () => true,
      readInstallation: () => ({ installationId: 'installation', privateKey: new Uint8Array(64) }),
      readAgentIsolation: () => ({ enabled: false, status: { kind: 'off' as const } }),
    };

    try {
      for (let i = 0; i < 6; i += 1) {
        const accountId = `acct-${i}`;
        const relationshipId = `rel-${i}`;
        const credentials = { token: `tok-${accountId}`, encryption: null };
        const bearer = `Bearer ${credentials.token}`;
        accountsByBearer.set(bearer, accountId);
        const attribution = { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' };
        await createWorkspaceSyncSourceCredentialCustody({ happyHomeDir, relationshipId, attribution, credentials });
        const refs = ['source', 'target'].map((role) => ({
          id: `${relationshipId}-${role}`,
          serverId: 'home',
          machineId: role === 'source' ? 'machine' : 'target-machine',
          rootPath: `/${accountId}/${role}`,
          createdAtMs: 1,
        }));
        rowsByBearer.set(bearer, [
          ...refs.map((ref) => createPlainProjectAccountRefRow(ref)),
          ProjectAccountRowV1Schema.parse({
            key: { kind: 'relationship-graph' },
            revision: 1,
            content: {
              t: 'plain',
              v: {
                key: { kind: 'relationship-graph' },
                value: {
                  relationships: [{
                    v: 1,
                    relationshipId,
                    controllerMachineId: 'machine',
                    alphaWorkspaceRefId: refs[0]!.id,
                    betaWorkspaceRefId: refs[1]!.id,
                    mode: 'keep_synced',
                    contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
                    enabled: true,
                    createdAtMs: 1,
                    updatedAtMs: 1,
                  }],
                },
              },
            },
          }),
        ]);
      }

      const matched = await recoverPrivateWorkspaceSyncExecutions({
        happyHomeDir,
        localProfileId: 'home',
        serverId: 'home',
        serverHttpBaseUrl: 'https://sync-home.test',
        boundary,
        adapter,
        readProjectRows: readProjectAccountRows,
      });

      expect(matched).toBe(true);
      for (let i = 0; i < 6; i += 1) {
        expect(adapter.resolvePrivateExecution?.({ relationshipId: `rel-${i}` })?.execution.credentials.token).toBe(`tok-acct-${i}`);
      }
      // Unmodified serial loop runs 1 custody/row read at a time (peakInFlight === 1).
      expect(peakInFlight).toBeGreaterThanOrEqual(3);
    } finally {
      await adapter.releaseAllPrivateExecutions?.();
    }
  });
});
