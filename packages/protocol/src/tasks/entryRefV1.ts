import {
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUtf8String,
  type ProtocolComposableSchema,
} from '../plugins/actions/protocolComposableSchema.js';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import type { PluginJsonSchemaV2 } from '../plugins/contributions/publicTypes.js';

/** Existing Triage V1 projected-text grammar: no C0 controls or DEL. */
export const TRIAGE_SINGLE_LINE_STRING_PATTERN_V1 = '^[^\\u0000-\\u001f\\u007f]+$';

/**
 * Existing Triage V1 structural-key grammar. Only collisionScope and the
 * source's localInstanceKey admit one U+001F between nonempty components.
 */
export const TRIAGE_COMPOSITE_IDENTIFIER_PATTERN_V1 =
  '^[^\\u0000-\\u001f\\u007f]+(?:\\u001f[^\\u0000-\\u001f\\u007f]+)?$';

/** Existing V1 byte boundary for source-native identifiers, never truncation. */
export const MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1 = 128;
/** Existing V1 entry-scope boundary, including an origin and native scope id. */
export const MAX_TRIAGE_COLLISION_SCOPE_UTF8_BYTES_V1 = 192;

/** The shared constructor also governs Triage's bounded display/routing text. */
export function defineTriageSingleLineStringV1(maxUtf8Bytes: number): ProtocolComposableSchema<string> {
  return defineProtocolUtf8String({
    maxUtf8Bytes, minLength: 1, pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
  });
}

/** One delimiter rule for entry scopes and source-local composite keys. */
export function defineTriageCompositeIdentifierStringV1(maxUtf8Bytes: number): ProtocolComposableSchema<string> {
  return defineProtocolUtf8String({
    maxUtf8Bytes, minLength: 1, pattern: TRIAGE_COMPOSITE_IDENTIFIER_PATTERN_V1,
  });
}

/** Existing source configuration field boundary, also used for creation places. */
export const MAX_TRIAGE_SOURCE_INSTANCE_FIELD_UTF8_BYTES_V1 = 7_336;
export const TriageSourceScopeUnitIdV1Schema = defineTriageSingleLineStringV1(MAX_TRIAGE_SOURCE_INSTANCE_FIELD_UTF8_BYTES_V1);

export const TriageIdentifierV1ProtocolSchema = defineTriageSingleLineStringV1(MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1);
export const TriageCollisionScopeV1ProtocolSchema = defineTriageCompositeIdentifierStringV1(MAX_TRIAGE_COLLISION_SCOPE_UTF8_BYTES_V1);

/** Preserve Triage's public readonly identity independently of DSL inference. */
export type TriageEntryRefV1 = Readonly<{
  source: Readonly<PluginContributionIdentityV1>;
  kindId: string;
  collisionScope: string;
  entryId: string;
}>;

/**
 * The minimal source-qualified Task/entry identity, shared with Protocol
 * consumers such as Discussion anchors. Qualification is not execution/read
 * placement or access authority; mutable locators and configured instances
 * remain Triage-owned. Both this envelope and its source identity are closed.
 * Keep this leaf independent of the SDK and Triage feature protocol.
 */
export const TriageEntryRefV1Fields = {
  source: PluginContributionIdentityV1Schema,
  kindId: TriageIdentifierV1ProtocolSchema,
  collisionScope: TriageCollisionScopeV1ProtocolSchema,
  entryId: TriageIdentifierV1ProtocolSchema,
} as const;
export const TriageEntryRefV1Schema: ProtocolComposableSchema<TriageEntryRefV1> = defineProtocolObject(
  TriageEntryRefV1Fields, { policy: 'closed' },
);
export const TriageEntryRefV1JsonSchema: PluginJsonSchemaV2 = /* @__PURE__ */ (() => TriageEntryRefV1Schema.jsonSchema)();

export function sameTriageEntryReference(left: TriageEntryRefV1, right: TriageEntryRefV1): boolean {
  return left.source.pluginId === right.source.pluginId && left.source.localId === right.source.localId
    && left.kindId === right.kindId && left.collisionScope === right.collisionScope && left.entryId === right.entryId;
}

/** Personal aliases use the authenticated viewer; explicit owners remain stable across viewers. */
export const INTERNAL_TASK_SOURCE_V1 = Object.freeze({ pluginId: 'happier.triage', localId: 'internal' });
export const TASK_LIFECYCLE_EVENTS_V1 = {
  started: 'task-started',
  returned: 'task-returned',
  changesRequested: 'task-changes-requested',
  completed: 'task-completed',
} as const;
export const TASK_RETURNED_EVENT_REF_V1 = Object.freeze({
  pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: TASK_LIFECYCLE_EVENTS_V1.returned,
});
const taskIdentity = defineProtocolString({ minLength: 1 });
export const TaskSubjectIdentityV1Schema = defineProtocolObject({
  ownerAccountId: taskIdentity, taskId: taskIdentity,
}, { policy: 'closed' });
export const TaskLifecycleEventPayloadV1Schema = defineProtocolObject({
  task: TaskSubjectIdentityV1Schema, about: TriageEntryRefV1Schema.optional(),
}, { policy: 'closed' });
export type TaskLifecycleEventPayloadV1 = ReturnType<typeof TaskLifecycleEventPayloadV1Schema.parse>;

const factNumber = defineProtocolNumber({ integer: true, minimum: 0 });
export const TaskLifecycleFactV1Schema = defineProtocolObject({
  version: factNumber, occurredAt: factNumber, about: TriageEntryRefV1Schema.optional(),
}, { policy: 'closed' });
export const TaskLifecycleFactsV1Schema = defineProtocolObject({
  started: TaskLifecycleFactV1Schema.optional(), returned: TaskLifecycleFactV1Schema.optional(),
  changesRequested: TaskLifecycleFactV1Schema.optional(), completed: TaskLifecycleFactV1Schema.optional(),
}, { policy: 'closed' });

export function internalTaskLocalRefV1(taskId: string, ownerAccountId?: string): Omit<TriageEntryRefV1, 'source'> {
  return { kindId: 'task', collisionScope: ownerAccountId === undefined ? 'personal' : `account:${ownerAccountId}`, entryId: taskId };
}
export function internalTaskOwnerAccountIdV1(ref: Pick<TriageEntryRefV1, 'kindId' | 'collisionScope'>, viewerAccountId: string): string | null {
  if (ref.kindId !== 'task') return null;
  if (ref.collisionScope === 'personal') return viewerAccountId;
  return ref.collisionScope.startsWith('account:') && ref.collisionScope.length > 'account:'.length
    ? ref.collisionScope.slice('account:'.length) : null;
}
export function isInternalTaskReferenceV1(ref: TriageEntryRefV1): boolean {
  return ref.source.pluginId === INTERNAL_TASK_SOURCE_V1.pluginId && ref.source.localId === INTERNAL_TASK_SOURCE_V1.localId
    && internalTaskOwnerAccountIdV1(ref, '') !== null;
}

export function internalTaskAddressFromRefV1(ref: TriageEntryRefV1, viewerAccountId: string) {
  if (!isInternalTaskReferenceV1(ref) || ref.entryId === 'index') return null;
  const ownerAccountId = internalTaskOwnerAccountIdV1(ref, viewerAccountId);
  return ownerAccountId ? { ownerAccountId, taskId: ref.entryId } : null;
}

/** Target-minted configured-instance identity; never an entry identity or authority grant. */
export const TRIAGE_SOURCE_INSTANCE_ID_PATTERN_V1 =
  '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
export const TriageSourceInstanceIdV1Schema = defineProtocolString({
  minLength: 36, maxLength: 36, pattern: TRIAGE_SOURCE_INSTANCE_ID_PATTERN_V1,
});
export const TriageTaskCreationDestinationV1Fields = {
  source: PluginContributionIdentityV1Schema,
  sourceInstanceId: TriageSourceInstanceIdV1Schema,
  kindId: TriageIdentifierV1ProtocolSchema,
  placeId: TriageSourceScopeUnitIdV1Schema.optional(),
  initialStatusId: TriageIdentifierV1ProtocolSchema.optional(),
};
export const TriageTaskCreationDestinationV1Schema = defineProtocolObject(
  TriageTaskCreationDestinationV1Fields, { policy: 'closed' },
);
export type TriageTaskCreationDestinationV1 = ReturnType<typeof TriageTaskCreationDestinationV1Schema.parse>;

export type TriageSourceInstanceIdV1 = ReturnType<typeof TriageSourceInstanceIdV1Schema.parse>;
