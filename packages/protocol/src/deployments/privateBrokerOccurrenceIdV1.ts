import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';

function derivePrivateBrokerId(parts: readonly (string | number)[]): string {
  const digest = computeSha256HexDigest(createCanonicalJsonSigningInput(parts));
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

/** Names one thing of one due time. `sourceId` is the schedule the time belongs to. Everybody who needs the name derives it. */
export function derivePrivateBrokerOccurrenceIdV1(
  domain: string, homeId: string, accountId: string, sourceId: string, scheduledFor: number,
): string {
  return derivePrivateBrokerId([domain, homeId, accountId, sourceId, scheduledFor]);
}

export function deriveBrokerDataViewDeliverySchedulePressOperationIdV1(input: Readonly<{
  brokerId: string;
  homeId: string;
  accountId: string;
  idempotencyKey: string;
}>): string {
  const { brokerId, homeId, accountId, idempotencyKey } = input;
  return derivePrivateBrokerId(['happier:broker:data-view-schedule-press:v1', brokerId, homeId, accountId, idempotencyKey]);
}

/** Names the same paid rental and Run across repeated manual requests. */
export function deriveBrokerWorkflowRunNowOperationIdV1(input: Readonly<{
  brokerId: string;
  homeId: string;
  accountId: string;
  automationId: string;
  idempotencyKey: string;
}>): string {
  const { brokerId, homeId, accountId, automationId, idempotencyKey } = input;
  return derivePrivateBrokerId(['happier:broker:workflow-run-now:v1', brokerId, homeId, accountId, automationId, idempotencyKey]);
}
