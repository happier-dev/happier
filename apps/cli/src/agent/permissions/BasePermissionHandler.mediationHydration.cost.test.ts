import { describe, expect, it, vi } from 'vitest';
import { BasePermissionHandler } from './BasePermissionHandler';
import type { PermissionMediationRecordStore } from './mediation/permissionMediationRecordStore';

class FakeRpcHandlerManager {
  handlers = new Map<string, (payload: any, context?: any) => any>();
  registerHandler(name: string, handler: any) {
    this.handlers.set(name, handler);
  }
}

class FakeSession {
  sessionId: string;
  rpcHandlerManager = new FakeRpcHandlerManager();
  agentState: any;

  constructor(sessionId = 'session-1', agentState: any = { requests: {}, completedRequests: {} }) {
    this.sessionId = sessionId;
    this.agentState = agentState;
  }

  getAgentStateSnapshot() {
    return this.agentState;
  }

  getMetadataSnapshot() {
    return {};
  }

  getServerFeaturesSnapshot() {
    return { status: 'ready', features: { capabilities: { serverIdentity: { serverIdentityId: 'home-one' } } } };
  }

  updateAgentState(updater: (state: any) => any) {
    this.agentState = updater(this.agentState);
    return this.agentState;
  }

  updateAgentStateRequestSettlement(updater: (state: any) => any) {
    this.agentState = updater(this.agentState);
    return Promise.resolve();
  }
}

class TestPermissionHandler extends BasePermissionHandler {
  protected getLogPrefix(): string {
    return '[TestPermCost]';
  }
}

function createCountingMediationStore() {
  const list = vi.fn<PermissionMediationRecordStore['list']>(async () => ({
    status: 'ready' as const,
    records: [],
    nextCursor: null,
    hasNext: false,
  }));
  const store: PermissionMediationRecordStore = {
    read: vi.fn(async () => ({ status: 'absent' as const })),
    createExpectedAbsent: vi.fn(async () => ({ status: 'unavailable' as const })),
    list,
    pruneInactive: vi.fn(async () => ({ status: 'unavailable' as const })),
    compareAndSet: vi.fn(async () => ({ status: 'unavailable' as const })),
  };
  return { store, list };
}

describe('BasePermissionHandler remote mediation hydration cost contract', () => {
  it('makes 0 remote mediation ledger list HTTP calls across ordinary session births and session swaps', async () => {
    const { store, list } = createCountingMediationStore();
    const initialSession = new FakeSession('session-ordinary-0');
    const handler = new TestPermissionHandler(initialSession as any, { mediationRecordStore: store });

    for (let i = 1; i <= 19; i += 1) {
      handler.updateSession(new FakeSession(`session-ordinary-${i}`) as any);
    }
    await Promise.resolve();

    // Ordinary non-mediated sessions must not eagerly scan the remote mediation ledger on birth or swap.
    expect(list).toHaveBeenCalledTimes(0);

    // First actual remote mediation operation lazily hydrates once, then reads its page.
    const grants = await handler.listMediatedPermissionGrants({
      viewer: { kind: 'mediatorPlugin', pluginId: 'happier.channels' },
      limit: 50,
    });
    expect(grants).toEqual({ grants: [], nextCursor: null });
    expect(list).toHaveBeenCalledTimes(2);

    // Subsequent mediation queries reuse the completed hydration without re-hydrating.
    await handler.listMediatedPermissionGrants({
      viewer: { kind: 'mediatorPlugin', pluginId: 'happier.channels' },
      limit: 50,
    });
    expect(list).toHaveBeenCalledTimes(3);

    await handler.reset();
  });

  it('shares an unavailable hydration and retries when the same Session next requests grants', async () => {
    const { store, list } = createCountingMediationStore();
    list.mockResolvedValueOnce({ status: 'unavailable' });
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any, { mediationRecordStore: store });
    const query = { viewer: { kind: 'mediatorPlugin', pluginId: 'happier.channels' }, limit: 50 } as const;

    try {
      await Promise.allSettled([
        handler.listMediatedPermissionGrants(query),
        handler.listMediatedPermissionGrants(query),
      ]);
      expect(list).toHaveBeenCalledTimes(1);

      await expect(handler.listMediatedPermissionGrants(query)).resolves.toEqual({ grants: [], nextCursor: null });
      expect(list).toHaveBeenCalledTimes(3);
    } finally {
      await handler.reset();
    }
  });

  it('still eagerly hydrates on startup when persisted agentState carries a remote mediation settlement or claim', async () => {
    const withSettlement = createCountingMediationStore();
    const settlementSession = new FakeSession('session-mediated-grant', {
      requests: {},
      completedRequests: {
        'req-1': {
          tool: 'Bash',
          arguments: { command: 'ls' },
          status: 'approved',
          decision: 'approved_for_session',
          createdAt: 1,
          completedAt: 2,
          turnId: 'turn-1',
          remoteMediationSettlementId: 'settlement-1',
        },
      },
    });
    const settlementHandler = new TestPermissionHandler(settlementSession as any, {
      mediationRecordStore: withSettlement.store,
    });
    await Promise.resolve();
    expect(withSettlement.list).toHaveBeenCalledTimes(1);
    await settlementHandler.reset();

    const withClaim = createCountingMediationStore();
    const claimSession = new FakeSession('session-mediated-claim', {
      requests: {
        'req-2': {
          tool: 'Bash',
          arguments: { command: 'pwd' },
          createdAt: 1,
          turnId: 'turn-2',
          permissionResponseClaimV1: { version: 1, origin: 'remoteMediation' },
        },
      },
      completedRequests: {},
    });
    const claimHandler = new TestPermissionHandler(claimSession as any, {
      mediationRecordStore: withClaim.store,
    });
    await Promise.resolve();
    expect(withClaim.list).toHaveBeenCalledTimes(1);
    await claimHandler.reset();
  });
});
