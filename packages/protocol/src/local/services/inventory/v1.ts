import { createAnswerReadSchema } from '../../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { DaemonTerminalListEntryV1Schema } from '../../../daemon/terminal.js';
import { localServiceListenerGroupKey } from './listeners.js';
import {
  DaemonLocalServiceLauncherSnapshotRequestV1Schema,
  LocalServiceLauncherScopeV1Schema,
  LocalServiceLauncherSnapshotV1Schema,
  LocalServiceLaunchTargetV1Schema,
} from '../launcher/v1.js';

export const LocalServiceAddressFamilyV1Schema = lazyZodSchema(() => z.enum(['ipv4', 'ipv6', 'unknown']));
export type LocalServiceAddressFamilyV1 = z.infer<typeof LocalServiceAddressFamilyV1Schema>;

export const LocalServiceAddressV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['loopback', 'wildcard', 'lan', 'unknown']),
  host: z.string().check(z.trim(), z.minLength(1)),
  family: LocalServiceAddressFamilyV1Schema,
}));
export type LocalServiceAddressV1 = z.infer<typeof LocalServiceAddressV1Schema>;

export const LocalServiceProtocolV1Schema = lazyZodSchema(() => z.enum(['tcp']));
export type LocalServiceProtocolV1 = z.infer<typeof LocalServiceProtocolV1Schema>;

export const LocalServiceEndpointSchemeV1Schema = lazyZodSchema(() => z.enum(['http', 'https', 'unknown']));
export type LocalServiceEndpointSchemeV1 = z.infer<typeof LocalServiceEndpointSchemeV1Schema>;

export const LocalServiceEndpointProbeStateV1Schema = lazyZodSchema(() => z.enum(['ready', 'unknown']));
export type LocalServiceEndpointProbeStateV1 = z.infer<typeof LocalServiceEndpointProbeStateV1Schema>;

export const LocalServiceEndpointV1Schema = lazyZodSchema(() => z.strictObject({
  scheme: LocalServiceEndpointSchemeV1Schema,
  host: z.string().check(z.trim(), z.minLength(1)),
  port: z.number().check(z.int(), z.minimum(1), z.maximum(65_535)),
  probeState: LocalServiceEndpointProbeStateV1Schema,
  probedAt: z.number().check(z.int(), z.nonnegative()),
  reasonCode: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
}));
export type LocalServiceEndpointV1 = z.infer<typeof LocalServiceEndpointV1Schema>;

export const LocalServiceInventoryStateV1Schema = lazyZodSchema(() => z.enum(['listening', 'stale', 'gone', 'unknown']));
export type LocalServiceInventoryStateV1 = z.infer<typeof LocalServiceInventoryStateV1Schema>;

export const LocalServiceInventorySourceV1Schema = lazyZodSchema(() => z.enum(['detected']));
export type LocalServiceInventorySourceV1 = z.infer<typeof LocalServiceInventorySourceV1Schema>;

export const LocalServiceInventoryConfidenceV1Schema = lazyZodSchema(() => z.enum(['high', 'medium', 'low']));
export type LocalServiceInventoryConfidenceV1 = z.infer<typeof LocalServiceInventoryConfidenceV1Schema>;

export const LocalServiceInventoryProcessProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  pid: z.number().check(z.int(), z.positive()),
  ppid: z.optional(z.number().check(z.int(), z.positive())),
  processStartTimeMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  lineagePids: z.optional(z.array(z.number().check(z.int(), z.positive()))),
  command: z.optional(z.string().check(z.trim(), z.minLength(1))),
  cwd: z.optional(z.string().check(z.trim(), z.minLength(1))),
  redacted: z.literal(true),
}));
export type LocalServiceInventoryProcessProvenanceV1 = z.infer<typeof LocalServiceInventoryProcessProvenanceV1Schema>;

export const LocalServiceInventoryWorkspaceProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.optional(z.string().check(z.trim(), z.minLength(1))),
  path: z.string().check(z.trim(), z.minLength(1)),
  association: z.enum(['session_owner', 'process_tree', 'cwd_containment', 'manual']),
}));
export type LocalServiceInventoryWorkspaceProvenanceV1 = z.infer<typeof LocalServiceInventoryWorkspaceProvenanceV1Schema>;

export const LocalServiceInventoryProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  process: z.optional(LocalServiceInventoryProcessProvenanceV1Schema),
  session: z.optional(z.strictObject({
    id: z.string().check(z.trim(), z.minLength(1)),
    turnId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  })),
  workspace: z.optional(LocalServiceInventoryWorkspaceProvenanceV1Schema),
  plugin: z.optional(z.strictObject({
    pluginId: z.string().check(z.trim(), z.minLength(1)),
    managedServiceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  })),
}));
export type LocalServiceInventoryProvenanceV1 = z.infer<typeof LocalServiceInventoryProvenanceV1Schema>;

export const LocalServiceInventoryClassificationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.optional(z.string().check(z.trim(), z.minLength(1))),
  displayName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  confidence: z.optional(LocalServiceInventoryConfidenceV1Schema),
  lowSignal: z.optional(z.boolean()),
  signals: z._default(z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))), []),
}));
export type LocalServiceInventoryClassificationV1 = z.infer<typeof LocalServiceInventoryClassificationV1Schema>;

export const LocalServiceInventoryPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  pageTitle: z.optional(z.string().check(z.trim(), z.minLength(1))),
  pageTitleSource: z.optional(z.enum(['application_name', 'og_title', 'twitter_title', 'html_title'])),
  displayName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  folderLabel: z.optional(z.string().check(z.trim(), z.minLength(1))),
  addressLabel: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type LocalServiceInventoryPresentationV1 = z.infer<typeof LocalServiceInventoryPresentationV1Schema>;

export const LocalServiceInventoryLabelV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  text: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  source: z.enum(['user', 'plugin']),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type LocalServiceInventoryLabelV1 = z.infer<typeof LocalServiceInventoryLabelV1Schema>;

export const LocalServiceInventoryDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.string().check(z.trim(), z.minLength(1)),
  message: z.optional(z.string().check(z.trim(), z.minLength(1))),
  severity: z._default(z.optional(z.enum(['info', 'warning', 'error'])), 'info'),
}));
export type LocalServiceInventoryDiagnosticV1 = z.infer<typeof LocalServiceInventoryDiagnosticV1Schema>;

export const LocalServiceInventoryEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  address: LocalServiceAddressV1Schema,
  endpoint: z.optional(LocalServiceEndpointV1Schema),
  port: z.number().check(z.int(), z.minimum(1), z.maximum(65_535)),
  protocol: LocalServiceProtocolV1Schema,
  detectedAt: z.number().check(z.int(), z.nonnegative()),
  lastSeenAt: z.number().check(z.int(), z.nonnegative()),
  state: LocalServiceInventoryStateV1Schema,
  source: LocalServiceInventorySourceV1Schema,
  closingTerminalId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  provenance: z.optional(LocalServiceInventoryProvenanceV1Schema),
  classification: z.optional(LocalServiceInventoryClassificationV1Schema),
  presentation: z.optional(LocalServiceInventoryPresentationV1Schema),
  labels: z._default(z.array(LocalServiceInventoryLabelV1Schema), []),
  confidence: LocalServiceInventoryConfidenceV1Schema,
  processOwnershipConfidence: LocalServiceInventoryConfidenceV1Schema,
  workspaceAssociationConfidence: LocalServiceInventoryConfidenceV1Schema,
  diagnostics: z._default(z.array(LocalServiceInventoryDiagnosticV1Schema), []),
}));
export type LocalServiceInventoryEntryV1 = z.infer<typeof LocalServiceInventoryEntryV1Schema>;

export const LocalServiceInventoryRefreshStateV1Schema = lazyZodSchema(() => z.enum(['idle', 'refreshing', 'error']));
export type LocalServiceInventoryRefreshStateV1 = z.infer<typeof LocalServiceInventoryRefreshStateV1Schema>;

export const SessionBackgroundProgramPortV1Schema = lazyZodSchema(() => z.strictObject({
  port: z.number().check(z.int(), z.minimum(1), z.maximum(65_535)),
  address: z.string().check(z.trim(), z.minLength(1)),
  addressLabel: z.string().check(z.trim(), z.minLength(1)),
  protocol: LocalServiceProtocolV1Schema,
  inventoryId: z.string().check(z.trim(), z.minLength(1)),
  previewUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionBackgroundProgramPortV1 = z.infer<typeof SessionBackgroundProgramPortV1Schema>;

export const SessionBackgroundProgramV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  terminalId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  restartTerminalKey: z.optional(z.string().check(z.minLength(1))),
  workspacePath: z.string().check(z.trim(), z.minLength(1)),
  pid: z.number().check(z.int(), z.positive()),
  ppid: z.optional(z.number().check(z.int(), z.positive())),
  command: z.string().check(z.trim(), z.minLength(1)),
  label: z.string().check(z.trim(), z.minLength(1)),
  startedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  uptimeMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  status: z.literal('running'),
  ports: z._default(z.array(SessionBackgroundProgramPortV1Schema), []),
  previewUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionBackgroundProgramV1 = z.infer<typeof SessionBackgroundProgramV1Schema>;

export const LocalServiceInventorySnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  generatedAt: z.number().check(z.int(), z.nonnegative()),
  /** Inventory generation of the last private Preview registration change; 0 means none. */
  previewChangedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  refreshState: LocalServiceInventoryRefreshStateV1Schema,
  entries: z.array(LocalServiceInventoryEntryV1Schema),
  backgroundPrograms: z.optional(z.array(SessionBackgroundProgramV1Schema)),
  recordedProgramFailures: z.optional(z.array(DaemonTerminalListEntryV1Schema)),
  diagnostics: z._default(z.array(LocalServiceInventoryDiagnosticV1Schema), []),
}));
export const LocalServiceInventorySnapshotV1AnswerSchema: typeof LocalServiceInventorySnapshotV1Schema =
  createAnswerReadSchema(LocalServiceInventorySnapshotV1Schema);
export type LocalServiceInventorySnapshotV1 = z.infer<typeof LocalServiceInventorySnapshotV1Schema>;

/** Small presentation projection carried by the existing Machine daemon-state push. */
export const LocalServiceMachineSummaryV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({
    v: z.literal(1),
    state: z.literal('ready'),
    runningCount: z.number().check(z.int(), z.nonnegative()),
  }),
  z.strictObject({ v: z.literal(1), state: z.literal('unknown') }),
  z.strictObject({ v: z.literal(1), state: z.literal('error') }),
  z.strictObject({ v: z.literal(1), state: z.literal('disabled') }),
]));
export type LocalServiceMachineSummaryV1 = z.infer<typeof LocalServiceMachineSummaryV1Schema>;

/** Listing a Happier-owned listener does not infer its runtime or endpoint scheme. */
export function isLocalServiceInventoryTargetV1(entry: Readonly<{
  address?: Pick<LocalServiceAddressV1, 'kind'>;
  classification?: unknown;
  provenance?: unknown;
}>, options?: Readonly<{ inWorkspaceScope: boolean }>): boolean {
  const classification = entry.classification;
  if (classification && typeof classification === 'object') {
    if (('kind' in classification && classification.kind === 'happier')
      || ('lowSignal' in classification && classification.lowSignal === true)) return false;
    if ('kind' in classification && typeof classification.kind === 'string' && classification.kind.length > 0) return true;
  }
  const provenance = entry.provenance;
  if (!provenance || typeof provenance !== 'object') return false;
  const workspace = 'workspace' in provenance ? provenance.workspace : undefined;
  return !!workspace && typeof workspace === 'object' && 'association' in workspace
    && (workspace.association === 'process_tree'
      || (options?.inWorkspaceScope === true && workspace.association === 'cwd_containment' && entry.address?.kind === 'loopback'));
}

/** Shared by the daemon publication and admitted client inventory snapshots. */
export function projectLocalServiceMachineSummaryV1(snapshot: Readonly<{
  generatedAt: number;
  refreshState: string;
  entries: readonly (Parameters<typeof localServiceListenerGroupKey>[0] & Parameters<typeof isLocalServiceInventoryTargetV1>[0]
    & Readonly<{ id: string; state: string }>)[];
  backgroundPrograms?: readonly Readonly<{
    id: string;
    status: string;
    ports?: readonly Pick<SessionBackgroundProgramPortV1, 'inventoryId'>[];
  }>[];
  diagnostics: readonly unknown[];
}>): LocalServiceMachineSummaryV1 {
  const codes = snapshot.diagnostics.flatMap(diagnostic => diagnostic && typeof diagnostic === 'object'
    && 'code' in diagnostic && typeof diagnostic.code === 'string' ? [diagnostic.code] : []);
  if (snapshot.refreshState === 'error') return { v: 1, state: codes.includes('local_services_inventory_probe_failed') ? 'unknown' : 'error' };
  if (codes.some(code => code.startsWith('local_services_inventory_'))) return { v: 1, state: 'disabled' };
  if (snapshot.generatedAt === 0) return { v: 1, state: 'unknown' };
  const listeners = new Set<string>();
  const countedListenerIds = new Set<string>();
  for (const entry of snapshot.entries) {
    if (entry.state === 'listening' && isLocalServiceInventoryTargetV1(entry)) {
      listeners.add(localServiceListenerGroupKey(entry));
      countedListenerIds.add(entry.id);
    }
  }
  const uncountedProgramIds = new Set(
    (snapshot.backgroundPrograms ?? [])
      .filter(program => program.status === 'running' && !program.ports?.some(port => countedListenerIds.has(port.inventoryId)))
      .map(program => program.id),
  );
  return { v: 1, state: 'ready', runningCount: listeners.size + uncountedProgramIds.size };
}

export const LocalServiceInventoryCountResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  summary: LocalServiceMachineSummaryV1Schema,
})));
export type LocalServiceInventoryCountResponseV1 = z.infer<typeof LocalServiceInventoryCountResponseV1Schema>;

const DaemonLocalServiceInventoryMachineRequestV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
}));

export const DaemonLocalServiceInventorySnapshotRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...DaemonLocalServiceInventoryMachineRequestV1Schema.shape,
  projection: z.optional(z.literal('count')),
}));
export type DaemonLocalServiceInventorySnapshotRequestV1 = z.infer<
  typeof DaemonLocalServiceInventorySnapshotRequestV1Schema
>;

export const DaemonLocalServiceInventoryRefreshRequestV1Schema =
  DaemonLocalServiceInventoryMachineRequestV1Schema;
export type DaemonLocalServiceInventoryRefreshRequestV1 = z.infer<
  typeof DaemonLocalServiceInventoryRefreshRequestV1Schema
>;

export const DaemonLocalServiceInventorySnapshotResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(1),
  snapshot: LocalServiceInventorySnapshotV1Schema,
})));
export type DaemonLocalServiceInventorySnapshotResponseV1 = z.infer<
  typeof DaemonLocalServiceInventorySnapshotResponseV1Schema
>;

export const DaemonLocalServiceInventoryRefreshResponseV1Schema =
  DaemonLocalServiceInventorySnapshotResponseV1Schema;
export type DaemonLocalServiceInventoryRefreshResponseV1 = z.infer<
  typeof DaemonLocalServiceInventoryRefreshResponseV1Schema
>;

export const LocalServiceInventoryLabelPatchV1Schema = lazyZodSchema(() => z.strictObject({
  inventoryId: z.string().check(z.trim(), z.minLength(1)),
  label: z.strictObject({
    text: LocalServiceInventoryLabelV1Schema.shape.text,
  }),
}));
export type LocalServiceInventoryLabelPatchV1 = z.infer<typeof LocalServiceInventoryLabelPatchV1Schema>;

export const LocalServiceInventoryUpdateEventV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('snapshot'),
    machineId: z.string().check(z.trim(), z.minLength(1)),
    generatedAt: z.number().check(z.int(), z.nonnegative()),
    snapshot: LocalServiceInventorySnapshotV1Schema,
  }),
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('entry_upserted'),
    machineId: z.string().check(z.trim(), z.minLength(1)),
    generatedAt: z.number().check(z.int(), z.nonnegative()),
    entry: LocalServiceInventoryEntryV1Schema,
  }),
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('entry_removed'),
    machineId: z.string().check(z.trim(), z.minLength(1)),
    generatedAt: z.number().check(z.int(), z.nonnegative()),
    id: z.string().check(z.trim(), z.minLength(1)),
  }),
]));
export type LocalServiceInventoryUpdateEventV1 = z.infer<typeof LocalServiceInventoryUpdateEventV1Schema>;

/** Private Session presentation facts. Machine daemon state carries only its existing aggregate. */
export const LocalServiceSessionProgramSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  runningCount: z.number().check(z.int(), z.nonnegative()),
  /** Recorded failures in this Session; absent when none remain. */
  exitedCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** The native inventory could not refresh. The rows, if any, are last known. */
  refreshUnavailable: z.optional(z.literal(true)),
  ports: z.array(SessionBackgroundProgramPortV1Schema.shape.port),
  /** Open guest panel rows, with only the facts needed for presentation and exact Stop. */
  programs: z.optional(z.array(z.strictObject({
    id: SessionBackgroundProgramV1Schema.shape.id,
    label: SessionBackgroundProgramV1Schema.shape.label,
    pid: z.optional(SessionBackgroundProgramV1Schema.shape.pid),
    ports: z.array(z.pick(SessionBackgroundProgramPortV1Schema, { inventoryId: true, port: true })),
  }))),
}));
export type LocalServiceSessionProgramSummaryV1 = z.infer<typeof LocalServiceSessionProgramSummaryV1Schema>;

/** The finite Session inventory Action always requests the projected rows. */
export const LocalServiceInventorySessionProgramsResultV1Schema = lazyZodSchema(() => z.strictObject({
  summary: z.required(z.omit(LocalServiceSessionProgramSummaryV1Schema, { refreshUnavailable: true }), { programs: true }),
}));

/** Finite Actions carry a typed refusal instead of publishing last-known rows as a success. */
export function projectLocalServiceSessionProgramsActionResultV1(summary: LocalServiceSessionProgramSummaryV1) {
  if (summary.refreshUnavailable) {
    return { ok: false, errorCode: 'local_service_inventory_unavailable', error: 'Session programs could not be refreshed' } as const;
  }
  return LocalServiceInventorySessionProgramsResultV1Schema.parse({ summary });
}

export const DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('changed', [
  z.strictObject({ protocolVersion: z.literal(1), changed: z.literal(true), summary: LocalServiceSessionProgramSummaryV1Schema }),
  z.strictObject({ protocolVersion: z.literal(1), changed: z.literal(false) }),
])));
export type DaemonLocalServiceSessionProgramSummaryWatchResponseV1 = z.infer<typeof DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema>;

export const DaemonLocalServiceInventoryWatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  /** Hold observation demand until transport cancellation, independently of snapshot replies. */
  observationOnly: z.optional(z.literal(true)),
  /** Passive summary only: wait on publication without acquiring native inventory demand. */
  sessionProgramSummary: z.optional(z.strictObject({
    sessionId: SessionBackgroundProgramV1Schema.shape.sessionId,
    includePrograms: z.optional(z.literal(true)),
    held: z.optional(LocalServiceSessionProgramSummaryV1Schema),
  })),
  /** Current Workspace launchers sharing this observation; cancellation releases their demand. */
  launcherScopes: z.optional(z.array(LocalServiceLauncherScopeV1Schema)),
  /** Compare only this admitted launcher projection; no Machine inventory facts leave this watch. */
  launcherProjection: z.optional(z.strictObject({
    request: z.pick(DaemonLocalServiceLauncherSnapshotRequestV1Schema, {
      sessionId: true, scope: true, workspaceRoot: true, workspaceRef: true, projection: true,
    }),
    // The caller already holds these targets. Echoing them closes the read/watch gap
    // without introducing a retained cursor or exposing unrelated inventory changes.
    targets: z.array(LocalServiceLaunchTargetV1Schema),
    worktreePorts: LocalServiceLauncherSnapshotV1Schema.shape.worktreePorts,
  })),
  /**
   * The `generatedAt` of the snapshot the caller already holds. The daemon answers immediately
   * when it has produced a newer snapshot, which closes the gap between a caller's snapshot read
   * and its first watch without needing a second identity on the wire.
   */
  sinceGeneratedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type DaemonLocalServiceInventoryWatchRequestV1 = z.infer<
  typeof DaemonLocalServiceInventoryWatchRequestV1Schema
>;

/**
 * A watch answer relative to the snapshot the caller holds (`sinceGeneratedAt`): only entries
 * whose material facts changed, the removed ids, and the entry order when it is not the held
 * order minus removals plus new ids appended. Scan observations (`lastSeenAt`, `probedAt`) are
 * not material; a caller keeps its held values for unchanged entries.
 */
export const LocalServiceInventorySnapshotDeltaV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  baseGeneratedAt: z.number().check(z.int(), z.nonnegative()),
  generatedAt: z.number().check(z.int(), z.nonnegative()),
  previewChangedAt: LocalServiceInventorySnapshotV1Schema.shape.previewChangedAt,
  refreshState: LocalServiceInventoryRefreshStateV1Schema,
  upserts: z.array(LocalServiceInventoryEntryV1Schema),
  removedIds: z.array(z.string().check(z.trim(), z.minLength(1))),
  order: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  backgroundPrograms: z.optional(z.array(SessionBackgroundProgramV1Schema)),
  diagnostics: z._default(z.array(LocalServiceInventoryDiagnosticV1Schema), []),
  recordedProgramFailures: LocalServiceInventorySnapshotV1Schema.shape.recordedProgramFailures,
}));
export type LocalServiceInventorySnapshotDeltaV1 = z.infer<typeof LocalServiceInventorySnapshotDeltaV1Schema>;

export const DaemonLocalServiceInventoryWatchResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    protocolVersion: z.literal(1),
    changed: z.literal(true),
    snapshot: LocalServiceInventorySnapshotV1Schema,
  }),
  z.strictObject({
    protocolVersion: z.literal(1),
    changed: z.literal(true),
    delta: LocalServiceInventorySnapshotDeltaV1Schema,
  }),
  z.strictObject({
    protocolVersion: z.literal(1),
    changed: z.literal(false),
  }),
])));
export type DaemonLocalServiceInventoryWatchResponseV1 = z.infer<
  typeof DaemonLocalServiceInventoryWatchResponseV1Schema
>;

/** The existing watch's launcherProjection replies with the launcher's existing snapshot contract. */
export const DaemonLocalServiceInventoryLauncherWatchResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('changed', [
  z.strictObject({ protocolVersion: z.literal(1), changed: z.literal(true), snapshot: LocalServiceLauncherSnapshotV1Schema }),
  z.strictObject({ protocolVersion: z.literal(1), changed: z.literal(false) }),
])));
export type DaemonLocalServiceInventoryLauncherWatchResponseV1 = z.infer<
  typeof DaemonLocalServiceInventoryLauncherWatchResponseV1Schema
>;
