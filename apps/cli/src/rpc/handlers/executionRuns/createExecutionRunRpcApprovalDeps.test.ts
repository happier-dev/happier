import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApprovalRequestV2Schema, artifactIdScopeMatchesAccountV1 } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { x25519 } from '@noble/curves/ed25519';
import type { StoredCredentials } from '@/persistence';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

import { createExecutionRunRpcApprovalDeps } from './createExecutionRunRpcApprovalDeps';

const HOME_URL = 'http://127.0.0.1:24611';
const HOME_ID = 'srv_profile_without_descriptor';

const { mockGet, mockPost, fixtureConfiguration } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  fixtureConfiguration: { apiServerUrl: 'http://127.0.0.1:24611', serverUrl: 'http://127.0.0.1:24611',
    activeServerId: 'home', activeServerDir: '', settingsFile: '', buildDefaultProfile: {}, readHomeClientCertificateForUrl: () => undefined, organizationPolicy: { status: 'absent' } },
}));

// Credentialed requests go through the real axios instance surface; only its transport is replaced.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, { get: mockGet, post: mockPost }) };
});
vi.mock('@/configuration', () => ({ configuration: fixtureConfiguration }));

// The Account the fake Home serves; e2ee writes seal to its enrolled key on this Home.
const ACCOUNT_TOKEN = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;

describe('Run approval writes through a saved profile without a Home descriptor', () => {
  let directory: string;
  let created: number;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-run-approval-home-id-'));
    fixtureConfiguration.activeServerDir = directory;
    fixtureConfiguration.settingsFile = join(directory, 'settings.json');
    // As on a signed-in CLI whose Home never published a connection descriptor.
    await writeFile(fixtureConfiguration.settingsFile, JSON.stringify({ schemaVersion: 6, activeServerId: 'home', servers: { home: {
      id: 'home', name: 'Home', serverUrl: HOME_URL, webappUrl: HOME_URL, createdAt: 1, updatedAt: 1 } } }));
    created = 0;
    mockGet.mockReset();
    mockPost.mockReset();
    // The authenticated Home names itself; it publishes no connection descriptor.
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } })));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  });

  it.each(['plain', 'e2ee'] as const)('saves a %s approval', async mode => {
    const machineKey = new Uint8Array(32).fill(5);
    const credentials: StoredCredentials = mode === 'plain' ? { token: ACCOUNT_TOKEN, encryption: null }
      : { token: ACCOUNT_TOKEN, encryption: { type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey),
        contentRoot: deriveAccountContentRootV2(machineKey) } };
    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, HOME_ID);
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: sealCurrentness };
      return { status: 404, data: { error: 'not_found' } };
    });
    mockPost.mockImplementation(async (url: string, body: Record<string, unknown>) => {
      if (!url.endsWith('/v1/artifacts')) return { status: 404, data: { error: 'not_found' } };
      const id = String(body.id);
      if (!artifactIdScopeMatchesAccountV1({ artifactId: id, accountId: 'account', idScope: body.idScope }))
        return { status: 400, data: { error: 'Invalid parameters' } };
      created += 1;
      return { status: 200, data: { id, ownerAccountId: 'account', access: 'owner', encryptionMode: mode,
        header: body.header, headerVersion: 1, body: body.body, bodyVersion: 1,
        dataEncryptionKey: body.dataEncryptionKey, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const deps = createExecutionRunRpcApprovalDeps({ readCredentials: async () => credentials });
    const actionId = 'workspace.sync.relationship.create';
    const policy = { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] } as const;
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
      v: 1, sourceWorkspaceRefId: 'source', targetMachineId: 'worker', targetPath: '/sync-target',
      mode: 'keep_synced', destinationIntent: 'use_existing',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, actionId, summary: 'Link workspace',
      actionArgs, requestInputDigest: computeActionInputApprovalDigestV1(actionId, actionArgs),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', serverIdentityId: HOME_ID, accountId: 'account', actionId, requestId: 'run-approval' },
    });

    if (!deps.approvalsCreate) throw new Error('Missing approvalsCreate in execution Run dependencies');
    await expect(deps.approvalsCreate({ request, serverId: 'home' })).resolves.toMatchObject({ artifactId: expect.any(String) });
    expect(created).toBe(1);
  });

  it('settles a Review round although the first read of its record is refused for a moment', async () => {
    const credentials: StoredCredentials = { token: ACCOUNT_TOKEN, encryption: null };
    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, HOME_ID);
    let row: Record<string, unknown> | null = null;
    let refusals = 0;
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: sealCurrentness };
      if (row && path === `/v1/artifacts/${row.id}`) {
        if (refusals-- > 0) return { status: 503, data: { error: 'unavailable' } };
        return { status: 200, data: row };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    mockPost.mockImplementation(async (url: string, body: Record<string, unknown>) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') {
        row = { id: body.id, ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain', header: body.header, headerVersion: 1,
          body: body.body, bodyVersion: 1, dataEncryptionKey: body.dataEncryptionKey, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: row };
      }
      if (!row || path !== `/v1/artifacts/${row.id}`) return { status: 404, data: { error: 'not_found' } };
      row = { ...row, header: body.header, headerVersion: 2, body: body.body, bodyVersion: 2, seq: 2, updatedAt: 2 };
      return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const records = createExecutionRunRpcApprovalDeps({ readCredentials: async () => credentials }).reviewRecords!({ surface: 'cli' })!;
    const { reviewRound } = await records.start({ reviewId: 'momentary-review', title: 'Review', subjectKind: 'repository',
      sourceKind: 'direct', reviewerIds: ['engine'], startedAt: 1 });
    refusals = 1;
    await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 2, runs: [],
      reviewerOutcomes: [{ key: 'engine', outcome: 'failed' }] });
    expect((await records.read('momentary-review'))?.rounds[0]?.state).toBe('failed');
  });
});
