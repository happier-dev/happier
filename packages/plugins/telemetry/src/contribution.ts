import { basename } from 'node:path';
import { createCanonicalJsonSigningInput, type PluginServiceLaunchEnvironmentInputV1, type PluginServiceLaunchEnvironmentRuntimeV1 } from '@happier-dev/plugin-sdk';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import type { DatabaseCaptureSourceV1 } from '@happier-dev/database-protocol';
import { postgresqlCaptureUrl, type PostgresqlCaptureUrl } from '@happier-dev/databases/postgresql';
import type { AdmitWorktreeFindingSubject } from './telemetry/databaseFindings.js';
import type { bindLocalCapture, CaptureUrlOffer } from './launch.js';
import { readCapturePreference } from './configuration.js';
import type { LocalCaptureInput } from './background.js';
import { captureSourcePartition } from './partition.js';
import { LOCAL_CAPTURE_OTLP_PROTOCOL_ENVIRONMENT_NAMES } from '@happier-dev/database-protocol';

export { LOCAL_CAPTURE_DATABASE_ENVIRONMENT_NAMES, LOCAL_CAPTURE_ENVIRONMENT_NAMES } from '@happier-dev/database-protocol';
export type LocalCaptureContributionOptions = Readonly<{
 environmentNames: readonly string[];
 acquireLocalCapture(input: LocalCaptureInput): ReturnType<typeof bindLocalCapture>;
 signal?: AbortSignal;
}>;

/** The closed reason sets of the two owners whose refusals Capture names; the table below must cover every member. */
type CaptureUrlReason = Extract<PostgresqlCaptureUrl, { eligible: false }>['reason'];
type ListenerPortsReason = Extract<Awaited<ReturnType<NonNullable<PluginServiceLaunchEnvironmentInputV1['requestListenerPorts']>>>,
 { kind: 'unavailable' }>['reason'];
/** Open strings with no closed owner export: socket errnos, this contribution's own reasons and thrown plugin-service codes. */
type CaptureOwnCause = 'EADDRINUSE' | 'EACCES' | 'unsupported_execution_placement' | 'unsupported_otlp_transport'
 | 'project_worktree_ports_unavailable' | 'plugin_service_unavailable' | 'daemon_database_quota_exceeded'
 | 'requester_account_material_unavailable';

/**
 * The causes Capture names to the person, each with its own public text. The same code becomes the diagnostic code,
 * so a cause is never a generic sentence. `satisfies` makes the compiler name any reason an owner adds without an
 * entry here. Any other reason (a codeless throw, an unexpected error code, text that may carry a launch input) keeps
 * the one generic code and sentence and is never echoed.
 */
const CAPTURE_UNAVAILABLE_CAUSES = {
 EADDRINUSE: "Capture isn't available: the listener port is already in use.",
 EACCES: "Capture isn't available: the listener port could not be opened.",
 unsupported_execution_placement: "Capture isn't available in this service's execution environment.",
 unsupported_otlp_transport: "Capture isn't available with the configured OTLP protocol.",
 unsupported_database_url: "Capture isn't available: this database URL is not one Capture can relay.",
 unsupported_loopback_authority: "Capture isn't available: only a database on this Machine can be captured.",
 tls_required: "Capture isn't available: this database connection requires TLS.",
 host_override: "Capture isn't available: this database URL overrides its host.",
 project_worktree_ports_unavailable: "Capture isn't available: no listener port could be reserved for this worktree.",
 port_selection_failed: "Capture isn't available: no listener port could be reserved for this worktree.",
 activity_unavailable: "Capture isn't available: this worktree's activity could not be read to reserve a listener port.",
 active: "Capture isn't available: this worktree's listener ports are in use by a running service.",
 state_corrupt: "Capture isn't available: this worktree's saved listener ports are unreadable.",
 state_read_failed: "Capture isn't available: this worktree's saved listener ports could not be read.",
 state_write_failed: "Capture isn't available: this worktree's listener ports could not be saved.",
 root_unavailable: "Capture isn't available: this worktree's folder could not be found.",
 cancelled: "Capture isn't available: setup was cancelled before it finished.",
 plugin_service_unavailable: "Capture isn't available: the capture service isn't running on this Machine.",
 daemon_database_quota_exceeded: "Capture isn't available: this Machine has no room left for capture data.",
 requester_account_material_unavailable: "Capture isn't available: the Capture preference could not be read.",
} as const satisfies Record<CaptureUrlReason | ListenerPortsReason | CaptureOwnCause, string>;
const GENERIC_CAPTURE_UNAVAILABLE = { code: 'telemetry_capture_unavailable', message: "Capture isn't available: capture setup could not be completed." };
const captureUnavailableDiagnostic = (reason: string) => Object.hasOwn(CAPTURE_UNAVAILABLE_CAUSES, reason)
 ? { code: reason, message: CAPTURE_UNAVAILABLE_CAUSES[reason as keyof typeof CAPTURE_UNAVAILABLE_CAUSES] } : GENERIC_CAPTURE_UNAVAILABLE;

/** B assigns sockets; A alone applies these selected transformations and defaults. */
export function createLocalCaptureContribution(options: LocalCaptureContributionOptions): PluginServiceLaunchEnvironmentRuntimeV1 {
 return { async prepare(input) {
  const unavailable = (reason: string) => ({
   kind: 'unavailable' as const, code: 'service_launch_environment_unavailable' as const, reason,
   diagnostic: captureUnavailableDiagnostic(reason),
  });
  const scope = { serverId: input.project.serverId, machineId: input.workspace.machineId, projectId: input.project.projectId };
  // Captures belong to the admitted launch requester.
  if (!input.requester) return { kind: 'unchanged' };
  const enabled = await (input.readAccountKv && readCapturePreference(input.readAccountKv, scope).catch(() => undefined));
  if (enabled === undefined) return unavailable('requester_account_material_unavailable');
  if (!enabled) return { kind: 'unchanged' };
  const ownerAccountId = input.requester.accountId;
  const worktreeSource = { kind: 'worktree', ...scope, workspaceId: input.workspace.id } as const satisfies DatabaseCaptureSourceV1;
  // A listener records into one partition, so people sharing this folder each need their own saved ports.
  const partition = captureSourcePartition(worktreeSource, ownerAccountId);
  const otlpSlot = JSON.stringify(['otlp', partition]);
  if (input.executionPlacement.machineId !== input.workspace.machineId
      || input.executionPlacement.hostLoopback === 'unverified') return unavailable('unsupported_execution_placement');
  const { projectedEnvironment: environment } = await input.readEnvironment();
  const selected: { slot: string; offer: Omit<CaptureUrlOffer, 'assignedPort'> }[] = [];
  const keys = new Set<string>();
  let skippedReason: string | undefined;
  for (const name of options.environmentNames) {
   const original = environment[name];
   if (original === undefined) continue;
   const parsed = postgresqlCaptureUrl(original);
   if (!parsed.eligible) {
    skippedReason ??= parsed.reason;
    continue;
   }
   // One listener per service variable: the port a connection arrives on is what names its database member, so
   // services (or variables) sharing one database never collapse into rows no member owns.
   const slot = JSON.stringify(['postgresql', partition, input.serviceId, name, parsed.upstream.host, parsed.upstream.port]);
   keys.add(slot);
   selected.push({ slot, offer: { name, original, upstream: parsed.upstream, hostSpan: parsed.hostSpan } });
  }
  let localOtlp = environment.OTEL_EXPORTER_OTLP_ENDPOINT === undefined
   && environment.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT === undefined && environment.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT === undefined;
  if (localOtlp) for (const name of LOCAL_CAPTURE_OTLP_PROTOCOL_ENVIRONMENT_NAMES) {
   const protocol = environment[name];
   if (protocol !== undefined && protocol !== 'http/protobuf' && protocol !== 'http/json') {
    skippedReason ??= 'unsupported_otlp_transport';
    localOtlp = false;
    break;
   }
  }
  if (localOtlp) keys.add(otlpSlot);
  if (!keys.size) return skippedReason ? unavailable(skippedReason) : { kind: 'unchanged' };
  let ports = input.assignedPorts;
  if (input.requestListenerPorts) {
   const result = await input.requestListenerPorts([...keys]);
   if (result.kind !== 'ready') return unavailable(result.reason);
   ports = result.assignment.listenerPorts;
  }
  for (const key of keys) if (ports[key] === undefined) return unavailable('project_worktree_ports_unavailable');
  const members = selected.length ? await input.readWorktreeDatabaseMembers?.() : undefined;
  const admitFinding = input.admitWorktreeDatabaseAutomation;
  const openFindingPublication = input.openWorktreeDatabaseFindingPublication;
  const databaseMembers = new Map(members?.map(member => [member.source.variable, member]));
  const urls = selected.map(({ slot, offer }) => ({ ...offer, assignedPort: ports[slot]!,
   databaseMember: databaseMembers.get(offer.name) }));
  const controller = new AbortController();
  const publicationSignal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const candidates = new Map<string, AdmitWorktreeFindingSubject>();
  if (localOtlp) await Promise.all(urls.map(async ({ databaseMember }) => {
   if (!databaseMember) return;
   const key = createCanonicalJsonSigningInput(databaseMember);
   const subject = projectAutomationDatabaseFindingSubjectV1(scope.serverId, databaseMember);
   if (openFindingPublication) {
    const report = await openFindingPublication(databaseMember, publicationSignal).catch(() => undefined);
    if (report) candidates.set(key, async () => publicationSignal.aborted ? undefined : { subject, report });
   } else if (admitFinding) {
    let admission: Promise<boolean> | undefined;
    candidates.set(key, async () => {
     if (publicationSignal.aborted) return;
     // Retain the launch's decision when a captured repetition first needs it.
     admission ??= admitFinding(databaseMember).catch(() => false);
     return await admission && !publicationSignal.aborted ? { subject } : undefined;
    });
   }
  }));
  let lease: Awaited<ReturnType<typeof bindLocalCapture>>;
  try {
   lease = await options.acquireLocalCapture({ enabled: true,
    projectScope: scope, ownerAccountId, physicalRootIdentity: input.physicalRootIdentity,
    partition,
    ...(candidates.size && { worktreeSource, findingSubjects: candidates }),
    urls,
    ...(localOtlp ? { otlpPort: ports[otlpSlot]! } : {}), signal: options.signal ?? controller.signal });
  } catch (error) {
   controller.abort();
   return unavailable(error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'action_failed');
  }
  const reason = lease.failures[0]?.code ?? skippedReason;
  const warning = reason === undefined ? undefined : unavailable(reason);
  if (warning && !lease.endpoint && Object.keys(lease.replacements).length === 0) {
   await lease.release();
   controller.abort();
   return warning;
  }
  const defaults: Record<string, string> = {};
  const replacements = { ...lease.replacements };
  if (localOtlp && lease.endpoint) {
   defaults.OTEL_EXPORTER_OTLP_ENDPOINT = lease.endpoint;
   if (environment.OTEL_EXPORTER_OTLP_PROTOCOL === undefined) defaults.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf';
   if (environment.OTEL_SERVICE_NAME === undefined) {
    // Captures are read inside one checkout, and `happier.worktree.id` below identifies it for any other reader.
    defaults.OTEL_SERVICE_NAME = input.serviceName ?? basename(input.workspace.rootPath);
   }
   const worktreeAttributeKey = 'happier.worktree.id';
   const worktreeAttribute = `${worktreeAttributeKey}=${encodeURIComponent(input.workspace.id)}`;
   const authoredAttributes = environment.OTEL_RESOURCE_ATTRIBUTES;
   if (authoredAttributes === undefined) {
    defaults.OTEL_RESOURCE_ATTRIBUTES = worktreeAttribute;
   } else if (!authoredAttributes.split(',').some(attribute => {
    const separator = attribute.indexOf('=');
    return separator > 0 && attribute.slice(0, separator).trim() === worktreeAttributeKey;
   })) {
    replacements.OTEL_RESOURCE_ATTRIBUTES = authoredAttributes ? `${authoredAttributes},${worktreeAttribute}` : worktreeAttribute;
   }
  }
  return { kind: 'replace', replacements, defaults, ...(warning ? { warning } : {}),
   async release() { controller.abort(); await lease.release(); } };
 } };
}
