import {
  QualifiedConnectedAccountGroupV4Schema,
  qualifiedConnectedAccountGroupMemberSelectorKeyV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '@/daemon/connectedServices/runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { describe, expect, it } from 'vitest';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema, type ConnectedServicePoolSelectionGetRequestV1, type ConnectedServicePoolSelectionGetResponseV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import { registerMachineConnectedAccountRpcHandlers } from './rpcHandlers.connectedAccounts';

const group = { service: { pluginId: 'example.accounts', localId: 'service' }, groupId: 'pool' };
const projection = {
  group, observedAtMs: 1_000,
  selection: {
    selected: null, reason: 'manual_strategy', excluded: [],
    decisionTrace: {
      activeProfileId: 'account', reason: 'manual_strategy', strategy: 'manual', selectionBasis: 'manual_strategy',
      sticky: false, orderedEligibleCandidates: [], candidates: [],
    },
  },
} as const;

function register(readPoolSelection?: (request: ConnectedServicePoolSelectionGetRequestV1) => Promise<unknown>) {
  const handlers = new Map<string, RpcHandler>();
  registerMachineConnectedAccountRpcHandlers({
    machineId: 'machine', getRuntime: () => null,
    // The owner port is a wire boundary; malformed fixtures deliberately violate its declared result.
    getPoolSelectionRead: () => readPoolSelection
      ? async request => await readPoolSelection(request) as ConnectedServicePoolSelectionGetResponseV1
      : null,
    rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
  });
  const handler = handlers.get(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD);
  if (!handler) throw new Error('pool selection read is not registered');
  return handler;
}

describe('connected-account pool selection RPC', () => {
  it('returns the owner projection and refuses a different machine without reading it', async () => {
    const handler = register(async () => projection);
    const context = { signal: new AbortController().signal } satisfies RpcHandlerContext;
    await expect(handler({ machineId: 'machine', group }, context)).resolves.toEqual(projection);
    const rejectingHandler = register(async () => { throw new Error('wrong machine must not read'); });
    await expect(rejectingHandler({ machineId: 'other', group }, context)).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_owner_unavailable',
    });
  });

  it.each([true, false])('selects the sole borrowed member with a quota runtime present=%s', async quotaRuntimeOnline => {
    const memberKey = 'borrowed-share';
    const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: group, incarnation: 'fixture-pool', displayName: null,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'least_limited' },
      activeConnectedAccountId: null, activeTeamCredentialMemberKey: memberKey,
      generation: 1, runtimeStateRevision: 0, state: { activeSince: { memberKey, atMs: 1 } },
      createdAt: 1, updatedAt: 1,
      members: [{
        v: 1, memberKey, teamCredential: { teamId: 'team', resourceId: 'share' },
        enabled: true, priority: 10, state: {}, createdAt: 1, updatedAt: 1,
      }],
    });
    let quotaReads = 0;
    const unexpectedEffect = async () => { throw new Error('selection read cannot mutate pool state'); };
    const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
      token: 'recipient-fixture', nowMs: () => 1_000,
      api: {
        readGroup: async () => currentGroup,
        listAccounts: async () => ({ service: group.service, accounts: [] }),
        setActiveAccount: unexpectedEffect, updateRuntimeState: unexpectedEffect,
      },
      applyGeneration: unexpectedEffect,
      ...(quotaRuntimeOnline ? { hydrateQuotaSnapshotsForGroup: async () => { quotaReads++; } } : {}),
    });
    const context = { signal: new AbortController().signal } satisfies RpcHandlerContext;
    await expect(register()({ machineId: 'machine', group }, context)).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_runtime_unavailable',
    });
    const handler = register(async request => ({
      group,
      ...await coordinator.readSelection({
        serviceId: request.group.service, groupId: request.group.groupId, hypothetical: request.hypothetical,
      }),
    }));
    const profileId = qualifiedConnectedAccountGroupMemberSelectorKeyV4({ memberKey });
    const baseline = ConnectedServicePoolSelectionGetResponseV1Schema.parse(await handler({ machineId: 'machine', group }, context));
    expect(baseline).toMatchObject({
      activeAccountRef: null,
      selection: {
        selected: { profileId, leastLimitedScore: null },
        excluded: [],
        decisionTrace: {
          activeProfileId: profileId,
          candidates: [{ profileId, decision: 'selected', quotaEvidence: { status: 'stale_or_missing' } }],
        },
      },
    });
    const hypothetical = { strategy: 'least_limited', atMs: 1796160600000 };
    await expect(handler({ machineId: 'machine', group, hypothetical }, context))
      .resolves.toEqual({ ...baseline, hypothetical });
    await expect(handler({ machineId: 'machine', group }, context)).resolves.toEqual(baseline);
    expect(quotaReads).toBe(0);
  });

  it('withholds owner data after cancellation or loss of admitted machine authority', async () => {
    const controller = new AbortController();
    const cancelled = register(async () => { controller.abort(); return projection; });
    await expect(cancelled({ machineId: 'machine', group }, { signal: controller.signal })).resolves.toMatchObject({ status: 'unavailable' });
    let current = true;
    const retired = register(async () => { current = false; return projection; });
    await expect(retired({ machineId: 'machine', group }, {
      signal: new AbortController().signal, verifyMachineAdmissionCurrent: async () => current,
    })).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('refuses malformed owner data rather than returning an opaque success', async () => {
    const handler = register(async () => ({ ...projection, selection: { ...projection.selection, unexpected: true } }));
    await expect(handler({ machineId: 'machine', group })).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_response_invalid',
    });
    const mismatched = register(async () => ({ ...projection, group: { ...group, groupId: 'another-pool' } }));
    await expect(mismatched({ machineId: 'machine', group })).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_response_invalid',
    });
  });
});
