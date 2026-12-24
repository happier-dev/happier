import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { useHomeAdministration } from '@/hooks/home/useHomeAdministration';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { homeComputeRead } from '@/sync/engine/home/governance/homeComputeRead';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import type { HomeGovernanceValueMutationOutcome } from '@/sync/ops/home/homeGovernanceOperations';

type Outcome = HomeGovernanceValueMutationOutcome<HomeComputeReadV1>;
export type HomeComputeWriteResult = Readonly<{ kind: 'saved' } | { kind: 'approval_pending' } | { kind: 'failed'; failure: HomeActionFailure }>;
/** One change against the state as it is when its turn comes. */
export type HomeComputeWrite = (change: (read: HomeComputeReadV1) => Promise<Outcome>) => Promise<HomeComputeWriteResult>;

/** The Home's compute state for its owner; nobody else's page asks for it. */
export function useHomeCompute(serverId: string) {
  const binding = useHomeAdministration(serverId);
  const isOwner = binding.kind === 'bound' && binding.state.kind === 'ready' && binding.state.projection.capabilities.manageHomeSettings;
  return { isOwner, ...useHomeAdministrationRead(isOwner ? homeComputeRead : null, binding.kind === 'bound' ? binding.scope : null) };
}

export type HomeCompute = ReturnType<typeof useHomeCompute>;

/**
 * Changes one after the other: leaving a field saves it, and the press that left it may change something too. Each
 * takes the state the one before it answered with. A refusal is the caller's to show ({@link alertHomeComputeFailure}).
 */
export function useHomeComputeWrite(compute: HomeCompute, context: HomeAdministrationContext): HomeComputeWrite {
  const latest = React.useRef(compute.snapshot?.data ?? null);
  latest.current = compute.snapshot?.data ?? null;
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  return useEventCallback((change: Parameters<HomeComputeWrite>[0]): Promise<HomeComputeWriteResult> => {
    const run = async (): Promise<HomeComputeWriteResult> => {
      const outcome = await change(latest.current!);
      if (outcome.kind === 'succeeded') {
        latest.current = outcome.value;
        compute.adopt(outcome.value);
        return { kind: 'saved' };
      }
      if (outcome.kind === 'approval_pending') {
        context.requestApproval?.(outcome.artifactId);
        return { kind: 'approval_pending' };
      }
      // Someone else changed it, or the answer was lost: show what the Home has now.
      if (outcome.failure.code === 'home_settings_revision_conflict' || outcome.failure.kind === 'outcome_unknown') compute.refresh();
      return { kind: 'failed', failure: outcome.failure };
    };
    const turn = queue.current.then(run);
    queue.current = turn.catch(() => {});
    return turn;
  });
}

export async function alertHomeComputeFailure(result: HomeComputeWriteResult): Promise<void> {
  if (result.kind !== 'failed') return;
  const notice = homeGovernanceFailureNotice(result.failure);
  await Modal.alertAsync(notice.title, notice.body);
}
