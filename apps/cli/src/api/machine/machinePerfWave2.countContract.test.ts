import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/socketRpc';
import { MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { MachineAdminAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/adminAccessV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { MachineRecipeV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, markTrustedMachineRpcStruct, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { registerDaemonMachineAdminAccessRpcHandlers } from '@/rpc/handlers/daemonMachineAdminAccess';
import { prepareMachineAccessKeyEnvelopes } from '@/api/machineAccessGrantEnvelopeHost';
import { prepareMachineRecipeProgramV1 } from '@/machines/setup/prepareMachineRecipeProgram';
import { observeMachineReachability } from '@/machines/reachability/readMachineReachability';
import { withUserScopedRpcSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';
import axios from '@/api/client/credentialAxios';

function createValidMachineAdmission() {
  return {
    actorAccountId: 'acct-1',
    custodianAccountId: 'acct-1',
    machineId: 'machine-1',
    installationId: 'inst-1',
    role: 'manage' as const,
    encryptionMode: 'plain' as const,
  };
}

describe('BL229 Machines CLI Daemon Wave 2 Perf & Count Contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('CLI-1: Ingress Onion Tax (1 parse per RPC, direct-caller safety preserved)', () => {
    it('parses SocketRpcMachineAdmissionContextV1Schema once across RpcHandlerManager -> authorizeMachineRpcRequest -> verifyMachineAdmissionWithHome', async () => {
      const safeParseSpy = vi.spyOn(SocketRpcMachineAdmissionContextV1Schema, 'safeParse');
      const parseSpy = vi.spyOn(SocketRpcMachineAdmissionContextV1Schema, 'parse');

      vi.spyOn(axios, 'post').mockResolvedValueOnce({
        status: 200,
        data: { ok: true, allowed: true, role: 'manage', machineId: 'machine-1', installationId: 'inst-1' },
      } as never);

      let authResult: unknown;
      let verifyCalled = 0;
      const manager = new RpcHandlerManager({
        scopePrefix: 'machine-1',
        localMachineId: 'machine-1',
        encryptionMode: 'plain',
        logger: () => {},
        authorizeRequest: async (request, source) => {
          authResult = await authorizeMachineRpcRequest(request, {
            machineId: 'machine-1',
            resolveInstallationId: () => 'inst-1',
            resolveCustodianAccountId: async () => 'acct-1',
            verifyMachineAdmission: async (input) => {
              verifyCalled += 1;
              await verifyMachineRpcAdmissionCurrent({
                daemonToken: 'token-1',
                privateKey: nacl.sign.keyPair().secretKey,
                serverHttpBaseUrl: 'https://home.example',
                context: input.context,
                method: input.method,
                signal: input.signal,
              });
              return true;
            },
          }, source);
          return authResult as Awaited<ReturnType<typeof authorizeMachineRpcRequest>>;
        },
      });

      const handler = vi.fn(async () => ({ ok: true }));
      manager.registerHandler(RPC_METHODS.MACHINES_ROLES_SET, handler);

      const admission = createValidMachineAdmission();
      const rawResponse = await manager.handleRequest({
        method: `machine-1:${RPC_METHODS.MACHINES_ROLES_SET}`,
        callerAuthority: 'present_user',
        params: { machineId: 'machine-1' },
        machineAdmission: admission,
      });

      expect(authResult).toEqual({ ok: true });
      expect(verifyCalled).toBe(1);
      expect(rawResponse).toEqual({ ok: true });
      expect(handler).toHaveBeenCalledTimes(1);
      const totalParses = safeParseSpy.mock.calls.length + parseSpy.mock.calls.length;
      expect(totalParses).toBe(1);
    });

    it('still rejects direct unvalidated or mutated machineAdmission passed to authorizeMachineRpcRequest', async () => {
      const result = await authorizeMachineRpcRequest({
        method: `machine-1:${RPC_METHODS.MACHINES_SERVICE_LIST}`,
        params: { machineId: 'machine-1' },
        machineAdmission: { ...createValidMachineAdmission(), machineId: '' } as never,
      }, {
        machineId: 'machine-1',
        resolveInstallationId: () => 'inst-1',
        resolveCustodianAccountId: async () => 'acct-1',
        verifyMachineAdmission: async () => true,
      });

      expect(result.ok).toBe(false);
    });

    it('deep-freezes nested objects and arrays in markTrustedMachineRpcStruct', () => {
      const nested = { nestedObj: { a: 1 }, nestedArr: [{ b: 2 }] };
      const trusted = markTrustedMachineRpcStruct(nested, 'machineAdmission');
      expect(Object.isFrozen(trusted)).toBe(true);
      expect(Object.isFrozen(trusted.nestedObj)).toBe(true);
      expect(Object.isFrozen(trusted.nestedArr)).toBe(true);
      expect(Object.isFrozen(trusted.nestedArr[0])).toBe(true);
    });

    it('parses input once and output once in daemonMachineAdminAccess set handler (2 total, not 5)', async () => {
      const inputParseSpy = vi.spyOn(MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS['machines.setup.adminAccess.set'], 'parse');
      const outputParseSpy = vi.spyOn(MachineAdminAccessMutationResultV1Schema, 'parse');

      const handlers = new Map<string, (raw: unknown, ctx?: unknown) => Promise<unknown>>();
      registerDaemonMachineAdminAccessRpcHandlers(
        {
          registerHandler: (method: string, handler: (raw: unknown, ctx?: unknown) => Promise<unknown>) => {
            handlers.set(method, handler);
          },
        } as never,
        {
          observer: { inspect: vi.fn(async () => ({ status: 'unavailable' as const })) } as never,
          target: () => ({
            serverId: 'srv-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            custodianAccountId: 'acct-1',
          }),
          reconcile: vi.fn(async () => ({ outcome: 'not_applied' as const, reasonCode: 'cancelled' as const })),
          captureMetadataPort: () => ({
            read: async () => ({
              status: 'ready' as const,
              metadataVersion: 1,
              metadata: { adminAccess: { version: 1, mode: 'none' } },
            }),
            compareAndSwap: async () => ({
              status: 'applied' as const,
              metadataVersion: 2,
              metadata: { adminAccess: { version: 1, mode: 'none' } },
            }),
          }),
          runActionOperation: async ({ execute }) => {
            const res = await execute({
              signal: new AbortController().signal,
              actionRequestId: 'req-1',
            } as never);
            return res;
          },
        },
      );

      const setHandler = handlers.get('machines.setup.adminAccess.set');
      expect(setHandler).toBeDefined();

      await setHandler!(
        {
          serverId: 'srv-1',
          machineId: 'machine-1',
          expectedMetadataVersion: 1,
          expectedAdminAccess: { version: 1, mode: 'none' },
          adminAccess: { version: 1, mode: 'none' },
          comparison: 'revision',
        },
        {
          signal: new AbortController().signal,
          transportRequestId: 'req-1',
          machineAdmission: createValidMachineAdmission(),
        },
      );

      expect(inputParseSpy).toHaveBeenCalledTimes(1);
      expect(outputParseSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('CLI-2: Transport & Startup/Reconnect Waterfalls', () => {
    it('starts socket transport.connect() eagerly in unpooled withUserScopedRpcSocket before runner resolves codec', async () => {
      const socketsModule = await import('@/api/session/sockets');
      let connectStartedBeforeCodecFinished = false;
      let codecFinished = false;

      const connectMock = vi.fn(async () => {
        if (!codecFinished) connectStartedBeforeCodecFinished = true;
      });
      const destroyMock = vi.fn(async () => {});
      const closeMock = vi.fn();

      vi.spyOn(socketsModule, 'createUserScopedSocketConnection').mockReturnValue({
        socket: { close: closeMock } as never,
        transport: { connect: connectMock, destroy: destroyMock } as never,
      } as never);

      await withUserScopedRpcSocket({ token: 'tok-1', connectTimeoutMs: 1_000 }, async (_socket, connect) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        codecFinished = true;
        await connect();
      });

      expect(connectMock).toHaveBeenCalledTimes(1);
      expect(connectStartedBeforeCodecFinished).toBe(true);
    });
  });

  describe('CLI-3: Key-Envelope Credential Checks are O(1) for N recipients', () => {
    it('checks isCredentialCurrent O(1) times for 20 recipients instead of per-recipient', async () => {
      const dataKey = new Uint8Array(32).fill(7);
      const manager = nacl.box.keyPair();
      const callerDataEncryptionKey = encodeBase64(
        sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes }),
      );
      const ownerFingerprint = computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(callerDataEncryptionKey));
      const codec = createMachineContentCodec({
        encryptionMode: 'e2ee',
        encryptionKey: dataKey,
        encryptionVariant: 'dataKey',
      });
      const encodedMetadata = codec.encodeStored({
        host: 'test-host',
        platform: 'linux',
        happyCliVersion: '0.3',
        homeDir: '/home/owner',
        happyHomeDir: '/home/owner/.happier',
      });

      const recipients = Array.from({ length: 20 }, (_, i) => {
        const recBox = nacl.box.keyPair();
        const recSign = nacl.sign.keyPair();
        return {
          recipientAccountId: `acct-rec-${i}`,
          contentKey: {
            status: 'available' as const,
            accountSigningPublicKey: Buffer.from(recSign.publicKey).toString('hex'),
            contentPublicKey: encodeBase64(recBox.publicKey),
            contentPublicKeySignature: encodeBase64(
              signAccountContentKeyBindingV1({ accountSigningSecretKey: recSign.secretKey, contentPublicKey: recBox.publicKey }),
            ),
          },
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recBox.publicKey),
          encryptedDataKey: null,
          recipientContentPublicKeyFingerprint: null,
        };
      });

      const isCredentialCurrent = vi.fn(async () => true);

      let getCalls = 0;
      vi.spyOn(axios, 'get').mockImplementation(async () => {
        getCalls += 1;
        return {
          status: 200,
          data: {
            machineId: 'machine-1',
            custodianAccountId: 'acct-1',
            encryptionMode: 'e2ee',
            callerDataEncryptionKey,
            machineOwnerEnvelopeFingerprint: ownerFingerprint,
            content: {
              metadata: encodedMetadata,
              metadataVersion: 1,
              daemonState: null,
              daemonStateVersion: 1,
            },
            recipients: getCalls === 1 ? recipients : [],
            nextCursor: null,
          },
        } as never;
      });

      const patchSpy = vi.spyOn(axios, 'patch').mockResolvedValue({
        status: 200,
        data: {
          appliedRecipientAccountIds: recipients.map((r) => r.recipientAccountId),
          skippedRecipientAccountIds: [],
        },
      } as never);

      const outcome = await prepareMachineAccessKeyEnvelopes({
        credentials: { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2N0LTEifQ.', encryption: null },
        serverHttpBaseUrl: 'http://127.0.0.1:9999',
        serverId: 'srv-1',
        machineId: 'machine-1',
        isCredentialCurrent,
        resolveTransferableMachineDataKey: async () => dataKey,
      });

      expect(outcome).toEqual({ kind: 'prepared' });
      expect(patchSpy).toHaveBeenCalledTimes(1);
      // O(1) boundary checks (fetch, resolve, batch map, patch), NOT O(N) >= 20
      expect(isCredentialCurrent.mock.calls.length).toBeLessThan(12);
    });
  });

  describe('CLI-4: Setup Plan & Reachability Inspection Waterfalls', () => {
    it('observes independent recipe steps concurrently via Promise.all', async () => {
      let inFlight = 0;
      let maxInFlight = 0;

      const observe = vi.fn(async (step: { id: string }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return { stepId: step.id, status: 'drifted' as const, facts: {} };
      });

      const recipe = MachineRecipeV1Schema.parse({
        id: 'recipe-1',
        revision: '1',
        title: 'Test',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        steps: [
          { id: 's1', kind: 'command', executable: 'echo', args: ['1'], check: { executable: 'true', args: [], unsatisfiedExitCodes: [1] } },
          { id: 's2', kind: 'command', executable: 'echo', args: ['2'], check: { executable: 'true', args: [], unsatisfiedExitCodes: [1] } },
          { id: 's3', kind: 'command', executable: 'echo', args: ['3'], check: { executable: 'true', args: [], unsatisfiedExitCodes: [1] } },
        ],
      });

      await prepareMachineRecipeProgramV1({
        machineId: 'machine-1',
        desiredRevision: 1,
        program: 'steps',
        inputs: {},
        recipe,
        backend: { observe } as never,
        readTargetFacts: async () => ({ 'daemon.primaryGroup': null, 'daemon.username': null }),
      });

      expect(observe).toHaveBeenCalledTimes(3);
      expect(maxInFlight).toBe(3);
    });

    it('runs domainRoute inspect concurrently with provider inspects in observeMachineReachability', async () => {
      let inFlight = 0;
      let maxInFlight = 0;

      const providerRef = { kind: 'builtin' as const, id: 'tailscale' };
      const selection = { provider: providerRef, profileId: 'default', config: {}, credentialRefs: [] };

      const invoke = vi.fn(async (_sel: unknown, _op: string, args: Record<string, unknown>) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        if (args.target === 'domainRoute') {
          return { ok: true as const, result: { kind: 'confirmed' as const, facts: { state: 'ready' as const } } };
        }
        return { ok: true as const, result: { kind: 'confirmed' as const, facts: { state: 'ready' as const } } };
      });

      await observeMachineReachability({
        state: {
          metadataVersion: 1,
          posture: {
            v: 1,
            management: { providers: [] },
            defaultServiceIngress: { kind: 'provider', selection },
          } as never,
          selections: [selection],
        },
        providers: {
          resolve: (sel: unknown, target?: string) => ({
            ok: true as const,
            kind: 'plugin' as const,
            selection: sel,
            definition: target === 'domainRoute'
              ? {
                  capabilities: ['domainRoute'],
                  exposure: 'public',
                  inboundPorts: [],
                  https: { hostname: 'providerAssigned', ports: [443], paths: true },
                }
              : { capabilities: ['privateNetwork'] },
          }),
          invoke,
        } as never,
        isCurrent: async () => true,
      });

      expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });
  });
});
