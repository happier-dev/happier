import type { AxiosRequestConfig } from 'axios';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { createAgentIsolationMemberPreparationBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { createRunMachineCheck } from '@/session/actions/workflowMaterializationHost';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const guest = 'member';
const signIn = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 1,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
const token = signIn(guest);
const ownerSecret = new Uint8Array(32).fill(9);
const ownerCredentials = { token: signIn('requester'), encryption: { type: 'legacy' as const, secret: ownerSecret } };
const machineKey = new Uint8Array(32).fill(5);
const currentness = {
  plain: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } },
  e2ee: { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1 },
} as const;

// The Home's HTTP is the boundary. The claim's transport, the receiving Machine and its Agent check are real.
it.skipIf(process.platform !== 'linux').each(['plain', 'e2ee'] as const)(
  'gives a guest who may only use this computer the same reduced answer in its own process as through the Home (%s)', async mode => {
  let member: ReturnType<typeof createAgentIsolationMemberPreparationBoundary> | undefined;
  let isolationEnabled = true;
  const fixture = await createInstalledFilesystemMachineFixture({
    ...(mode === 'e2ee' ? { credentials: ownerCredentials, machineEncryption: { encryptionKey: machineKey, encryptionVariant: 'dataKey' as const } } : {}),
    agentIsolation: {
      managedHappierBinaryPath: '/opt/happier/cli/current/happier',
      read: () => ({ enabled: isolationEnabled, memberProvisioning: 'linuxUsersV1',
        status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }),
      readMember: input => (member ??= createAgentIsolationMemberPreparationBoundary({ activeServerDir: fixture.directory,
        requesterIdentity: input.requesterIdentity, custodianAccountId: 'requester', encryptionMode: 'plain', uid: 2402 })).members.read(input),
      prepareMember: async () => { throw new Error('A check prepares nobody'); },
    },
    readAdditionalHttpResponse: async (url: string, request: AxiosRequestConfig | undefined) => {
      if (mode === 'plain' && request?.headers?.Authorization !== `Bearer ${token}`) return undefined;
      if (url.endsWith('/v1/account/profile')) return { status: 200,
        data: { id: request?.headers?.Authorization === `Bearer ${token}` ? guest : 'requester' } };
      if (mode === 'e2ee' && url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
      return url.endsWith('/v1/account/encryption/currentness') ? { status: 200, data: currentness[mode] } : undefined;
    },
  });
  const { installationId } = fixture.installation;
  if (mode === 'e2ee') {
    // The owner shared this encrypted computer: their own signed record says so, not only the Home's answer.
    await writeStoredCredentialsForServerId(fixture.serverId, ownerCredentials);
    const row: { metadata: Record<string, unknown> | null } = Reflect.get(fixture.machine, 'machine');
    await updateMachineOwnerShareStatementV1({
      port: { read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
        compareAndSwap: async ({ metadata }) => { row.metadata = metadata; return { status: 'applied', metadata, metadataVersion: 0 }; } },
      identity: { homeId: fixture.homeServerIdentityId, accountId: 'requester', machineId: 'machine', installationId },
      contentRoot: deriveAccountContentRootV2(ownerSecret), randomBytes: tweetnacl.randomBytes,
      change: { principal: { kind: 'account', accountId: guest }, role: 'use' },
    });
  }
  const claim = createWorkflowRunMachineTransport({
    runId: 'run-1', credentials: { token, encryption: null }, isCurrent: async () => true,
    requesterWorkAttributionV1: { serverId: fixture.serverId, accountId: guest, machineId: 'machine', installationId },
    machineAdmission: { actorAccountId: guest, custodianAccountId: 'requester', machineId: 'machine', installationId,
      role: 'use', encryptionMode: mode },
    boundary: { serverId: fixture.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, happyHomeDir: fixture.directory,
      getObservedServerIdentityId: () => fixture.homeServerIdentityId },
    transport: { machineId: 'machine',
      invoke: (method, request, options) => fixture.machine.invokeLocalMachineAction(method, request, options) },
  });
  const ask = createRunMachineCheck(claim.transport, async () => { throw new Error('This computer needs no connection'); });
  const request = { requests: [{ id: 'cli.codex' as const }, { id: 'tool.executionRuns' as const }], bypassCache: true };
  const content = resolveSessionRpcContent(mode === 'plain' ? { mode: 'plain' }
    : { ctx: { encryptionKey: machineKey, encryptionVariant: 'dataKey' } });
  const both = async () => {
    const method = `machine:${RPC_METHODS.CAPABILITIES_DETECT}`;
    const callId = 'c'.repeat(32);
    const throughHome = await socketRpcCodec.decodeResult(content, { ok: true, result: await fixture.invoke(RPC_METHODS.CAPABILITIES_DETECT,
      await socketRpcCodec.encodeParams(content, request, { method, callId }),
      { actorAccountId: guest, role: 'use', callerAuthority: 'account_automation' }) }, callId);
    const inProcess = await ask({ machineId: 'machine', method: RPC_METHODS.CAPABILITIES_DETECT, request });
    // Only the time of each check differs.
    const facts = (answer: unknown): unknown =>
      JSON.parse(JSON.stringify(answer, (key, value) => key === 'checkedAt' ? 0 : value));
    return { throughHome: facts(throughHome), inProcess: facts(inProcess) };
  };
  try {
    const cli = join(fixture.directory, 'shared-codex');
    await writeFile(cli, '#!/bin/sh\necho codex-cli 9.0.0\n', { mode: 0o755 });
    const separate = await both();
    expect(separate.inProcess).toEqual(separate.throughHome);
    expect(separate.inProcess).toMatchObject({ results: { 'cli.codex': { ok: true,
      data: { preparation: 'member_not_prepared', installed: false } } } });
    isolationEnabled = false;
    vi.stubEnv('HAPPIER_CODEX_PATH', cli);
    const shared = await both();
    expect(shared.inProcess).toEqual(shared.throughHome);
    expect(shared.inProcess).toMatchObject({ results: { 'cli.codex': { ok: true, data: { installed: true } } } });
  } finally { await claim.dispose(); }
}, 60_000);
