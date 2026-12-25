import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionInputAdmissionReceiptV1Schema, type SessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { resolvePermissionModeForQueueingUserMessage } from '@/agent/runtime/permissions/modeFromUserMessage';
import type { PermissionMode } from '@/api/types';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionClientInteractionApi } from './sessionClientInteractionApi';

const axiosGetMock = vi.hoisted(() => vi.fn());
const axiosPostMock = vi.hoisted(() => vi.fn());
const socketAckMock = vi.hoisted(() => vi.fn());

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      get: axiosGetMock,
      post: axiosPostMock,
      isAxiosError: actual.default.isAxiosError,
    },
    get: axiosGetMock,
    post: axiosPostMock,
    isAxiosError: actual.isAxiosError,
  };
});

function createSocketStub() {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();
  const socket = {
    connected: true,
    emit: vi.fn(),
    emitWithAck: socketAckMock,
    timeout: vi.fn(() => socket),
    volatile: { emit: vi.fn() },
    on: vi.fn((event: string, handler: (...args: any[]) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
    }),
    off: vi.fn((event: string, handler: (...args: any[]) => void) => {
      handlers.get(event)?.delete(handler);
    }),
    trigger: (event: string, ...args: any[]) => {
      for (const handler of handlers.get(event) ?? []) {
        handler(...args);
      }
    },
    disconnect: vi.fn(),
  };
  return socket;
}

describe('permission mode of a message where the person\'s settings do not open', () => {
  beforeEach(() => {
    socketAckMock.mockReset();
  });

  function createApi(overrides: Partial<Parameters<typeof createSessionClientInteractionApi>[0]> = {}) {
    const socket = createSocketStub();
    const defaultContractResult = {
      mode: 'session_sync_v2_pending_input_v1' as const,
      runtimeActivity: 'v2' as const,
      pendingInput: 'v1' as const,
      publisherAuthority: 'indeterminate' as const,
      sessionConnectionEpoch: 1,
      socket: overrides.getSocket?.() ?? socket,
    };
    return createSessionClientInteractionApi({
      serverId: 'home',
      getServerIdentityId: () => 'home',
      sessionId: 's1',
      token: 'token-1',
      getClosed: () => false,
      setClosed: vi.fn(),
      getSocket: () => socket as never,
      getSessionConnectionEpoch: () => 1,
      getSessionSyncPendingInputServerContractResult: () => defaultContractResult,
      getUserSocket: () => socket as never,
      getSessionConnectionSupervisor: () => null,
      getRpcHandlerManager: () => ({ handleRequest: vi.fn(async () => null) }),
      getMetadata: () => null,
      setMetadata: vi.fn(),
      getMetadataVersion: () => 0,
      setMetadataVersion: vi.fn(),
      onMetadataUpdated: vi.fn(),
      offMetadataUpdated: vi.fn(),
      getAgentStateVersion: () => 0,
      getPendingClaimForegroundState: () => 'ready',
      getPendingWakeSeq: () => 0,
      getProviderInputBacklog: () => [],
      setProviderInputConsumer: vi.fn(),
      getProviderInputConsumerAttachedAtMs: () => null,
      setProviderInputConsumerAttachedAtMs: vi.fn(),
      wakePendingMaterialization: vi.fn(),
      kickUserSocketConnect: vi.fn(),
      catchUpSessionMessages: vi.fn(async () => {}),
      getLastObservedMessageSeq: () => 0,
      getStartupMessageCatchUpExplicitAfterSeq: () => null,
      getStartedByDaemonProcess: () => true,
      getMetadataStartedBy: () => null,
      getMetadataStartedFromDaemon: () => null,
      getStartupMessageCatchUpStarted: () => false,
      setStartupMessageCatchUpStarted: vi.fn(),
      enqueueSessionUserMessage: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(),
      reconcileTurnStatusBeforePendingMaterialization: vi.fn(async () => true),
      maybeScheduleUserSocketDisconnect: vi.fn(),
      handleSessionScopedUpdate: vi.fn(),
      hasPendingProviderInput: () => false,
      clearPendingMaterializedState: vi.fn(),
      getPendingQueueMaterializedLocalIdsSize: () => 0,
      markPendingQueueMaterializedLocalId: vi.fn(),
      shouldAttemptPendingMaterialization: () => true,
      getPendingQueueState: () => ({ known: false as const }),
      applyPendingQueueState: vi.fn(() => false),
      onPendingQueueStateChanged: vi.fn(),
      getStoredContentCryptoContext: () => ({
        mode: 'e2ee' as const,
        ctx: {
          encryptionKey: new Uint8Array(32),
          encryptionVariant: 'legacy' as const,
        },
      }),
      ...overrides,
    });
  }

  type Sender = Readonly<{ request?: Partial<SessionInputRequestV1>; receipt: Record<string, unknown> }>;
  const own: Sender = { receipt: { issuer: 'authenticatedAccount', actorAccountId: 'guest', sessionRelationship: 'owner' } };
  const others: Readonly<Record<string, Sender>> = {
    'a person who steers': { receipt: { issuer: 'authenticatedAccount', actorAccountId: 'editor', sessionRelationship: 'sharedEditor' } },
    // The computer could name any sender, so its word alone isn't the guest's.
    "the computer in the guest's name": { receipt: { issuer: 'authenticatedMachine' } },
    'an Agent': { request: { producer: 'sessionAction', sourceSession: { sourceSessionId: 'helper', sourceTurnId: 'helper-turn', via: 'action' },
      permission: { requestedPermissionCeiling: 'yolo' } }, receipt: { issuer: 'authenticatedMachine' } },
    'a plugin': { request: { producer: 'pluginSession', caller: { kind: 'plugin', pluginId: 'example.plugin', contributionLocalId: 'send' },
      permission: { requestedPermissionCeiling: 'yolo' } },
      receipt: { issuer: 'authenticatedMachine' } },
  };

  /** The mode a message runs in that names `named`, while this computer knows `known`. */
  async function admit(sender: Sender, known: PermissionMode, named: PermissionMode | undefined, toldAt = 1, followOwnMode = vi.fn(async () => undefined)): Promise<unknown> {
    socketAckMock.mockReset();
    const socket = createSocketStub();
    socketAckMock.mockResolvedValueOnce({ ok: true, didMaterialize: true, localId: 'm', didWrite: false, pendingCount: 1, pendingVersion: 2,
      message: { id: null, seq: null, localId: 'm', messageRole: 'user', createdAt: 1, updatedAt: 1, providerAction: 'send',
        deliveryState: { mode: 'provider', unresolved: true }, inputAdmissionReceipt: { v: 1, ...sender.receipt },
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'go on' }, localId: 'm', meta: {
          ...(named ? { permissionMode: named } : {}),
          happierInputRequestV1: { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {}, ...sender.request } } } } } })
      .mockResolvedValueOnce({ v: 1, result: { status: 'accepted', localId: 'm' } });
    const contract = { mode: 'session_sync_v2_pending_input_v1', runtimeActivity: 'v2', pendingInput: 'v1', publisherAuthority: 'v1',
      sessionConnectionEpoch: 1, socket };
    const api = createApi({
      getSocket: () => socket as never,
      readCurrentAutonomousCheckIn: async () => null,
      getSessionSyncPendingInputServerContractResult: () => contract,
      getSessionConnectionSupervisor: () => ({ getState: () => ({ phase: 'online' }) }) as never,
      getMetadata: () => createTestMetadata({ permissionMode: known, permissionModeUpdatedAt: toldAt }),
      isModeSealed: () => true,
      followOwnMode,
      getStoredContentCryptoContext: () => ({ mode: 'plain' as const, ctx: null }),
      getPendingQueueState: () => ({ known: true as const, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 }),
      applyPendingQueueState: vi.fn(() => true),
      deliverMaterializedUserMessageToAgentQueue: vi.fn(() => true),
    } as any);
    const outcome = await api.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    const settlement = socketAckMock.mock.calls.find(([event]) => event === 'session-pending-admission-settlement-v1')?.[1];
    if (!settlement) throw new Error(JSON.stringify([outcome, socketAckMock.mock.calls]).slice(0, 1500));
    const meta = settlement.decision.finalContent?.v.meta;
    if (!meta) return settlement.decision;
    const mode = resolvePermissionModeForQueueingUserMessage({ currentPermissionMode: known, messagePermissionModeRaw: named,
      inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({ v: 1, ...sender.receipt }), organizationPolicy: { status: 'absent' },
      causalPermissionAuthority: meta.happierInputAuthorityV1.permission });
    return mode.ok ? mode.queuePermissionMode : mode;
  }

  // This computer can't read a later choice of the guest. Their own message names it.
  it.each([['default', 'yolo', 'default'], ['read-only', 'yolo', 'default'], ['read-only', 'default', 'default'], ['default', 'read-only', 'read-only'],
    ['plan', 'default', 'default'], ['read-only', undefined, 'read-only']] as const)('knows %s, the guest writes with %s: %s', async (known, named, admitted) => {
    expect(await admit(own, known, named)).toBe(admitted);
  });

  // A Session that started again after a stop has no word of the guest since: "at 0".
  it.each([['default', 'yolo', 'yolo'], ['default', 'safe-yolo', 'safe-yolo'], ['read-only', 'yolo', 'yolo'], ['read-only', 'read-only', 'read-only'],
    ['default', 'read-only', 'read-only'], ['read-only', undefined, 'read-only']] as const)('started again in %s, the guest writes with %s: %s', async (known, named, admitted) => {
    expect(await admit({ receipt: { ...own.receipt, verifiedPresentUser: true } }, known, named, 0)).toBe(admitted);
  });

  // Their own tool servers ask by the Session's mode, not by the message's.
  it('makes the mode their message names the mode of a Session that started again, for nobody else', async () => {
    const verified = { receipt: { ...own.receipt, verifiedPresentUser: true } };
    const followed = async (sender: Sender, known: PermissionMode, named: PermissionMode | undefined, toldAt: number) => {
      const follow = vi.fn(async () => undefined);
      await admit(sender, known, named, toldAt, follow);
      return follow.mock.calls;
    };
    expect(await followed(verified, 'default', 'yolo', 0)).toEqual([['yolo']]);
    expect(await followed(verified, 'read-only', 'yolo', 0)).toEqual([['yolo']]);
    expect(await followed(verified, 'read-only', undefined, 0)).toEqual([]);
    expect(await followed(verified, 'read-only', 'yolo', 1)).toEqual([]);
    for (const sender of [own, ...Object.values(others)]) expect(await followed(sender, 'read-only', 'yolo', 0)).toEqual([]);
  });

  it('goes no higher than the default for a sign-in of the guest that the Home did not verify as a person', async () => {
    expect(await admit(own, 'default', 'yolo', 0)).toBe('default');
    expect(await admit(own, 'read-only', 'yolo', 0)).toBe('default');
  });

  it.each(Object.entries(others).flatMap(([name, sender]) => [[name, sender, 1], [`${name} after a stop`, sender, 0]] as const))(
    'never raises the mode for %s', async (_name, sender, toldAt) => {
      expect(await admit(sender, 'default', 'yolo', toldAt)).toBe('default');
      expect(await admit(sender, 'read-only', 'yolo', toldAt)).toBe('read-only');
      expect(await admit(sender, 'read-only', undefined, toldAt)).toBe('read-only');
    });
});
