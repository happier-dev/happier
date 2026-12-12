import { MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import {
  buildSep3415EventDedupeKeyV1,
  buildSep3415EventSourceIdentityV1,
  McpEventEnvelopeV1Schema,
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

/**
 * Canonical SEP-3415 event source identity delegated to the Protocol owner:
 * `(serverId, eventName, canonicalInputArgs)`.
 */
export function buildMcpEventSourceIdentity(params: Readonly<{
  serverId: string;
  eventName: string;
  input?: Record<string, unknown>;
}>): string {
  return buildSep3415EventSourceIdentityV1(params);
}

/**
 * Canonical deduplication key delegated to the Protocol owner: strictly `(sourceIdentity, eventId)` — NEVER cursor.
 */
export function buildMcpEventDedupeKey(sourceIdentity: string, eventId: string): string {
  return buildSep3415EventDedupeKeyV1(sourceIdentity, eventId);
}

export function readMcpEventOccurredAtMs(timestamp: string, receivedAtMs: number): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : receivedAtMs;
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
  eventAlreadyValidated?: boolean;
}>): McpUntrustedExternalEventEnvelopeV1 {
  const sourceIdentity = params.sourceIdentity.trim();
  if (!sourceIdentity) {
    throw new Error('MCP untrusted external event requires a non-empty sourceIdentity');
  }
  const parsedEvent = params.eventAlreadyValidated
    ? params.event
    : McpEventEnvelopeV1Schema.parse(params.event);
  const receivedAtMs = params.receivedAtMs ?? Date.now();
  const maxPayloadBytes = params.maxPayloadBytes ?? MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES;

  const envelope: McpUntrustedExternalEventEnvelopeV1 = {
    trust: 'untrustedExternalEvent',
    sourceIdentity,
    eventId: parsedEvent.eventId,
    name: parsedEvent.name,
    timestamp: parsedEvent.timestamp,
    data: parsedEvent.data,
    ...(parsedEvent.cursor !== undefined ? { cursor: parsedEvent.cursor } : {}),
    receivedAtMs,
  };

  const serialized = JSON.stringify(envelope);
  const actualBytes = UTF8_ENCODER.encode(serialized).byteLength;
  if (actualBytes > maxPayloadBytes) {
    throw new McpEventPayloadTooLargeError(actualBytes, maxPayloadBytes);
  }

  return envelope;
}
