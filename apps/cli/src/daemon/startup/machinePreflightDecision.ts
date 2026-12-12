import type { DaemonRunningInspection } from '@/daemon/controlClient';
import type { DaemonStartupSource } from '@/daemon/ownership/daemonOwnershipMetadata';

export type StartDaemonMachinePreflightDecision =
  | 'stop_current_daemon'
  | 'skip_sync_preflight_for_self_restart'
  | 'run_sync_preflight'
  | 'acquire_lifecycle_lock';

export function resolveStartDaemonMachinePreflightDecision(params: Readonly<{
  incumbent: DaemonRunningInspection['status'];
  runningDaemonVersionMatches: boolean;
  startupSource: DaemonStartupSource;
}>): StartDaemonMachinePreflightDecision {
  if (params.startupSource === 'self-restart') {
    return 'skip_sync_preflight_for_self_restart';
  }
  if (params.incumbent === 'not-running') return 'acquire_lifecycle_lock';
  if (params.runningDaemonVersionMatches) return 'run_sync_preflight';
  return params.incumbent === 'running' ? 'stop_current_daemon' : 'acquire_lifecycle_lock';
}
