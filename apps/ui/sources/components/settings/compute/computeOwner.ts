import * as React from 'react';
import type { HomeComputeProviderConnectInputV1, HomeComputeProviderKeyReplaceInputV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import type { HomePage } from '@/hooks/home/useHomePagedList';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import type { HomeGovernanceQueryOutcome } from '@/sync/ops/home/homeGovernanceActionExecution';
import type { HomeComputeBrokerRemoval } from '@/sync/ops/home/homeComputeBroker';

import type { ComputeInventory, ComputeLeftover, ComputeMachine, ComputeRead } from './computePresentation';

/** A refusal in the owner's own words; `code` only to tell a refused key from everything else. */
export type ComputeFailure = Readonly<{ code: string | null; title: string; body: string }>;
/** One change's answer. `waiting`: somebody has to approve it first. `isOutdated`: the page no longer shows what is there. */
export type ComputeOutcome<Value> =
  | Readonly<{ kind: 'succeeded'; value: Value }>
  | Readonly<{ kind: 'waiting' }>
  | Readonly<{ kind: 'failed'; failure: ComputeFailure; isOutdated: boolean }>;
export type ComputeWriteResult = Readonly<{ kind: 'saved' } | { kind: 'waiting' } | { kind: 'failed'; failure: ComputeFailure }>;
/** One change as the person made it: a sheet they had to answer first may also be closed without saving. */
export type ComputeChangeResult = ComputeWriteResult | Readonly<{ kind: 'closed' }>;
/** One change against the state as it is when its turn comes. */
export type ComputeWrite<Read> = (change: (read: Read) => Promise<ComputeOutcome<Read>>) => Promise<ComputeWriteResult>;

/** The owner's compute state as its pages show it: the last answer, and why there is no newer one. */
export type ComputeState<Read> = Readonly<{
  read: Read | null;
  readAt: number | null;
  failure: string | null;
  isLoading: boolean;
  refresh: () => void;
}>;

export type ComputeProviderTermsReview = Readonly<{
  revision: number;
  terms: Pick<HomeComputeProviderV1, 'machinesAtOnce' | 'allowedSizes' | 'monthlySpendUsd' | 'standardHourUsd'>;
}>;

export type ComputeKeySheetTarget = Readonly<{ kind: 'connect' }>
  | Readonly<{ kind: 'replace'; providerId: string; review?: ComputeProviderTermsReview }>;

/**
 * Who has providers of its own to start cloud computers with: a Home or a Team. The pages are the same for both; what
 * differs (where a change goes, who may make it, and the words that name the owner) comes from here.
 */
export type ComputeOwner<Read extends ComputeRead = ComputeRead> = Readonly<{
  /** Every test id on the pages starts with it. */
  testID: 'home-compute' | 'team-compute';
  scope: ServerAccountScope;
  /** The credential the list of computers follows, where the page has one. */
  lifetime?: ServerAccountScopeLifetime | null;
  /** Tells this owner's computers from every other's. */
  listKey: string;
  state: ComputeState<Read>;
  canChange: boolean;
  /** Computers can be stopped and deleted while providers can't be changed (a deployment that sets them). */
  canChangeMachines: boolean;
  setProviders: (change: (entries: readonly HomeComputeProviderV1[]) => readonly HomeComputeProviderV1[]) => Promise<ComputeWriteResult>;
  setProviderState?: (providerId: string, state: HomeComputeProviderV1['state']) => Promise<ComputeWriteResult>;
  connect: (input: Omit<Extract<HomeComputeProviderConnectInputV1, { key: string }>, 'expectedRevision'>) => Promise<ComputeWriteResult>;
  replaceKey: (input: Omit<Extract<HomeComputeProviderKeyReplaceInputV1, { key: string }>, 'expectedRevision'>
    & Readonly<{ review?: ComputeProviderTermsReview }>) => Promise<ComputeWriteResult>;
  previewRemoval?: (entry: HomeComputeProviderV1) => Promise<ComputeOutcome<HomeComputeBrokerRemoval>>;
  remove: (providerId: string, confirmation?: Readonly<{ revision: number; removal: HomeComputeBrokerRemoval }>) => Promise<ComputeWriteResult>;
  subscribeMachineChanges?: (onChange: () => void) => () => void;
  listMachines: (cursor: string | null) => Promise<HomeGovernanceQueryOutcome<HomePage<ComputeMachine> & Readonly<{ inventory?: ComputeInventory }>>>;
  stopMachine: (managedId: string) => Promise<ComputeOutcome<unknown>>;
  /** Where the owner's list keeps stopped computers, they can also be deleted. */
  deleteMachine?: (managedId: string) => Promise<ComputeOutcome<unknown>>;
  /** A computer the provider still has without a Happier record. */
  deleteLeftover: (computer: ComputeLeftover) => Promise<ComputeOutcome<unknown>>;
  machinesReadFailure: Readonly<{
    label: (failure: HomeActionFailure) => string;
    render: (props: Readonly<{ testID: string; failure: HomeActionFailure; reload: () => void }>) => React.ReactNode;
  }>;
  /** Answers once the key was saved or the sheet is gone; the sheet shows a refusal itself and stays open. */
  showKeySheet: (target: ComputeKeySheetTarget) => Promise<ComputeChangeResult>;
  listPath: ComputePath;
  providerPath: (providerId: string) => ComputePath;
  /** The sentences that name the owner. */
  words: () => Readonly<{ which: string; whichBody: string; hourPriceBody: string; machinesEmptyTitle: string; machinesEmptyBody: string }>;
}>;
type ComputePath = `/settings/home/${string}` | `/settings/teams/${string}`;

/**
 * Changes one after the other: leaving a field saves it, and the press that left it may change something too. Each
 * takes the state the one before it answered with. A refusal is the caller's to show ({@link alertComputeFailure}).
 */
export function useComputeWrite<Read>(state: ComputeState<Read>, adopt: (read: Read) => void): ComputeWrite<Read> {
  const latest = React.useRef(state.read);
  latest.current = state.read;
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  return useEventCallback((change: Parameters<ComputeWrite<Read>>[0]): Promise<ComputeWriteResult> => {
    const run = async (): Promise<ComputeWriteResult> => {
      const outcome = await change(latest.current!);
      if (outcome.kind === 'succeeded') {
        latest.current = outcome.value;
        adopt(outcome.value);
        return { kind: 'saved' };
      }
      if (outcome.kind === 'waiting') return outcome;
      // Someone else changed it, or the answer was lost: show what is there now.
      if (outcome.isOutdated) state.refresh();
      return { kind: 'failed', failure: outcome.failure };
    };
    const turn = queue.current.then(run);
    queue.current = turn.catch(() => {});
    return turn;
  });
}

/**
 * The changed list as the Home takes it. An entry names its sizes only when they changed: the Home keeps what it isn't
 * told, and it would refuse one the provider has stopped offering. The Broker part is never written.
 */
export function computeProviderUpdates(
  rows: ComputeRead['providers'], change: Parameters<ComputeOwner['setProviders']>[0],
): Omit<HomeComputeProviderV1, 'broker'>[] {
  const entries = rows.map(({ entry }) => entry);
  return change(entries).map(({ broker: _broker, allowedSizes, ...entry }) => ({ ...entry,
    ...(allowedSizes === entries.find(({ id }) => id === entry.id)?.allowedSizes ? {} : { allowedSizes }) }));
}

export function isComputeOutdated(failure: HomeActionFailure): boolean {
  return failure.code === 'home_settings_revision_conflict' || failure.kind === 'outcome_unknown';
}

export async function alertComputeFailure(result: ComputeChangeResult | ComputeOutcome<unknown>): Promise<void> {
  if (result.kind === 'failed') await Modal.alertAsync(result.failure.title, result.failure.body);
}
