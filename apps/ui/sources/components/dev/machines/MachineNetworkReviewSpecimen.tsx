import * as React from 'react';
import type { MachineReachabilityConfigureInputV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type {
  MachineReachabilityObservationV1,
  MachineReachabilityPostureV1,
} from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';

import {
  MachineNetworkView,
  type MachineNetworkViewModel,
} from '@/components/machines/security/network/MachineNetworkSection';
import {
  presentMachineNetwork,
  type MachineNetworkFacts,
  type MachineNetworkRead,
} from '@/components/machines/security/network/networkSurface';
import type { MachineNetworkReview } from '@/components/machines/security/network/useMachineNetworkReview';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { t } from '@/text';

export type MachineNetworkReviewSpecimenState =
  | 'never'
  | 'review'
  | 'applying'
  | 'saved'
  | 'failed'
  | 'guest'
  /** Happier's firewall is off: closing SSH leads to turning it on, from the row and from a review. */
  | 'firewallOff'
  | 'firewallOffReview';

const machine = 'shop-prod';

/** A fresh VPS: SSH answers on 22 from anywhere, nothing else is public, no private network yet. */
const observation = {
  revision: 4,
  management: { daemon: 'ready', providers: [], publicSsh: 'open' },
  privateNetworks: [],
  ingress: [],
} as unknown as MachineReachabilityObservationV1;

const nativeFirewall = {
  status: 'available' as const, ownedTable: 'absent' as const, externalInterfaces: ['eth0'], privateInterfaces: [], retainedSshEndpoints: [],
};

const observedPosture: MachineReachabilityPostureV1 = {
  revision: 0,
  management: {
    providers: [],
    publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0', '::/0'] },
  },
  defaultServiceIngress: { kind: 'none' },
};

const configureInput = {
  serverId: 'specimen',
  machineId: machine,
  change: { kind: 'posture', posture: observedPosture },
  reviewedPlanDigest: 'a'.repeat(64),
  reviewedPlanBasis: {
    machineId: machine,
    installationId: 'installation-specimen',
    currentPostureRevision: null,
    currentSelections: [],
    change: { kind: 'posture', posture: observedPosture },
    occurrences: [],
    recipePlans: [],
  },
} as unknown as MachineReachabilityConfigureInputV1;

const plan = {
  basis: configureInput.reviewedPlanBasis,
  reviewedPlanDigest: configureInput.reviewedPlanDigest,
};

const exposure: NonNullable<MachineNetworkFacts['exposure']> = {
  domains: [],
  ports: [
    { audience: 'internet', hostAddress: '0.0.0.0', port: 22, protocol: 'tcp' },
  ],
  services: [],
};

const noop = () => {};

function networkFor(
  state: MachineNetworkReviewSpecimenState,
): MachineNetworkViewModel {
  const saved = state === 'saved';
  const facts: MachineNetworkFacts = {
    posture: saved ? observedPosture : null,
    selections: [],
    observation: state === 'firewallOff' ? { ...observation, nativeFirewall: nativeFirewall } : observation,
    exposure,
    lastAnsweredAtMs: Date.now() - 40_000,
  };
  const read: MachineNetworkRead =
    state === 'failed'
      ? {
          kind: 'failed',
          failure: {
            ok: false,
            errorCode: 'rpc_timeout',
            error: 'rpc_timeout',
          },
        }
      : { kind: 'settled' };
  return {
    ...presentMachineNetwork({
      facts,
      read,
      reachable: true,
      needsManage: state === 'guest',
    }),
    read,
    approval: null,
    // Only a Manage operator on a reachable Machine with no saved posture is offered the unchanged review;
    // a failed read keeps the requirement without an executable input.
    initialPostureReview:
      saved || state === 'guest'
        ? undefined
        : state === 'failed'
          ? { kind: 'required' }
          : { kind: 'required', configureInput },
    refresh: async () => {},
  };
}

function reviewFor(
  state: MachineNetworkReviewSpecimenState,
): MachineNetworkReview {
  if (state === 'review') return { kind: 'review', plan };
  if (state === 'firewallOffReview') {
    return { kind: 'review', plan: { ...plan, basis: { ...plan.basis, nativeFirewall, change: { kind: 'posture',
      posture: { ...observedPosture, management: { providers: [], publicSsh: { kind: 'closed' } } } } } } };
  }
  if (state === 'applying') return { kind: 'applying', plan, approval: null };
  return { kind: 'idle' };
}

/** Dev-only: Machine → Security → Network before its first review, through the real view. */
export function MachineNetworkReviewSpecimen(
  props: Readonly<{ state: MachineNetworkReviewSpecimenState }>,
) {
  const reviewing = props.state === 'review' || props.state === 'applying';
  return (
    <ItemList>
      <PageHeader
        title={t('machineDetailPage.subPages.network')}
        description={t('machineDetailPage.network.headlineOpenOn', {
          machine,
          ports: '22',
        })}
      />
      <MachineNetworkView
        network={networkFor(props.state)}
        machineName={machine}
        online
        ownerName={props.state === 'guest' ? 'Maya' : null}
        onOpenSecurity={noop}
        onOpenSetup={noop}
        controls={{
          review: reviewFor(props.state),
          draft: null,
          observed: reviewing,
          onDraft: noop,
          onPrepare: noop,
          onPrepareChange: noop,
          onPrepareObserved: noop,
          onApply: noop,
          onCancel: noop,
          onOpenApproval: noop,
        }}
      />
    </ItemList>
  );
}
