import {
    PET_COMPANION_ACTIVITY_PRIORITY,
} from './petCompanionActivityConstants';
import type {
    PetCompanionActivityModel,
    PetCompanionActivityStatus,
    PetCompanionTrayItem,
} from './petCompanionActivityTypes';

export type ExternalPetPresentationKind =
    | 'started'
    | 'resumed'
    | 'waiting'
    | 'unconfirmed'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'tracking-ended';

export type ExternalPetSessionDisplayInput = Readonly<{
    machineId?: string | null;
    sourceId: string;
    sourceName: string;
    sourceColor?: string | null;
    sessionId: string;
    nativeSessionId?: string | null;
    runId: string;
    sequence: number;
    updatedAtMs: number;
    presentation: ExternalPetPresentationKind;
    title: string;
    subtitle?: string | null;
    unread?: boolean;
    archived?: boolean;
}>;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function normalizePetSourceColor(value: unknown): string | null {
    return typeof value === 'string' && HEX_COLOR.test(value) ? value : null;
}

export function mapExternalPresentationToTrayStatus(
    presentation: ExternalPetPresentationKind,
): Exclude<PetCompanionActivityStatus, 'idle'> | null {
    switch (presentation) {
        case 'started':
        case 'resumed':
            return 'running';
        case 'waiting':
        case 'unconfirmed':
            return 'waiting';
        case 'completed':
            return 'review';
        case 'failed':
        case 'cancelled':
            return 'failed';
        case 'tracking-ended':
            return null;
    }
}

export function buildExternalPetTrayItem(
    input: ExternalPetSessionDisplayInput,
): PetCompanionTrayItem | null {
    if (input.archived === true) return null;
    const status = mapExternalPresentationToTrayStatus(input.presentation);
    if (!status) return null;
    const waiting = status === 'waiting';
    const sequence = Number.isSafeInteger(input.sequence) && input.sequence > 0 ? input.sequence : 1;
    const dismissKey = [
        'external',
        input.machineId ?? '',
        input.sourceId,
        input.sessionId,
        input.runId,
        status,
        String(sequence),
    ].join(':');
    return {
        id: dismissKey,
        dismissKey,
        sessionId: input.sessionId,
        status,
        priority: PET_COMPANION_ACTIVITY_PRIORITY[status],
        title: input.title,
        subtitle: input.subtitle ?? null,
        activityAtMs: Number.isFinite(input.updatedAtMs) ? input.updatedAtMs : null,
        expiresAtMs: null,
        actions: {
            open: true,
            dismiss: true,
            quickReply: false,
        },
        origin: 'external',
        machineId: input.machineId ?? null,
        sourceId: input.sourceId,
        sourceName: input.sourceName,
        nativeSessionId: input.nativeSessionId ?? input.sessionId,
        runId: input.runId,
        sourceColor: normalizePetSourceColor(input.sourceColor),
        unread: input.unread === true,
        waiting,
    };
}

export function buildExternalPetTrayItems(
    inputs: readonly ExternalPetSessionDisplayInput[],
): PetCompanionTrayItem[] {
    return inputs
        .map((input) => buildExternalPetTrayItem(input))
        .filter((item): item is PetCompanionTrayItem => item !== null);
}

function resolveIdentityKey(item: PetCompanionTrayItem): string {
    const machineId = item.machineId ?? '';
    if (item.sourceId && item.nativeSessionId) {
        return JSON.stringify([
            machineId,
            item.sourceId,
            item.nativeSessionId,
            item.runId ?? '',
        ]);
    }
    return JSON.stringify([
        machineId,
        item.origin ?? 'managed',
        item.sessionId,
        item.runId ?? '',
    ]);
}

function compareTrayItems(a: PetCompanionTrayItem, b: PetCompanionTrayItem): number {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const aActivity = a.activityAtMs ?? Number.NEGATIVE_INFINITY;
    const bActivity = b.activityAtMs ?? Number.NEGATIVE_INFINITY;
    if (aActivity !== bActivity) return bActivity - aActivity;
    return a.sessionId.localeCompare(b.sessionId);
}

function pickPreferredItem(a: PetCompanionTrayItem, b: PetCompanionTrayItem): PetCompanionTrayItem {
    const aManaged = (a.origin ?? 'managed') === 'managed';
    const bManaged = (b.origin ?? 'managed') === 'managed';
    if (aManaged !== bManaged) return aManaged ? a : b;
    return compareTrayItems(a, b) <= 0 ? a : b;
}

/**
 * Merge managed Happier activity with external read-only source activity.
 * Deduplication uses machine + source + native session + run identity only;
 * titles are never used to merge items. Managed native execution wins conflicts.
 */
export function mergeUnifiedPetCompanionActivityModel(input: Readonly<{
    managedItems: readonly PetCompanionTrayItem[];
    externalItems: readonly PetCompanionTrayItem[];
    dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
    fallbackSessionId?: string | null;
}>): PetCompanionActivityModel {
    const dismissed = input.dismissedTrayItemKeys
        ? input.dismissedTrayItemKeys instanceof Set
            ? input.dismissedTrayItemKeys
            : new Set(input.dismissedTrayItemKeys)
        : new Set<string>();
    const byIdentity = new Map<string, PetCompanionTrayItem>();
    for (const item of [...input.managedItems, ...input.externalItems]) {
        const normalized: PetCompanionTrayItem = item.origin
            ? item
            : { ...item, origin: 'managed' };
        if (dismissed.has(normalized.dismissKey)) continue;
        const key = resolveIdentityKey(normalized);
        const existing = byIdentity.get(key);
        byIdentity.set(key, existing ? pickPreferredItem(existing, normalized) : normalized);
    }
    const trayItems = [...byIdentity.values()].sort(compareTrayItems);
    const primary = trayItems[0] ?? null;
    if (primary) {
        return {
            state: primary.status,
            reason: primary.status,
            sessionId: primary.sessionId,
            trayItems,
        };
    }
    return {
        state: 'idle',
        reason: 'idle',
        sessionId: input.fallbackSessionId ?? null,
        trayItems,
    };
}
