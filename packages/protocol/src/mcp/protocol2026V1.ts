import { encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest, computeCanonicalDomainSeparatedHexDigest, computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { z } from '../zodRuntimePolicy.js';

function mcpMethodLiteral<T extends string>(method: T) {
  // `@modelcontextprotocol/sdk` 1.x reads `.value` on Zod v4 method literal schemas;
  // `zod/mini` stores literal values in `_zod.def.values` without a `.value` getter.
  return Object.assign(z.literal(method), { value: method });
}

export const MCP_PROTOCOL_VERSION_2025_11_25 = '2025-11-25' as const;
export const MCP_PROTOCOL_VERSION_2026_07_28 = '2026-07-28' as const;

export const MCP_PROTOCOL_VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion' as const;
export const MCP_SERVER_INFO_META_KEY = 'io.modelcontextprotocol/serverInfo' as const;
export const MCP_RESULT_TYPE_COMPLETE = 'complete' as const;
export const MCP_RESULT_TYPE_INPUT_REQUIRED = 'input_required' as const;
export const HAPPIER_REMOTE_MCP_CLIENT_INFO_V1 = { name: 'happier-remote-bridge', version: '1.0.0' } as const;

export function createMcp2026RequestMetadataV1(clientInfo: object, capabilities: object) {
  return {
    [MCP_PROTOCOL_VERSION_META_KEY]: MCP_PROTOCOL_VERSION_2026_07_28,
    'io.modelcontextprotocol/clientInfo': clientInfo,
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  };
}

/** A declared remote URL eligible to move from a Machine to Home for webhook renewal. */
export function readSep3415HomeRenewalUrlV1(candidate: string | undefined): string | undefined {
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The HTTP name produced by a static x-mcp-header event or tool parameter. */
export const MCP_2026_ARGUMENT_HEADER_NAME_PATTERN_V1 = /^mcp-param-[!#$%&'*+.^_`|~0-9A-Za-z-]+$/i;

/** Header values outside plain ASCII travel in the transport's Base64 form. */
export function encodeMcp2026HttpHeaderValueV1(value: string): string {
  const unsafe = !/^[\x09\x20-\x7e]*$/u.test(value) || value.trim() !== value
    || (value.startsWith('=?base64?') && value.endsWith('?='));
  return unsafe ? `=?base64?${encodeBase64(new TextEncoder().encode(value))}?=` : value;
}

/** `name` is the tool, prompt, resource or event a request addresses. */
export function createMcp2026HttpRequestHeadersV1(method: string, configured?: HeadersInit, name?: string): Headers {
  const headers = new Headers(configured);
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('content-type', 'application/json');
  headers.set('mcp-protocol-version', MCP_PROTOCOL_VERSION_2026_07_28);
  headers.set('mcp-method', method);
  headers.delete('mcp-session-id');
  headers.delete('last-event-id');
  headers.delete('mcp-name');
  if (name !== undefined) headers.set('mcp-name', encodeMcp2026HttpHeaderValueV1(name));
  return headers;
}

/** Reads the JSON messages in a Streamable HTTP POST's SSE response. */
export async function* readMcpHttpEventStream(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let data: string[] = [];
  let event = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Keep a trailing CR for the next chunk so a split CRLF remains one terminator.
      const lines = pending.split(done ? /\r\n|\r|\n/u : /\r\n|\r(?!$)|\n/u);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (line === '') {
          if (data.length && (!event || event === 'message')) yield JSON.parse(data.join('\n'));
          data = [];
          event = '';
          continue;
        }
        const separator = line.indexOf(':');
        const name = separator < 0 ? line : line.slice(0, separator);
        const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /u, '');
        if (name === 'data') data.push(value);
        if (name === 'event') event = value;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export const McpResultTypeV1Schema = z.enum([
  MCP_RESULT_TYPE_COMPLETE,
  MCP_RESULT_TYPE_INPUT_REQUIRED,
]);
export type McpResultTypeV1 = z.infer<typeof McpResultTypeV1Schema>;

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  MCP_PROTOCOL_VERSION_2026_07_28,
  MCP_PROTOCOL_VERSION_2025_11_25,
] as const;

export type McpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export function isMcpProtocol2026OrNewer(version?: string | null): boolean {
  if (!version) return false;
  return version.trim() === MCP_PROTOCOL_VERSION_2026_07_28;
}

export function negotiateMcpProtocolVersion(requested?: string | null): McpProtocolVersion {
  const normalized = requested?.trim();
  if (!normalized) return MCP_PROTOCOL_VERSION_2025_11_25;
  if (normalized === MCP_PROTOCOL_VERSION_2026_07_28) {
    return MCP_PROTOCOL_VERSION_2026_07_28;
  }
  return MCP_PROTOCOL_VERSION_2025_11_25;
}

export function readMcpRequestMetaProtocolVersionV1(params: unknown): string | undefined {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const meta = (params as { _meta?: unknown })._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const raw = (meta as Record<string, unknown>)[MCP_PROTOCOL_VERSION_META_KEY];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

export function readMcpRequestProtocolVersionV1(input?: Readonly<{
  headerVersion?: string | null;
  requestParams?: unknown;
  initializeProtocolVersion?: unknown;
}>): McpProtocolVersion {
  if (typeof input?.headerVersion === 'string' && input.headerVersion.trim().length > 0) {
    return negotiateMcpProtocolVersion(input.headerVersion);
  }
  const metaVersion = readMcpRequestMetaProtocolVersionV1(input?.requestParams);
  if (metaVersion) {
    return negotiateMcpProtocolVersion(metaVersion);
  }
  if (typeof input?.initializeProtocolVersion === 'string' && input.initializeProtocolVersion.trim().length > 0) {
    return negotiateMcpProtocolVersion(input.initializeProtocolVersion);
  }
  return MCP_PROTOCOL_VERSION_2025_11_25;
}

export function wrapMcp2026ResultV1<T extends Readonly<Record<string, unknown>>>(
  protocolVersion: McpProtocolVersion,
  result: T,
  resultType: McpResultTypeV1 = MCP_RESULT_TYPE_COMPLETE,
): T & { resultType?: McpResultTypeV1 } {
  if (protocolVersion !== MCP_PROTOCOL_VERSION_2026_07_28) {
    return result;
  }
  return {
    resultType,
    ...result,
  };
}

// ---------------------------------------------------------------------------
// MCP 2026-07-28 stateless discovery (`server/discover`)
// ---------------------------------------------------------------------------

export const McpServerDiscoverRequestSchema = z.object({
  method: mcpMethodLiteral('server/discover'),
  params: z.optional(z.record(z.string(), z.unknown())),
});

export const McpServerInfoV1Schema = z.object({
  name: z.string(),
  version: z.string(),
  title: z.optional(z.string()),
});
export type McpServerInfoV1 = z.infer<typeof McpServerInfoV1Schema>;

export const McpServerDiscoverResultSchema = z.object({
  resultType: z.optional(McpResultTypeV1Schema),
  supportedVersions: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  protocolVersion: z.optional(z.string().check(z.minLength(1))),
  capabilities: z.record(z.string(), z.unknown()),
  serverInfo: z.optional(McpServerInfoV1Schema),
  _meta: z.optional(z.record(z.string(), z.unknown())),
  instructions: z.optional(z.string()),
});

export type McpServerDiscoverResult = z.infer<typeof McpServerDiscoverResultSchema>;

export function buildMcpServerDiscoverResultV1(input: Readonly<{
  capabilities: Readonly<Record<string, unknown>>;
  serverInfo?: Readonly<{ name?: string; version?: string; title?: string }> | null;
  instructions?: string;
}>): McpServerDiscoverResult {
  const serverInfo: McpServerInfoV1 = {
    name: typeof input.serverInfo?.name === 'string' && input.serverInfo.name.length > 0
      ? input.serverInfo.name
      : 'happier-mcp',
    version: typeof input.serverInfo?.version === 'string' && input.serverInfo.version.length > 0
      ? input.serverInfo.version
      : '1.0.0',
    ...(typeof input.serverInfo?.title === 'string' && input.serverInfo.title.length > 0
      ? { title: input.serverInfo.title }
      : {}),
  };
  return {
    resultType: MCP_RESULT_TYPE_COMPLETE,
    supportedVersions: [...SUPPORTED_MCP_PROTOCOL_VERSIONS],
    protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
    capabilities: { ...input.capabilities },
    serverInfo,
    _meta: {
      [MCP_SERVER_INFO_META_KEY]: serverInfo,
    },
    ...(typeof input.instructions === 'string' ? { instructions: input.instructions } : {}),
  };
}

// ---------------------------------------------------------------------------
// MCP 2026-07-28 subscriptions (`subscriptions/listen`, `subscriptions/unlisten`)
// ---------------------------------------------------------------------------

export const McpSubscriptionNotificationFilterV1Schema = z.object({
  resourceSubscriptions: z.optional(z.array(z.string().check(z.minLength(1)))),
  toolsListChanged: z.optional(z.boolean()),
  promptsListChanged: z.optional(z.boolean()),
  resourcesListChanged: z.optional(z.boolean()),
  eventsListChanged: z.optional(z.boolean()),
});
export type McpSubscriptionNotificationFilterV1 = z.infer<typeof McpSubscriptionNotificationFilterV1Schema>;

export const McpSubscriptionsListenRequestSchema = z.object({
  method: mcpMethodLiteral('subscriptions/listen'),
  params: z.object({
    // Standard MCP 2026-07-28 notification filter
    notifications: z.optional(McpSubscriptionNotificationFilterV1Schema),
    // Transitional top-level fields retained for compatibility
    resourceSubscriptions: z.optional(z.array(z.string().check(z.minLength(1)))),
    toolsListChanged: z.optional(z.boolean()),
    promptsListChanged: z.optional(z.boolean()),
    resourcesListChanged: z.optional(z.boolean()),
    uri: z.optional(z.string().check(z.minLength(1))),
    _meta: z.optional(z.record(z.string(), z.unknown())),
  }),
});

export const McpSubscriptionsUnlistenRequestSchema = z.object({
  method: mcpMethodLiteral('subscriptions/unlisten'),
  params: z.object({
    notifications: z.optional(McpSubscriptionNotificationFilterV1Schema),
    resourceSubscriptions: z.optional(z.array(z.string().check(z.minLength(1)))),
    uri: z.optional(z.string().check(z.minLength(1))),
    subscriptionId: z.optional(z.string().check(z.minLength(1))),
    _meta: z.optional(z.record(z.string(), z.unknown())),
  }),
});

export const McpSubscriptionAcknowledgedNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/subscriptions/acknowledged'),
  params: z.object({
    notifications: z.optional(McpSubscriptionNotificationFilterV1Schema),
    resourceSubscriptions: z.optional(z.array(z.string().check(z.minLength(1)))),
    toolsListChanged: z.optional(z.boolean()),
    promptsListChanged: z.optional(z.boolean()),
    resourcesListChanged: z.optional(z.boolean()),
    _meta: z.optional(z.record(z.string(), z.unknown())),
  }),
});

export const McpSubscriptionUpdatedNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/resources/updated'),
  params: z.object({
    uri: z.string().check(z.minLength(1)),
    _meta: z.optional(z.record(z.string(), z.unknown())),
  }),
});

// ---------------------------------------------------------------------------
// SEP-3415 Inbound MCP Events (`io.modelcontextprotocol/events`)
// ---------------------------------------------------------------------------

export const MCP_EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events' as const;
export const MCP_SUBSCRIPTION_ID_META_KEY = 'io.modelcontextprotocol/subscriptionId' as const;

export const McpEventDeliveryModeV1Schema = z.enum(['push', 'poll', 'webhook']);
export type McpEventDeliveryModeV1 = z.infer<typeof McpEventDeliveryModeV1Schema>;

export const McpEventDefinitionV1Schema = z.object({
  name: z.string().check(z.minLength(1)),
  title: z.optional(z.string()),
  description: z.optional(z.string()),
  inputSchema: z.optional(z.record(z.string(), z.unknown())),
  payloadSchema: z.optional(z.record(z.string(), z.unknown())),
  delivery: z.optional(z.array(McpEventDeliveryModeV1Schema)),
});
export type McpEventDefinitionV1 = z.infer<typeof McpEventDefinitionV1Schema>;

export const McpEventsListRequestSchema = z.object({
  method: mcpMethodLiteral('events/list'),
  params: z.optional(z.object({
    cursor: z.optional(z.string()),
  })),
});

export const McpEventsListResultSchema = z.object({
  events: z.array(McpEventDefinitionV1Schema),
  nextCursor: z.optional(z.string()),
});
export type McpEventsListResult = z.infer<typeof McpEventsListResultSchema>;

export const McpEventEnvelopeV1Schema = z.object({
  eventId: z.string().check(z.minLength(1)),
  name: z.string().check(z.minLength(1)),
  timestamp: z.string().check(z.minLength(1)),
  data: z.unknown(),
  cursor: z.optional(z.nullable(z.string())),
});
export type McpEventEnvelopeV1 = z.infer<typeof McpEventEnvelopeV1Schema>;

export const McpEventsStreamRequestSchema = z.object({
  method: mcpMethodLiteral('events/stream'),
  params: z.object({
    name: z.string().check(z.minLength(1)),
    arguments: z.optional(z.record(z.string(), z.unknown())),
    cursor: z.optional(z.nullable(z.string())),
  }),
});

export const McpEventsPollRequestSchema = z.object({
  method: mcpMethodLiteral('events/poll'),
  params: z.object({
    name: z.string().check(z.minLength(1)),
    arguments: z.optional(z.record(z.string(), z.unknown())),
    cursor: z.optional(z.nullable(z.string())),
    maxEvents: z.optional(z.number()),
  }),
});

export const McpEventsPollResultSchema = z.object({
  events: z.array(McpEventEnvelopeV1Schema),
  cursor: z.optional(z.nullable(z.string())),
  truncated: z.optional(z.boolean()),
  hasMore: z.optional(z.boolean()),
  nextPollMs: z.optional(z.number()),
});
export type McpEventsPollResult = z.infer<typeof McpEventsPollResultSchema>;

export const McpEventsWebhookDeliveryConfigSchema = z.object({
  mode: z.optional(z.literal('webhook')),
  type: z.optional(z.literal('webhook')),
  url: z.string().check(z.url()),
  secret: z.optional(z.string().check(z.minLength(1))),
  signingSecret: z.optional(z.string().check(z.minLength(1))),
});

export const McpEventsSubscribeRequestSchema = z.object({
  method: mcpMethodLiteral('events/subscribe'),
  params: z.object({
    // Published Beta fields
    name: z.optional(z.string().check(z.minLength(1))),
    arguments: z.optional(z.record(z.string(), z.unknown())),
    delivery: z.optional(McpEventsWebhookDeliveryConfigSchema),
    cursor: z.optional(z.nullable(z.string())),
    /** Null asks for a subscription without an end; the server still decides. */
    ttlMs: z.optional(z.nullable(z.number())),
    // Transitional fields retained for existing callers
    event: z.optional(z.string().check(z.minLength(1))),
    input: z.optional(z.record(z.string(), z.unknown())),
    callbackUrl: z.optional(z.string().check(z.url())),
    signingSecret: z.optional(z.string().check(z.minLength(1))),
    ttlSeconds: z.optional(z.number()),
  }),
});

export const McpEventsSubscribeResultSchema = z.object({
  // Published Beta fields
  id: z.optional(z.string().check(z.minLength(1))),
  refreshBefore: z.optional(z.nullable(z.string())),
  cursor: z.optional(z.nullable(z.string())),
  truncated: z.optional(z.boolean()),
  // Transitional fields
  subscriptionId: z.optional(z.string().check(z.minLength(1))),
  expiresAt: z.optional(z.nullable(z.string())),
});
export type McpEventsSubscribeResult = z.infer<typeof McpEventsSubscribeResultSchema>;

export const SEP3415_MCP_EVENTS_PLUGIN_ID_V1 = 'happier.mcp.events' as const;
/** A computer could not connect to the server, or the server no longer offers the event there. */
export const MCP_EVENT_SOURCE_UNAVAILABLE = 'mcp_event_source_unavailable';

function sanitizeLocalIdSegment(raw: string, fallback: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return normalized.length > 0 ? normalized : fallback;
}

export function buildMcpEventContributionLocalId(serverId: string, eventName: string): string {
  const server = sanitizeLocalIdSegment(serverId, 'mcp-server').slice(0, 40);
  const event = sanitizeLocalIdSegment(eventName, 'event').slice(0, 40);
  const digest = computeCanonicalDomainSeparatedHexDigest('happier.mcp.event.contribution.v1', [serverId, eventName]);
  return `mcp/${server}/${event}-${digest.slice(0, 20)}`;
}
export const MCP_WEBHOOK_REMOVAL_UNCONFIRMED = 'mcp_webhook_removal_unconfirmed';
export const SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 = 'sep3415-standard-webhook' as const;
export const SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 = 'receive-sep3415-webhook' as const;
export const Sep3415ManagedWebhookSourceInstanceIdV1Schema = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u));
export const McpSep3415AutomationEventSourceConfigV1Schema = z.strictObject({
  serverId: z.string().check(z.trim(), z.minLength(1)),
  eventName: z.string().check(z.trim(), z.minLength(1)),
  input: z.optional(z.record(z.string(), z.unknown())),
  delivery: z.optional(z.enum(['poll', 'webhook'])),
});

export function readSep3415ManagedWebhookSourceV1(eventRef: Readonly<{ pluginId: string }>, sourceConfig: unknown) {
  if (eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1) return null;
  const parsed = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(sourceConfig);
  return parsed.success && parsed.data.delivery === 'webhook' ? parsed.data : null;
}

export const McpEventsUnsubscribeRequestSchema = z.object({
  method: mcpMethodLiteral('events/unsubscribe'),
  params: z.object({
    // Published Beta fields
    name: z.optional(z.string().check(z.minLength(1))),
    arguments: z.optional(z.record(z.string(), z.unknown())),
    delivery: z.optional(z.object({ url: z.string().check(z.url()) })),
    // Transitional fields
    id: z.optional(z.string().check(z.minLength(1))),
    subscriptionId: z.optional(z.string().check(z.minLength(1))),
  }),
});

export const McpEventsListChangedNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/list_changed'),
  params: z.optional(z.record(z.string(), z.unknown())),
});

export const McpEventRequestIdV1Schema = z.union([z.string(), z.number()]);
export type McpEventRequestIdV1 = z.infer<typeof McpEventRequestIdV1Schema>;

const McpEventsCorrelationMetaParamsShape = {
  relatedRequestId: z.optional(McpEventRequestIdV1Schema),
  subscriptionId: z.optional(McpEventRequestIdV1Schema),
  _meta: z.optional(z.record(z.string(), z.unknown())),
};

export const McpEventsActiveNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/active'),
  params: z.optional(z.object({
    cursor: z.optional(z.nullable(z.string())),
    truncated: z.optional(z.boolean()),
    heartbeatMs: z.optional(z.number()),
    ...McpEventsCorrelationMetaParamsShape,
  })),
});

export const McpEventsHeartbeatNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/heartbeat'),
  params: z.optional(z.object({
    cursor: z.optional(z.nullable(z.string())),
    ...McpEventsCorrelationMetaParamsShape,
  })),
});

export const McpEventNestedErrorV1Schema = z.object({
  code: z.optional(z.union([z.string(), z.number()])),
  message: z.optional(z.string()),
  data: z.optional(z.unknown()),
});
export type McpEventNestedErrorV1 = z.infer<typeof McpEventNestedErrorV1Schema>;

export const McpEventsErrorNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/error'),
  params: z.optional(z.object({
    error: z.optional(McpEventNestedErrorV1Schema),
    code: z.optional(z.union([z.string(), z.number()])),
    message: z.optional(z.string()),
    data: z.optional(z.unknown()),
    ...McpEventsCorrelationMetaParamsShape,
  })),
});

export const McpEventsTerminatedNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/terminated'),
  params: z.optional(z.object({
    error: z.optional(McpEventNestedErrorV1Schema),
    reason: z.optional(z.string()),
    cursor: z.optional(z.nullable(z.string())),
    ...McpEventsCorrelationMetaParamsShape,
  })),
});

export const McpEventsEventNotificationSchema = z.object({
  method: mcpMethodLiteral('notifications/events/event'),
  params: z.object({
    eventId: z.string().check(z.minLength(1)),
    name: z.string().check(z.minLength(1)),
    timestamp: z.string().check(z.minLength(1)),
    data: z.unknown(),
    cursor: z.optional(z.nullable(z.string())),
    relatedRequestId: z.optional(McpEventRequestIdV1Schema),
    subscriptionId: z.optional(McpEventRequestIdV1Schema),
    _meta: z.optional(z.record(z.string(), z.unknown())),
  }),
});

export const McpUntrustedExternalEventEnvelopeV1Schema = z.object({
  trust: z.literal('untrustedExternalEvent'),
  sourceIdentity: z.string().check(z.minLength(1)),
  eventId: z.string().check(z.minLength(1)),
  name: z.string().check(z.minLength(1)),
  timestamp: z.string().check(z.minLength(1)),
  data: z.unknown(),
  cursor: z.optional(z.nullable(z.string())),
  receivedAtMs: z.number(),
});
export type McpUntrustedExternalEventEnvelopeV1 = z.infer<typeof McpUntrustedExternalEventEnvelopeV1Schema>;

function normalizeJsonValueForCanonicalIdentity(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(item => normalizeJsonValueForCanonicalIdentity(item));
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      normalized[key] = normalizeJsonValueForCanonicalIdentity(entry);
    }
  }
  return normalized;
}

/**
 * Canonical SEP-3415 event source identity shared by CLI/Daemon and Server:
 * `(serverId, eventName, canonicalInputArgs)`.
 */
export function buildSep3415EventSourceIdentityV1(params: Readonly<{
  serverId: string;
  eventName: string;
  input?: Readonly<Record<string, unknown>>;
}>): string {
  const serverId = params.serverId.trim();
  const eventName = params.eventName.trim();
  if (!serverId) {
    throw new Error('MCP event sourceIdentity requires a non-empty serverId');
  }
  if (!eventName) {
    throw new Error('MCP event sourceIdentity requires a non-empty eventName');
  }
  return createCanonicalJsonSigningInput({
    serverId,
    eventName,
    input: params.input ? normalizeJsonValueForCanonicalIdentity(params.input) : {},
  });
}

/** Bounded Automation source instance carried by the installed setup Action. */
export function buildSep3415EventSourceInstanceIdV1(params: Parameters<typeof buildSep3415EventSourceIdentityV1>[0]): string {
  return computeCanonicalDomainSeparatedDigest('happier.mcp.event.instance.v1', [buildSep3415EventSourceIdentityV1(params)]);
}

/**
 * Shared occurrence ID for both delivery paths. Keep the durable Home digest
 * stable across webhook retries and treat the provider's event ID as opaque.
 */
export function buildSep3415EventDedupeKeyV1(sourceIdentity: string, eventId: string): string {
  if (!sourceIdentity) {
    throw new Error('MCP event dedupe key requires a non-empty sourceIdentity');
  }
  if (!eventId) {
    throw new Error('MCP event dedupe key requires a non-empty eventId');
  }
  return computeSha256HexDigest(createCanonicalJsonSigningInput([sourceIdentity, eventId]));
}
