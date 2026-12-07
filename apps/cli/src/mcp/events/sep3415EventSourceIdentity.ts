import { MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
  McpEventEnvelopeV1Schema,
  McpUntrustedExternalEventEnvelopeV1Schema,
  type McpEventEnvelopeV1,
  type McpUntrustedExternalEventEnvelopeV1,
} from '@happier-dev/protocol/mcp/protocol2026V1';

const UTF8_ENCODER = new TextEncoder();

export class McpEventPayloadTooLargeError extends Error {
  readonly code = 'mcp_event_payload_too_large' as const;
  readonly actualBytes: number;
  readonly maxBytes: number;

  constructor(actualBytes: number, maxBytes: number) {
    super(`MCP event payload (${actualBytes} bytes) exceeds maximum allowed size (${maxBytes} bytes)`);
    this.name = 'McpEventPayloadTooLargeError';
    this.actualBytes = actualBytes;
    this.maxBytes = maxBytes;
  }
}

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
 * Canonical SEP-3415 event source identity:
 * `(serverId, eventName, canonicalInputArgs)`.
 */
export function buildMcpEventSourceIdentity(params: Readonly<{
  serverId: string;
  eventName: string;
  input?: Record<string, unknown>;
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

/**
 * Canonical deduplication key: strictly `(sourceIdentity, eventId)` — NEVER cursor.
 */
export function buildMcpEventDedupeKey(sourceIdentity: string, eventId: string): string {
  const normalizedSource = sourceIdentity.trim();
  const normalizedEventId = eventId.trim();
  if (!normalizedSource) {
    throw new Error('MCP event dedupe key requires a non-empty sourceIdentity');
  }
  if (!normalizedEventId) {
    throw new Error('MCP event dedupe key requires a non-empty eventId');
  }
  return createCanonicalJsonSigningInput({
    sourceIdentity: normalizedSource,
    eventId: normalizedEventId,
  });
}

/**
 * Wraps an inbound SEP-3415 event payload in the canonical untrusted external
 * event envelope while enforcing the Automation event UTF-8 payload byte cap.
 */
export function wrapMcpUntrustedExternalEvent(params: Readonly<{
  sourceIdentity: string;
  event: McpEventEnvelopeV1;
  receivedAtMs?: number;
  maxPayloadBytes?: number;
}>): McpUntrustedExternalEventEnvelopeV1 {
  const parsedEvent = McpEventEnvelopeV1Schema.parse(params.event);
  const receivedAtMs = params.receivedAtMs ?? Date.now();
  const maxPayloadBytes = params.maxPayloadBytes ?? MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES;

  const envelope = McpUntrustedExternalEventEnvelopeV1Schema.parse({
    trust: 'untrustedExternalEvent',
    sourceIdentity: params.sourceIdentity,
    eventId: parsedEvent.eventId,
    name: parsedEvent.name,
    timestamp: parsedEvent.timestamp,
    data: parsedEvent.data,
    ...(parsedEvent.cursor !== undefined ? { cursor: parsedEvent.cursor } : {}),
    receivedAtMs,
  });

  const serialized = JSON.stringify(envelope);
  const actualBytes = UTF8_ENCODER.encode(serialized).byteLength;
  if (actualBytes > maxPayloadBytes) {
    throw new McpEventPayloadTooLargeError(actualBytes, maxPayloadBytes);
  }

  return envelope;
}
