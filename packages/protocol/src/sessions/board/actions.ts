import { FilesystemEffectFailureDetailsV1Schema } from '../../machines/filesystemFailure.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z, type core } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '../../crypto/pairingProvisioning.js';
import { areServerProfileIdentifiersEquivalent, type ServerProfileScopeResolver } from '../../features/payload/capabilities/serverIdentityCapabilities.js';

import {
  ActionApprovalRequestCreatedResultSchema,
  type ActionExecuteResult,
} from '../../actions/actionExecutionResult.js';
import { OperationUpdateRequiredV1Schema } from '../../compat/operationUpdateRequiredV1.js';
import { FeatureDecisionSchema } from '../../features/decision.js';
import { SessionSystemRecordRevisionSchema } from '../system/records/sessionSystemRecordRevision.js';
import { SESSION_SYSTEM_RECORD_LIST_LIMIT_MAX, type SessionSystemRecordStored } from '../system/records/sessionSystemRecordRoutes.js';
import {
  SESSION_BOARD_ACTION_IDS_V1,
  SessionBoardActionIdV1Schema,
  type SessionBoardActionIdV1,
} from './actionIds.js';
import { SessionBoardTabIdSchema, SessionSurfaceItemIdSchema } from './ids.js';
import { SessionSurfaceItemV1Schema, SessionSurfaceItemDestinationV1Schema, isSessionSurfaceItemIdentityCorrespondingV1, type SessionSurfaceItemV1 } from './item.js';
import { readSessionVisualCapabilitiesV1, persistSessionVisualEffectivePolicyV1 } from './visualPolicy.js';
import { getWidgetSizeFootprintV1, resolveSessionBoardWidgetSizeV1, resolveWidgetSizeChoicesV1, type WidgetSizeV1 } from '../../widgets/widgetPresentationV1.js';
import { ArtifactWorkspacePublicationSourceV1Schema } from '../../artifacts/artifactHtmlV1.js';
import { UiSurfaceCapabilityRequestV1Schema, UiSurfaceNetworkPolicyV1Schema } from '../../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import { SessionBoardItemWidthSchema, SessionBoardItemFrameStyleSchema, SessionBoardLayoutV1Schema } from './layout.js';
import {
  SessionBoardMutationResultV1Schema,
  SessionBoardMutationV1Schema,
  isSessionBoardMutationResultCorresponding,
  type SessionBoardMutationResultV1,
  type SessionBoardMutationV1,
} from './mutations.js';
import {
  SessionBoardErrorCodeSchema,
  SessionBoardErrorV1Schema,
  SessionBoardFeatureGateErrorV1Schema,
  projectSessionBoardFeatureGateFailureV1,
  type SessionBoardErrorCode,
  type SessionBoardErrorV1,
} from './errors.js';
import { bindHomeDomainHttpRequestV1 } from '../../actions/homeDomainHttpBinding.js';
import {
  SessionBoardItemPlacementV1Schema,
  SessionBoardLayoutOperationV1Schema,
  sessionBoardItemPlacementOperandsRetainedV1,
  sessionBoardPlacedDestinationRetainsPlacementV1,
} from './layoutOperations.js';

/**
 * Board reads compose the existing System Record list/read routes, so a Board
 * page is bounded by that owner's page limit rather than a Board-local number.
 */
export const SESSION_BOARD_GET_MAX_LIMIT_V1 = SESSION_SYSTEM_RECORD_LIST_LIMIT_MAX;

/** One canonical sealed aggregate transport shared by Action specs and host adapters. */
export const SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1 = Object.freeze({
  method: 'PUT' as const,
  path: '/v2/sessions/:sessionId/board' as const,
});

/** Optional only because the executor's existing contextual rule stamps the current Session. */
const SessionBoardActionSessionIdSchema = lazyZodSchema(() => z.optional(z.string().check(z.trim(), z.minLength(1))));

/** Mirrors the closed `SessionSurfaceItemV1` source union; a new arm must be classified here too. */
const SessionSurfaceItemSourceKindV1Schema: z.ZodMiniType<SessionSurfaceItemV1['source']['kind']> =
  lazyZodSchema(() => z.enum(['declarative', 'hostedHtml', 'widget', 'walkthrough']));

export const SessionBoardGetInputV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  sessionId: SessionBoardActionSessionIdSchema,
  /** Exact ids opt into full item bodies; the default response stays an inventory. */
  itemIds: z.optional(z.array(SessionSurfaceItemIdSchema).check(z.maxLength(SESSION_BOARD_GET_MAX_LIMIT_V1))),
  cursor: z.optional(z.string().check(z.trim(), z.minLength(1))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(SESSION_BOARD_GET_MAX_LIMIT_V1))),
}), z.strictObject({
  sessionId: SessionBoardActionSessionIdSchema,
  /** Only the number of widgets placed on the Board. */
  projection: z.literal('count'),
})]));
export type SessionBoardGetInputV1 = z.infer<typeof SessionBoardGetInputV1Schema>;

export const SessionBoardGetResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  serverId: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  /** Projected from the Lane 04 evaluator by the host; never derived from a role or share level here. */
  capabilities: z.strictObject({
    readTranscript: z.boolean(),
    editSessionRecords: z.boolean(),
  }),
  /** `null` is an absent layout record, not a synthesized default view. */
  layout: z.nullable(z.strictObject({
    revision: SessionSystemRecordRevisionSchema,
    document: SessionBoardLayoutV1Schema,
  })),
  items: z.array(z.strictObject({
    itemId: SessionSurfaceItemIdSchema,
    revision: SessionSystemRecordRevisionSchema,
    title: z.string(),
    sourceKind: SessionSurfaceItemSourceKindV1Schema,
    // Item capability requests reuse canonical Action ids, whose family list
    // includes these Board Actions. Defer the reverse schema edge until parse.
    item: z.optional(z.lazy(() => SessionSurfaceItemV1Schema)),
  })).check(z.maxLength(SESSION_BOARD_GET_MAX_LIMIT_V1)),
  /** Record pagination is not a snapshot: an unfinished read says so explicitly. */
  incomplete: z.boolean(),
  page: z.strictObject({
    cursor: z.nullable(z.string().check(z.trim(), z.minLength(1))),
    hasNext: z.boolean(),
  }),
}));
export type SessionBoardGetResultV1 = z.infer<typeof SessionBoardGetResultV1Schema>;

export const SessionBoardGetCountResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  serverId: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  count: z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)),
}));
export type SessionBoardGetCountResultV1 = z.infer<typeof SessionBoardGetCountResultV1Schema>;
const SessionBoardGetOutputV1Schema = lazyZodSchema(() => z.union([SessionBoardGetResultV1Schema, SessionBoardGetCountResultV1Schema]));

type SessionBoardRecordReadV1<Value> = Readonly<{ ok: true; value: Value }> | SessionBoardActionFailureV1;

/** Exact selection over the existing host record routes. Only matching records reach the opener. */
export async function readSessionBoardRequestedItemsV1(input: Readonly<{
  itemIds: readonly string[];
  signal?: AbortSignal;
  read: (itemId: string) => Promise<SessionBoardRecordReadV1<SessionSystemRecordStored | null>>;
  list: (query: Readonly<{ limit: number; cursor: string | null }>) => Promise<SessionBoardRecordReadV1<Readonly<{
    records: readonly SessionSystemRecordStored[];
    nextCursor: string | null;
    hasNext: boolean;
  }>>>;
}>): Promise<SessionBoardRecordReadV1<readonly (SessionSystemRecordStored | null)[]>> {
  if (input.signal?.aborted) return createSessionBoardFailureV1('cancelled');
  const requested = new Set(input.itemIds);
  if (requested.size === 0) return { ok: true, value: [] };
  if (requested.size === 1) {
    const record = await input.read(requested.values().next().value!);
    if (input.signal?.aborted) return createSessionBoardFailureV1('cancelled');
    return record.ok ? { ok: true, value: [record.value] } : record;
  }

  const matched = new Map<string, SessionSystemRecordStored>();
  const visited = new Set<string>();
  let cursor: string | null = null;
  do {
    const result = await input.list({ limit: SESSION_SYSTEM_RECORD_LIST_LIMIT_MAX, cursor });
    if (input.signal?.aborted) return createSessionBoardFailureV1('cancelled');
    if (!result.ok) return result;
    for (const record of result.value.records) {
      const itemId = record.address.localId;
      if (requested.has(itemId) && !matched.has(itemId)) matched.set(itemId, record);
    }
    if (matched.size === requested.size || !result.value.hasNext) break;
    cursor = result.value.nextCursor;
    if (cursor === null || visited.has(cursor)) return createSessionBoardFailureV1('invalid_response');
    visited.add(cursor);
  } while (cursor !== null);
  return { ok: true, value: [...requested].map(itemId => matched.get(itemId) ?? null) };
}

export type SessionBoardReadProjectionEntryV1 =
  | Readonly<{ status: 'ready'; itemId: unknown; revision: unknown; item: unknown }>
  | Readonly<{ status: 'unavailable' }>;

/**
 * Canonical Board GET assembly after a host has opened record envelopes. The
 * transport/crypto adapters own opening; this owner alone decides summary
 * shape, body selection, dedupe and explicit incompleteness.
 */
export function projectSessionBoardGetResultV1(input: Readonly<{
  serverId: string;
  sessionId: string;
  capabilities: SessionBoardGetResultV1['capabilities'];
  layout: SessionBoardGetResultV1['layout'];
  requestedItemIds?: readonly string[];
  includeWidgetItems?: true;
  /** Whether the Account that reads owns the Session: what it copies from somebody else's Session stays theirs. */
  ownsSession: boolean;
  entries: readonly SessionBoardReadProjectionEntryV1[];
  incomplete: boolean;
  page: SessionBoardGetResultV1['page'];
}>): SessionBoardGetResultV1 {
  const requested = input.requestedItemIds === undefined ? null : new Set(input.requestedItemIds);
  const seen = new Set<string>();
  const items: SessionBoardGetResultV1['items'][number][] = [];
  let incomplete = input.incomplete;
  for (const entry of input.entries) {
    if (entry.status !== 'ready') {
      incomplete = true;
      continue;
    }
    const itemId = SessionSurfaceItemIdSchema.safeParse(entry.itemId);
    const revision = SessionSystemRecordRevisionSchema.safeParse(entry.revision);
    const item = SessionSurfaceItemV1Schema.safeParse(entry.item);
    if (!itemId.success || !revision.success || !item.success) {
      incomplete = true;
      continue;
    }
    if (seen.has(itemId.data)) continue;
    seen.add(itemId.data);
    items.push({
      itemId: itemId.data,
      revision: revision.data,
      title: item.data.title,
      sourceKind: item.data.source.kind,
      ...(requested?.has(itemId.data) || (input.includeWidgetItems && item.data.source.kind === 'widget') ? { item: input.ownsSession ? item.data : { ...item.data, fromAnotherPerson: true as const } } : {}),
    });
  }
  return SessionBoardGetResultV1Schema.parse({
    v: 1,
    serverId: input.serverId,
    sessionId: input.sessionId,
    capabilities: input.capabilities,
    layout: input.layout,
    items,
    incomplete,
    page: input.page,
  });
}

/** A workspace intent exists only until the keyholding host acquires canonical HTML bytes. */
const SessionSurfaceWorkspacePublicationItemV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.omit(z.object({
  ...SessionSurfaceItemV1Schema.shape,
  source: z.strictObject({
    kind: z.literal('hostedHtml'),
    publicationSource: ArtifactWorkspacePublicationSourceV1Schema,
    requestedCapabilities: z.optional(z.lazy(() => UiSurfaceCapabilityRequestV1Schema)),
  }),
}), { snapshot: true })));

/** Facts bound by the Action owner before approval; never an authored grant. */
export const SessionVisualCopySourceV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  itemId: SessionSurfaceItemIdSchema,
  expectedItemRevision: SessionSystemRecordRevisionSchema,
}));

const SessionBoardItemUpsertOperandsV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionBoardActionSessionIdSchema,
  itemId: SessionSurfaceItemIdSchema,
  /** `null` requests creation; every other value is an exact optimistic-concurrency operand. */
  expectedItemRevision: z.nullable(SessionSystemRecordRevisionSchema),
  destination: z.optional(SessionSurfaceItemDestinationV1Schema),
  /** Optional captured layout operand for an atomic content+placement edit. */
  expectedLayoutRevision: z.optional(z.nullable(SessionSystemRecordRevisionSchema)),
  placement: z.optional(SessionBoardItemPlacementV1Schema),
}));

/** Normalized content consumed by keyholding adapters; acquisition intents never reach storage. */
export const SessionBoardAuthoredItemUpsertInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionBoardItemUpsertOperandsV1Schema, {
  item: z.union([z.lazy(() => SessionSurfaceItemV1Schema), SessionSurfaceWorkspacePublicationItemV1Schema]),
  /** Host-materialized copies retain exact source scope for approval replay. */
  copySource: z.optional(SessionVisualCopySourceV1Schema),
})));

const SessionBoardCopyItemUpsertInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionBoardItemUpsertOperandsV1Schema, {
    expectedItemRevision: z.null(),
    copySource: SessionVisualCopySourceV1Schema,
  })));
type SessionBoardItemUpsertSchemaInputV1 = z.input<typeof SessionBoardAuthoredItemUpsertInputV1Schema>
  | z.input<typeof SessionBoardCopyItemUpsertInputV1Schema>;
type SessionBoardItemUpsertSchemaOutputV1 = z.output<typeof SessionBoardAuthoredItemUpsertInputV1Schema>
  | z.output<typeof SessionBoardCopyItemUpsertInputV1Schema>;

export const SessionBoardItemUpsertInputV1Schema: z.ZodMiniType<SessionBoardItemUpsertSchemaOutputV1, SessionBoardItemUpsertSchemaInputV1> = lazyZodSchema(() => z.pipe(z.union([
  SessionBoardAuthoredItemUpsertInputV1Schema,
  SessionBoardCopyItemUpsertInputV1Schema,
]).check(z.superRefine((input, context) => {
  if (input.expectedLayoutRevision !== undefined && !input.placement) {
    context.addIssue({ code: 'custom', path: ['expectedLayoutRevision'], message: 'A captured layout revision requires a placement edit' });
  }
  if ('item' in input && input.item.source.kind === 'widget'
    && !isSessionSurfaceItemIdentityCorrespondingV1(input.itemId, { ...input.item, source: input.item.source })) {
    context.addIssue({ code: 'custom', path: ['item', 'source', 'instance', 'id'], message: 'Widget instance identity must match its Board item identity' });
  }
  if (input.copySource && input.sessionId === input.copySource.sessionId) {
    context.addIssue({ code: 'custom', path: ['copySource', 'sessionId'], message: 'Same-Session visuals use layout Pin instead of a copy' });
  }
  if (input.copySource && input.expectedItemRevision !== null) {
    context.addIssue({ code: 'custom', path: ['expectedItemRevision'], message: 'A copy creates an independently owned item' });
  }
  if (input.destination === 'transcript' && input.placement) {
    context.addIssue({ code: 'custom', path: ['placement'], message: 'Transcript destination does not modify Board layout' });
  }
})), z.transform(input => input.expectedItemRevision === null
  ? { ...input, destination: input.destination ?? (input.placement ? 'board' as const : 'transcript' as const),
    // An empty placement is the Board's first view, or a new Overview.
    ...((input.destination === 'board' || input.destination === 'both') && !input.placement ? { placement: {} } : {}) }
  : input)));
export type SessionBoardItemUpsertInputV1 = z.input<typeof SessionBoardItemUpsertInputV1Schema>;

/** Only the admitted operands the visual acknowledgement must still match. */
export const SessionBoardUpsertReceiptBindingV1Schema = lazyZodSchema(() => z.strictObject({
  itemId: SessionSurfaceItemIdSchema,
  creates: z.boolean(),
  destination: z.optional(SessionSurfaceItemDestinationV1Schema),
  placement: z.optional(z.strictObject({
    tabId: SessionBoardItemPlacementV1Schema.shape.tabId,
    width: SessionBoardItemPlacementV1Schema.shape.width,
    frameStyle: SessionBoardItemPlacementV1Schema.shape.frameStyle,
  })),
}));
type SessionBoardUpsertReceiptBindingV1 = z.infer<typeof SessionBoardUpsertReceiptBindingV1Schema>;

export function projectSessionBoardUpsertReceiptBindingV1(input: unknown): SessionBoardUpsertReceiptBindingV1 | undefined {
  const parsed = SessionBoardItemUpsertInputV1Schema.safeParse(input);
  if (!parsed.success) return undefined;
  return boardUpsertReceiptBinding(parsed.data);
}

function boardUpsertReceiptBinding({ itemId, expectedItemRevision, destination, placement }: SessionBoardItemUpsertInputV1): SessionBoardUpsertReceiptBindingV1 {
  return {
    itemId, creates: expectedItemRevision === null, destination,
    ...(placement ? { placement: { tabId: placement.tabId, width: placement.width, frameStyle: placement.frameStyle } } : {}),
  };
}

type SessionBoardAuthoredItemUpsertV1 = z.output<typeof SessionBoardAuthoredItemUpsertInputV1Schema>;

/** Materialize an already admitted creation size; permission and size choice remain host-owned. */
export function materializeSessionBoardWidgetCreationFootprintV1(
  input: SessionBoardAuthoredItemUpsertV1, size: WidgetSizeV1,
): SessionBoardAuthoredItemUpsertV1 | null {
  const placement = input.placement;
  const footprint = getWidgetSizeFootprintV1('sessionBoard', size);
  if (!placement || !footprint || input.expectedItemRevision !== null || input.item.source.kind !== 'widget') return null;
  return { ...input, placement: { ...placement, width: SessionBoardItemWidthSchema.parse(footprint.width) },
    item: { ...input.item, height: placement.width === undefined ? { mode: 'fixed', size: footprint.height } : input.item.height } };
}

export const SessionBoardItemRemoveInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionBoardActionSessionIdSchema,
  itemId: SessionSurfaceItemIdSchema,
  expectedItemRevision: SessionSystemRecordRevisionSchema,
  expectedLayoutRevision: z.optional(SessionSystemRecordRevisionSchema),
}));
export type SessionBoardItemRemoveInputV1 = z.infer<typeof SessionBoardItemRemoveInputV1Schema>;

export const SessionBoardLayoutUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionBoardActionSessionIdSchema,
  expectedLayoutRevision: z.nullable(SessionSystemRecordRevisionSchema),
  operation: SessionBoardLayoutOperationV1Schema,
}));
export type SessionBoardLayoutUpdateInputV1 = z.infer<typeof SessionBoardLayoutUpdateInputV1Schema>;

/**
 * The Action projection of Plan 03's operation-specific mutation result. It adds
 * only host-known reference facts: where the item now sits and a
 * presentation-neutral descriptor the executor built from content it already
 * opened. It never carries item bytes, and a removal has no destination.
 */
export const SessionBoardMutationActionResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  serverId: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  result: SessionBoardMutationResultV1Schema,
  /** Creation destination is separate from the optional Board placement below. */
  itemDestination: z.optional(SessionSurfaceItemDestinationV1Schema),
  destination: z.nullable(z.strictObject({
    tabId: SessionBoardTabIdSchema,
    width: SessionBoardItemWidthSchema,
    frameStyle: z.optional(SessionBoardItemFrameStyleSchema),
  })),
  preview: z.optional(z.strictObject({
    title: z.string(),
    sourceKind: SessionSurfaceItemSourceKindV1Schema,
  })),
  effectiveNetwork: z.optional(UiSurfaceNetworkPolicyV1Schema),
  notices: z.optional(z.array(z.strictObject({ code: z.literal('agent_html_network_off') }))),
}).check(z.superRefine((value, context) => {
  if (value.result.operation === 'remove_item' && value.destination !== null) {
    context.addIssue({ code: 'custom', path: ['destination'], message: 'A removed item has no Board destination' });
  }
  if (value.result.operation !== 'upsert_item' && value.preview !== undefined) {
    context.addIssue({ code: 'custom', path: ['preview'], message: 'Only an item upsert opens content to preview' });
  }
  if (value.result.operation !== 'upsert_item' && value.itemDestination !== undefined) {
    context.addIssue({ code: 'custom', path: ['itemDestination'], message: 'Only an item upsert acknowledges creation destination' });
  }
})));
export type SessionBoardMutationActionResultV1 = z.infer<typeof SessionBoardMutationActionResultV1Schema>;

// Catalog consumers need exact input/output types, not the full nested Zod
// implementation classes in every Action row's generated declaration.
type SessionBoardSchemaCarrierV1<TSchema extends z.ZodMiniType> = z.ZodMiniType<z.output<TSchema>, z.input<TSchema>>;

export const SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1: Readonly<{
  'session.board.get': SessionBoardSchemaCarrierV1<typeof SessionBoardGetInputV1Schema>;
  'session.board.item.upsert': SessionBoardSchemaCarrierV1<typeof SessionBoardItemUpsertInputV1Schema>;
  'session.board.item.remove': SessionBoardSchemaCarrierV1<typeof SessionBoardItemRemoveInputV1Schema>;
  'session.board.layout.update': SessionBoardSchemaCarrierV1<typeof SessionBoardLayoutUpdateInputV1Schema>;
}> = Object.freeze({
  'session.board.get': SessionBoardGetInputV1Schema,
  'session.board.item.upsert': SessionBoardItemUpsertInputV1Schema,
  'session.board.item.remove': SessionBoardItemRemoveInputV1Schema,
  'session.board.layout.update': SessionBoardLayoutUpdateInputV1Schema,
} as const satisfies Readonly<Record<SessionBoardActionIdV1, z.ZodMiniType>>);

export const SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1: Readonly<{
  'session.board.get': SessionBoardSchemaCarrierV1<typeof SessionBoardGetOutputV1Schema>;
  'session.board.item.upsert': SessionBoardSchemaCarrierV1<typeof SessionBoardMutationActionResultV1Schema>;
  'session.board.item.remove': SessionBoardSchemaCarrierV1<typeof SessionBoardMutationActionResultV1Schema>;
  'session.board.layout.update': SessionBoardSchemaCarrierV1<typeof SessionBoardMutationActionResultV1Schema>;
}> = Object.freeze({
  'session.board.get': SessionBoardGetOutputV1Schema,
  'session.board.item.upsert': SessionBoardMutationActionResultV1Schema,
  'session.board.item.remove': SessionBoardMutationActionResultV1Schema,
  'session.board.layout.update': SessionBoardMutationActionResultV1Schema,
} as const satisfies Readonly<Record<SessionBoardActionIdV1, z.ZodMiniType>>);

export type SessionBoardActionInputV1ById = Readonly<{
  [TActionId in SessionBoardActionIdV1]: z.infer<(typeof SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1)[TActionId]>;
}>;

/** Historical Action names do not make content-only Session edits Board operations. */
export function sessionBoardActionUsesLayoutV1(actionId: SessionBoardActionIdV1, input: unknown): boolean {
  if (actionId === 'session.board.layout.update') return true;
  // Admission consumes validated operands and must not parse an item document
  // a second time merely to decide whether it touches layout.
  if (!input || typeof input !== 'object') return false;
  if (actionId === 'session.board.get') return !('itemIds' in input) || input.itemIds === undefined;
  if (actionId === 'session.board.item.upsert') return 'placement' in input && input.placement !== undefined;
  if (actionId === 'session.board.item.remove') return 'expectedLayoutRevision' in input && input.expectedLayoutRevision !== undefined;
  return false;
}

/** Lane 05 owns the continuation; Board only narrows its Action id. */
export const SessionBoardApprovalRequestCreatedResultV1Schema: typeof ActionApprovalRequestCreatedResultSchema =
  lazyZodSchema(() => ActionApprovalRequestCreatedResultSchema.check(z.superRefine((value, context) => {
    if (!SessionBoardActionIdV1Schema.safeParse(value.actionId).success) {
      context.addIssue({ code: 'custom', path: ['actionId'], message: 'Approval must reference a Board Action' });
    }
  })));
export type SessionBoardApprovalRequestCreatedResultV1 = Readonly<
  z.infer<typeof SessionBoardApprovalRequestCreatedResultV1Schema>
>;

type SessionBoardMutationRecoverySchemaV1<TId extends SessionBoardActionIdV1, TIntent extends z.ZodMiniType> = z.ZodMiniObject<{
  v: z.ZodMiniLiteral<1>;
  actionId: z.ZodMiniLiteral<TId>;
  serverId: z.ZodMiniString<string>;
  sessionId: z.ZodMiniString<string>;
  requestBody: z.ZodMiniString<string>;
  mutationRequest: typeof SessionBoardMutationV1Schema;
  intent: TIntent;
}, z.core.$strict>;

const SessionBoardMutationActionRecoveryEvidenceV1Schema: z.ZodMiniDiscriminatedUnion<[
  SessionBoardMutationRecoverySchemaV1<'session.board.item.upsert', typeof SessionBoardItemUpsertInputV1Schema>,
  SessionBoardMutationRecoverySchemaV1<'session.board.item.remove', typeof SessionBoardItemRemoveInputV1Schema>,
  SessionBoardMutationRecoverySchemaV1<'session.board.layout.update', typeof SessionBoardLayoutUpdateInputV1Schema>,
], 'actionId'> = lazyZodSchema(() => z.discriminatedUnion('actionId', [
  z.strictObject({
    v: z.literal(1),
    actionId: z.literal('session.board.item.upsert'),
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    requestBody: z.string().check(z.minLength(1)),
    mutationRequest: SessionBoardMutationV1Schema,
    intent: SessionBoardItemUpsertInputV1Schema,
  }),
  z.strictObject({
    v: z.literal(1),
    actionId: z.literal('session.board.item.remove'),
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    requestBody: z.string().check(z.minLength(1)),
    mutationRequest: SessionBoardMutationV1Schema,
    intent: SessionBoardItemRemoveInputV1Schema,
  }),
  z.strictObject({
    v: z.literal(1),
    actionId: z.literal('session.board.layout.update'),
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    requestBody: z.string().check(z.minLength(1)),
    mutationRequest: SessionBoardMutationV1Schema,
    intent: SessionBoardLayoutUpdateInputV1Schema,
  }),
]));

/** Exact issued mutation evidence retained only for an ambiguous post-dispatch result. */
export const SessionBoardActionRecoveryEvidenceV1Schema: typeof SessionBoardMutationActionRecoveryEvidenceV1Schema = lazyZodSchema(() => SessionBoardMutationActionRecoveryEvidenceV1Schema.check(z.superRefine((evidence, context) => {
    let mutation: z.infer<typeof SessionBoardMutationV1Schema> | null = null;
    try {
      const parsed = SessionBoardMutationV1Schema.safeParse(JSON.parse(evidence.requestBody));
      mutation = parsed.success ? parsed.data : null;
    } catch {
      mutation = null;
    }
    const expectedOperation = evidence.actionId === 'session.board.item.upsert'
      ? 'upsert_item'
      : evidence.actionId === 'session.board.item.remove'
        ? 'remove_item'
        : 'update_layout';
    if (
      mutation?.operation !== expectedOperation
      || !recordsEqualAfterSchemaParse(SessionBoardMutationV1Schema, mutation, evidence.mutationRequest)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['requestBody'],
        message: 'Recovery request body must be the exact mutation for its Board Action',
      });
      return;
    }
    if (evidence.intent.sessionId !== undefined && evidence.intent.sessionId !== evidence.sessionId) {
      context.addIssue({ code: 'custom', path: ['sessionId'], message: 'Recovery Session must match the invoked intent' });
    }
    if (evidence.actionId === 'session.board.item.upsert' && mutation.operation === 'upsert_item') {
      if (
        mutation.itemId !== evidence.intent.itemId
        || mutation.expectedItemRevision !== evidence.intent.expectedItemRevision
      ) {
        context.addIssue({
          code: 'custom', path: ['requestBody'],
          message: 'Recovery mutation must retain the invoked item and concurrency operands',
        });
      }
      const intendedPlacement = evidence.intent.placement;
      if (evidence.intent.expectedLayoutRevision !== undefined
        && mutation.placement?.expectedLayoutRevision !== evidence.intent.expectedLayoutRevision) {
        context.addIssue({ code: 'custom', path: ['requestBody'], message: 'Recovery mutation must retain the captured layout revision' });
      }
      if ((intendedPlacement === undefined) !== (mutation.placement === undefined)) {
        context.addIssue({
          code: 'custom', path: ['requestBody'],
          message: 'Recovery mutation must retain whether placement was invoked',
        });
        return;
      }
      if (intendedPlacement !== undefined && mutation.placement?.layoutContent.t === 'plain') {
        // The layout operation owns what a placement operand means; this only asks it whether the
        // mutation it produced still carries the invocation, so the two can never disagree.
        const layout = SessionBoardLayoutV1Schema.safeParse(mutation.placement.layoutContent.v);
        if (
          !layout.success
          || !sessionBoardItemPlacementOperandsRetainedV1(layout.data, {
            itemId: evidence.intent.itemId,
            placement: intendedPlacement,
          })
        ) {
          context.addIssue({
            code: 'custom', path: ['requestBody'],
            message: 'Recovery mutation must retain the invoked placement operands',
          });
        }
      }
    } else if (evidence.actionId === 'session.board.item.remove' && mutation.operation === 'remove_item') {
      if (
        mutation.itemId !== evidence.intent.itemId
        || mutation.expectedItemRevision !== evidence.intent.expectedItemRevision
        || mutation.expectedLayoutRevision !== evidence.intent.expectedLayoutRevision
      ) {
        context.addIssue({
          code: 'custom', path: ['requestBody'],
          message: 'Recovery mutation must retain the invoked item and concurrency operands',
        });
      }
    } else if (evidence.actionId === 'session.board.layout.update' && mutation.operation === 'update_layout') {
      if (mutation.expectedLayoutRevision !== evidence.intent.expectedLayoutRevision) {
        context.addIssue({
          code: 'custom', path: ['requestBody'],
          message: 'Recovery mutation must retain the invoked layout concurrency operand',
        });
      }
      const intendedParticipantItemId = evidence.intent.operation.op === 'item.place'
        ? evidence.intent.operation.itemId
        : null;
      if (
        intendedParticipantItemId === null
          ? mutation.itemPlacementParticipant !== undefined
          : mutation.itemPlacementParticipant?.itemId !== intendedParticipantItemId
      ) {
        context.addIssue({
          code: 'custom', path: ['requestBody'],
          message: 'Recovery mutation must retain the exact item placement participant',
        });
      }
    }
  })));
export type SessionBoardActionRecoveryEvidenceV1 = Readonly<z.infer<typeof SessionBoardActionRecoveryEvidenceV1Schema>>;

export type SessionBoardOutcomeUnknownDetailsV1 = Readonly<{
  recovery: SessionBoardActionRecoveryEvidenceV1;
}>;
// Keep the published failure envelope on the named recovery contract. Re-expanding
// this nested schema exceeds declaration serialization and erases input option shapes.
export const SessionBoardOutcomeUnknownDetailsV1Schema: z.ZodMiniType<SessionBoardOutcomeUnknownDetailsV1> = lazyZodSchema(() => z.strictObject({
  recovery: SessionBoardActionRecoveryEvidenceV1Schema,
}));

const boardFailure = <TCode extends string>(code: TCode) => z.strictObject({
  ok: z.literal(false), errorCode: z.literal(code), error: z.literal(code),
});
const BoardRevisionConflictDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  currentItemRevision: z.optional(z.nullable(SessionSystemRecordRevisionSchema)),
  currentLayoutRevision: z.optional(z.nullable(SessionSystemRecordRevisionSchema)),
}).check(z.refine((value) => value.currentItemRevision !== undefined || value.currentLayoutRevision !== undefined)));
const BoardFeatureFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  errorCode: z.enum(['feature_disabled', 'feature_unavailable']),
  error: z.enum(['feature_disabled', 'feature_unavailable']),
  details: z.strictObject({
    operation: SessionBoardActionIdV1Schema,
    featureDecision: z.optional(FeatureDecisionSchema),
  }),
}).check(z.superRefine((value, context) => {
  if (value.error !== value.errorCode) context.addIssue({ code: 'custom', path: ['error'], message: 'Failure discriminators must agree' });
  if (value.details.featureDecision && (
    value.details.featureDecision.featureId !== 'sessions.board'
    || (value.errorCode === 'feature_disabled'
      ? value.details.featureDecision.state !== 'disabled'
      : value.details.featureDecision.state !== 'unknown')
  )) context.addIssue({ code: 'custom', path: ['details', 'featureDecision'], message: 'Feature detail contradicts outer failure' });
})));
const BoardUpdateRequiredFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false), errorCode: z.literal('update_required'), error: z.literal('update_required'),
  details: OperationUpdateRequiredV1Schema,
}).check(z.superRefine((value, context) => {
  if (!SessionBoardActionIdV1Schema.safeParse(value.details.operation).success) {
    context.addIssue({ code: 'custom', path: ['details', 'operation'], message: 'Update requirement must reference a Board Action' });
  }
})));
const BoardDefiniteFailureCodeV1Schema = lazyZodSchema(() => z.enum([
  'cancelled', 'corrupt_or_unopenable', 'encryption_material_unavailable', 'forbidden',
  'invalid_response', 'locked', 'malformed', 'mode_mismatch', 'not_authenticated',
  'not_found', 'offline', 'protocol_unavailable', 'server_error', 'server_target_mismatch',
  'session_forbidden', 'unsupported_action', 'unsupported_version', PAIRING_CONTENT_RELINK_REQUIRED,
]));
export type SessionBoardDefiniteFailureCodeV1 = z.infer<typeof BoardDefiniteFailureCodeV1Schema>;
const BoardDefiniteFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false), errorCode: BoardDefiniteFailureCodeV1Schema, error: BoardDefiniteFailureCodeV1Schema,
}).check(z.refine((value) => value.error === value.errorCode)));

/** Strict complete failure union accepted by the Board Action family boundary. */
export const SessionBoardActionFailureV1Schema = lazyZodSchema(() => z.union([
  boardFailure('session_board_invalid'),
  boardFailure('session_board_item_not_found'),
  boardFailure('session_board_forbidden'),
  boardFailure('session_board_storage_mode_mismatch'),
  boardFailure('session_board_source_conflict'),
  boardFailure('session_board_revision_conflict'),
  z.strictObject({
    ok: z.literal(false),
    errorCode: z.literal('session_board_revision_conflict'),
    error: z.literal('session_board_revision_conflict'),
    details: BoardRevisionConflictDetailsV1Schema,
  }),
  BoardFeatureFailureV1Schema,
  BoardUpdateRequiredFailureV1Schema,
  z.strictObject({
    ok: z.literal(false),
    errorCode: z.literal('filesystem_identity_custody_unavailable'),
    error: z.literal('filesystem_identity_custody_unavailable'),
    details: FilesystemEffectFailureDetailsV1Schema,
  }),
  z.strictObject({
    ok: z.literal(false), errorCode: z.literal('outcome_unknown'), error: z.literal('outcome_unknown'),
    details: SessionBoardOutcomeUnknownDetailsV1Schema,
  }),
  BoardDefiniteFailureV1Schema,
]));
export type SessionBoardActionFailureV1 = Readonly<z.infer<typeof SessionBoardActionFailureV1Schema>>;

/** Every Board failure code whose strict envelope carries no details. */
export type SessionBoardSimpleFailureCodeV1 = SessionBoardErrorCode | SessionBoardDefiniteFailureCodeV1;

/**
 * Build the detail-free Board failure envelope every host adapter returns. The
 * strict union discriminates on `errorCode` and `error` together, which no
 * widened `{ errorCode: TCode; error: TCode }` object type satisfies, so the one
 * owner of the union settles the pair here instead of each host inventing a
 * local helper that the port boundary then has to re-validate.
 */
export function createSessionBoardFailureV1(code: SessionBoardSimpleFailureCodeV1): SessionBoardActionFailureV1 {
  return SessionBoardActionFailureV1Schema.parse({ ok: false, errorCode: code, error: code });
}

/**
 * Project the Board route's closed error document through the strict Action
 * failure union without losing readable conflict revisions. Keeping this beside
 * the union prevents UI and daemon adapters from growing similar-but-different
 * failure mappings.
 */
export function projectSessionBoardActionFailureV1(error: SessionBoardErrorV1): SessionBoardActionFailureV1 {
  if (error.error !== 'session_board_revision_conflict') return createSessionBoardFailureV1(error.error);
  const details = {
    ...(error.currentItemRevision !== undefined ? { currentItemRevision: error.currentItemRevision } : {}),
    ...(error.currentLayoutRevision !== undefined ? { currentLayoutRevision: error.currentLayoutRevision } : {}),
  };
  return SessionBoardActionFailureV1Schema.parse({
    ok: false,
    errorCode: error.error,
    error: error.error,
    ...(Object.keys(details).length > 0 ? { details } : {}),
  });
}

const SESSION_BOARD_ADAPTER_ERROR_CODE_ALIASES = Object.freeze({
  plugin_session_records_unavailable: 'protocol_unavailable',
  plugin_session_record_forbidden: 'forbidden',
  plugin_session_not_found: 'not_found',
  session_not_found: 'not_found',
  plugin_session_record_invalid_query: 'malformed',
  plugin_session_record_invalid_request: 'malformed',
  plugin_session_record_invalid_response: 'invalid_response',
  plugin_session_record_encryption_mismatch: 'mode_mismatch',
  plugin_session_record_encryption_unavailable: 'corrupt_or_unopenable',
  'account-encryption-currentness-unavailable': 'encryption_material_unavailable',
  // The connection-establishment codes the mutation path already treats as a proven
  // non-dispatch. A read that never reached the Home is `offline`, not an invalid response.
  ECONNREFUSED: 'offline',
  ENOTFOUND: 'offline',
  EAI_AGAIN: 'offline',
  ERR_CANCELED: 'cancelled',
} as const satisfies Readonly<Record<string, SessionBoardDefiniteFailureCodeV1>>);

function readSessionBoardAdapterErrorCode(error: unknown, depth = 0): string | null {
  if (!error || typeof error !== 'object' || depth > 3) return null;
  const record = error as Readonly<{ errorCode?: unknown; code?: unknown; cause?: unknown; name?: unknown }>;
  for (const candidate of [record.errorCode, record.code]) {
    if (typeof candidate !== 'string') continue;
    const code = candidate.trim();
    if (BoardDefiniteFailureCodeV1Schema.safeParse(code).success
      || SessionBoardErrorCodeSchema.safeParse(code).success
      || code === 'feature_disabled'
      || code === 'plugin_session_record_feature_disabled'
      || Object.hasOwn(SESSION_BOARD_ADAPTER_ERROR_CODE_ALIASES, code)) return code;
  }
  if (record.name === 'AbortError') return 'cancelled';
  return readSessionBoardAdapterErrorCode(record.cause, depth + 1);
}

/**
 * Project transport/record/crypto adapter exceptions into the one strict Board
 * failure vocabulary. This is intentionally only a reader of existing owner
 * codes; it does not decide whether an issued mutation is ambiguous.
 */
export function projectSessionBoardAdapterFailureV1(
  error: unknown,
  fallback: SessionBoardSimpleFailureCodeV1 = 'invalid_response',
  actionId?: SessionBoardActionIdV1,
): SessionBoardActionFailureV1 {
  const rawCode = readSessionBoardAdapterErrorCode(error);
  // The feature refusal is the one producer code whose strict envelope carries the
  // operation, so it reuses the same gate projection the mutation settlement already uses.
  if ((rawCode === 'plugin_session_record_feature_disabled' || rawCode === 'feature_disabled') && actionId !== undefined) {
    return projectSessionBoardFeatureGateFailureV1(actionId);
  }
  const direct = BoardDefiniteFailureCodeV1Schema.safeParse(rawCode);
  const domain = SessionBoardErrorCodeSchema.safeParse(rawCode);
  const errorCode = direct.success
    ? direct.data
    : domain.success ? domain.data
    : rawCode && Object.hasOwn(SESSION_BOARD_ADAPTER_ERROR_CODE_ALIASES, rawCode)
      ? SESSION_BOARD_ADAPTER_ERROR_CODE_ALIASES[rawCode as keyof typeof SESSION_BOARD_ADAPTER_ERROR_CODE_ALIASES]
      : fallback;
  return SessionBoardActionFailureV1Schema.parse({ ok: false, errorCode, error: errorCode });
}

/** Build the one failure envelope that may retain an issued Board mutation for reconciliation. */
export function createSessionBoardOutcomeUnknownFailureV1(input: Readonly<{
  actionId: Exclude<SessionBoardActionIdV1, 'session.board.get'>;
  serverId: string;
  sessionId: string;
  requestBody: string;
  mutationRequest: SessionBoardMutationV1;
  intent: unknown;
}>): Readonly<{
  ok: false;
  errorCode: 'outcome_unknown';
  error: 'outcome_unknown';
  details: SessionBoardOutcomeUnknownDetailsV1;
}> {
  const recovery = SessionBoardActionRecoveryEvidenceV1Schema.parse({
    v: 1,
    actionId: input.actionId,
    serverId: input.serverId,
    sessionId: input.sessionId,
    requestBody: input.requestBody,
    mutationRequest: input.mutationRequest,
    intent: input.intent,
  });
  return Object.freeze({
    ok: false,
    errorCode: 'outcome_unknown',
    error: 'outcome_unknown',
    details: Object.freeze({ recovery: Object.freeze(recovery) }),
  });
}

export type SessionBoardMutationTransportResultV1 =
  | Readonly<{ kind: 'applied'; result: SessionBoardMutationResultV1 }>
  | Readonly<{ kind: 'failure'; result: SessionBoardActionFailureV1 }>;

const SessionBoardMutationRequestPathV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.trim(), z.minLength(1)),
}));

/**
 * Bind one Board mutation to its exact Home HTTP request through the generic
 * Home-domain binder. Both host adapters consume this instead of pairing the
 * declared method, the `:sessionId` placeholder and the body themselves.
 */
export function bindSessionBoardMutationRequestV1(input: Readonly<{
  sessionId: string;
  mutation: SessionBoardMutationV1;
}>): Readonly<{ method: typeof SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1.method; path: string; body: SessionBoardMutationV1 }> {
  const bound = bindHomeDomainHttpRequestV1({
    transport: SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1,
    inputSchema: SessionBoardMutationRequestPathV1Schema,
    input: { sessionId: input.sessionId },
  });
  return Object.freeze({
    method: SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1.method,
    path: bound.path,
    body: SessionBoardMutationV1Schema.parse(input.mutation),
  });
}

/**
 * Canonical post-dispatch HTTP classifier shared by UI and CLI adapters.
 * A definite non-2xx answer is never ambiguous. Once a 2xx answer arrives,
 * however, an empty, malformed, schema-invalid, or request-mismatched body
 * cannot prove which mutation committed and therefore requires reconciliation.
 */
export function classifySessionBoardMutationTransportResultV1(input: Readonly<{
  actionId: Exclude<SessionBoardActionIdV1, 'session.board.get'>;
  serverId: string;
  sessionId: string;
  intent: unknown;
  requestBody: string;
  mutationRequest: SessionBoardMutationV1;
  status: number;
  body: unknown;
}>): SessionBoardMutationTransportResultV1 {
  if (input.status >= 200 && input.status < 300) {
    const parsed = SessionBoardMutationResultV1Schema.safeParse(input.body);
    if (parsed.success && isSessionBoardMutationResultCorresponding(input.mutationRequest, parsed.data)) {
      return { kind: 'applied', result: parsed.data };
    }
    return {
      kind: 'failure',
      result: createSessionBoardOutcomeUnknownFailureV1(input),
    };
  }
  const domain = SessionBoardErrorV1Schema.safeParse(input.body);
  if (domain.success) {
    return { kind: 'failure', result: projectSessionBoardActionFailureV1(domain.data) };
  }
  if (input.status === 404 && SessionBoardFeatureGateErrorV1Schema.safeParse(input.body).success) {
    return { kind: 'failure', result: projectSessionBoardFeatureGateFailureV1(input.actionId) };
  }
  const bodyError = input.body && typeof input.body === 'object' && 'error' in input.body
    ? BoardDefiniteFailureCodeV1Schema.safeParse(input.body.error)
    : undefined;
  const fallback = bodyError?.success ? bodyError.data
    : input.status === 401 ? 'not_authenticated'
    : input.status === 403 ? 'forbidden'
    : input.status >= 500 && input.status < 600 ? 'server_error'
    : 'invalid_response';
  return {
    kind: 'failure',
    result: projectSessionBoardAdapterFailureV1(input.body, fallback, input.actionId),
  };
}

/**
 * What a Session Board port implementation returns to the executor: either the
 * strict Board failure union or the canonical output of the Action it ran. The
 * executor validates it once at the terminal boundary
 * (`parseSessionBoardActionPortResultV1`) and only then wraps a success in the
 * shared `{ ok: true, result }` envelope, so a port never produces that envelope
 * itself.
 */
export type SessionBoardActionPortResultV1 =
  | SessionBoardActionFailureV1
  | SessionBoardGetResultV1
  | SessionBoardGetCountResultV1
  | SessionBoardMutationActionResultV1;

export type SessionBoardActionPortResultParseV1 =
  | Readonly<{
      success: true;
      kind: 'success';
      data: SessionBoardGetResultV1 | SessionBoardGetCountResultV1 | SessionBoardMutationActionResultV1;
    }>
  | Readonly<{ success: true; kind: 'failure'; data: SessionBoardActionFailureV1 }>
  | Readonly<{ success: false; error?: core.$ZodError }>;

function recordsEqualAfterSchemaParse(schema: z.ZodMiniType, left: unknown, right: unknown): boolean {
  const parsedLeft = schema.safeParse(left);
  const parsedRight = schema.safeParse(right);
  return parsedLeft.success && parsedRight.success
    && JSON.stringify(parsedLeft.data) === JSON.stringify(parsedRight.data);
}

/** Compare caller operands on the same host-reviewed basis used by Board admission. */
export function isSessionBoardActionInputCorrespondingV1(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  admittedInput: unknown,
): boolean {
  return isBoardActionInputCorresponding(actionId, input, admittedInput, false);
}

function isBoardActionInputCorresponding(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  admittedInput: unknown,
  executorReceipt: boolean,
): boolean {
  let expectedInput = input;
  if (actionId === 'session.board.item.upsert') {
    const invoked = SessionBoardItemUpsertInputV1Schema.safeParse(input);
    const admitted = SessionBoardItemUpsertInputV1Schema.safeParse(admittedInput);
    if (!invoked.success || !admitted.success) return false;
    const admittedItem = 'item' in admitted.data ? SessionSurfaceItemV1Schema.safeParse(admitted.data.item) : null;
    let materialized: SessionBoardAuthoredItemUpsertV1 | undefined;
    if (executorReceipt && invoked.data.copySource && !('item' in invoked.data)) {
      // The executor already checked this body against the exact admitted copy.
      // Compare it on the caller's basis, keeping every operand of the source-only request.
      if (!admittedItem?.success || admittedItem.data.destination !== invoked.data.destination) return false;
      materialized = { ...invoked.data, item: admittedItem.data };
    } else if ('item' in invoked.data && !invoked.data.copySource && !admitted.data.copySource) {
      const authored = SessionSurfaceItemV1Schema.safeParse(invoked.data.item);
      const capabilities = authored.success ? readSessionVisualCapabilitiesV1(authored.data) : null;
      if (authored.success && capabilities) {
        const admittedCapabilities = admittedItem?.success ? readSessionVisualCapabilitiesV1(admittedItem.data) : null;
        // C1 may narrow an initial requested network to none before custody.
        // All remaining operands and effective content still compare exactly.
        const effective = invoked.data.expectedItemRevision === null && admittedCapabilities?.network === 'none'
          ? { ...capabilities, network: 'none' as const, networkOrigins: [] } : capabilities;
        materialized = { ...invoked.data, item: persistSessionVisualEffectivePolicyV1(authored.data, effective) };
      }
    }
    if (materialized?.expectedItemRevision === null && materialized.item.source.kind === 'widget'
      && materialized.placement && materialized.placement.width === undefined && 'item' in admitted.data) {
      const width = admitted.data.placement?.width;
      if (width === undefined && materialized.copySource) return false;
      if (width !== undefined) {
        // Absent width requests the definition's complete default footprint,
        // not an independent height. Explicit width+height remains exact.
        const size = resolveSessionBoardWidgetSizeV1(width, admitted.data.item.height);
        const definition = materialized.item.source.instance.definition;
        const inlineDefault = definition.kind === 'inline'
          ? resolveWidgetSizeChoicesV1('sessionBoard', definition.definition.sizeDeclaration).defaultSize : undefined;
        if (!size || definition.kind === 'inline' && size !== inlineDefault) return false;
        const rectangle = materializeSessionBoardWidgetCreationFootprintV1(materialized, size);
        if (!rectangle) return false;
        materialized = rectangle;
      }
    }
    expectedInput = materialized ?? input;
  }
  return recordsEqualAfterSchemaParse(SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[actionId], admittedInput, expectedInput);
}

function parseBoardFailure(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  result: Readonly<Record<string, unknown>>,
  options: Readonly<{ expectedSessionId?: string; expectedServerId?: string; admittedReceipt?: boolean; executorReceipt?: boolean }>,
  storedRead = false,
): SessionBoardActionPortResultParseV1 {
  const readSchema = <T extends z.ZodMiniType>(schema: T): T => storedRead ? createStoredReadSchema(schema) : schema;
  if (result.ok !== false || typeof result.errorCode !== 'string' || result.error !== result.errorCode) {
    return { success: false };
  }
  const errorCode = result.errorCode;
  if (errorCode === 'filesystem_identity_custody_unavailable' && actionId === 'session.board.item.upsert') {
    const details = readSchema(FilesystemEffectFailureDetailsV1Schema).safeParse(result.details);
    return details.success
      ? { success: true, kind: 'failure', data: { ok: false, errorCode, error: errorCode, details: details.data } }
      : { success: false };
  }
  const parsedSessionBoardErrorCode = SessionBoardErrorCodeSchema.safeParse(errorCode);
  if (parsedSessionBoardErrorCode.success) {
    const errorCode = parsedSessionBoardErrorCode.data;
    if (errorCode !== 'session_board_revision_conflict' || result.details === undefined) {
      if (result.details !== undefined) return { success: false };
      const parsedFailure = SessionBoardActionFailureV1Schema.safeParse({
        ok: false,
        errorCode,
        error: errorCode,
      });
      return parsedFailure.success
        ? { success: true, kind: 'failure', data: parsedFailure.data }
        : { success: false };
    }
    if (!result.details || typeof result.details !== 'object' || Array.isArray(result.details)) {
      return { success: false };
    }
    const details = result.details as Readonly<Record<string, unknown>>;
    const parsedDetails = readSchema(BoardRevisionConflictDetailsV1Schema).safeParse(details);
    if (!parsedDetails.success) return { success: false };
    const parsed = SessionBoardErrorV1Schema.safeParse({ error: errorCode, ...parsedDetails.data });
    if (!parsed.success) return { success: false };
    if (parsed.data.error !== 'session_board_revision_conflict') return { success: false };
    return {
      success: true,
      kind: 'failure',
      data: {
        ok: false,
        errorCode,
        error: errorCode,
        ...(Object.keys(parsedDetails.data).length > 0 ? { details: {
          ...(parsed.data.currentItemRevision !== undefined ? { currentItemRevision: parsed.data.currentItemRevision } : {}),
          ...(parsed.data.currentLayoutRevision !== undefined ? { currentLayoutRevision: parsed.data.currentLayoutRevision } : {}),
        } } : {}),
      },
    };
  }
  if (errorCode === 'feature_disabled' || errorCode === 'feature_unavailable') {
    const detailsSchema = z.strictObject({
      operation: z.literal(actionId),
      featureDecision: z.optional(FeatureDecisionSchema),
    });
    const parsed = readSchema(detailsSchema).safeParse(result.details);
    if (
      !parsed.success
      || (parsed.data.featureDecision !== undefined && (
        parsed.data.featureDecision.featureId !== 'sessions.board'
        || (errorCode === 'feature_disabled'
          ? parsed.data.featureDecision.state !== 'disabled'
          : parsed.data.featureDecision.state !== 'unknown')
      ))
    ) return { success: false };
    return { success: true, kind: 'failure', data: { ok: false, errorCode, error: errorCode, details: parsed.data } };
  }
  if (errorCode === 'update_required') {
    const parsed = readSchema(OperationUpdateRequiredV1Schema).safeParse(result.details);
    if (!parsed.success || parsed.data.operation !== actionId) return { success: false };
    return { success: true, kind: 'failure', data: { ok: false, errorCode, error: errorCode, details: parsed.data } };
  }
  if (errorCode === 'outcome_unknown' && actionId !== 'session.board.get') {
    const parsed = readSchema(SessionBoardOutcomeUnknownDetailsV1Schema).safeParse(result.details);
    if (
      !parsed.success
      || parsed.data.recovery.actionId !== actionId
      || options.expectedServerId === undefined
      || parsed.data.recovery.serverId !== options.expectedServerId
      || options.expectedSessionId === undefined
      || parsed.data.recovery.sessionId !== options.expectedSessionId
    ) return { success: false };
    if (!options.admittedReceipt && !isBoardActionInputCorresponding(actionId, input, parsed.data.recovery.intent, options.executorReceipt === true)) {
      return { success: false };
    }
    return { success: true, kind: 'failure', data: { ok: false, errorCode, error: errorCode, details: parsed.data } };
  }
  const parsedDefiniteFailureCode = BoardDefiniteFailureCodeV1Schema.safeParse(result.errorCode);
  if (parsedDefiniteFailureCode.success && result.details === undefined) {
    const errorCode = parsedDefiniteFailureCode.data;
    return { success: true, kind: 'failure', data: { ok: false, errorCode, error: errorCode } };
  }
  return { success: false };
}

/** Persistence-only failure projection, retaining the same request/Home bindings. */
export function parseStoredSessionBoardActionFailureV1(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  failure: unknown,
  options: Readonly<{ expectedSessionId?: string; expectedServerId?: string; admittedReceipt?: boolean }> = {},
): SessionBoardActionPortResultParseV1 {
  if (!failure || typeof failure !== 'object' || Array.isArray(failure)) return { success: false };
  if (options.admittedReceipt) return parseBoardFailure(actionId, undefined, failure as Readonly<Record<string, unknown>>, options, true);
  const parsedInput = createStoredReadSchema(SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[actionId]).safeParse(input);
  if (!parsedInput.success) return { success: false };
  return parseBoardFailure(actionId, parsedInput.data, failure as Readonly<Record<string, unknown>>, options, true);
}

/** Validate a Board family port response against both its schema and the request it acknowledges. */
export function parseSessionBoardActionPortResultV1(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  result: unknown,
  options: Readonly<{ expectedSessionId?: string; expectedServerId?: string; resolveServerScopeId?: ServerProfileScopeResolver }> = {},
): SessionBoardActionPortResultParseV1 {
  const parsedInput = SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
  if (!parsedInput.success || !result || typeof result !== 'object' || Array.isArray(result)) {
    return { success: false };
  }
  const resultRecord = result as Readonly<Record<string, unknown>>;
  if (resultRecord.ok === false || typeof resultRecord.errorCode === 'string') {
    return parseBoardFailure(actionId, parsedInput.data, resultRecord, options);
  }
  const parsedOutput = SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1[actionId].safeParse(result);
  if (!parsedOutput.success) return { success: false, error: parsedOutput.error };
  const output = parsedOutput.data;
  // A successful Board result is useful for lost-response recovery only when
  // the invoking adapter supplies the exact Home it targeted. Inferring that
  // binding from the response would let a result from another Home acknowledge
  // an otherwise identical Session mutation.
  if (options.expectedServerId === undefined) return { success: false };
  const expectedSessionId = options.expectedSessionId
    ?? ('sessionId' in parsedInput.data ? parsedInput.data.sessionId : undefined);
  if (expectedSessionId !== undefined && output.sessionId !== expectedSessionId) return { success: false };
  if (!areServerProfileIdentifiersEquivalent(output.serverId, options.expectedServerId, options.resolveServerScopeId)) return { success: false };

  if (actionId === 'session.board.get') {
    const getInput = parsedInput.data as SessionBoardGetInputV1;
    if ('projection' in getInput) return 'count' in output
      ? { success: true, kind: 'success', data: output }
      : { success: false };
    if (!('items' in output)) return { success: false };
    const requested = new Set(getInput.itemIds ?? []);
    const getOutput = output as SessionBoardGetResultV1;
    if (getOutput.items.some((entry) => entry.item !== undefined && (
      !requested.has(entry.itemId)
      || entry.title !== entry.item.title
      || entry.sourceKind !== entry.item.source.kind
    ))) {
      return { success: false };
    }
    return { success: true, kind: 'success', data: getOutput };
  }

  const mutationOutput = output as SessionBoardMutationActionResultV1;
  if (actionId === 'session.board.item.upsert') {
    const upsert = parsedInput.data as SessionBoardItemUpsertInputV1;
    if (!matchesSessionBoardUpsertAcknowledgementV1(boardUpsertReceiptBinding(upsert), mutationOutput)) {
      return { success: false };
    }
  } else if (actionId === 'session.board.item.remove') {
    const remove = parsedInput.data as SessionBoardItemRemoveInputV1;
    if (mutationOutput.result.operation !== 'remove_item' || mutationOutput.result.itemId !== remove.itemId
      || (remove.expectedLayoutRevision !== undefined && mutationOutput.result.layoutRevision === undefined)) {
      return { success: false };
    }
  } else {
    const update = parsedInput.data as SessionBoardLayoutUpdateInputV1;
    if (
      mutationOutput.result.operation !== 'update_layout'
      || (update.expectedLayoutRevision === null
        ? mutationOutput.result.outcome === 'updated'
        : mutationOutput.result.outcome === 'created')
    ) return { success: false };
  }
  return { success: true, kind: 'success', data: mutationOutput };
}

function matchesSessionBoardUpsertAcknowledgementV1(
  upsert: SessionBoardUpsertReceiptBindingV1,
  output: SessionBoardMutationActionResultV1,
): boolean {
  const { result, destination, itemDestination } = output;
  if (result.operation !== 'upsert_item' || result.itemId !== upsert.itemId
    || result.outcome === (upsert.creates ? 'updated' : 'created')
    || (upsert.creates && itemDestination !== undefined && itemDestination !== upsert.destination)) return false;
  if (!upsert.placement) return destination === null;
  return result.layoutRevision !== undefined && destination !== null
    && (upsert.placement.tabId === undefined || destination.tabId === upsert.placement.tabId)
    && sessionBoardPlacedDestinationRetainsPlacementV1(destination, upsert.placement);
}

/** Successful terminal visuals use the same acknowledgement checks as a live upsert. */
export function parseStoredSessionBoardUpsertAcknowledgementV1(
  binding: SessionBoardUpsertReceiptBindingV1,
  result: unknown,
  options: Readonly<{ expectedSessionId: string; expectedServerId: string; resolveServerScopeId?: ServerProfileScopeResolver }>,
): SessionBoardMutationActionResultV1 | null {
  const parsed = SessionBoardMutationActionResultV1Schema.safeParse(result);
  if (!parsed.success || parsed.data.sessionId !== options.expectedSessionId
    || !areServerProfileIdentifiersEquivalent(parsed.data.serverId, options.expectedServerId, options.resolveServerScopeId)
    || !matchesSessionBoardUpsertAcknowledgementV1(binding, parsed.data)) return null;
  return parsed.data;
}

export type SessionBoardActionExecuteOutcomeParseV1 =
  | Readonly<{
      success: true;
      kind: 'applied';
      data: SessionBoardGetResultV1 | SessionBoardGetCountResultV1 | SessionBoardMutationActionResultV1;
    }>
  | Readonly<{
      success: true;
      kind: 'approval_request_created';
      data: SessionBoardApprovalRequestCreatedResultV1;
    }>
  | Readonly<{ success: true; kind: 'failure'; data: SessionBoardActionFailureV1 }>
  | Readonly<{ success: false }>;

/**
 * Classify the complete shared Action-executor envelope for Board consumers.
 * The approval arm is Lane 05's continuation and carries only its immutable
 * artifact and Action identity; it is neither application nor failure.
 */
export function parseSessionBoardActionExecuteOutcomeV1(
  actionId: SessionBoardActionIdV1,
  input: unknown,
  result: ActionExecuteResult,
  options: Readonly<{ expectedSessionId?: string; expectedServerId?: string; resolveServerScopeId?: ServerProfileScopeResolver }> = {},
): SessionBoardActionExecuteOutcomeParseV1 {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { success: false };
  const envelope = result as Readonly<Record<string, unknown>>;
  if (envelope.ok === false) {
    const parsedInput = SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
    if (!parsedInput.success) return { success: false };
    const parsed = parseBoardFailure(actionId, parsedInput.data, envelope, { ...options, executorReceipt: true });
    return parsed.success && parsed.kind === 'failure'
      ? { success: true, kind: 'failure', data: parsed.data }
      : { success: false };
  }
  if (envelope.ok !== true || !Object.hasOwn(envelope, 'result')) return { success: false };
  const approval = SessionBoardApprovalRequestCreatedResultV1Schema.safeParse(envelope.result);
  if (approval.success) {
    return approval.data.actionId === actionId
      ? { success: true, kind: 'approval_request_created', data: approval.data }
      : { success: false };
  }
  const parsed = parseSessionBoardActionPortResultV1(actionId, input, envelope.result, options);
  return parsed.success && parsed.kind === 'success'
    ? { success: true, kind: 'applied', data: parsed.data }
    : { success: false };
}
