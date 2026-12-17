import { z } from 'zod';
import { lazySchema } from '../lazySchema.js';
import { PendingLocalIdSchema, readPendingLocalId } from './pendingLocalId.js';
import type { PendingDeliveryBlockedReason } from './pendingDeliveryBlockedReason.js';
import { normalizePendingDeliveryBlockedReason } from './pendingDeliveryBlockedReason.js';

export type PendingDeliveryDetailV1 = 'custody_observed' | 'awaiting_acceptance';

export type PendingDeliveryStatusV1 =
  | Readonly<{ status: 'queued' }>
  | Readonly<{ status: 'delivering'; detail?: PendingDeliveryDetailV1 }>
  | Readonly<{ status: 'external_handoff' }>
  | Readonly<{ status: 'blocked'; reason: PendingDeliveryBlockedReason }>
  | Readonly<{ status: 'discarded'; reason: string | null }>;

export type PendingDeliveryResolvedReasonV1 = 'provider_accepted' | 'materialized' | 'manual_handled';

export const PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1 = ['resent_as_new'] as const;

const pendingDeliveryHiddenDiscardedReasonsV1 = new Set<string>(PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1);

export type PendingDeliveryStatusTransitionTargetV1 =
  | PendingDeliveryStatusV1
  | Readonly<{
      status: 'resolved';
      reason: 'provider_accepted';
    }>
  | Readonly<{
      status: 'resolved';
      reason: Exclude<PendingDeliveryResolvedReasonV1, 'provider_accepted'>;
    }>;

export type PendingDeliveryStatusPersistedFieldsV1 = Readonly<{
  status?: unknown;
  deliveryState?: unknown;
  deliveryBlockedReason?: unknown;
  discardedReason?: unknown;
}>;

export type PendingDeliveryStatusPersistedProjectionV1 = Readonly<{
  status: 'queued' | 'discarded';
  deliveryState: 'delivering' | 'external_handoff' | 'blocked' | null;
  deliveryBlockedReason: PendingDeliveryBlockedReason | null;
  discardedReason: string | null;
}>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readPendingDeliveryDetailV1(value: unknown): PendingDeliveryDetailV1 | null {
  return value === 'custody_observed' || value === 'awaiting_acceptance' ? value : null;
}

export function normalizePendingDeliveryStatusV1(fields: PendingDeliveryStatusPersistedFieldsV1): PendingDeliveryStatusV1 {
  if (fields.status === 'discarded') {
    return { status: 'discarded', reason: readNonEmptyString(fields.discardedReason) };
  }

  if (fields.status !== 'queued') {
    return { status: 'queued' };
  }

  if (fields.deliveryState === 'delivering') {
    return { status: 'delivering', detail: 'awaiting_acceptance' };
  }

  if (fields.deliveryState === 'external_handoff') {
    return { status: 'external_handoff' };
  }

  if (fields.deliveryState === 'blocked') {
    return {
      status: 'blocked',
      reason: normalizePendingDeliveryBlockedReason(fields.deliveryBlockedReason) ?? 'unknown',
    };
  }

  return { status: 'queued' };
}

export function parsePendingDeliveryStatusV1(value: unknown): PendingDeliveryStatusV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.status === 'queued') {
    return { status: 'queued' };
  }
  if (record.status === 'delivering') {
    const detail = readPendingDeliveryDetailV1(record.detail);
    return detail ? { status: 'delivering', detail } : { status: 'delivering' };
  }
  if (record.status === 'external_handoff') {
    return { status: 'external_handoff' };
  }
  if (record.status === 'blocked') {
    return {
      status: 'blocked',
      reason: normalizePendingDeliveryBlockedReason(record.reason) ?? 'unknown',
    };
  }
  if (record.status === 'discarded') {
    return { status: 'discarded', reason: readNonEmptyString(record.reason) };
  }
  return null;
}

export function pendingDeliveryStatusV1ToPersistedFields(
  status: PendingDeliveryStatusV1,
): PendingDeliveryStatusPersistedProjectionV1 {
  switch (status.status) {
    case 'queued':
      return { status: 'queued', deliveryState: null, deliveryBlockedReason: null, discardedReason: null };
    case 'delivering':
      return { status: 'queued', deliveryState: 'delivering', deliveryBlockedReason: null, discardedReason: null };
    case 'external_handoff':
      return { status: 'queued', deliveryState: 'external_handoff', deliveryBlockedReason: null, discardedReason: null };
    case 'blocked':
      return {
        status: 'queued',
        deliveryState: 'blocked',
        deliveryBlockedReason: status.reason,
        discardedReason: null,
      };
    case 'discarded':
      return { status: 'discarded', deliveryState: null, deliveryBlockedReason: null, discardedReason: status.reason };
  }
}

export function isPendingDeliveryProviderEffectPossibleV1(status: PendingDeliveryStatusV1): boolean {
  if (status.status === 'delivering' || status.status === 'external_handoff') return true;
  if (status.status !== 'blocked') return false;
  return status.reason === 'ambiguous_terminal_delivery'
    || status.reason === 'delivery_outcome_uncertain'
    || status.reason === 'unknown';
}

export function shouldExposePendingDeliveryInDiscardedHistoryV1(status: PendingDeliveryStatusV1): boolean {
  return status.status === 'discarded'
    && !pendingDeliveryHiddenDiscardedReasonsV1.has(status.reason ?? '');
}

export function isPendingDeliveryStatusTransitionAllowedV1(
  from: PendingDeliveryStatusV1,
  to: PendingDeliveryStatusTransitionTargetV1,
): boolean {
  if (to.status === 'resolved') {
    if (to.reason === 'provider_accepted') {
      return from.status === 'delivering' || from.status === 'external_handoff' || from.status === 'blocked';
    }
    if (to.reason === 'manual_handled') {
      return from.status === 'delivering' || from.status === 'external_handoff' || from.status === 'blocked';
    }
    return from.status === 'queued';
  }

  if (from.status === to.status) {
    return true;
  }

  if (from.status === 'queued') {
    return to.status === 'delivering' || to.status === 'blocked' || to.status === 'discarded';
  }

  if (from.status === 'delivering') {
    return to.status === 'blocked';
  }

  if (from.status === 'external_handoff') {
    return to.status === 'blocked';
  }

  if (from.status === 'blocked') {
    return to.status === 'queued' || to.status === 'discarded';
  }

  return to.status === 'queued';
}

export type PendingClaimCustody = Readonly<{
  custodyLocalIds?: readonly string[];
  acceptedCustodyLocalIds?: readonly string[];
}>;

export const PendingClaimCustodySchema = lazySchema(() => z.object({
  custodyLocalIds: z.array(PendingLocalIdSchema).optional(),
  acceptedCustodyLocalIds: z.array(PendingLocalIdSchema).optional(),
}).refine(({ custodyLocalIds, acceptedCustodyLocalIds }) => {
  if (!acceptedCustodyLocalIds?.length) return true;
  const held = new Set(custodyLocalIds);
  return acceptedCustodyLocalIds.every(localId => held.has(localId));
}, { path: ['acceptedCustodyLocalIds'], message: 'Accepted localIds must be held by the claiming publisher' }));

export type PendingCustodyDeliveryStatus = Readonly<{
  localId: string;
  deliveryStatus: PendingDeliveryStatusV1;
}>;

/** An omitted or malformed reply cannot establish that a held row is absent. */
export function readPendingCustodyDeliveryStatuses(
  value: unknown,
  requestedLocalIds: readonly string[] | undefined,
): PendingCustodyDeliveryStatus[] | undefined {
  if (!requestedLocalIds || !Array.isArray(value)) return undefined;
  const remaining = new Set(requestedLocalIds);
  const statuses: PendingCustodyDeliveryStatus[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const record = entry as Record<string, unknown>;
    const localId = readPendingLocalId(record.localId);
    const deliveryStatus = parsePendingDeliveryStatusV1(record.deliveryStatus);
    if (localId === null || !remaining.delete(localId) || !deliveryStatus) return undefined;
    statuses.push({ localId, deliveryStatus });
  }
  return statuses;
}
