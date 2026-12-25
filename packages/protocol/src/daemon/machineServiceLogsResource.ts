import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineServiceLogsReadInputV1Schema } from '../local/services/nativeLogsV1.js';
import { MachineServicesListInputV1Schema } from '../actions/specs/machine/services.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { DeploymentHealthCurrentInputV1Schema, DeploymentStageLogsReadInputV1Schema, DeploymentRuntimeLogsReadInputV1Schema } from '../deployments/deploymentReadsV1.js';
import { ActionInvokeInputSchema, type ActionInvokeInput } from '../actions/actionInvokeInput.js';
import { PluginUiDeclaredResourceBindingV1Schema } from '../plugins/ui/resourceBinding.js';
import { DatabaseWorktreeTargetV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { DATABASE_CAPTURE_RESOURCE_REF_V1, DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1, DATABASE_CONNECTION_RESOURCE_ID_V1 } from '../databases/databaseResourceIdentityV1.js';
import { DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1, DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, TELEMETRY_EVENTS_LIVE_ACTION_ID_V1, TELEMETRY_EVENTS_TREND_ACTION_ID_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { PluginServiceListFieldResourceInputV1Schema, type PluginServiceListFieldResourceInputV1 } from '../collections/filter/pluginListFilterFieldV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '../deployments/telemetryAnalyticsV1.js';

/** Protected operands of the original semantic describe invocation and mounted Resource. */
export type PluginUiDatabaseConnectionReadReferenceV1 = {
  hostRead: 'database.connection';
  input: ActionInvokeInput;
  binding: z.output<typeof PluginUiDeclaredResourceBindingV1Schema>;
};
type PluginUiDatabaseConnectionReadReferenceV1Input = Omit<PluginUiDatabaseConnectionReadReferenceV1, 'input' | 'binding'> & {
  input: z.input<typeof ActionInvokeInputSchema>;
  binding: z.input<typeof PluginUiDeclaredResourceBindingV1Schema>;
};
export const PluginUiDatabaseConnectionReadReferenceV1Schema: z.ZodMiniType<
  PluginUiDatabaseConnectionReadReferenceV1, PluginUiDatabaseConnectionReadReferenceV1Input
> & Pick<z.ZodMiniObject<{ hostRead: z.ZodMiniLiteral<'database.connection'> }>, 'shape'> = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('database.connection'), input: ActionInvokeInputSchema,
  binding: PluginUiDeclaredResourceBindingV1Schema,
}));

/** The existing declared connection Resource borrows its semantic describe admission. */
export function projectDatabaseConnectionResourceReadV1(binding: z.infer<typeof PluginUiDeclaredResourceBindingV1Schema>):
  z.infer<typeof PluginUiDatabaseConnectionReadReferenceV1Schema> | null {
  if (binding.callerPluginId !== DATABASE_PLUGIN_ID_V1 || binding.resource.pluginId !== DATABASE_PLUGIN_ID_V1
    || binding.resource.localId !== DATABASE_CONNECTION_RESOURCE_ID_V1 || binding.context?.kind !== 'surface') return null;
  const action = parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1);
  if (!action) throw new TypeError('The canonical database describe Action must have a qualified identity');
  return { hostRead: 'database.connection', input: { action, input: binding.context.launchInput }, binding };
}

function unwindowedCaptureView(action: string): 'status' | 'analytics-live' | null {
  if (action === DATABASE_CAPTURE_STATUS_ACTION_ID_V1) return 'status';
  if (action === TELEMETRY_EVENTS_LIVE_ACTION_ID_V1) return 'analytics-live';
  return null;
}

export const PluginUiTelemetryCaptureReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('telemetry.capture'), input: ActionInvokeInputSchema,
  windowMs: z.optional(z.number().check(z.int(), z.positive())),
  worktreeStatus: z.optional(z.literal(true)),
}).check(z.refine(value => {
  if (value.worktreeStatus) return readAllRetainedWorkbenchQueriesTarget(value) !== null;
  const view = unwindowedCaptureView(formatQualifiedPluginActionId(value.input.action));
  return value.windowMs === undefined
    ? view !== null || readAllRetainedWorkbenchQueriesTarget(value) !== null
    : view === null;
})));
export type PluginUiTelemetryCaptureReadReferenceV1 = z.output<typeof PluginUiTelemetryCaptureReadReferenceV1Schema>;

/** The all-retained operand belongs to an exact Worktree database. */
export function readAllRetainedWorkbenchQueriesTarget(reference: Readonly<{ input: ActionInvokeInput; windowMs?: number }>) {
  const input = reference.input.input;
  if (reference.windowMs !== undefined || formatQualifiedPluginActionId(reference.input.action) !== DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1.queries
    || !input || typeof input !== 'object' || Array.isArray(input) || !('databaseTarget' in input)) return null;
  const target = DatabaseWorktreeTargetV1Schema.safeParse(input.databaseTarget);
  return target.success ? target.data : null;
}

/** Selection and source operands remain in the existing sealed mounted invocation. */
export const PluginUiSelectedInsightSourceReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('database.insightSource'), input: ActionInvokeInputSchema,
  resource: PluginUiDeclaredResourceBindingV1Schema.shape.resource,
}));

type TelemetryCaptureResourceDemandV1 = PluginServiceListFieldResourceInputV1 | Readonly<{
  view: string;
  input: JsonValue;
  windowMs?: number;
}>;

export function projectTelemetryCaptureTrendDemandV1(reference: PluginUiTelemetryCaptureReadReferenceV1) {
  if (formatQualifiedPluginActionId(reference.input.action) !== TELEMETRY_EVENTS_TREND_ACTION_ID_V1) return null;
  const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.resourceInput.safeParse({
    view: 'analytics-trend', input: reference.input.input, windowMs: reference.windowMs,
  });
  return parsed.success ? parsed.data : null;
}

/** Carry only the semantic Actions the selected capture Resource can serve. */
export function projectTelemetryCaptureResourceDemandV1(
  reference: PluginUiTelemetryCaptureReadReferenceV1,
): TelemetryCaptureResourceDemandV1 | null {
  const action = formatQualifiedPluginActionId(reference.input.action);
  const input = reference.input.input;
  if (input === undefined) return null;
  if (reference.windowMs === undefined) {
    const view = unwindowedCaptureView(action);
    if (view) return { view, input };
    return readAllRetainedWorkbenchQueriesTarget(reference) ? { view: 'queries', input } : null;
  }
  if (action === TELEMETRY_METRICS_READ_ACTION_ID_V1) {
    const mountedServices = PluginServiceListFieldResourceInputV1Schema.safeParse(input);
    if (mountedServices.success) return mountedServices.data;
  }
  if (action === TELEMETRY_EVENTS_TREND_ACTION_ID_V1) return projectTelemetryCaptureTrendDemandV1(reference);
  const entry = Object.entries(DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1).find(([, id]) => id === action);
  return entry ? { view: entry[0], input, windowMs: reference.windowMs } : null;
}

/** The declared capture Resource this reference reads, with the operands it gets there. */
export function bindTelemetryCaptureResourceV1(reference: PluginUiTelemetryCaptureReadReferenceV1) {
  const launchInput = projectTelemetryCaptureResourceDemandV1(reference);
  const { pluginId, contributionId } = DATABASE_CAPTURE_RESOURCE_REF_V1;
  return launchInput && { launchInput, resource: { pluginId,
    localId: reference.worktreeStatus ? DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1 : contributionId } };
}

/** Native identity only. The original logs Action remains the admission owner. */
export const PluginUiMachineServiceLogsReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('machines.services.logs'),
  input: MachineServiceLogsReadInputV1Schema,
  expectedGeneration: z.string().check(z.trim(), z.minLength(1)),
  sourceRevision: z.string().check(z.trim(), z.minLength(1)),
}));

export const DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS = 1_000;
export const DAEMON_PLUGIN_UI_RESOURCE_WATCH_MAX_WAIT_MS = 60_000;
export const DAEMON_PLUGIN_UI_RESOURCE_WATCH_DEFAULT_WAIT_MS = 25_000;

export const PluginUiMachineServicesListReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('machines.services.list'), input: MachineServicesListInputV1Schema,
}));
export const PluginUiDeploymentEdgeHealthReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('deployments.health.edge'), input: DeploymentHealthCurrentInputV1Schema,
}));
/** Same admitted deployment logs Action and native Resource lifetime; no second log endpoint. */
export const PluginUiDeploymentStageLogsReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('deployments.logs'), input: z.discriminatedUnion('kind', [
    z.extend(DeploymentStageLogsReadInputV1Schema, { tail: z.literal(true) }), DeploymentRuntimeLogsReadInputV1Schema,
  ]),
  sourceRevision: z.string().check(z.trim(), z.minLength(1)),
}));
export const PluginUiMachineServiceReadReferenceV1Schema = lazyZodSchema(() => z.union([
  PluginUiMachineServiceLogsReadReferenceV1Schema, PluginUiMachineServicesListReadReferenceV1Schema,
  PluginUiDeploymentStageLogsReadReferenceV1Schema,
  PluginUiDeploymentEdgeHealthReadReferenceV1Schema,
  PluginUiDatabaseConnectionReadReferenceV1Schema,
  PluginUiTelemetryCaptureReadReferenceV1Schema,
  PluginUiSelectedInsightSourceReadReferenceV1Schema,
]));
const target = () => ({ machineId: z.string().check(z.trim(), z.minLength(1)),
  resource: PluginUiMachineServiceReadReferenceV1Schema });
const subscription = () => ({ ...target(), subscriptionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)) });
export const DaemonMachineServiceLogsResourceReadRequestSchema = lazyZodSchema(() => z.strictObject(target()));
export const DaemonMachineServiceLogsResourceWatchOpenRequestSchema = lazyZodSchema(() => z.strictObject(subscription()));
export const DaemonMachineServiceLogsResourceWatchNextRequestSchema = lazyZodSchema(() => z.strictObject({ ...subscription(),
  waitMs: z.optional(z.number().check(z.int(), z.minimum(DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS), z.maximum(DAEMON_PLUGIN_UI_RESOURCE_WATCH_MAX_WAIT_MS))),
}));
export const DaemonMachineServiceLogsResourceWatchCloseRequestSchema = lazyZodSchema(() => z.strictObject(subscription()));

/** Protected operands of the SAME original logs invocation, never a second Action. */
export const MachineServiceLogsResourceContinuationV1Schema = lazyZodSchema(() => z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ), params: DaemonMachineServiceLogsResourceReadRequestSchema }),
  z.strictObject({ method: z.literal(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN), params: DaemonMachineServiceLogsResourceWatchOpenRequestSchema }),
  z.strictObject({ method: z.literal(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT), params: DaemonMachineServiceLogsResourceWatchNextRequestSchema }),
  z.strictObject({ method: z.literal(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE), params: DaemonMachineServiceLogsResourceWatchCloseRequestSchema }),
]));
export const MachineServiceLogsGenerationV1Schema = lazyZodSchema(() => z.strictObject({
  expectedGeneration: z.string().check(z.trim(), z.minLength(1)),
}));
