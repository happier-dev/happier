import type { SessionAttachMetadataIdentityPolicy } from '@happier-dev/protocol';
import { resolveSelectionRestartMarkersForStartupV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';

import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import type { Metadata } from '@/api/types';

/** The start facts a daemon seals for a runner that holds only the Session key. */
export type SessionRunnerStart = Readonly<{
  /** The daemon's own Machine; a runner's report never places a Session on another one. */
  machineId: string;
  hostPid: number;
  hostProcessStartTimeMs: number | undefined;
  startedAtMs: number;
  /** Admission launched a new Agent in a retained Session. */
  replacesOwnWork?: boolean;
  attachMetadataIdentityPolicy: SessionAttachMetadataIdentityPolicy | null;
  /** What the runner reported at attach; only its placement is used, and only when the launch replaces it. */
  reportedMetadata: Metadata | undefined;
  /** The Skill and MCP selection this process started with; without it a pending restart stays pending. */
  appliedCapabilitySelection?: SessionCapabilitySelectionV1 | undefined;
}>;

const REPLACED_PLACEMENT_KEYS = [
  'path', 'host', 'homeDir', 'happyHomeDir', 'happyLibDir', 'happyToolsDir',
  'os', 'version',
] as const satisfies ReadonlyArray<keyof Metadata>;

/** The startup merge an owner-capable runner applies at attach, limited to its process and placement. */
export function applySessionRunnerStart(metadata: Metadata, start: SessionRunnerStart): Metadata {
  if (metadata.lifecycleState === 'running' && metadata.hostPid === start.hostPid
    && metadata.hostProcessStartTimeMs === start.hostProcessStartTimeMs
    && (!start.replacesOwnWork || metadata.lifecycleStateSince === start.startedAtMs)) {
    // Sessions of one host share its process, so a replacement can look like the start already sealed.
    return start.appliedCapabilitySelection
      ? resolveSelectionRestartMarkersForStartupV1({ current: metadata, applied: start.appliedCapabilitySelection }) : metadata;
  }
  // The merge clears a departed plain runner's terminal only when the new runner names none.
  const { terminal: _departedTerminal, ...next } = metadata;
  const reported = start.reportedMetadata;
  if (reported && start.attachMetadataIdentityPolicy === 'replace_with_runtime_identity') {
    for (const key of REPLACED_PLACEMENT_KEYS) {
      if (reported[key] !== undefined) Object.assign(next, { [key]: reported[key] });
    }
    next.machineId = start.machineId;
    if (reported.sessionWorkspaceLocationV1) {
      next.sessionWorkspaceLocationV1 = { ...reported.sessionWorkspaceLocationV1, machineId: start.machineId };
    }
  }
  return mergeSessionMetadataForStartup({
    current: metadata,
    next: { ...next, hostPid: start.hostPid, hostProcessStartTimeMs: start.hostProcessStartTimeMs },
    nowMs: start.startedAtMs,
    replacesOwnWork: start.replacesOwnWork,
    attachMetadataIdentityPolicy: start.attachMetadataIdentityPolicy,
    appliedCapabilitySelection: start.appliedCapabilitySelection,
    mode: 'attach',
  });
}
