import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { createServer, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema, TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol';
import { createTargetActionApprovalLifecycle } from './targetActionLifecycle';
import { createHostApprovalOriginCurrentness } from './hostOriginCurrentness';

function createCredentials() {
  const machineKey = new Uint8Array(randomBytes(32));
  const payload = Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url');
  return {
    token: `e30.${payload}.sig`,
    encryption: {
      type: 'dataKey' as const,
      machineKey,
      publicKey: x25519.getPublicKey(machineKey),
    },
  };
}

describe('targetActionLifecycle and hostOriginCurrentness cost contracts', () => {
  it('targetActionApprovalsCreate batches lookup via readMany and reuses acknowledged create content (2 calls instead of 4)', async () => {
    const counts = { read: 0, readMany: 0, create: 0, includeAcknowledgedContent: 0 };
    const stored = new Map<string, { id: string; access: 'owner'; header: Readonly<Record<string, unknown>>; body: string }>();
    const request = TargetActionApprovalRequestV1Schema.parse({
      v: 1,
      kind: 'plugin_target_action',
      status: 'open',
      createdAtMs: 1,
      updatedAtMs: 1,
      createdBy: { surface: 'cli' },
      requestedSurface: 'cli',
      qualifiedActionId: 'happier.machine.services/actions/health/heartbeat/manage',
      input: { operation: 'rotate', idempotencyKey: 'rotate-perf-1' },
      secretInputPaths: [],
      sourceCustody: { kind: 'development', registeredRootId: '/plugins/machine-services' },
      policyFingerprint: 'a'.repeat(64),
      subjectFingerprint: 'b'.repeat(64),
      replayPlacement: { serverId: 'server-1', machineId: 'machine-1' },
      executionOriginV1: {
        v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'server-1', serverIdentityId: 'srv_home', accountId: 'owner',
        machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' },
        actionId: 'action.invoke', requestId: 'rotate-perf-req',
      },
      summary: 'Rotate heartbeat',
    });
    const lifecycle = createTargetActionApprovalLifecycle({
      accountArtifactStore: {
        read: async (artifactId: string) => {
          counts.read += 1;
          return stored.get(artifactId) ?? null;
        },
        readMany: async (artifactIds: readonly string[]) => {
          counts.readMany += 1;
          return artifactIds.map((id) => ({ status: 'fulfilled' as const, value: stored.get(id) ?? null }));
        },
        create: async (args: Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>; body: string; includeAcknowledgedContent?: boolean }>) => {
          counts.create += 1;
          if (args.includeAcknowledgedContent) counts.includeAcknowledgedContent += 1;
          const entry = { id: args.artifactId, access: 'owner' as const, header: args.header, body: args.body };
          stored.set(args.artifactId, entry);
          return { artifactId: args.artifactId, ...(args.includeAcknowledgedContent ? { acknowledged: entry } : {}) };
        },
        readForUpdate: async () => null,
        list: async () => [],
      } as unknown as Parameters<typeof createTargetActionApprovalLifecycle>[0]['accountArtifactStore'],
      getAccountId: () => 'owner',
      newId: () => 'fallback-id',
      prepareRequesterRecipient: async () => {},
    });
    let readyCalls = 0;
    const created = await lifecycle.targetActionApprovalsCreate({ request, onReady: () => { readyCalls += 1; } });
    expect(readyCalls).toBe(1);
    expect(created.request).toEqual(request);
    expect(counts).toEqual({ read: 0, readMany: 1, create: 1, includeAcknowledgedContent: 1 });
  });

  it('createHostApprovalOriginCurrentness rejects malformed external authorization before network I/O', async () => {
    const credentials = createCredentials();
    let featuresCalls = 0;
    const check = createHostApprovalOriginCurrentness({
      credentials,
      serverId: 'home-1',
      serverApiUrl: 'http://127.0.0.1:1',
      resolveServerFeaturesSnapshot: async () => {
        featuresCalls += 1;
        return { status: 'ready', provenance: 'authenticated', features: { capabilities: { serverIdentity: { serverIdentityId: 'srv-1' } } } } as never;
      },
    });
    const executionOriginV1 = {
      v: 1 as const, authority: 'present_user' as const, surface: 'cli' as const, caller: { kind: 'host' as const },
      serverId: 'home-1', serverIdentityId: 'srv-1', accountId: 'owner',
      actionId: 'account.profile.get', requestId: 'req-1',
    };
    const request = ApprovalRequestV2Schema.parse({
      v: 2,
      status: 'approved',
      createdAtMs: 1,
      updatedAtMs: 2,
      createdBy: { surface: 'cli' },
      actionId: 'account.profile.get',
      actionArgs: {},
      summary: 'Test',
      decision: { kind: 'approve', decidedAtMs: 2 },
      executionOriginV1,
    });
    const ok = await check({
      request,
      origin: {
        ...executionOriginV1,
        actionId: 'different.action',
        externalActionExecutionAuthorization: {
          token: 'tok',
          binding: { actionId: 'account.profile.get', installationId: 'inst-1' },
        },
      } as never,
    });
    expect(ok).toBe(false);
    expect(featuresCalls).toBe(0);
  });

  it('createHostApprovalOriginCurrentness preserves Home refusal when Machine transport rejects', async () => {
    const credentials = createCredentials();
    const check = createHostApprovalOriginCurrentness({
      credentials,
      serverId: 'home-1',
      serverApiUrl: 'http://127.0.0.1:1',
      resolveServerFeaturesSnapshot: async () => ({
        status: 'ready',
        provenance: 'authenticated',
        features: { capabilities: { serverIdentity: { serverIdentityId: 'srv-other' } } },
      }) as never,
    });
    const executionOriginV1 = {
      v: 1 as const, authority: 'present_user' as const, surface: 'cli' as const, caller: { kind: 'host' as const },
      serverId: 'home-1', serverIdentityId: 'srv-1', accountId: 'owner',
      machineId: 'machine-1', target: { kind: 'machine' as const, machineId: 'machine-1' },
      actionId: 'account.profile.get', requestId: 'req-2',
      externalActionInputSignature: 'sig-1',
      externalActionExecutionAuthorization: {
        token: 'tok',
        binding: { actionId: 'account.profile.get', installationId: 'inst-1' },
      },
    };
    const request = ApprovalRequestV2Schema.parse({
      v: 2,
      status: 'approved',
      createdAtMs: 1,
      updatedAtMs: 2,
      createdBy: { surface: 'cli' },
      actionId: 'account.profile.get',
      actionArgs: {},
      summary: 'Test',
      decision: { kind: 'approve', decidedAtMs: 2 },
      executionOriginV1: {
        v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home-1', serverIdentityId: 'srv-1', accountId: 'owner',
        machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' },
        actionId: 'account.profile.get', requestId: 'req-2',
      },
    });
    await expect(check({ request, origin: executionOriginV1 as never })).resolves.toBe(false);
  });

  it('createHostApprovalOriginCurrentness returns Home refusal without waiting on a pending Machine read', async () => {
    const heldResponses: ServerResponse[] = [];
    const server = createServer((_req, res) => {
      heldResponses.push(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    try {
      const credentials = createCredentials();
      const check = createHostApprovalOriginCurrentness({
        credentials,
        serverId: 'home-1',
        serverApiUrl: `http://127.0.0.1:${address.port}`,
        resolveServerFeaturesSnapshot: async () => ({
          status: 'ready',
          provenance: 'authenticated',
          features: { capabilities: { serverIdentity: { serverIdentityId: 'srv-other' } } },
        }) as never,
      });
      const executionOriginV1 = {
        v: 1 as const, authority: 'present_user' as const, surface: 'cli' as const, caller: { kind: 'host' as const },
        serverId: 'home-1', serverIdentityId: 'srv-1', accountId: 'owner',
        machineId: 'machine-1', target: { kind: 'machine' as const, machineId: 'machine-1' },
        actionId: 'account.profile.get', requestId: 'req-3',
        externalActionInputSignature: 'sig-1',
        externalActionExecutionAuthorization: {
          token: 'tok',
          binding: { actionId: 'account.profile.get', installationId: 'inst-1' },
        },
      };
      const request = ApprovalRequestV2Schema.parse({
        v: 2,
        status: 'approved',
        createdAtMs: 1,
        updatedAtMs: 2,
        createdBy: { surface: 'cli' },
        actionId: 'account.profile.get',
        actionArgs: {},
        summary: 'Test',
        decision: { kind: 'approve', decidedAtMs: 2 },
        executionOriginV1: {
          v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
          serverId: 'home-1', serverIdentityId: 'srv-1', accountId: 'owner',
          machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' },
          actionId: 'account.profile.get', requestId: 'req-3',
        },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        check({ request, origin: executionOriginV1 as never }).then((value) => ({ settled: true as const, value })),
        new Promise<{ settled: false }>((resolve) => {
          timer = setTimeout(() => resolve({ settled: false }), 250);
        }),
      ]);
      if (timer) clearTimeout(timer);
      expect(outcome).toEqual({ settled: true, value: false });
    } finally {
      for (const res of heldResponses) res.socket?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
