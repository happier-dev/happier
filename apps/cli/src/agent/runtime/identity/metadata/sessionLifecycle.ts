import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

/** Owner metadata fields shared by the daemon's birth and the runner's startup merge. */
export function applySessionLifecycle<Metadata extends object, State extends 'starting' | 'running' | 'stopped'>(
  metadata: Metadata,
  state: State,
  since: number,
  reason?: SessionLifecycleStateReason,
): Metadata & { lifecycleState: State; lifecycleStateSince: number } {
  return { ...metadata, lifecycleState: state, lifecycleStateSince: since, lifecycleStateReason: reason };
}
