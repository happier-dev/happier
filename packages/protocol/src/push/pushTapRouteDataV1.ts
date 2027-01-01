import { AutomationTriggerReferenceV1Schema } from '../automations/automationTriggerIdentity.js';
import { NotificationsNotifyMeDataViewV1Schema } from '../account/notifications/notifyMeV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

import { GuardStopWarningPushDataV1Schema, MachineVitalsPushRoutingDataV1Schema, WorkflowRunUpdateNotificationV1Schema } from '../activity/webhookPayload.js';
import { AccountNoticePushDataV1Schema, PluginSessionPushDataV1Schema } from '../activity/usageNoticeArtifactV1.js';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, PUSH_CONTENT_RECIPIENT_BINDING_KEYS_V1 } from './encryptedPushContentSchemaV1.js';

const id = z.string().check(z.minLength(1));
export const NumberCheckPushCrossingV1Schema = z.optional(z.int().check(z.minimum(0)));
/** A check the Home runs is failing. The Home names itself, the Account and the check, and nothing the check holds. */
export const HomeCheckPushDataV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), topic: z.literal('home_check'),
  serverId: id, accountId: id, automationId: id, triggerId: id, crossing: NumberCheckPushCrossingV1Schema,
}));

/**
 * Without a Session, a provider health tap opens the connected account on its Home.
 * Older senders used a hosted URL and could encrypt the account's service and profile ids.
 */
const ConnectedAccountHealthPushRouteDataV1Schema = lazyZodSchema(() => z.object({
  topic: z.literal('connected_service_credential_health'),
  homeServerIdentityId: z.optional(id), serverUrl: z.optional(id), accountId: z.optional(id), sessionId: z.optional(id),
  serviceId: z.optional(id), profileId: z.optional(id),
}));

const WorkflowRunUpdatePushRouteDataV1Schema = lazyZodSchema(() => {
  const { topic, runId, updateKind, review } = WorkflowRunUpdateNotificationV1Schema.shape;
  return z.object({ topic, runId, updateKind, review,
    serverId: z.optional(id), serverUrl: z.optional(id), homeServerIdentityId: z.optional(id), accountId: z.optional(id) });
});

const MachineResourcePushRouteDataV1Schema = lazyZodSchema(() => {
  const { topic, kind, machineId, serverId, serverUrl } = MachineVitalsPushRoutingDataV1Schema.shape;
  return z.object({ topic, kind, machineId, serverId, serverUrl,
    homeServerIdentityId: z.optional(id), accountId: z.optional(id) });
});

const NotifyMePushRouteDataV1Schema = lazyZodSchema(() => z.object({
  topic: z.literal('notify_me'), sessionId: z.optional(id), runId: z.optional(id),
  dataView: z.optional(NotificationsNotifyMeDataViewV1Schema),
  numberCheck: z.optional(AutomationTriggerReferenceV1Schema), crossing: NumberCheckPushCrossingV1Schema,
  serverId: z.optional(id), serverUrl: z.optional(id), homeServerIdentityId: z.optional(id), accountId: z.optional(id),
}));

/**
 * The push topics a tap routes from their exact data, and that data's schema.
 *
 * This is the one route table: the tap router parses with it, and the push
 * sender uses its readable keys when it encrypts content. A Check's period
 * may be visible to the Home that runs it. When a computer seals a push,
 * the period stays in the sealed content and the Check address stays readable.
 */
const PUSH_TAP_ROUTE_SCHEMAS_V1 = {
  account_notice: AccountNoticePushDataV1Schema,
  notify_me: NotifyMePushRouteDataV1Schema,
  plugin_session: PluginSessionPushDataV1Schema,
  guard_stop_warning: GuardStopWarningPushDataV1Schema,
  resource_limit: MachineResourcePushRouteDataV1Schema,
  workflow_run_update: WorkflowRunUpdatePushRouteDataV1Schema,
  home_check: HomeCheckPushDataV1Schema,
  connected_service_credential_health: ConnectedAccountHealthPushRouteDataV1Schema,
} as const;
type PushTapRouteTopicV1 = keyof typeof PUSH_TAP_ROUTE_SCHEMAS_V1;

export type PushTapRouteV1 = {
  [Topic in PushTapRouteTopicV1]: Readonly<{ topic: Topic; data: z.infer<(typeof PUSH_TAP_ROUTE_SCHEMAS_V1)[Topic]> }>
}[PushTapRouteTopicV1];

function isRouteTopic(topic: unknown): topic is PushTapRouteTopicV1 {
  return typeof topic === 'string' && Object.hasOwn(PUSH_TAP_ROUTE_SCHEMAS_V1, topic);
}

type SchemaDefinition = Readonly<{ type: string; shape?: Readonly<Record<string, unknown>>; options?: readonly unknown[] }>;
function schemaKeys(schema: unknown): string[] {
  const def = (schema as { _zod: { def: SchemaDefinition } })._zod.def;
  if (def.type === 'object' && def.shape) return Object.keys(def.shape);
  if (def.type === 'union' && def.options) return def.options.flatMap(schemaKeys);
  throw new TypeError(`Push tap route schemas must be objects or unions of objects, not ${def.type}`);
}

const DELIVERY_ONLY_KEYS: ReadonlySet<string> = new Set([ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, ...PUSH_CONTENT_RECIPIENT_BINDING_KEYS_V1]);
const routeKeysByTopic = new Map<PushTapRouteTopicV1, ReadonlySet<string>>();

/** Readable tap keys for a topic that routes from its data. */
export function readPushTapRouteKeysV1(topic: unknown): ReadonlySet<string> | null {
  if (!isRouteTopic(topic)) return null;
  let keys = routeKeysByTopic.get(topic);
  if (!keys) {
    keys = new Set(schemaKeys(PUSH_TAP_ROUTE_SCHEMAS_V1[topic]).filter(key => key !== 'crossing'));
    routeKeysByTopic.set(topic, keys);
  }
  return keys;
}

/**
 * Parses tapped push data against the route table. Delivery-only fields a
 * protected push adds are ignored unless the topic's route schema declares
 * them. Returns null for other topics and 'malformed' for invalid route data.
 */
export function readPushTapRouteV1(data: unknown): PushTapRouteV1 | 'malformed' | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const topic = record.topic;
  if (!isRouteTopic(topic)) return null;
  const routeKeys = readPushTapRouteKeysV1(topic);
  const routeData = Object.fromEntries(Object.entries(record)
    .filter(([key]) => (!DELIVERY_ONLY_KEYS.has(key) || routeKeys?.has(key))
      && (key !== 'crossing' || !Object.hasOwn(record, ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1))));
  const parsed = PUSH_TAP_ROUTE_SCHEMAS_V1[topic].safeParse(routeData);
  return parsed.success ? { topic, data: parsed.data } as PushTapRouteV1 : 'malformed';
}
