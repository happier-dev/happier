import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { DoctorSnapshotSchema, type DoctorSnapshot } from '../../diagnostics/doctorSnapshot.js';

export const BugReportLogSelectionSchema = lazyZodSchema(() => z.object({ daemon: z.boolean(), session: z.boolean(), provider: z.boolean() }));
export type BugReportLogSelection = z.infer<typeof BugReportLogSelectionSchema>;
export const BUG_REPORT_LOG_SOURCE_KINDS = { daemon: 'daemon', session: 'session-log', provider: 'provider-transcript' } as const;
export function resolveBugReportLogSelection(input?: Partial<BugReportLogSelection>): BugReportLogSelection {
  return { daemon: input?.daemon === true, session: input?.session === true, provider: input?.provider === true };
}
export const BugReportDiagnosticsRequestSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(z.string()), logSelection: z.optional(z.partial(BugReportLogSelectionSchema)),
  scope: z.optional(z.literal('doctor')),
  /** The report's own artifact budget: how much of each log the Machine reads. */
  maxArtifactBytes: z.optional(z.number()),
}));
export type BugReportDiagnosticsRequest = z.infer<typeof BugReportDiagnosticsRequestSchema>;
export const BugReportSessionDiagnosticsSchema = lazyZodSchema(() => z.object({
  context: z.object({ sessionId: z.string(), machineId: z.optional(z.string()), provider: z.optional(z.string()), metadataStatus: z.enum(['available', 'unavailable', 'wrong-machine']) }),
  logs: z.array(z.object({
    kind: z.enum(['daemon', 'session', 'provider']), status: z.enum(['collected', 'unavailable', 'disabled']), detail: z.optional(z.string()),
    artifact: z.optional(z.object({ filename: z.string(), sourceKind: z.string(), contentType: z.string(), content: z.string() })),
  })),
}));
export type BugReportSessionDiagnostics = z.infer<typeof BugReportSessionDiagnosticsSchema>;
export const BugReportMachineDiagnosticsSnapshotSchema = createAnswerReadSchema(lazyZodSchema(() => z.object({
  daemonState: z.nullable(z.object({ pid: z.number(), httpPort: z.number(), startedAt: z.number(), startedWithCliVersion: z.string(), hasControlToken: z.boolean(), daemonLogPath: z.nullable(z.string()), machineId: z.optional(z.string()) })),
  daemonLogs: z.array(z.object({ file: z.string(), path: z.string(), modifiedAt: z.string() })),
  doctorSnapshot: z.nullable(DoctorSnapshotSchema),
  runtime: z.object({ cwd: z.string(), platform: z.string(), nodeVersion: z.string() }),
  stackContext: z.nullable(z.object({ stackName: z.nullable(z.string()), stackEnvPath: z.nullable(z.string()), runtimeStatePath: z.nullable(z.string()), runtimeState: z.nullable(z.string()), logCandidates: z.array(z.string()) })),
  sessionDiagnostics: z.optional(BugReportSessionDiagnosticsSchema),
})));

// The same projection also reads a full reply from a daemon that ignored the scope.
export const MachineDoctorDiagnosticsSnapshotSchema = lazyZodSchema(() =>
  z.pick(BugReportMachineDiagnosticsSnapshotSchema, { doctorSnapshot: true }),
);
export const MachineDoctorDiagnosticsSnapshotAnswerSchema: typeof MachineDoctorDiagnosticsSnapshotSchema =
  createAnswerReadSchema(MachineDoctorDiagnosticsSnapshotSchema);

export type BugReportMachineDiagnosticsSnapshot = Readonly<{
  sessionDiagnostics?: BugReportSessionDiagnostics;
  daemonState: Readonly<{
    pid: number;
    httpPort: number;
    startedAt: number;
    startedWithCliVersion: string;
    hasControlToken: boolean;
    daemonLogPath: string | null;
    machineId?: string;
  }> | null;
  daemonLogs: ReadonlyArray<Readonly<{ file: string; path: string; modifiedAt: string }>>;
  doctorSnapshot: DoctorSnapshot | null;
  runtime: Readonly<{ cwd: string; platform: string; nodeVersion: string }>;
  stackContext: Readonly<{
    stackName: string | null;
    stackEnvPath: string | null;
    runtimeStatePath: string | null;
    runtimeState: string | null;
    logCandidates: ReadonlyArray<string>;
  }> | null;
}>;
