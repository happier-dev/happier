import type { ActionExecuteResult } from '../../executor/types.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { projectSessionAllowedItems, sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';
import { ActionFailureCauseV1Schema } from '../../actionExecutionResult.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { z } from '../../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { MachineServiceLogsReadInputV1Schema, ManagedServiceNativeLogResultV1Schema, ManagedServiceUnavailableReasonV1Schema } from '../../../local/services/nativeLogsV1.js';
export { MachineServiceLogsReadInputV1Schema, type MachineServiceLogsReadInputV1 } from '../../../local/services/nativeLogsV1.js';
import { ManagedServiceNativeStateV1Schema } from '../../../local/services/nativeStateV1.js';
import { MachineServiceNativeRuntimeFactsV1Schema, DeploymentReviewServiceV1Schema } from '../../../local/services/nativeRuntimeFactsV1.js';
export { MachineServiceNativeRuntimeFactsV1Schema, DeploymentReviewServiceV1Schema,
  type MachineServiceNativeRuntimeFactsV1, type DeploymentReviewServiceV1 } from '../../../local/services/nativeRuntimeFactsV1.js';
import { MachineServiceExecInputV1Schema, MachineServiceExecResultV1Schema,
  projectMachineServiceCommandObservation } from '../../../local/services/serviceExecV1.js';
export { MachineServiceExecInputV1Schema, MachineServiceExecResultV1Schema,
  type MachineServiceExecInputV1, type MachineServiceExecResultV1 } from '../../../local/services/serviceExecV1.js';
import { MACHINE_SERVICE_FRONTDOOR_ACTION_IDS } from '../../../local/services/actionIdsV1.js';
import { MachineServiceWatchV1Schema } from '../../../machines/machineServiceWatchesV1.js';
import { MachineDeploymentServiceIdentityV1Schema, MachineServiceIdentityV1Schema } from '../../../local/services/serviceIdentityV1.js';
import { LocalServiceEndpointV1Schema } from '../../../local/services/inventory/v1.js';
import { HealthCheckStatusV1Schema } from '../../../deployments/healthCheckV1.js';
import { RPC_METHODS } from '../../../rpc/methods.js';
import type { PreNormalizedActionSpec } from '../../actionSpecs.js';
import { actionInputServerId } from '../definition.js';
import { MachineServiceAdoptInputV1Schema, MachineServiceAdoptResultV1Schema } from '../../../local/services/adoptionV1.js';
export * from '../../../local/services/adoptionV1.js';

export { MACHINE_SERVICE_ACTION_IDS } from '../../../local/services/actionIdsV1.js';
export type MachineServiceActionId = typeof MACHINE_SERVICE_FRONTDOOR_ACTION_IDS[number];
export const MachineServiceActionIdSchema = lazyZodSchema(() => z.enum(MACHINE_SERVICE_FRONTDOOR_ACTION_IDS));
const id = () => z.string().check(z.trim(), z.minLength(1));
const machineTarget = () => ({ serverId: id(), machineId: id() });
export const MACHINE_SERVICE_USAGE_INTERVAL_MS = 60_000;
export const MACHINE_SERVICE_USAGE_EXPIRY_MS = 2 * MACHINE_SERVICE_USAGE_INTERVAL_MS;
const unavailable = lazyZodSchema(() => z.strictObject({ kind: z.literal('unavailable'), reason: ManagedServiceUnavailableReasonV1Schema }));

/** Canonical Services projection. An unavailable retained definition grants no executable or native custody. */
export const MachineServiceRowV1Schema = lazyZodSchema(() => z.strictObject({
  /** The admitted identity for service-subject consumers; Workspace services have no such identity. */
  identity: z.optional(MachineServiceIdentityV1Schema),
  serviceId: id(), name: id(), authority: z.enum(['project', 'machine', 'plugin', 'infrastructure']),
  nameResolution: z.optional(z.literal('unresolved_environment')),
  lifecyclePurpose: MachineServiceWatchV1Schema.shape.lifecyclePurpose,
  generation: z.nullable(id()), state: z.enum(['starting', 'running', 'detecting', 'healthy', 'unhealthy', 'stopping', 'stopped', 'failed', 'unknown']),
  unavailableReason: z.optional(ManagedServiceUnavailableReasonV1Schema),
  /** Sanitized restoration evidence; no executable or native custody is implied. */
  failureCause: z.optional(ActionFailureCauseV1Schema),
  native: z.optional(ManagedServiceNativeStateV1Schema),
  configuration: z.optional(z.nullable(z.extend(z.pick(DeploymentReviewServiceV1Schema, { ports: true, copiesUnavailable: true }), {
    replicas: z.optional(DeploymentReviewServiceV1Schema.shape.replicas),
  }))),
  runningCopies: MachineServiceNativeRuntimeFactsV1Schema.shape.runningCopies,
  lastCopyChange: MachineServiceNativeRuntimeFactsV1Schema.shape.lastCopyChange,
  accounting: MachineServiceNativeRuntimeFactsV1Schema.shape.accounting,
  usage: z.optional(z.nullable(z.strictObject({
    sampledAt: z.number().check(z.int(), z.nonnegative()),
    cpuPercent: z.nullable(z.number().check(z.nonnegative())),
    memoryBytes: z.nullable(z.number().check(z.nonnegative())),
  }))),
  health: z.optional(z.strictObject({
    since: MachineServiceNativeRuntimeFactsV1Schema.shape.healthSince,
    status: HealthCheckStatusV1Schema,
    observedAtMs: MachineServiceNativeRuntimeFactsV1Schema.shape.observedAt,
    freshness: MachineServiceNativeRuntimeFactsV1Schema.shape.freshness,
    reason: z.optional(id()), expectedDown: z.optional(z.literal('stop')),
  })),
  deployment: z.optional(z.strictObject({ deploymentId: id(), installationId: id(), service: MachineDeploymentServiceIdentityV1Schema })),
  /** Applied native occurrence for Iroh export bindings, independent of the daemon observation generation. */
  serviceExportGeneration: z.optional(id()),
  nativeInstance: z.optional(z.strictObject({
    adapter: MachineServiceWatchV1Schema.shape.adapter,
    nativeResourceId: MachineServiceWatchV1Schema.shape.nativeResourceId,
  })),
  baseUrl: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  port: z.optional(z.nullable(z.number().check(z.int(), z.minimum(1), z.maximum(65535)))),
  capabilities: z.strictObject({ exec: z.optional(z.boolean()), start: z.boolean(), stop: z.boolean(), restart: z.boolean(), logs: z.boolean(), accounting: z.boolean() }),
  environmentId: z.optional(id()), watchId: z.optional(id()), watchRevision: z.optional(id()),
}).check(z.superRefine((row, ctx) => {
  if (row.authority === 'machine' && (!row.watchId || !row.watchRevision)) {
    ctx.addIssue({ code: 'custom', path: ['watchId'], message: 'An adopted service carries its current watch identity and revision.' });
  }
  if ((row.authority === 'infrastructure' || row.identity?.kind === 'infrastructure')
    && (row.authority !== 'infrastructure' || row.identity?.kind !== 'infrastructure' || row.identity.serviceId !== row.serviceId
      || row.lifecyclePurpose !== 'infrastructure' || row.watchId !== undefined || row.watchRevision !== undefined
      || row.environmentId !== undefined || row.deployment !== undefined
      || row.capabilities.exec || row.capabilities.start || row.capabilities.stop || row.capabilities.restart)) {
    ctx.addIssue({ code: 'custom', path: ['identity'], message: 'Infrastructure carries its exact owner declaration identity.' });
  }
  if (row.deployment && (row.environmentId !== row.deployment.service.environmentId || row.serviceId !== row.deployment.service.serviceId)) {
    ctx.addIssue({ code: 'custom', path: ['deployment'], message: 'The deployment witness belongs to this exact service row.' });
  }
})));
export type MachineServiceRowV1 = z.infer<typeof MachineServiceRowV1Schema>;
export const MachineServiceDiscoveryCandidateV1Schema = lazyZodSchema(() => z.strictObject({
  /** Present when this native candidate already has an admitted service owner. */
  identity: z.optional(MachineServiceIdentityV1Schema),
  candidateId: id(), revision: id(), name: id(), adapter: MachineServiceWatchV1Schema.shape.adapter,
  /** The native name is retained when no Environment instance can resolve a Happier-owned project. */
  nameResolution: z.optional(z.literal('unresolved_environment')),
  nativeResourceId: MachineServiceWatchV1Schema.shape.nativeResourceId,
  observation: z.extend(ManagedServiceNativeStateV1Schema, { endpoint: z.nullable(z.string()) }),
}));
export type MachineServiceDiscoveryCandidateV1 = z.infer<typeof MachineServiceDiscoveryCandidateV1Schema>;
export const MachineServicesListInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...machineTarget(), environmentId: z.optional(id()), composeService: z.optional(id()), includeUsage: z.optional(z.literal(true)),
  /** Advisory exact query over managed-service and available Machine-native facts. */
  preflight: z.optional(z.strictObject({
    ports: z.array(LocalServiceEndpointV1Schema.shape.port),
    /** TCP subset when the reviewed published ports include other protocols. */
    nativeTcpPorts: z.optional(z.array(LocalServiceEndpointV1Schema.shape.port)),
    nativeNames: z.array(z.pick(MachineServiceWatchV1Schema, { adapter: true, nativeResourceId: true })),
    displayNames: z.optional(z.array(MachineServiceRowV1Schema.shape.name)),
  })),
}).check(z.superRefine((input, ctx) => {
  if (input.composeService && !input.environmentId) {
    ctx.addIssue({ code: 'custom', path: ['environmentId'], message: 'A Compose service selection belongs to an Environment.' });
  }
})));
export const MachineServicesDiscoveryInputV1Schema = lazyZodSchema(() => z.strictObject({ ...machineTarget(), adapter: z.optional(MachineServiceWatchV1Schema.shape.adapter) }));
export const MachineServicesDetailInputV1Schema = lazyZodSchema(() => z.strictObject({ ...machineTarget(), serviceId: id(), expectedGeneration: z.optional(id()) }));
export const MachineServiceWatchInputV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  ...machineTarget(), candidateId: id(), expectedRevision: id(), lifecyclePurpose: MachineServiceWatchV1Schema.shape.lifecyclePurpose,
}), z.strictObject({
  ...machineTarget(), selection: z.array(z.strictObject({ candidateId: id(), expectedRevision: id() })).check(z.minLength(1)),
  lifecyclePurpose: MachineServiceWatchV1Schema.shape.lifecyclePurpose,
})]));
export const MachineServiceUnwatchInputV1Schema = lazyZodSchema(() => z.strictObject({ ...machineTarget(), watchId: id(), expectedRevision: id() }));
export type MachineServicesListInputV1 = z.infer<typeof MachineServicesListInputV1Schema>;
export type MachineServicesDiscoveryInputV1 = z.infer<typeof MachineServicesDiscoveryInputV1Schema>;
export type MachineServicesDetailInputV1 = z.infer<typeof MachineServicesDetailInputV1Schema>;
export type MachineServiceWatchInputV1 = z.infer<typeof MachineServiceWatchInputV1Schema>;
export type MachineServiceUnwatchInputV1 = z.infer<typeof MachineServiceUnwatchInputV1Schema>;
export const MachineServicesListResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('snapshot'), services: z.array(MachineServiceRowV1Schema),
    coverage: z.optional(z.literal('managed_services')),
    /** Exact positive matches outside the retained rows, with no negative coverage claim. */
    nativeConflicts: z.optional(z.strictObject({
      ports: z.array(LocalServiceEndpointV1Schema.shape.port), names: z.array(MachineServiceRowV1Schema.shape.name),
    })), }), unavailable,
]));
export const MachineServicesDiscoveryResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('snapshot'), candidates: z.array(MachineServiceDiscoveryCandidateV1Schema),
    failures: z.array(z.strictObject({ adapter: MachineServiceWatchV1Schema.shape.adapter, code: id() })) }), unavailable,
]));
/** One explicitly requested native sample; unknown counters remain null. */
export const MachineServiceAccountingV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sample'), samples: z.array(z.strictObject({
    nativeResourceId: id(), cpuPercent: z.nullable(z.number()), memoryBytes: z.nullable(z.number()),
    networkReceivedBytes: z.optional(z.nullable(z.number())),
    networkSentBytes: z.optional(z.nullable(z.number())),
    restartCount: z.optional(z.nullable(z.number())),
    replica: z.optional(z.number().check(z.int(), z.positive())),
  })) }), unavailable,
]));
export type MachineServiceAccountingV1 = z.infer<typeof MachineServiceAccountingV1Schema>;
export const MachineServicesDetailResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('service'), service: MachineServiceRowV1Schema,
    accounting: z.optional(MachineServiceAccountingV1Schema),
    runtimeFacts: z.optional(MachineServiceNativeRuntimeFactsV1Schema) }), unavailable,
]));
export const MachineServiceWatchMutationResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['applied', 'unchanged', 'conflict']), revision: id(), watch: z.optional(MachineServiceWatchV1Schema) }), unavailable,
]));
/** One reviewed selection, preserving the exact mutation result for every picked row. */
export const MachineServiceWatchResultV1Schema = lazyZodSchema(() => z.union([MachineServiceWatchMutationResultV1Schema, z.strictObject({
  kind: z.literal('selection'), outcomes: z.array(z.strictObject({ candidateId: id(), result: MachineServiceWatchMutationResultV1Schema })),
})]));
export type MachineServicesListResultV1 = z.infer<typeof MachineServicesListResultV1Schema>;
export type MachineServicesDiscoveryResultV1 = z.infer<typeof MachineServicesDiscoveryResultV1Schema>;
export type MachineServicesDetailResultV1 = z.infer<typeof MachineServicesDetailResultV1Schema>;
export type MachineServiceWatchMutationResultV1 = z.infer<typeof MachineServiceWatchMutationResultV1Schema>;
export type MachineServiceWatchResultV1 = z.infer<typeof MachineServiceWatchResultV1Schema>;
export const MACHINE_SERVICE_ACTION_INPUT_SCHEMAS = {
  'machines.services.list': MachineServicesListInputV1Schema,
  'machines.services.discovery': MachineServicesDiscoveryInputV1Schema,
  'machines.services.detail': MachineServicesDetailInputV1Schema,
  'machines.services.watch': MachineServiceWatchInputV1Schema,
  'machines.services.unwatch': MachineServiceUnwatchInputV1Schema,
  get 'machines.services.adopt'() { return MachineServiceAdoptInputV1Schema; },
} as const;
export const MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS = {
  'machines.services.list': MachineServicesListResultV1Schema,
  'machines.services.discovery': MachineServicesDiscoveryResultV1Schema,
  'machines.services.detail': MachineServicesDetailResultV1Schema,
  'machines.services.watch': MachineServiceWatchResultV1Schema,
  'machines.services.unwatch': MachineServiceWatchMutationResultV1Schema,
  get 'machines.services.adopt'() { return MachineServiceAdoptResultV1Schema; },
} as const;
export type MachineServiceActionInput = z.infer<(typeof MACHINE_SERVICE_ACTION_INPUT_SCHEMAS)[MachineServiceActionId]>;
export type MachineServiceActionOutput = z.infer<(typeof MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS)[MachineServiceActionId]>;
const rpcMethods = {
  'machines.services.list': RPC_METHODS.MACHINES_SERVICE_LIST,
  'machines.services.discovery': RPC_METHODS.MACHINES_SERVICE_DISCOVERY,
  'machines.services.detail': RPC_METHODS.MACHINES_SERVICE_DETAIL,
  'machines.services.watch': RPC_METHODS.MACHINES_SERVICE_WATCH,
  'machines.services.unwatch': RPC_METHODS.MACHINES_SERVICE_UNWATCH,
  'machines.services.adopt': RPC_METHODS.MACHINES_SERVICE_ADOPT,
} as const;
type ServiceActionSpec<Id extends MachineServiceActionId> = Omit<PreNormalizedActionSpec, 'id' | 'inputSchema' | 'outputSchema'> & {
  id: Id; inputSchema: (typeof MACHINE_SERVICE_ACTION_INPUT_SCHEMAS)[Id]; outputSchema: (typeof MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS)[Id];
};
function serviceSpec<const Id extends MachineServiceActionId>(id: Id, title: string, description: string, personDescription: string): ServiceActionSpec<Id> {
  const write = id === 'machines.services.watch' || id === 'machines.services.unwatch';
  return { id, title, description, safety: 'safe', sideEffectClass: write ? 'write' : 'read', changesAccount: write, approval: { result: 'none' },
    approvalScope: 'machine', executionPlacement: 'machine', placements: [], approvalPolicy: { uiConfirmation: 'direct' },
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] },
    ...(write ? { requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine' } : {}),
    toolExposure: { agent: 'discoverable_only' }, surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    bindings: { rpcMethod: rpcMethods[id], mcpToolName: id.replaceAll('.', '_') },
    inputSchema: MACHINE_SERVICE_ACTION_INPUT_SCHEMAS[id], outputSchema: MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS[id],
    ...(id === 'machines.services.watch' ? { sessionAllowedOutcome: sessionAllowedReceipt(MachineServiceWatchResultV1Schema, receipt =>
      receipt.kind === 'selection' ? projectSessionAllowedItems(receipt.outcomes, item => item.result.kind === 'applied' ? 'done' : undefined)
        : receipt.kind === 'applied' ? 'done' : undefined) } : {}),
    invocationServerIdForInput: actionInputServerId<(typeof MACHINE_SERVICE_ACTION_INPUT_SCHEMAS)[MachineServiceActionId]>(MACHINE_SERVICE_ACTION_INPUT_SCHEMAS[id], input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
    inputHints: { description: personDescription, fields: [
      { path: 'serverId', title: 'Home ID', widget: 'text', required: true },
      { path: 'machineId', title: 'Machine ID', widget: 'text', required: true },
      ...(id === 'machines.services.discovery' ? [{ path: 'adapter', title: 'Native adapter', widget: 'json' as const }] : []),
      ...(id === 'machines.services.detail' ? [{ path: 'serviceId', title: 'Service ID', widget: 'text' as const, required: true },
        { path: 'expectedGeneration', title: 'Service generation', widget: 'text' as const }] : []),
      ...(id === 'machines.services.watch' ? [{ path: 'candidateId', title: 'Candidate ID', widget: 'text' as const },
        { path: 'selection', title: 'Reviewed selection', widget: 'json' as const },
        { path: 'lifecyclePurpose', title: 'Purpose', widget: 'text' as const, required: true }] : []),
      ...(id === 'machines.services.unwatch' ? [{ path: 'watchId', title: 'Watch ID', widget: 'text' as const, required: true }] : []),
      ...(write ? [{ path: 'expectedRevision', title: 'Reviewed revision', widget: 'text' as const, required: id === 'machines.services.unwatch' }] : []),
    ] },
  };
}
export const MachineServiceControlInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...machineTarget(), serviceId: id(), expectedGeneration: id(), operation: z.enum(['start', 'stop', 'restart']),
}));
export type MachineServiceControlInputV1 = z.infer<typeof MachineServiceControlInputV1Schema>;
export const MachineServiceControlResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('observed'), serviceId: id(), generation: id(),
    state: MachineServiceRowV1Schema.shape.state, operation: z.strictObject({ operationId: id() }) }),
  z.strictObject({ kind: z.literal('accepted'), operation: z.strictObject({ operationId: id() }) }),
  z.strictObject({ kind: z.literal('unsupported'), reason: ManagedServiceUnavailableReasonV1Schema }),
  z.strictObject({ kind: z.literal('outcome_unknown'), operation: z.strictObject({ operationId: id() }) }),
]));
export type MachineServiceControlResultV1 = z.infer<typeof MachineServiceControlResultV1Schema>;
const projectObservedServiceControl = sessionAllowedReceipt(MachineServiceControlResultV1Schema, (receipt, operation) => {
  if (receipt.kind === 'outcome_unknown') return 'unknown';
  if (receipt.kind !== 'observed') return;
  if (operation === 'stop') return receipt.state === 'stopped' ? 'done' : undefined;
  if (operation === 'start' || operation === 'restart') {
    return receipt.state === 'running' || receipt.state === 'healthy' ? 'done' : undefined;
  }
});

export function projectSessionAllowedServiceControlOutcome(result: ActionExecuteResult, operation: unknown) {
  if (!result.ok && result.errorCode === 'action_outcome_unknown') return 'unknown';
  return projectObservedServiceControl(result, operation);
}

function createMachineServiceActionSpecs() {
  return [
{
  id: 'machines.services.exec', title: 'Run a service command',
  automationPrimarySubject: { kind: 'machine', field: 'machineId' },
  approvalScope: { subjectKinds: ['machine', 'environment'] },
  // The exact-generation approval scope and environment permission are admitted by the target daemon,
  // so the app hands the person's confirmed press to that daemon as logs.read does.
  originalExecution: { daemonIngressSurfaces: ['ui'] },
  requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
  description: 'Run reviewed literal arguments in the exact admitted current service or prepared Deployment candidate. Retains bounded redacted output without replaying an unknown dispatch.',
  safety: 'danger', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'machine', placements: [],
  approval: { result: 'required' },
  operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
  toolExposure: { agent: 'discoverable_only' },
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
  bindings: { mcpToolName: 'machines_services_exec', rpcMethod: RPC_METHODS.MACHINES_SERVICE_EXEC },
  sessionAllowedOutcome: false,
  inputSchema: MachineServiceExecInputV1Schema, outputSchema: MachineServiceExecResultV1Schema,
  projectObservationOutput: projectMachineServiceCommandObservation,
  cli: { acceptsServerId: true, commands: [{ path: ['machines', 'services', 'exec'], visibility: 'canonical' }] },
  inputHints: { description: 'Run a reviewed command on the selected service and see its redacted output.', fields: [
    { path: 'serverId', title: 'Home', widget: 'text', required: true },
    { path: 'machineId', title: 'Machine', widget: 'text', required: true },
    { path: 'target', title: 'Service', widget: 'json', required: true },
    { path: 'mode', title: 'Runs in', widget: 'select', required: true,
      options: [{ value: 'exec', label: 'The running container' }, { value: 'run', label: 'A new one-off container' }] },
    { path: 'argv', title: 'Command', widget: 'json', required: true },
  ] },
},
  serviceSpec('machines.services.list', 'List Machine services', 'Read the admitted service snapshots from this Machine.', 'See the services Happier is tracking on this Machine.'),
  serviceSpec('machines.services.discovery', 'Discover existing services', 'Passively discover native candidates and report partial source failures.', 'Look for existing native services on this Machine without starting any.'),
  serviceSpec('machines.services.detail', 'Read service detail', 'Read the exact admitted service and its supported capabilities.', 'Read the selected service’s state and supported controls.'),
  serviceSpec('machines.services.watch', 'Watch an existing service', 'Save observation intent for the exact discovered native instance without starting it.', 'Start tracking an existing service without starting or restarting it.'),
  serviceSpec('machines.services.unwatch', 'Stop watching a service', 'Remove observation intent without stopping the native service.', 'Stop tracking the selected service while leaving it running.'),
{
  id: 'machines.services.control', title: 'Control a service',
  automationPrimarySubject: { kind: 'machine', field: 'machineId' },
  approvalScope: { subjectKinds: ['machine', 'environment'] },
  requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
  description: 'Start, stop or restart the exact admitted native service generation without recreating it.',
  safety: 'danger', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'machine', placements: [],
  approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' },
  operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
  toolExposure: { agent: 'discoverable_only' },
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
  bindings: { mcpToolName: 'machines_services_control', rpcMethod: RPC_METHODS.MACHINES_SERVICE_CONTROL },
  inputSchema: MachineServiceControlInputV1Schema, outputSchema: MachineServiceControlResultV1Schema,
  sessionAllowedOutcome: (result, input) => projectSessionAllowedServiceControlOutcome(result, readRecord(input).operation),
  cli: { acceptsServerId: true, commands: [{ path: ['machines', 'services', 'control'], visibility: 'canonical' }] },
  inputHints: { description: 'Start, stop or restart the selected service.', fields: [
    { path: 'serverId', title: 'Home ID', widget: 'text', required: true },
    { path: 'machineId', title: 'Machine ID', widget: 'text', required: true },
    { path: 'serviceId', title: 'Service ID', widget: 'text', required: true },
    { path: 'expectedGeneration', title: 'Service generation', widget: 'text', required: true },
    { path: 'operation', title: 'Operation', widget: 'text', required: true },
  ] },
},
{
  id: 'machines.services.logs.read', returnsContent: 'files', title: 'Read service logs', approval: { result: 'required' },
  automationPrimarySubject: { kind: 'machine', field: 'machineId' },
  approvalScope: { subjectKinds: ['machine', 'environment'] },
  originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] },
  requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
  description: 'Read a bounded, redacted page from the exact admitted service generation.',
  safety: 'safe', sideEffectClass: 'read', executionPlacement: 'machine', placements: [],
  toolExposure: { agent: 'discoverable_only' },
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
  bindings: { mcpToolName: 'machine_services_logs_read', rpcMethod: RPC_METHODS.MACHINES_SERVICE_LOGS_READ },
  inputSchema: MachineServiceLogsReadInputV1Schema, outputSchema: ManagedServiceNativeLogResultV1Schema,
  cli: { acceptsServerId: true, commands: [{ path: ['machines', 'services', 'logs', 'read'], visibility: 'canonical' }] },
  inputHints: { description: 'Read recent logs from the selected service with sensitive details hidden.', fields: [
    { path: 'serverId', title: 'Home ID', widget: 'text', required: true },
    { path: 'machineId', title: 'Machine ID', widget: 'text', required: true },
    { path: 'serviceId', title: 'Service ID', widget: 'text', required: true },
    { path: 'cursor', title: 'Log cursor', widget: 'json' },
  ] },
}] as const satisfies readonly PreNormalizedActionSpec[];
}

export const MACHINE_SERVICE_ACTION_SPECS: ReturnType<typeof createMachineServiceActionSpecs> = lazyActionSpecArray(createMachineServiceActionSpecs);
