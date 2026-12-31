import * as React from 'react';
import type { TeamComputeProvidersSetInputV1, TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';
import { isComputeProviderPaused } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { computeProviderUpdates, isComputeOutdated, useComputeWrite, type ComputeFailure, type ComputeOutcome, type ComputeOwner, type ComputeState, type ComputeWriteResult } from '@/components/settings/compute/computeOwner';
import { asksComputePolicy } from '@/components/settings/compute/computePresentation';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { brokerComputeUnavailable, offerInstalledTeamComputeStart, prepareComputeProviderConnect, prepareComputeProviderReplace,
  previewHomeComputeBrokerRemoval } from '@/sync/ops/home/homeComputeBroker';
import {
  connectTeamComputeProvider,
  deleteTeamComputeMachine,
  deleteTeamUnrecordedComputer,
  listTeamComputeMachines,
  readTeamCompute,
  removeTeamComputeProvider,
  replaceTeamComputeProviderKey,
  setTeamCompute,
  stopTeamComputeMachine,
  type TeamComputeChangeOutcome,
} from '@/sync/ops/teams/teamComputeOperations';
import { serverAccountScopedTeamKey } from '@/sync/domains/teams/teamAddress';
import { t } from '@/text';

import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import { TeamReadFailureRows } from '../TeamReadFailureRows';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamMutationFailureLabel, teamReadFailureLabel } from '../teamMutationPresentation';
import { managesTeamCompute } from '../teamOverviewDestinations';
import { teamComputePath, teamComputeProviderPath } from '../teamsRoutes';
import { showTeamComputeKeySheet } from './TeamComputeKeySheet';

type MemberOverride = Extract<NonNullable<TeamComputeProvidersSetInputV1['memberLimit']>, { memberOverride: unknown }>['memberOverride'];

type PayerSpendLimits = Extract<NonNullable<TeamComputeProvidersSetInputV1['memberLimit']>, { payerSpendLimits: unknown }>['payerSpendLimits'];

function asksTeamComputePolicy(read: TeamComputeReadV1) {
  return {
    ...asksComputePolicy(read),
    ...(read.memberOverrides === undefined ? {} : { includeMemberOverrides: true as const }),
  };
}

export type TeamComputeOwner = ComputeOwner<TeamComputeReadV1> & Readonly<{
  /** Standard hours a month for each member on the Team's providers; null: no limit, 0: nobody starts one. */
  setMemberLimit: (hours: number | null) => Promise<ComputeWriteResult>;
  setPayerSpendLimits?: (limits: PayerSpendLimits) => Promise<ComputeWriteResult>;
  setMemberOverride?: (override: MemberOverride) => Promise<ComputeWriteResult>;
}>;

/** The Team as the owner of its compute providers, for the pages it shares with the Home. */
export function useTeamComputeOwner(context: TeamSectionContext): TeamComputeOwner {
  const { scope, address, canMutate, requestApproval } = context;
  const { value, readAt, failure, loading, reload, accept } = useTeamPlanRead(context, readTeamCompute, managesTeamCompute(context.team.capabilities));
  const state = React.useMemo<ComputeState<TeamComputeReadV1>>(() => ({
    read: value, readAt, failure: failure ? teamReadFailureLabel(failure) : null, isLoading: loading, refresh: reload,
  }), [failure, loading, readAt, reload, value]);
  const write = useComputeWrite(state, accept);
  const { serverId, teamId } = address;
  return React.useMemo<TeamComputeOwner>(() => {
    const target = { scope, address: { serverId, teamId } };
    const settle = async <Value,>(sent: Promise<TeamComputeChangeOutcome<Value>>): Promise<ComputeOutcome<Value>> => {
      const outcome = await sent;
      if (outcome.kind === 'succeeded') return outcome;
      if (outcome.kind === 'approvalPending') {
        requestApproval(outcome.registration);
        return { kind: 'waiting' };
      }
      return { kind: 'failed', failure: describeFailure(outcome.failure), isOutdated: isComputeOutdated(outcome.failure) };
    };
    return {
      testID: 'team-compute',
      scope,
      listKey: serverAccountScopedTeamKey(scope, target.address),
      state,
      canChange: canMutate && state.read?.isDeploymentLocked === false && state.failure === null,
      canChangeMachines: canMutate,
      setProviders: (change) => write((read) => settle(setTeamCompute(target, { expectedRevision: read.revision,
        ...asksTeamComputePolicy(read), providers: computeProviderUpdates(read.providers, change) }))),
      setProviderState: (providerId, nextState) => write(async read => {
        const entry = read.providers.find(row => row.entry.id === providerId)?.entry;
        const leavingPause = isComputeProviderPaused(entry) && !isComputeProviderPaused({ state: nextState });
        if ((nextState === 'active' || leavingPause) && entry?.broker?.signedEntry.entry.accountId === scope.accountId) {
          const activeAgain = entry.state === 'active' && nextState === 'active';
          const refusal = await offerInstalledTeamComputeStart(scope, teamId, entry, { replaceChangedMemberKeys: activeAgain });
          if (refusal) return settle(Promise.resolve(refusal));
          if (activeAgain) return { kind: 'succeeded', value: read };
        }
        return settle(setTeamCompute(target, { expectedRevision: read.revision, ...asksTeamComputePolicy(read),
          providers: computeProviderUpdates(read.providers, entries => entries.map(provider =>
            provider.id === providerId ? { ...provider, state: nextState } : provider)) }));
      }),
      setMemberLimit: (hours) => write((read) => settle(setTeamCompute(target, { expectedRevision: read.revision, ...asksTeamComputePolicy(read),
        memberLimit: { expectedRevision: read.memberLimit.revision, standardHoursPerMemberPerMonth: hours } }))),
      ...(state.read?.payerSpendLimits === undefined ? {} : {
        setPayerSpendLimits: (payerSpendLimits: PayerSpendLimits) => write((read) => settle(setTeamCompute(target, {
          expectedRevision: read.revision, ...asksTeamComputePolicy(read),
          memberLimit: { expectedRevision: read.memberLimit.revision, payerSpendLimits },
        }))),
      }),
      ...(state.read?.memberOverrides === undefined ? {} : {
        setMemberOverride: (memberOverride: MemberOverride) => write((read) => settle(setTeamCompute(target, {
          expectedRevision: read.revision, ...asksTeamComputePolicy(read),
          memberLimit: { expectedRevision: read.memberLimit.revision, memberOverride },
        }))),
      }),
      connect: (input) => write(async read => {
        const prepared = await prepareComputeProviderConnect({ scope, read, teamId }, input);
        return settle('kind' in prepared ? Promise.resolve(prepared)
          : connectTeamComputeProvider(target, { ...asksTeamComputePolicy(read), ...prepared }));
      }),
      replaceKey: (input) => write(async read => {
        const prepared = await prepareComputeProviderReplace({ scope, read, teamId }, input);
        return settle('kind' in prepared ? Promise.resolve(prepared)
          : replaceTeamComputeProviderKey(target, { ...asksTeamComputePolicy(read), ...prepared }));
      }),
      previewRemoval: async (entry) => {
        const result = entry.broker ? await previewHomeComputeBrokerRemoval(scope, entry.broker, { localOnly: true }) : brokerComputeUnavailable;
        return result.kind === 'succeeded' ? result : {
          kind: 'failed', failure: describeFailure(result.failure), isOutdated: isComputeOutdated(result.failure),
        };
      },
      remove: (providerId, confirmation) => write((read) => {
        const request = { expectedRevision: confirmation?.revision ?? read.revision, ...asksTeamComputePolicy(read), providerId };
        const entry = read.providers.find(({ entry }) => entry.id === providerId)?.entry;
        if (!confirmation && !entry?.broker) return settle(removeTeamComputeProvider(target, request));
        if (entry?.broker && confirmation?.removal.kind === 'homeOnly') {
          return settle(removeTeamComputeProvider(target, { ...request, includeProviderPolicy: true, removeWithoutBrokerWithdrawal: true }));
        }
        return settle(Promise.resolve(brokerComputeUnavailable));
      }),
      listMachines: (cursor) => listTeamComputeMachines(target, { cursor }),
      stopMachine: (managedId) => settle(stopTeamComputeMachine(target, managedId)),
      deleteMachine: (managedId) => settle(deleteTeamComputeMachine(target, managedId)),
      deleteLeftover: (computer) => settle(deleteTeamUnrecordedComputer(target, computer)),
      machinesReadFailure: {
        label: teamReadFailureLabel,
        render: ({ testID, failure: failed, reload: again }) => <TeamReadFailureRows testID={testID} failure={failed} onRetry={again} address={target.address} serverId={serverId} />,
      },
      showKeySheet: (sheet) => showTeamComputeKeySheet({ context, target: sheet }),
      listPath: teamComputePath(target.address),
      providerPath: (providerId) => teamComputeProviderPath(target.address, providerId),
      words: () => ({
        which: t('teams.compute.which'),
        whichBody: t('teams.compute.whichBody'),
        hourPriceBody: t('teams.compute.hourPriceBody', { size: cloudComputerSizeText('standard') }),
        machinesEmptyTitle: t('teams.compute.machinesEmptyTitle'),
        machinesEmptyBody: t('teams.compute.machinesEmptyBody'),
      }),
    };
  }, [canMutate, context, requestApproval, scope, serverId, state, teamId, write]);
}

/** A provider refuses a Team as it refuses a Home, so those words are the Home's; everything about the Team is the Team's. */
function describeFailure(failure: HomeActionFailure): ComputeFailure {
  const { code } = failure;
  if (code === 'home_settings_revision_conflict') return { code, title: t('homeGovernance.changeFailedTitle'), body: t('teams.compute.changedMeanwhile') };
  if (code?.startsWith('home_compute_')) return { code, ...homeGovernanceFailureNotice(failure) };
  return { code, title: t('homeGovernance.changeFailedTitle'), body: teamMutationFailureLabel(failure) ?? t('teams.errors.generic') };
}
