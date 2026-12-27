import {
  QualifiedConnectedAccountGroupV4Schema,
  qualifiedConnectedAccountGroupMemberSelectorKeyV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildProviderAccountUsageRecordId, buildQualifiedPluginContributionKey, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER,
  ProviderBrokerQuotaOpenRequestV4Schema, type ProviderBrokerQuotaOpenResponseV4 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import axios from '@/api/client/credentialAxios';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '@/daemon/connectedServices/runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { createTeamCredentialQuotaReader, openTeamCredentialQuotaAtHome } from '@/providers/broker/teamCredentialQuotaClient';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD, CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema, type ConnectedServicePoolSelectionGetRequestV1, type ConnectedServicePoolSelectionGetResponseV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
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

function register(readPoolSelection?: (request: ConnectedServicePoolSelectionGetRequestV1) => Promise<unknown>,
  method = CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD as string) {
  const handlers = new Map<string, RpcHandler>();
  registerMachineConnectedAccountRpcHandlers({
    machineId: 'machine', getRuntime: () => null,
    // The owner port is a wire boundary; malformed fixtures deliberately violate its declared result.
    getPoolSelectionRead: () => readPoolSelection
      ? async request => await readPoolSelection(request) as ConnectedServicePoolSelectionGetResponseV1
      : null,
    rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
  });
  const handler = handlers.get(method);
  if (!handler) throw new Error('pool selection read is not registered');
  return handler;
}

describe('connected-account pool selection RPC', () => {
  it.each(['borrowed', 'mixed', 'refused', 'legacy', 'expired', 'plain-transport'] as const)(
    'ranks quota from the signed-in recipient broker read for a %s pool',
    async scenario => {
      const members = [31, 100].map(remainingPct => ({
        v: 1 as const, memberKey: String(remainingPct), teamCredential: { teamId: 'team', resourceId: String(remainingPct) },
        enabled: true, priority: remainingPct, state: {}, createdAt: 1, updatedAt: 1,
      }));
      const ownedProfile = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: group.service, accountId: 'owned' }, status: 'connected',
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        configurationReady: true, configurationRevision: null, scopes: [],
      });
      const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        v: 1, ref: group, incarnation: 'fixture-pool', displayName: null,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'least_limited', softSwitchRemainingPercent: 35 },
        activeConnectedAccountId: null, activeTeamCredentialMemberKey: members[0]!.memberKey,
        generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
        members: [...members, ...(scenario === 'mixed' ? [{
          v: 1, connectedAccountId: 'owned', enabled: true, priority: 1, state: {}, createdAt: 1, updatedAt: 1,
        }] : [])],
      });
      const accountUsageStore = createProviderAccountUsageStore();
      if (scenario === 'mixed') {
        const recordKey = { providerId: 'example', accountSubjectId: 'owned', subjectKind: 'subscription' as const, quotaScope: 'account' as const };
        accountUsageStore.recordSnapshot({
          v: 1, providerId: 'example', recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
          accountSubject: { kind: 'providerSubject', id: 'owned' }, observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 500,
          source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
          meters: [{ meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown', utilizationPct: 40,
            remainingPct: 60, resetsAt: 100_000, status: 'ok', details: { limitCategory: 'usage_limit' } }],
        }, { sources: [{ serviceId: buildQualifiedPluginContributionKey(group.service), profileId: 'owned',
          bindingKind: 'group_member', groupId: group.groupId, groupGeneration: 1 }] });
      }

      const forbidden = async () => { throw new Error('selection cannot mutate or open a plaintext carrier'); };
      const reads: string[] = [];
      const token = scenario === 'refused' ? 'outsider' : 'recipient';
      const home = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        expect(new URL(String(url)).pathname).toBe(PROVIDER_BROKER_OPEN_HTTP_PATH_V1);
        const request = ProviderBrokerQuotaOpenRequestV4Schema.parse(body);
        expect(request.consumer).toMatchObject({ kind: 'quota_read' });
        expect(request.initiatorMachineId).toBe(scenario === 'plain-transport' ? undefined : 'machine');
        expect(config?.headers).toMatchObject({ [PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER]: '1' });
        reads.push(request.resourceId);
        const granted = config?.headers?.authorization === 'Bearer recipient';
        const data = (scenario === 'plain-transport' ? { ok: false, reasonCode: 'machine_required' } : granted ? {
          ok: true, routes: [],
          plainWindows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000,
            remainingPct: Number(request.resourceId), resetsAt: 100_000, observations: 1 }],
        } : { ok: false, reasonCode: 'access_removed' }) satisfies ProviderBrokerQuotaOpenResponseV4;
        const headers = granted && scenario !== 'legacy' ? { [PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER]: '900,500' } : {};
        return { status: 200, data, headers };
      });
      onTestFinished(() => home.mockRestore());
      const readTeamCredentialQuota = createTeamCredentialQuotaReader({
        initiatorMachineId: 'machine', initiatorAccountId: token, openTunnel: forbidden,
        openBroker: (request, signal, includeFreshness) => openTeamCredentialQuotaAtHome({
          serverHttpBaseUrl: 'https://home.test', request, signal, includeFreshness,
          requestHeaders: { authorization: `Bearer ${token}` },
        }),
      });
      const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
        token, nowMs: () => 1_000, accountUsageStore, readTeamCredentialQuota,
        api: {
          readGroup: async () => currentGroup,
          listAccounts: scenario === 'mixed' ? async () => ({ service: group.service, accounts: [ownedProfile] }) : forbidden,
          setActiveAccount: forbidden, updateRuntimeState: forbidden,
        },
        applyGeneration: forbidden,
      });
      const handler = register(async (request) => ({
        group, ...await coordinator.readSelection({
          serviceId: request.group.service, groupId: request.group.groupId, hypothetical: request.hypothetical,
          includeBorrowedQuota: request.includeBorrowedQuota,
          ...(scenario === 'plain-transport' ? { plainBorrowedQuotaOnly: true } : {}),
        }),
      }));
      const request = { machineId: 'machine', group, includeBorrowedQuota: true,
        ...(scenario === 'expired' ? { hypothetical: { atMs: 1_400 } } : {}) };
      const result = ConnectedServicePoolSelectionGetResponseV1Schema.parse(await handler(request));
      if (!('selection' in result)) throw new Error(result.code);
      const high = qualifiedConnectedAccountGroupMemberSelectorKeyV4(members[1]!);
      expect(result.borrowedQuota).toHaveLength(2);
      expect(result.borrowedQuota?.find(member => member.profileId === high)?.windows).toEqual(scenario === 'refused' || scenario === 'plain-transport' ? [] : [
        { meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000, remainingPct: 100, resetsAt: 100_000 },
      ]);
      if (scenario === 'borrowed' || scenario === 'mixed') {
        expect(result.selection.selected).toMatchObject({ profileId: high, leastLimitedScore: 100 });
        expect(result.selection.decisionTrace.orderedEligibleCandidates.map(candidate => candidate.leastLimitedScore))
          .toEqual(scenario === 'mixed' ? [100, 60, 31] : [100, 31]);
        expect(result.selection.decisionTrace.candidates.find(candidate => candidate.profileId === high)?.quotaEvidence)
          .toMatchObject({ status: 'fresh', capturedAtMs: 900 });
      } else {
        expect(result.selection.decisionTrace.candidates.map(candidate => candidate.quotaEvidence))
          .toEqual([{ status: 'stale_or_missing' }, { status: 'stale_or_missing' }]);
        expect(result.selection.decisionTrace.orderedEligibleCandidates.map(candidate => candidate.leastLimitedScore)).toEqual([null, null]);
      }
      expect(reads.sort()).toEqual(['100', '31']);
    },
  );

  it('returns the exhausted pool’s next retry in both selection reads', async () => {
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service: group.service, accountId: 'owned' }, status: 'connected', authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      configurationReady: true, configurationRevision: null, scopes: [],
    });
    const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: group, incarnation: 'fixture-pool', displayName: null,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'least_limited' },
      activeConnectedAccountId: 'owned', generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, connectedAccountId: 'owned', enabled: true, priority: 1, state: {}, createdAt: 1, updatedAt: 1 }],
    });
    const store = createProviderAccountUsageStore();
    const recordKey = { providerId: 'example', accountSubjectId: 'owned', subjectKind: 'subscription' as const, quotaScope: 'account' as const };
    store.recordSnapshot({
      v: 1, providerId: 'example', recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      accountSubject: { kind: 'providerSubject', id: 'owned' }, observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 500,
      source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown', utilizationPct: 100,
        remainingPct: 0, resetsAt: 100_000, status: 'ok', details: { limitCategory: 'usage_limit' } }],
    }, { sources: [{ serviceId: buildQualifiedPluginContributionKey(group.service), profileId: 'owned',
      bindingKind: 'group_member', groupId: group.groupId, groupGeneration: 1 }] });
    const unexpected = async () => { throw new Error('Pool selection cannot mutate the group'); };
    const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
      token: 'fixture', nowMs: () => 1_000, accountUsageStore: store,
      api: { readGroup: async () => currentGroup, listAccounts: async () => ({ service: group.service, accounts: [profile] }),
        setActiveAccount: unexpected, updateRuntimeState: unexpected },
      applyGeneration: unexpected,
    });
    const read = async (request: ConnectedServicePoolSelectionGetRequestV1) => ({
      group, ...await coordinator.readSelection({ serviceId: request.group.service, groupId: request.group.groupId }),
    });
    const expected = { selection: { selected: null, nextQuotaRetry: { profileId: 'owned', retryAtMs: 100_000 } } };
    const sendPoolSelectionResult = vi.fn(async () => null);
    const context = { signal: new AbortController().signal, sendPoolSelectionResult } satisfies RpcHandlerContext;
    const groups = [{ group }, { group }];
    const [single, batch] = await Promise.all([
      register(read)({ machineId: 'machine', group }),
      register(read, CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD)({ machineId: 'machine', groups }, context),
    ]);
    expect(single).toMatchObject(expected);
    expect(batch).toMatchObject({ result: expected });
    expect(sendPoolSelectionResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      result: expect.objectContaining({ selection: expect.objectContaining(expected.selection) }),
    }));
  });

  it('returns the owner projection and refuses a different machine without reading it', async () => {
    const handler = register(async () => projection);
    const context = { signal: new AbortController().signal } satisfies RpcHandlerContext;
    await expect(handler({ machineId: 'machine', group }, context)).resolves.toEqual(projection);
    const rejectingHandler = register(async () => { throw new Error('wrong machine must not read'); });
    await expect(rejectingHandler({ machineId: 'other', group }, context)).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_owner_unavailable',
    });
  });

  it('settles two group reads independently under one admitted selection RPC', async () => {
    const controller = new AbortController();
    const other = { ...group, groupId: 'other' };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const read = vi.fn(async (request: ConnectedServicePoolSelectionGetRequestV1) => {
      if (request.group.groupId === other.groupId) {
        await held;
        throw new Error('Second group is temporarily unavailable');
      }
      return projection;
    });
    const handler = register(read, CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD);
    const sendPoolSelectionResult = vi.fn(async () => null);
    const context = { signal: controller.signal, sendPoolSelectionResult };
    const request = { machineId: 'machine', groups: [{ group }, { group: other }] };
    const settlement = Promise.resolve(handler(request, context));
    try {
      await expect.poll(() => sendPoolSelectionResult.mock.calls).toEqual([[{ index: 0, result: projection }]]);
      expect(read.mock.calls.map(([input]) => input.group)).toEqual([group, other]);
    } finally { release(); }
    await expect(settlement).resolves.toEqual({ index: 1,
      result: { status: 'unavailable', code: 'connected_account_daemon_runtime_unavailable' } });
    expect(sendPoolSelectionResult).toHaveBeenCalledTimes(1);
    read.mockClear();
    await expect(handler({ ...request, machineId: 'foreign' }, context)).resolves.toEqual({
      status: 'unavailable', code: 'connected_account_daemon_owner_unavailable',
    });
    expect(read).not.toHaveBeenCalled();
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
