import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import * as sessionsHttp from '@/session/transport/http/sessionsHttp';
import * as sessionCrypto from '@/session/transport/encryption/sessionEncryptionContext';
import { readExternalSessionAccountRows } from '@/api/session/external/linking/externalSessionAccountScan';
import { discardPendingQueueV2Messages } from '@/api/session/pendingQueueV2Transport';
import { registerMachineUsageSourceRpcHandlers } from '@/api/machine/rpcHandlers.usageSources';
import { USAGE_SOURCE_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/usage/usageSources';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';

describe('W88 P6 Daemon steady-state scan, resume-state probe & RPC cost contracts', () => {
  it('W4: readExternalSessionAccountRows decrypts lazily per yielded row instead of all 200 rows upfront', async () => {
    const sessions = Array.from({ length: 200 }, (_, i) => ({
      id: `sess-${i}`,
      metadata: `cipher-${i}`,
      currentStorageState: 'active',
    }));
    const fetchSpy = vi.spyOn(sessionsHttp, 'fetchSessionsPage').mockResolvedValueOnce({
      sessions: sessions as any,
      hasNext: false,
      nextCursor: null,
    } as any);
    const decryptSpy = vi.spyOn(sessionCrypto, 'tryDecryptSessionOwnerMetadataView').mockImplementation(
      ({ rawSession }: any) => ({ id: rawSession.id }),
    );
    try {
      const gen = readExternalSessionAccountRows({
        credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32) } } as any,
        accountEncryptionMode: 'e2ee',
      });
      let seen = 0;
      for await (const row of gen) {
        seen += 1;
        expect(row.sessionId).toBe('sess-0');
        expect(row.metadata).toEqual({ id: 'sess-0' });
        break;
      }
      expect(seen).toBe(1);
      expect(decryptSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      decryptSpy.mockRestore();
    }
  });

  it('W6a: discardPendingQueueV2Messages dispatches pending discards concurrently instead of sequentially', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const postSpy = vi.spyOn(axios, 'post').mockImplementation(async () => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return { data: { ok: true } } as any;
    });
    try {
      const count = await discardPendingQueueV2Messages({
        token: 'tok',
        sessionId: 'sess-1',
        localIds: ['id-1', 'id-2', 'id-3', 'id-4', 'id-5', 'id-6'],
        reason: 'manual',
      });
      expect(count).toBe(6);
      expect(peakInFlight).toBeGreaterThanOrEqual(4);
    } finally {
      postSpy.mockRestore();
    }
  });

  it('W6b: registerMachineUsageSourceRpcHandlers validates RPC input once (no redundant .parse() after .safeParse())', async () => {
    const handlers = new Map<string, (raw: unknown, ctx?: any) => Promise<unknown>>();
    registerMachineUsageSourceRpcHandlers({
      serverId: 'srv-1',
      machineId: 'mach-1',
      installationId: 'inst-1',
      custodianAccountId: 'acct-1',
      rpcHandlerManager: {
        registerHandler: (method: string, handler: any) => {
          handlers.set(method, handler);
        },
      } as any,
      service: {
        discover: async () => [],
        get: async () => [],
        setConsent: async () => ({} as any),
        stop: async () => ({} as any),
        setRoot: async () => ({} as any),
        deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
      },
    });
    const schema = USAGE_SOURCE_ACTION_INPUT_SCHEMAS[USAGE_SOURCE_GET_ACTION_ID];
    const parseSpy = vi.spyOn(schema, 'parse');
    const safeParseSpy = vi.spyOn(schema, 'safeParse');
    try {
      const handler = handlers.get(USAGE_SOURCE_GET_ACTION_ID)!;
      const result = await handler(
        { serverId: 'srv-1', machineId: 'mach-1', sourceId: 'src-1' },
        {
          signal: new AbortController().signal,
          machineAdmission: {
            serverId: 'srv-1',
            machineId: 'mach-1',
            installationId: 'inst-1',
            actorAccountId: 'acct-1',
            custodianAccountId: 'acct-1',
          },
          verifyMachineAdmissionCurrent: async () => true,
        },
      );
      expect(result).toEqual({ sources: [] });
      expect(safeParseSpy).toHaveBeenCalledTimes(1);
      expect(parseSpy).toHaveBeenCalledTimes(0);
    } finally {
      parseSpy.mockRestore();
      safeParseSpy.mockRestore();
    }
  });
});
