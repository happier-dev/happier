import { DeploymentDataCreationReferenceV1Schema } from '../../deployments/deploymentTeardownRequestV1.js';
import { phrase } from './approvalPhrase.js';
import type { ApprovalPresentationContext } from '../actionSpecs.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyActionSpecRecord } from '../lazyActionSpecValue.js';

import type { RuntimeActionIdV1 } from '../actionIds.js';
import {
  LocalServiceActionRequestV1Schema,
  LocalServiceActionResultV1Schema,
  LocalServiceCopyUrlResultV1Schema,
  type LocalServiceActionKindV1,
  type LocalServiceActionRequestV1,
  type ProjectServiceDeclarationRefV1,
} from '../../local/services/actions/v1.js';
import { DaemonLocalServiceInventorySnapshotRequestV1Schema, DaemonLocalServiceInventorySnapshotResponseV1Schema,
  DaemonLocalServiceInventoryRefreshRequestV1Schema, LocalServiceInventoryCountResponseV1Schema,
  DaemonLocalServiceInventoryWatchRequestV1Schema, LocalServiceInventorySnapshotV1Schema, LocalServiceInventorySessionProgramsResultV1Schema } from '../../local/services/inventory/v1.js';
import {
  DaemonLocalServiceLauncherHistoryClearResponseV1Schema,
  DaemonLocalServiceLauncherLeafRequestV1Schema,
  DaemonLocalServiceLauncherOpenPreviewResponseV1Schema,
  DaemonLocalServiceLauncherRegisterPreviewResponseV1Schema,
  DaemonLocalServiceLauncherStartRequestV1Schema,
  DaemonLocalServiceLauncherStartResponseV1Schema,
  DaemonLocalServiceLauncherSnapshotRequestV1Schema,
  DaemonLocalServiceLauncherSnapshotResponseV1Schema,
  LocalServiceLauncherSnapshotV1Schema,
} from '../../local/services/launcher/v1.js';
import {
  DaemonLocalServicePreviewOpenOrCreateResponseV1Schema,
  DaemonLocalServicePreviewOpenOrCreateRequestV1Schema,
  DaemonLocalServicePreviewRevokeRequestV1Schema,
  DaemonLocalServicePreviewRevokeResponseV1Schema,
  DaemonLocalServicePreviewSnapshotRequestV1Schema,
  DaemonLocalServicePreviewSnapshotResponseV1Schema,
  LocalServicePreviewSnapshotV1Schema,
  type LocalServicePreviewSnapshotRowV1,
  type LocalServicePreviewSnapshotV1,
  LocalServicePreviewServiceTargetV1Schema,
} from '../../local/services/preview/v1.js';
import {
  DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema,
  DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema,
  DaemonLocalServicePublicPreviewCreateResponseV1Schema,
  DaemonLocalServicePublicPreviewCreateRequestV1Schema,
  DaemonLocalServicePublicPreviewRevokeRequestV1Schema,
  DaemonLocalServicePublicPreviewRevokeResponseV1Schema,
  DaemonLocalServicePublicPreviewStatusRequestV1Schema,
  DaemonLocalServicePublicPreviewStatusResponseV1Schema,
  LocalServicePublicPreviewSnapshotV1Schema,
} from '../../local/services/public/v1.js';
import type { RuntimeActionSpecFamily } from './common.js';
import { ProjectServiceRelocateInputV1Schema, ProjectServiceRelocateResultV1Schema } from '../../workspaces/projectServiceRelocationV1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { LOCAL_SERVICE_ACTION_KINDS_BY_RUNTIME_ACTION, LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS } from '../../local/services/actionIdsV1.js';
import { LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1 } from '../../local/services/actionIdsV1.js';
import { LocalServiceDatabaseFindingReplaceInputV1Schema } from '../../local/services/launcher/v1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';

const localServiceDatabaseFindingReplaceResult = lazyZodSchema(() => z.strictObject({}));

export const LOCAL_SERVICE_DATABASE_FINDING_ACTION_SPECS_V1 = lazyActionSpecArray(() => [{
  id: LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1,
  title: 'Update Service database finding alerts',
  description: 'Deliver the starter’s updated finding context to an exact running Service launch.',
  approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'write', returnsContent: 'none',
  // The admitted requester refreshes the finding context of their live Service launch.
  changesAccount: false,
  requiredAuthority: 'account_automation', executionPlacement: 'machine',
  originalExecution: { daemonIngressSurfaces: ['ui'], machineAdmission: 'requester_use', requesterCredentials: 'none' },
  placements: [], surfaces: { ui: false, cli: false, agent: false, mcp: false, voice: false, rpc: false, api: false },
  inputSchema: LocalServiceDatabaseFindingReplaceInputV1Schema,
  outputSchema: localServiceDatabaseFindingReplaceResult,
} as const satisfies PreNormalizedActionSpec]);

export { LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS } from '../../local/services/actionIdsV1.js';
import { actionCliDerivedDefault, type ActionCliProjection } from '../actionCliProjection.js';

const RuntimeLocalServiceMachineInputSchema = lazyZodSchema(() => z.looseObject({
    machineId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
    sessionId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
    workspaceId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
  }));

const SESSION_PROGRAMS_PROJECTION = 'session_programs';

export const LocalServiceInventorySessionProgramsInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: DaemonLocalServiceInventoryWatchRequestV1Schema.shape.machineId,
  sessionId: DaemonLocalServiceInventoryWatchRequestV1Schema.shape.sessionProgramSummary.def.innerType.shape.sessionId,
  workspaceId: RuntimeLocalServiceMachineInputSchema.shape.workspaceId,
  projection: z.literal(SESSION_PROGRAMS_PROJECTION),
}));

const RuntimeLocalServiceLauncherActionInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(RuntimeLocalServiceMachineInputSchema, {
  targetId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
  scope: DaemonLocalServiceLauncherLeafRequestV1Schema.shape.scope,
  workspaceRoot: DaemonLocalServiceLauncherLeafRequestV1Schema.shape.workspaceRoot,
})));

const RuntimeLocalServicePreviewActionInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(RuntimeLocalServiceMachineInputSchema, {
  previewId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
  targetId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
})));

const RuntimeLocalServiceBoundPreviewActionInputSchema = lazyZodSchema(() => z.looseObject({
  ...RuntimeLocalServicePreviewActionInputSchema.shape,
  serviceTarget: DaemonLocalServicePreviewOpenOrCreateRequestV1Schema.shape.serviceTarget,
}));

type LocalServicesRuntimeActionId = Extract<RuntimeActionIdV1, `localServices.${string}` | 'projects.service.relocate'>;

type LocalServiceActionRuntimeActionId = keyof typeof LOCAL_SERVICE_ACTION_KINDS_BY_RUNTIME_ACTION;

/** Existing raw daemon leaves, distinct from the targeted Start/control Action RPCs. */
export const LOCAL_SERVICE_DOMAIN_ACTION_RPC_BINDINGS = lazyActionSpecRecord(() => Object.freeze({
  'localServices.inventory.list': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT,
    requestSchema: DaemonLocalServiceInventorySnapshotRequestV1Schema, snapshotResponseSchema: DaemonLocalServiceInventorySnapshotResponseV1Schema },
  'localServices.inventory.refresh': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH,
    requestSchema: DaemonLocalServiceInventoryRefreshRequestV1Schema, snapshotResponseSchema: DaemonLocalServiceInventorySnapshotResponseV1Schema },
  'localServices.launcher.snapshot': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
    // The Start review is a private daemon read; this Action returns the snapshot only.
    requestSchema: z.omit(DaemonLocalServiceLauncherSnapshotRequestV1Schema, { startReview: true }), snapshotResponseSchema: DaemonLocalServiceLauncherSnapshotResponseV1Schema },
  'localServices.launcher.openPreview': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_OPEN_PREVIEW,
    requestSchema: DaemonLocalServiceLauncherLeafRequestV1Schema },
  'localServices.launcher.registerPreview': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_REGISTER_PREVIEW,
    requestSchema: DaemonLocalServiceLauncherLeafRequestV1Schema },
  'localServices.launcher.history.clear': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_HISTORY_CLEAR,
    requestSchema: DaemonLocalServiceLauncherLeafRequestV1Schema },
  'localServices.preview.openOrCreate': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE,
    requestSchema: DaemonLocalServicePreviewOpenOrCreateRequestV1Schema },
  'localServices.preview.status': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT,
    requestSchema: DaemonLocalServicePreviewSnapshotRequestV1Schema, snapshotResponseSchema: DaemonLocalServicePreviewSnapshotResponseV1Schema },
  'localServices.preview.revoke': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_REVOKE,
    requestSchema: DaemonLocalServicePreviewRevokeRequestV1Schema },
  'localServices.publicPreview.create': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE,
    requestSchema: DaemonLocalServicePublicPreviewCreateRequestV1Schema },
  'localServices.publicPreview.status': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS,
    requestSchema: DaemonLocalServicePublicPreviewStatusRequestV1Schema, snapshotResponseSchema: DaemonLocalServicePublicPreviewStatusResponseV1Schema },
  'localServices.publicPreview.revoke': { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE,
    requestSchema: DaemonLocalServicePublicPreviewRevokeRequestV1Schema },
}));

type LocalServiceDomainActionId = keyof typeof LOCAL_SERVICE_DOMAIN_ACTION_RPC_BINDINGS;

export function resolveLocalServiceDomainActionRpcBinding(actionId: RuntimeActionIdV1) {
  return Object.hasOwn(LOCAL_SERVICE_DOMAIN_ACTION_RPC_BINDINGS, actionId)
    ? LOCAL_SERVICE_DOMAIN_ACTION_RPC_BINDINGS[actionId as LocalServiceDomainActionId] : null;
}

/** Action context is not raw daemon authority. Preserve complete canonical selectors and paths. */
export function parseLocalServiceDomainActionRpcRequest<ActionId extends RuntimeActionIdV1>(
  actionId: ActionId,
  input: unknown,
): ReturnType<(typeof LOCAL_SERVICE_DOMAIN_ACTION_RPC_BINDINGS)[Extract<ActionId, LocalServiceDomainActionId>]['requestSchema']['safeParse']> | null;
export function parseLocalServiceDomainActionRpcRequest(actionId: RuntimeActionIdV1, input: unknown) {
  const binding = resolveLocalServiceDomainActionRpcBinding(actionId);
  if (!binding || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  const request: Record<string, unknown> = { ...input };
  delete request.workspaceId;
  if (!Object.hasOwn(binding.requestSchema.shape, 'sessionId')) delete request.sessionId;
  if (actionId === 'localServices.preview.openOrCreate') {
    // Retained runtime spelling: targetId meant detected inventory, never a URL.
    if (!request.serviceTarget && !request.inventoryEntryId && request.targetId !== undefined) request.inventoryEntryId = request.targetId;
    delete request.targetId;
    delete request.previewId;
  }
  if (actionId === 'localServices.preview.status') {
    delete request.previewId;
    delete request.targetId;
  }
  return binding.requestSchema.safeParse(request);
}

const LOCAL_SERVICE_CLI_PATHS = {
  'localServices.inventory.list': ['services', 'inventory', 'list'],
  'localServices.inventory.refresh': ['services', 'inventory', 'refresh'],
  'localServices.launcher.snapshot': ['services', 'launcher', 'snapshot'],
  'localServices.launcher.start': ['services', 'start'],
  'localServices.launcher.openPreview': ['services', 'launcher', 'open'],
  'localServices.actions.openPreview': ['services', 'open'],
  'localServices.actions.copyUrl': ['services', 'copy-url'],
  'localServices.launcher.registerPreview': ['services', 'launcher', 'register-preview'],
  'localServices.launcher.history.clear': ['services', 'launcher', 'history', 'clear'],
  'localServices.preview.openOrCreate': ['services', 'preview', 'create'],
  'localServices.preview.status': ['services', 'preview', 'status'],
  'localServices.preview.revoke': ['services', 'preview', 'revoke'],
  'localServices.publicPreview.create': ['services', 'public-preview', 'create'],
  'localServices.publicPreview.status': ['services', 'public-preview', 'status'],
  'localServices.publicPreview.revoke': ['services', 'public-preview', 'revoke'],
  'localServices.actions.forget': ['services', 'forget'],
  'localServices.actions.stopManaged': ['services', 'stop'],
  'localServices.actions.restartManaged': ['services', 'restart'],
  'localServices.actions.terminateDetected': ['services', 'terminate'],
} as const satisfies Readonly<Partial<Record<RuntimeActionIdV1, readonly [string, ...string[]]>>>;

export function createLocalServiceActionCliProjection(actionId: RuntimeActionIdV1): ActionCliProjection | null {
  if (!Object.hasOwn(LOCAL_SERVICE_CLI_PATHS, actionId)) return null;
  const path = LOCAL_SERVICE_CLI_PATHS[actionId as keyof typeof LOCAL_SERVICE_CLI_PATHS];
  const base = { acceptsServerId: true as const, commands: [{ path: [...path], visibility: 'canonical' as const }] };
  const kind = resolveLocalServiceActionKindForRuntimeActionId(actionId);
  if (kind) return { ...base,
    inputSchema: lazyZodSchema(() => z.strictObject({ ...LocalServiceActionRequestV1Schema.shape,
      action: z.optional(z.literal(kind)), requestId: z.optional(LocalServiceActionRequestV1Schema.shape.requestId) })),
    bindInput: (value, context) => ({ ...(value as Readonly<Record<string, unknown>>),
      action: actionCliDerivedDefault(kind),
      ...((value as Readonly<Record<string, unknown>>).requestId === undefined ? { requestId: actionCliDerivedDefault(context.invocationId) } : {}) }),
  };
  if (actionId === 'localServices.inventory.list') {
    const inputSchema = lazyZodSchema(() => z.strictObject({
      machineId: DaemonLocalServiceInventorySnapshotRequestV1Schema.shape.machineId,
      sessionId: z.optional(LocalServiceInventorySessionProgramsInputV1Schema.shape.sessionId),
      projection: z.optional(z.enum(['count', SESSION_PROGRAMS_PROJECTION])),
    }));
    return { ...base, inputSchema, wholeInputSchema: lazyZodSchema(() => z.union([
      LocalServiceInventorySessionProgramsInputV1Schema, DaemonLocalServiceInventorySnapshotRequestV1Schema,
    ])) };
  }
  const domain = resolveLocalServiceDomainActionRpcBinding(actionId);
  const inputSchema = domain?.requestSchema ?? DaemonLocalServiceLauncherStartRequestV1Schema;
  return { ...base, inputSchema, wholeInputSchema: inputSchema };
}

export function resolveLocalServiceActionKindForRuntimeActionId(
  actionId: RuntimeActionIdV1,
): LocalServiceActionKindV1 | null {
  return LOCAL_SERVICE_ACTION_KINDS_BY_RUNTIME_ACTION[
    actionId as LocalServiceActionRuntimeActionId
  ] ?? null;
}

function localServiceActionRequestSchema(
  actionId: LocalServiceActionRuntimeActionId,
) {
  const expectedAction = LOCAL_SERVICE_ACTION_KINDS_BY_RUNTIME_ACTION[actionId];
  return lazyZodSchema(() => LocalServiceActionRequestV1Schema.check(z.refine((request) => request.action === expectedAction, {
      message: `Local service action must be ${expectedAction}.`,
      path: ['action'],
    })));
}

export const LOCAL_SERVICES_RUNTIME_ACTION_TITLES: RuntimeActionSpecFamily['titles'] = Object.freeze({
  'projects.service.relocate': { title: 'Move service', titleKey: 'projectServices.move' },
  'localServices.inventory.list': 'List local services',
  'localServices.inventory.refresh': 'Refresh local services',
  'localServices.launcher.snapshot': 'Get local service launcher snapshot',
  'localServices.launcher.start': 'Start a local service',
  'localServices.launcher.openPreview': 'Open local service launcher preview',
  'localServices.launcher.registerPreview': 'Register local service launcher preview',
  'localServices.launcher.history.clear': 'Clear local service launcher history',
  'localServices.preview.openOrCreate': 'Open or create local service preview',
  'localServices.preview.status': 'Get local service preview status',
  'localServices.preview.revoke': 'Revoke local service preview',
  'localServices.publicPreview.create': { title: 'Share a link to this service', titleKey: 'localServices.publicPreview.createActionA11y' },
  'localServices.publicPreview.status': 'Get public local service preview status',
  'localServices.publicPreview.revoke': 'Revoke public local service preview',
  'localServices.publicPreview.copyUrl': 'Copy public local service preview URL',
  'localServices.actions.copyUrl': 'Copy local service URL',
  'localServices.actions.openPreview': 'Open local service preview',
  'localServices.actions.forget': 'Forget local service',
  'localServices.actions.stopManaged': { title: 'Stop a local service', titleKey: 'localServices.managed.stopActionA11y' },
  'localServices.actions.restartManaged': { title: 'Restart a local service', titleKey: 'localServices.managed.restartActionA11y' },
  'localServices.actions.terminateDetected': { title: 'Terminate detected local service', titleKey: 'localServices.actions.terminateDetectedA11y' },
});

export const LOCAL_SERVICES_RUNTIME_ACTION_DESCRIPTIONS: Readonly<Partial<Record<RuntimeActionIdV1, string>>> = Object.freeze({
  'projects.service.relocate': 'Stop the exact current service, prepare current files, then start on the reviewed destination. Supply sourceMachineId from the reviewed source checkout, independently of currentTarget and selectedTarget. A failed start leaves the service stopped; sharing must be reviewed again.',
  'localServices.inventory.list': 'List local services on a Machine, or use projection "session_programs" with a sessionId to list its running programs.',
  'localServices.inventory.refresh': 'Refresh the detected local services inventory.',
  'localServices.launcher.snapshot': 'Read the current local service launcher state.',
  'localServices.launcher.start': 'Start a managed local service from a launch target.',
  'localServices.launcher.openPreview': 'Open a browser preview for a local service launch target.',
  'localServices.launcher.registerPreview': 'Register a browser preview for a local service launch target.',
  'localServices.launcher.history.clear': 'Clear the local service launcher history.',
  'localServices.preview.openOrCreate': 'Open an existing or create a new private local service preview.',
  'localServices.preview.status': 'Read the status of a local service preview.',
  'localServices.preview.revoke': 'Revoke a local service preview.',
  'localServices.publicPreview.create': 'Share an admitted local service preview through the Home. Choose people with an audience of Accounts, Teams or Groups, or anyone with the link (secret_link). A Home without a public address opens a quick tunnel for the share. Mode tailnet with temporaryProvider tailscaleServe, when offered, shares to devices on the tailnet only.',
  'localServices.publicPreview.status': 'Read active local service shares and available temporary address offers.',
  'localServices.publicPreview.revoke': 'Revoke a local service public exposure.',
  'localServices.publicPreview.copyUrl': 'Copy the public URL of a local service exposure.',
  'localServices.actions.copyUrl': 'Copy the stable destination URL of a local service. The CLI writes it to stdout; JSON output includes destinationUrl.',
  'localServices.actions.openPreview': 'Open a browser preview for a local service.',
  'localServices.actions.forget': 'Forget a detected local service.',
  'localServices.actions.stopManaged': 'Stop a Happier-managed local service.',
  'localServices.actions.restartManaged': 'Restart a Happier-managed local service.',
  'localServices.actions.terminateDetected': 'Terminate a detected (non-managed) local service.',
});

/**
 * Canonical per-id schema projection for every backed local-services Action.
 * The daemon routes already own the differing leaf result contracts; this map
 * retains those contracts instead of widening them with `z.unknown()` when
 * the Action becomes publicly discoverable.
 */
export const LocalServiceRunDatabaseStopInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: DaemonLocalServiceLauncherStartRequestV1Schema.shape.machineId,
  correlation: DeploymentDataCreationReferenceV1Schema,
}));

export const LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS = lazyActionSpecRecord(() => Object.freeze({
  'projects.service.relocate': ProjectServiceRelocateInputV1Schema,
  'localServices.inventory.list': lazyZodSchema(() => z.union([
    LocalServiceInventorySessionProgramsInputV1Schema,
    z.strictObject({ ...RuntimeLocalServiceMachineInputSchema.shape, projection: z.literal('count') }),
    z.looseObject({ ...RuntimeLocalServiceMachineInputSchema.shape, projection: z.optional(z.never()) }),
  ])),
  'localServices.inventory.refresh': RuntimeLocalServiceMachineInputSchema,
  'localServices.launcher.snapshot': RuntimeLocalServiceMachineInputSchema,
  'localServices.launcher.start': DaemonLocalServiceLauncherStartRequestV1Schema,
  'localServices.launcher.openPreview': RuntimeLocalServiceLauncherActionInputSchema,
  'localServices.launcher.registerPreview': RuntimeLocalServiceLauncherActionInputSchema,
  'localServices.launcher.history.clear': RuntimeLocalServiceLauncherActionInputSchema,
  'localServices.preview.openOrCreate': RuntimeLocalServiceBoundPreviewActionInputSchema,
  'localServices.preview.status': RuntimeLocalServicePreviewActionInputSchema,
  'localServices.preview.revoke': RuntimeLocalServiceBoundPreviewActionInputSchema,
  'localServices.publicPreview.create': DaemonLocalServicePublicPreviewCreateRequestV1Schema,
  'localServices.publicPreview.status': DaemonLocalServicePublicPreviewStatusRequestV1Schema,
  'localServices.publicPreview.revoke': DaemonLocalServicePublicPreviewRevokeRequestV1Schema,
  'localServices.publicPreview.copyUrl': DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema,
  'localServices.actions.copyUrl': localServiceActionRequestSchema('localServices.actions.copyUrl'),
  'localServices.actions.openPreview': localServiceActionRequestSchema('localServices.actions.openPreview'),
  'localServices.actions.forget': localServiceActionRequestSchema('localServices.actions.forget'),
  'localServices.actions.stopManaged': lazyZodSchema(() => z.union([
    LocalServiceRunDatabaseStopInputV1Schema, localServiceActionRequestSchema('localServices.actions.stopManaged'),
  ])),
  'localServices.actions.restartManaged': localServiceActionRequestSchema('localServices.actions.restartManaged'),
  'localServices.actions.terminateDetected': localServiceActionRequestSchema('localServices.actions.terminateDetected'),
} as const satisfies Readonly<Record<LocalServicesRuntimeActionId, z.ZodMiniType>>));

export const LOCAL_SERVICES_RUNTIME_ACTION_OUTPUT_SCHEMAS = lazyActionSpecRecord(() => Object.freeze({
  'projects.service.relocate': ProjectServiceRelocateResultV1Schema,
  'localServices.inventory.list': lazyZodSchema(() => z.union([
    LocalServiceInventorySessionProgramsResultV1Schema, LocalServiceInventoryCountResponseV1Schema, LocalServiceInventorySnapshotV1Schema,
  ])),
  'localServices.inventory.refresh': LocalServiceInventorySnapshotV1Schema,
  'localServices.launcher.snapshot': LocalServiceLauncherSnapshotV1Schema,
  'localServices.launcher.start': DaemonLocalServiceLauncherStartResponseV1Schema,
  'localServices.launcher.openPreview': DaemonLocalServiceLauncherOpenPreviewResponseV1Schema,
  'localServices.launcher.registerPreview': DaemonLocalServiceLauncherRegisterPreviewResponseV1Schema,
  'localServices.launcher.history.clear': DaemonLocalServiceLauncherHistoryClearResponseV1Schema,
  'localServices.preview.openOrCreate': DaemonLocalServicePreviewOpenOrCreateResponseV1Schema,
  'localServices.preview.status': LocalServicePreviewSnapshotV1Schema,
  'localServices.preview.revoke': DaemonLocalServicePreviewRevokeResponseV1Schema,
  'localServices.publicPreview.create': DaemonLocalServicePublicPreviewCreateResponseV1Schema,
  'localServices.publicPreview.status': LocalServicePublicPreviewSnapshotV1Schema,
  'localServices.publicPreview.revoke': DaemonLocalServicePublicPreviewRevokeResponseV1Schema,
  'localServices.publicPreview.copyUrl': DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema,
  'localServices.actions.copyUrl': LocalServiceCopyUrlResultV1Schema,
  'localServices.actions.openPreview': DaemonLocalServicePreviewOpenOrCreateResponseV1Schema,
  'localServices.actions.forget': LocalServiceActionResultV1Schema,
  'localServices.actions.stopManaged': LocalServiceActionResultV1Schema,
  'localServices.actions.restartManaged': LocalServiceActionResultV1Schema,
  'localServices.actions.terminateDetected': LocalServiceActionResultV1Schema,
} as const satisfies Readonly<Record<LocalServicesRuntimeActionId, z.ZodMiniType>>));

/** The name a person knows a declared Service by: its manifest name, or the native script it came from. */
export function readLocalServiceDeclarationName(
  declaration: Readonly<{ selection: ProjectServiceDeclarationRefV1['selection'] }> | undefined,
): string | null {
  const selection = declaration?.selection;
  if (!selection) return null;
  return selection.kind === 'manifest' ? selection.name : selection.source.target;
}

/**
 * The Start request in the words of the Services page: which Service, from which project. The spec
 * description stays agent-facing; a declared Start without a declaration keeps it.
 */
export function describeLocalServiceStartApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const request = DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(input);
  const service = request.success ? readLocalServiceDeclarationName(request.data.declaration) : null;
  if (!request.success || !service) return null;
  const project = request.data.workspace?.rootPath.split(/[\\/]+/).filter(Boolean).pop();
  return project
    ? phrase(context, 'Start {service} from {project}.', { service, project })
    : phrase(context, 'Start {service}.', { service });
}

/** Stop and Restart name the declared Service they act on; an undeclared one keeps the Action description. */
function describeLocalServiceControlApprovalSummary(verb: 'Stop' | 'Restart') {
  return (input: unknown): string | null => {
    const target = LocalServiceActionRequestV1Schema.safeParse(input);
    const service = target.success && target.data.target.kind === 'managed_service'
      ? readLocalServiceDeclarationName(target.data.target.declaration) : null;
    return service ? `${verb} ${service}.` : null;
  };
}

const PUBLIC_PREVIEW_AUDIENCE_TEXT = { secret_link: 'Anyone with the link', people: 'Only the people you choose', tailnet: 'Your tailnet' } as const;

/** What a person decides on: which service, who may open it, and for how long. */
function describePublicPreviewApprovalSummary(input: unknown): string | null {
  const request = DaemonLocalServicePublicPreviewCreateRequestV1Schema.safeParse(input);
  if (!request.success) return null;
  const minutes = request.data.ttlMs / 60_000;
  const [count, unit] = minutes % 1_440 === 0 && minutes > 1_440 ? [minutes / 1_440, 'day']
    : minutes % 60 === 0 ? [minutes / 60, 'hour'] : minutes % 1 === 0 ? [minutes, 'minute'] : [request.data.ttlMs / 1_000, 'second'];
  const service = readLocalServiceDeclarationName(request.data.serviceTarget?.declaration);
  return `${service ? `Share ${service}. ` : ''}${PUBLIC_PREVIEW_AUDIENCE_TEXT[request.data.mode]}, for ${count} ${unit}${count === 1 ? '' : 's'}.`;
}

const omitPreviewAccess = ({ accessUrl: _accessUrl, expiresAt: _expiresAt, ...row }: LocalServicePreviewSnapshotRowV1) => row;

/** Preview results are recorded without the address a caller opens; the live answer still has it. */
function projectPreviewObservationOutput(value: unknown): unknown {
  const result = z.union([DaemonLocalServicePreviewOpenOrCreateResponseV1Schema,
    DaemonLocalServicePreviewRevokeResponseV1Schema, LocalServicePreviewSnapshotV1Schema]).safeParse(value);
  if (!result.success) return {};
  const recordSnapshot = (snapshot: LocalServicePreviewSnapshotV1) => ({ ...snapshot,
    ...(snapshot.previews ? { previews: snapshot.previews.map(omitPreviewAccess) } : {}) });
  if (!('snapshot' in result.data)) return recordSnapshot(result.data);
  return { ...result.data, ...('preview' in result.data ? { preview: omitPreviewAccess(result.data.preview) } : {}),
    snapshot: recordSnapshot(result.data.snapshot) };
}

export const LOCAL_SERVICES_RUNTIME_ACTION_SPEC_FAMILY = Object.freeze({
  returnsContent: {
    'localServices.inventory.list': 'none',
    'localServices.preview.status': 'none',
    'localServices.publicPreview.status': 'none',
  } as const,
  originalExecution: {
    'localServices.actions.copyUrl': { daemonIngressSurfaces: ['cli'] },
    'localServices.actions.stopManaged': { requesterCredentials: 'none' },
    'localServices.actions.restartManaged': { daemonIngressSurfaces: ['cli', 'ui'] },
    // The SOURCE admits, reviews and confirms the person's Move; the UI forwards its carried
    // review and the person's CLI enters the same SOURCE ingress.
    'projects.service.relocate': { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_manage' },
  },
  confirmationFacts: {
    'localServices.publicPreview.revoke': { irreversible: true },
    'localServices.actions.terminateDetected': { irreversible: true },
    'localServices.actions.stopManaged': { confirmVerb: { key: 'localServices.effectReview.stop', fallback: 'Stop' } },
    'localServices.actions.restartManaged': { confirmVerb: { key: 'localServices.effectReview.restart', fallback: 'Restart' } },
  },
  approvalSummaries: {
    'localServices.launcher.start': describeLocalServiceStartApprovalSummary,
    'localServices.actions.stopManaged': describeLocalServiceControlApprovalSummary('Stop'),
    'localServices.actions.restartManaged': describeLocalServiceControlApprovalSummary('Restart'),
    'localServices.publicPreview.create': describePublicPreviewApprovalSummary,
  },
  // A finished stop or restart still names its service. Start can carry reviewed setup commands, so it keeps nothing.
  approvalRetainsInput: ['localServices.actions.stopManaged', 'localServices.actions.restartManaged'],
  approvalTechnicalInputPaths: {
    // Chosen people read by name in the audience, so their mode says nothing more.
    'localServices.publicPreview.create': ['previewId', 'serviceTarget', 'rateLimitProfileId', 'temporaryProvider', 'confirmation',
      { path: 'mode', when: { path: 'mode', equals: 'people' } }],
  },
  approvalInputHints: {
    'localServices.publicPreview.create': { fields: [
      { path: 'machineId', title: 'Machine', widget: 'text' },
      { path: 'sessionId', title: 'Session', widget: 'text' },
      { path: 'mode', title: 'Who can open it', widget: 'select', options: [
        { value: 'secret_link', label: PUBLIC_PREVIEW_AUDIENCE_TEXT.secret_link, labelKey: 'localServices.publicPreview.anyoneWithLinkMode' },
        { value: 'people', label: PUBLIC_PREVIEW_AUDIENCE_TEXT.people, labelKey: 'localServices.publicPreview.peopleMode' },
        { value: 'tailnet', label: PUBLIC_PREVIEW_AUDIENCE_TEXT.tailnet, labelKey: 'localServices.publicPreview.temporary.tailnetAudience' },
      ] },
      { path: 'audience', title: 'Who can open it', widget: 'json' },
      { path: 'ttlMs', title: 'Lifetime', widget: 'number' },
      ...['previewId', 'serviceTarget', 'rateLimitProfileId', 'temporaryProvider', 'confirmation']
        .map(path => ({ path, title: path, widget: 'json' as const })),
    ] },
  },
  approvalPolicies: {
    // A person's own Start is reversible and the Services page owns its designed setup/copy review;
    // Agent, CLI and automation requests keep the approval floor. Stop and Restart keep their confirmation.
    'localServices.launcher.start': { uiConfirmation: 'direct' },
    // Revoke is the person's own press on a named link, and the service can be shared again.
    'localServices.publicPreview.revoke': { uiConfirmation: 'direct' },
    // The daemon matches the qualified target to its Session's exact process. Explicit Ask still applies.
    'localServices.actions.terminateDetected': { uiConfirmationForInput: input => {
      const request = readLocalServiceControlActionRequest('localServices.actions.terminateDetected', input);
      return !(request?.target.kind === 'inventory_entry' && request.target.sessionId && !request.force);
    } },
    'localServices.publicPreview.status': { agentDefault: 'egress' },
    'localServices.publicPreview.copyUrl': { agentDefault: 'egress' },
  },
  sessionAllowedOutcomes: {
    'localServices.launcher.history.clear': false,
    'localServices.publicPreview.copyUrl': false,
  },
  observationOutputs: {
    'localServices.preview.openOrCreate': projectPreviewObservationOutput,
    'localServices.preview.status': projectPreviewObservationOutput,
    'localServices.preview.revoke': projectPreviewObservationOutput,
    'localServices.actions.openPreview': projectPreviewObservationOutput,
  },
  titles: LOCAL_SERVICES_RUNTIME_ACTION_TITLES,
  descriptions: LOCAL_SERVICES_RUNTIME_ACTION_DESCRIPTIONS,
  inputSchemas: LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS,
  outputSchemas: LOCAL_SERVICES_RUNTIME_ACTION_OUTPUT_SCHEMAS,
} satisfies RuntimeActionSpecFamily);

/** Explicit current-service provenance is not the invoking Session's scope. */
export function isSourceQualifiedLocalServicePreviewActionInput(actionId: string, input: unknown): boolean {
  if (actionId !== 'localServices.preview.openOrCreate' && actionId !== 'localServices.preview.revoke'
    && actionId !== 'localServices.publicPreview.create' && actionId !== 'localServices.publicPreview.status'
    && actionId !== 'localServices.publicPreview.revoke' && actionId !== 'localServices.publicPreview.copyUrl') return false;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  return LocalServicePreviewServiceTargetV1Schema.safeParse((input as Readonly<Record<string, unknown>>).serviceTarget).success;
}

/** One schema-owned selector for approval provenance and transport locality. */
export function readLocalServiceControlActionRequest(actionId: string, input: unknown): LocalServiceActionRequestV1 | null {
  if (!Object.hasOwn(LOCAL_SERVICE_ACTION_KINDS_BY_RUNTIME_ACTION, actionId)) return null;
  const parsed = localServiceActionRequestSchema(actionId as LocalServiceActionRuntimeActionId).safeParse(input);
  return parsed.success ? parsed.data : null;
}
