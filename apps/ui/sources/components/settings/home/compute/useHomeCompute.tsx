import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeAccessV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { useDestinationVisibility } from '@/components/appShell/workspace/destinationInstanceContext';
import { computeProviderUpdates, isComputeOutdated, useComputeWrite, type ComputeOutcome, type ComputeOwner, type ComputeState, type ComputeWriteResult } from '@/components/settings/compute/computeOwner';
import { asksComputePolicy } from '@/components/settings/compute/computePresentation';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationComputePath, homeAdministrationComputeProviderPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { homeGovernanceFailureNotice, homePagedReadFailureLabel } from '@/components/settings/home/governance/homeGovernanceLabels';
import { HomePagedReadFailure } from '@/components/settings/home/governance/HomePagedReadFailure';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { useHomeAdministration } from '@/hooks/home/useHomeAdministration';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { homeComputeRead, subscribeHomeComputeChange } from '@/sync/engine/home/governance/homeComputeRead';
import {
  connectHomeComputeProvider,
  deleteUnrecordedComputer,
  listHomeComputeMachines,
  removeHomeComputeProvider,
  replaceHomeComputeProviderKey,
  setHomeComputeAccess,
  setHomeComputeProviders,
  stopHomeComputeMachine,
} from '@/sync/ops/home/homeComputeOperations';
import type { HomeGovernanceValueMutationOutcome } from '@/sync/ops/home/homeGovernanceOperations';
import {
  brokerComputeUnavailable, prepareComputeProviderConnect, prepareComputeProviderReplace, prepareHomeComputeBrokerAbandonment,
  prepareHomeComputeBrokerWithdrawal, previewHomeComputeBrokerRemoval,
} from '@/sync/ops/home/homeComputeBroker';
import { t } from '@/text';

import { showHomeComputeKeySheet } from './HomeComputeKeySheet';

/** The Home's compute state for its owner; nobody else's page asks for it. */
export function useHomeCompute(serverId: string) {
  const binding = useHomeAdministration(serverId);
  const visible = useDestinationVisibility();
  const isOwner = binding.kind === 'bound' && binding.state.kind === 'ready' && binding.state.projection.capabilities.manageHomeSettings;
  return useHomeAdministrationRead(isOwner ? homeComputeRead : null, binding.kind === 'bound' ? binding.scope : null, undefined, visible);
}

export type HomeComputeOwner = ComputeOwner<HomeComputeReadV1> & Readonly<{
  setAccess: (change: (access: HomeComputeAccessV1) => HomeComputeAccessV1) => Promise<ComputeWriteResult>;
  setDailySpend: (dailySpendUsd: number | null) => Promise<ComputeWriteResult>;
  setMonthlySpend?: (monthlySpendUsd: number | null) => Promise<ComputeWriteResult>;
}>;

/** The Home as the owner of its compute providers, for the pages it shares with a Team. */
export function useHomeComputeOwner(context: HomeAdministrationContext): HomeComputeOwner {
  const { scope, credentialLifetime, mutationsAvailable, requestApproval } = context;
  const { snapshot, refresh, adopt } = useHomeCompute(scope.serverId);
  const state = React.useMemo<ComputeState<HomeComputeReadV1>>(() => ({
    read: snapshot?.data ?? null,
    readAt: snapshot?.readAt ?? null,
    failure: snapshot?.failure ? homeGovernanceFailureNotice(snapshot.failure, { effect: 'read' }).body : null,
    isLoading: snapshot?.loading === true,
    refresh,
  }), [refresh, snapshot]);
  const write = useComputeWrite(state, adopt);
  const subscribeMachineChanges = React.useCallback((onChange: () => void) =>
    subscribeHomeComputeChange(scope.serverId, onChange), [scope.serverId]);
  return React.useMemo<HomeComputeOwner>(() => {
    const settle = async <Value,>(sent: Promise<HomeGovernanceValueMutationOutcome<Value>>): Promise<ComputeOutcome<Value>> => {
      const outcome = await sent;
      if (outcome.kind === 'succeeded') return outcome;
      if (outcome.kind === 'approval_pending') {
        requestApproval?.(outcome.artifactId);
        return { kind: 'waiting' };
      }
      return { kind: 'failed', failure: { code: outcome.failure.code, ...homeGovernanceFailureNotice(outcome.failure) }, isOutdated: isComputeOutdated(outcome.failure) };
    };
    return {
      testID: 'home-compute',
      scope,
      ...(credentialLifetime === undefined ? {} : { lifetime: credentialLifetime }),
      listKey: JSON.stringify([scope.serverId, scope.accountId]),
      state,
      canChange: mutationsAvailable && state.read?.isDeploymentLocked === false && state.failure === null,
      canChangeMachines: mutationsAvailable,
      setProviders: (change) => write((read) => settle(setHomeComputeProviders({ scope, expectedRevision: read.revision,
        ...asksComputePolicy(read), providers: computeProviderUpdates(read.providers, change) }))),
      setDailySpend: (dailySpendUsd) => write((read) =>
        settle(setHomeComputeProviders({ scope, expectedRevision: read.revision, dailySpendUsd, ...asksComputePolicy(read) }))),
      ...(state.read?.payerSpendLimits === undefined ? {} : {
        setMonthlySpend: (monthlySpendUsd: number | null) => write((read) =>
          settle(setHomeComputeProviders({ scope, expectedRevision: read.revision, monthlySpendUsd, ...asksComputePolicy(read) }))),
      }),
      setAccess: (change) => write((read) =>
        settle(setHomeComputeAccess({ scope, expectedRevision: read.revision, access: change(read.access), ...asksComputePolicy(read) }))),
      connect: (input) => write(async read => {
        const prepared = await prepareComputeProviderConnect({ scope, read }, input);
        return settle('kind' in prepared ? Promise.resolve(prepared)
          : connectHomeComputeProvider({ scope, ...asksComputePolicy(read), ...prepared }));
      }),
      replaceKey: (input) => write(async read => {
        const prepared = await prepareComputeProviderReplace({ scope, read }, input);
        return settle('kind' in prepared ? Promise.resolve(prepared)
          : replaceHomeComputeProviderKey({ scope, ...asksComputePolicy(read), ...prepared }));
      }),
      previewRemoval: async (entry) => {
        const result = entry.broker ? await previewHomeComputeBrokerRemoval(scope, entry.broker) : brokerComputeUnavailable;
        return result.kind === 'succeeded' ? result : {
          kind: 'failed', failure: { code: result.failure.code, ...homeGovernanceFailureNotice(result.failure, { effect: 'read' }) },
          isOutdated: isComputeOutdated(result.failure),
        };
      },
      remove: (providerId, confirmation) => write(async (read) => {
        const { revision, providers } = read;
        const request = { scope, expectedRevision: confirmation?.revision ?? revision, providerId };
        const entry = providers.find(({ entry }) => entry.id === providerId)?.entry.broker;
        if (!confirmation && !entry) return settle(removeHomeComputeProvider({ ...request, ...asksComputePolicy(read) }));
        if (entry && confirmation) {
          const brokerRequest = { ...request, ...asksComputePolicy(read), includeProviderPolicy: true } as const;
          const { removal } = confirmation;
          if (removal.kind === 'homeOnly') {
            return settle(removeHomeComputeProvider({ ...brokerRequest, removeWithoutBrokerWithdrawal: true }));
          }
          if (removal.kind === 'withdrawal') {
            const withdrawal = await prepareHomeComputeBrokerWithdrawal(scope, entry).catch(() => null);
            if (withdrawal) return settle(removeHomeComputeProvider({ ...brokerRequest, withdrawal }));
          } else {
            const abandonment = await prepareHomeComputeBrokerAbandonment(scope, entry, removal.managedIds).catch(() => null);
            if (abandonment) return settle(removeHomeComputeProvider({ ...brokerRequest, abandonment }));
          }
        }
        return settle(Promise.resolve(brokerComputeUnavailable));
      }),
      subscribeMachineChanges,
      listMachines: (cursor) => listHomeComputeMachines({ scope, cursor }),
      stopMachine: (managedId) => settle(stopHomeComputeMachine({ scope, managedId })),
      deleteLeftover: (computer) => settle(deleteUnrecordedComputer({ scope, ...computer })),
      machinesReadFailure: {
        label: (failure) => homePagedReadFailureLabel(failure, t('homeGovernance.compute.runningFailed')),
        render: (failed) => <HomePagedReadFailure {...failed} fallback={t('homeGovernance.compute.runningFailed')} serverId={scope.serverId} />,
      },
      showKeySheet: (target) => showHomeComputeKeySheet({ context, target }),
      listPath: homeAdministrationComputePath(scope.serverId),
      providerPath: (providerId) => homeAdministrationComputeProviderPath(scope.serverId, providerId),
      words: () => ({
        which: t('homeGovernance.compute.which'),
        whichBody: t(state.read?.plansDecide ? 'homeGovernance.compute.whichPlans'
          : state.read?.access.who === 'nobody' ? 'homeGovernance.compute.whichNobody'
            : state.read?.access.who === 'selected' ? 'homeGovernance.compute.whichChosen' : 'homeGovernance.compute.whichEveryone'),
        hourPriceBody: t('homeGovernance.compute.hourPriceBody', { size: cloudComputerSizeText('standard') }),
        machinesEmptyTitle: t('homeGovernance.compute.runningEmptyTitle'),
        machinesEmptyBody: t('homeGovernance.compute.runningEmptyBody'),
      }),
    };
  }, [context, credentialLifetime, mutationsAvailable, requestApproval, scope, state, subscribeMachineChanges, write]);
}
