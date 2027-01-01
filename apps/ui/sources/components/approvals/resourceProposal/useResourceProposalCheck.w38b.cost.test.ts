import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { renderHook, flushHookEffects } from '@/dev/testkit';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { MachineStorageTrashMoveInputV1, PileReviewV1 } from '@happier-dev/protocol/storage/storageV1';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const daemonRpc = vi.hoisted(() =>
  vi.fn<Parameters<typeof createServerScopedMachineRpcBoundaryMock>[0]>(),
);
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => createServerScopedMachineRpcBoundaryMock(daemonRpc),
);
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    View: (props: any) => React.createElement('View', props, props.children),
    Pressable: (props: any) => React.createElement('Pressable', props, props.children),
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock().module;
});

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useResourceProposalCheck } = await import('./useResourceProposalCheck');

const MACHINE = 'machine-w38b-cost';
const GB = 1_000_000_000;

let homeId: string;
let webLocks: ReturnType<typeof installWebLockManagerMock> | undefined;

function buildStorageProposal(count: number): ApprovalRequestV2 {
  const items = Array.from({ length: count }, (_, i) => ({
    ref: {
      itemId: `item-${i}`,
      path: `/Users/leeroy/happier/item-${i}`,
      identity: { dev: '1', ino: String(i + 2), kind: 'directory' as const },
      collectedAt: 1,
      collectedBy: { accountId: 'account-1', kind: 'agent' as const },
    },
    expect: `claimed-item-${i}`,
    claimedVerdict: 'safe' as const,
    reason: { code: 'rebuilds' as const },
  }));
  const actionArgs: MachineStorageTrashMoveInputV1 = { machineId: MACHINE, items };
  const origin = {
    v: 1 as const,
    authority: 'account_automation' as const,
    surface: 'api' as const,
    caller: { kind: 'host' as const },
    serverId: 'local-A',
    serverIdentityId: 'srv_stable-home-a',
    accountId: 'account-1',
    principalId: 'principal-1',
    credentialId: 'credential-1',
    sessionId: 'session-1',
    machineId: MACHINE,
    target: { kind: 'session' as const, sessionId: 'session-1' },
    actionId: 'machines.storage.trash.move' as const,
    requestId: 'request-w38b-1',
  };
  const authorization = {
    v: 1 as const,
    token: 'approval-invocation-authorization',
    binding: {
      serverIdentityId: origin.serverIdentityId,
      accountId: origin.accountId,
      custodianAccountId: origin.accountId,
      installationId: 'installation-exact',
      principalId: origin.principalId,
      credentialId: origin.credentialId,
      grant: API_TOKEN_FULL_GRANT_V1,
      machineId: origin.machineId,
      actionId: origin.actionId,
      requestId: origin.requestId,
      target: origin.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
        v: 1,
        requestId: origin.requestId,
        target: origin.target,
        input: StrictJsonValueSchema.parse(actionArgs),
      }),
    },
  };
  const key = installationKeyPairFixture(new Uint8Array(32).fill(9));
  return ApprovalRequestV2Schema.parse({
    v: 2,
    status: 'open',
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy: { surface: 'system', sessionId: 'session-1' },
    requestedSurface: 'api',
    executionOriginV1: {
      ...origin,
      externalActionExecutionAuthorization: authorization,
      externalActionInputSignature: signExternalActionApprovalInputV1({
        authorizationToken: authorization.token,
        actionId: origin.actionId,
        target: origin.target,
        input: actionArgs,
        privateKey: key.secretKey,
      }),
    },
    actionId: origin.actionId,
    actionArgs,
    summary: 'Clean 250 storage items',
  });
}

describe('useResourceProposalCheck cost contract (W38-B)', () => {
  beforeEach(async () => {
    webLocks = installWebLockManagerMock();
    await home.reset();
    (await import('@/sync/domains/machines/storage/machineStorageStore')).machineStorageStore.reset();
    homeId = await home.addHome({
      name: 'Home A',
      serverUrl: 'https://proposal-home.example',
      serverIdentityId: 'srv_stable-home-a',
      accountId: 'account-1',
      currentAccount: true,
    });
    const machineRow = {
      ...createPlainMachineRowFixture({ id: MACHINE, accountId: 'account-1' }),
      installationId: 'installation-exact',
    };
    home.answer(homeId, 'GET /v1/machines', { body: [machineRow] });
    home.answer(homeId, `GET /v1/machines/${MACHINE}`, { body: { machine: machineRow } });
    storage.setState({
      machines: {},
      machineListByServerId: {
        [homeId]: [
          createMachineFixture({ id: MACHINE, activeAt: Date.now(), storageMode: 'plain', isShared: false }),
        ],
      },
      machineListStatusByServerId: { [homeId]: 'idle' },
    });
    daemonRpc.mockReset();
    daemonRpc.mockImplementation(async (call) => {
      if (call.method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK) {
        const payload = (call.payload ?? {}) as { refs?: ReadonlyArray<{ itemId: string; path: string }> };
        const refs = payload.refs ?? [];
        const present = refs.slice(0, Math.floor(refs.length * 0.8));
        const staying = refs.slice(Math.floor(refs.length * 0.8));
        const review: PileReviewV1 = {
          items: present.map((entry, idx) => ({
            ref: {
              itemId: entry.itemId,
              path: entry.path,
              identity: { dev: '1', ino: String(idx + 2), kind: 'directory' as const },
              collectedAt: 1,
              collectedBy: { accountId: 'account-1', kind: 'agent' as const },
            },
            expect: `claimed-${entry.itemId}`,
            verdict: 'safe',
            reason: { code: 'rebuilds' },
            size: { allocatedBytes: GB, freesBytes: GB, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
            absorbs: [],
          })),
          staying: staying.map((entry) => ({
            item: { itemId: entry.itemId, path: entry.path },
            reason: { code: 'missing' as const },
          })),
          countedOnceBytes: present.length * GB,
          totalFreesBytes: present.length * GB,
          trashVolumes: [],
        };
        return review;
      }
      throw new Error(`Unexpected RPC ${call.method}`);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await standardCleanup();
    webLocks?.restore();
  });

  it('indexes model.items by key in checkStorage instead of O(N^2) Array.prototype.find scans', async () => {
    const itemCount = 250;
    const request = buildStorageProposal(itemCount);

    let largeModelFindCalls = 0;
    const origFind = Array.prototype.find;
    Array.prototype.find = function (this: unknown[], predicate: any, thisArg?: any) {
      if (this.length === itemCount && typeof (this[0] as { key?: unknown } | undefined)?.key === 'string') {
        largeModelFindCalls += 1;
      }
      return origFind.call(this, predicate, thisArg);
    };

    try {
      const hook = await renderHook(() => useResourceProposalCheck(request, homeId));
      await vi.waitFor(async () => {
        await flushHookEffects();
        expect(hook.getCurrent()?.check.kind).toBe('ready');
      });
      const checked = hook.getCurrent()!.check;
      expect(checked.kind).toBe('ready');
      if (checked.kind === 'ready') {
        expect(checked.facts.size).toBe(itemCount);
        expect(checked.facts.get('item-0')?.status).toBe('present');
        expect(checked.facts.get(`item-${itemCount - 1}`)?.status).toBe('gone');
      }

      // On HEAD: 250 calls to model.items.find(...) (200 in items loop + 50 in staying loop) => O(N^2).
      // After O(N) Map indexing: 0 calls.
      expect(largeModelFindCalls).toBe(0);
    } finally {
      Array.prototype.find = origFind;
    }
  });
});
