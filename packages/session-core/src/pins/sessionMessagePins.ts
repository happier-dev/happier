import { normalizeSessionMessagePinLabel } from "./sessionMessagePinDisplay.js";
import { parseStableSessionMessageRouteId } from "../messages/messageRouteIds.js";
import {
    buildSessionMessagePinFallbackIdentity,
    buildSessionMessagePinIdentity,
    normalizeSessionMessagePinRouteMessageId,
    normalizeSessionMessagePinRole,
    normalizeSessionMessagePinSeq,
    normalizeSessionMessagePinSessionId,
    normalizeSessionMessagePinTranscriptBlockIndex,
    sessionMessagePinFallbackIdentityKey,
    sessionMessagePinIdentityKey,
    sessionMessagePinRowsMatch,
    type SessionMessagePinIdentity,
    type SessionMessagePinRole,
} from "./sessionMessagePinIdentity.js";

export type PersistedSessionMessagePinV1 = Readonly<{
    version: 1;
    sessionId: string;
    seq: number;
    transcriptBlockIndex: number | null;
    routeMessageId: string | null;
    role: SessionMessagePinRole;
    pinnedAtMs: number;
    label: string | null;
}>;

export type SessionMessagePinRouteHydrationFact = Readonly<{
    seq: number | null | undefined;
    transcriptBlockIndex: number | null | undefined;
    routeMessageId: string | null | undefined;
    previousRouteMessageIds?: readonly string[];
    role: SessionMessagePinRole | string | null | undefined;
}>;

function readFiniteNonNegativeNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function routeRank(routeMessageId: string | null): number {
    const parsed = parseStableSessionMessageRouteId(routeMessageId);
    if (parsed?.kind === 'server') return 3;
    if (parsed?.kind === 'tool') return 2;
    if (parsed?.kind === 'local') return 1;
    return 0;
}

function comparePinsForOrder(a: PersistedSessionMessagePinV1, b: PersistedSessionMessagePinV1): number {
    if (a.seq !== b.seq) return a.seq - b.seq;
    const aBlock = a.transcriptBlockIndex ?? Number.MAX_SAFE_INTEGER;
    const bBlock = b.transcriptBlockIndex ?? Number.MAX_SAFE_INTEGER;
    if (aBlock !== bBlock) return aBlock - bBlock;
    if (a.pinnedAtMs !== b.pinnedAtMs) return a.pinnedAtMs - b.pinnedAtMs;
    const aIdentity = buildSessionMessagePinIdentity(a);
    const bIdentity = buildSessionMessagePinIdentity(b);
    return (aIdentity ? sessionMessagePinIdentityKey(aIdentity) : '').localeCompare(
        bIdentity ? sessionMessagePinIdentityKey(bIdentity) : '',
    );
}

function pinsAreSameTarget(a: PersistedSessionMessagePinV1, b: PersistedSessionMessagePinV1): boolean {
    return sessionMessagePinRowsMatch(a, b);
}

function pinMatchesIdentity(pin: PersistedSessionMessagePinV1, identity: SessionMessagePinIdentity): boolean {
    const pinIdentity = buildSessionMessagePinIdentity(pin);
    if (pinIdentity && sessionMessagePinIdentityKey(pinIdentity) === sessionMessagePinIdentityKey(identity)) {
        return true;
    }
    if (identity.kind !== 'fallback') return false;
    const fallback = buildSessionMessagePinFallbackIdentity(pin);
    return Boolean(fallback && sessionMessagePinFallbackIdentityKey(fallback) === sessionMessagePinFallbackIdentityKey(identity));
}

function mergePinMetadata(
    existing: PersistedSessionMessagePinV1,
    incoming: PersistedSessionMessagePinV1,
): PersistedSessionMessagePinV1 {
    const existingRouteRank = routeRank(existing.routeMessageId);
    const incomingRouteRank = routeRank(incoming.routeMessageId);
    const nextRouteMessageId = incomingRouteRank > existingRouteRank
        ? incoming.routeMessageId
        : existing.routeMessageId;
    const nextTranscriptBlockIndex = existing.transcriptBlockIndex ?? incoming.transcriptBlockIndex;
    const nextRole = existing.role === 'unknown' && incoming.role !== 'unknown' ? incoming.role : existing.role;

    if (
        nextRouteMessageId === existing.routeMessageId
        && nextTranscriptBlockIndex === existing.transcriptBlockIndex
        && nextRole === existing.role
    ) {
        return existing;
    }

    return {
        ...existing,
        routeMessageId: nextRouteMessageId,
        transcriptBlockIndex: nextTranscriptBlockIndex,
        role: nextRole,
    };
}

function persistedPinsEqual(a: PersistedSessionMessagePinV1, b: PersistedSessionMessagePinV1): boolean {
    return a.version === b.version
        && a.sessionId === b.sessionId
        && a.seq === b.seq
        && a.transcriptBlockIndex === b.transcriptBlockIndex
        && a.routeMessageId === b.routeMessageId
        && a.role === b.role
        && a.pinnedAtMs === b.pinnedAtMs
        && a.label === b.label;
}

type SessionMessagePinHydrationMatchKind = 'identity' | 'previous-route';

export function sanitizeSessionMessagePin(input: unknown): PersistedSessionMessagePinV1 | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const record = input as Record<string, unknown>;
    if (record.version !== 1) return null;
    const sessionId = normalizeSessionMessagePinSessionId(typeof record.sessionId === 'string' ? record.sessionId : null);
    const seq = normalizeSessionMessagePinSeq(typeof record.seq === 'number' ? record.seq : null);
    const pinnedAtMs = readFiniteNonNegativeNumber(record.pinnedAtMs);
    if (!sessionId || seq === null || pinnedAtMs === null) return null;
    return {
        version: 1,
        sessionId,
        seq,
        transcriptBlockIndex: normalizeSessionMessagePinTranscriptBlockIndex(
            typeof record.transcriptBlockIndex === 'number' ? record.transcriptBlockIndex : null,
        ),
        routeMessageId: normalizeSessionMessagePinRouteMessageId(
            typeof record.routeMessageId === 'string' ? record.routeMessageId : null,
        ),
        role: normalizeSessionMessagePinRole(typeof record.role === 'string' ? record.role : null),
        pinnedAtMs,
        label: normalizeSessionMessagePinLabel(record.label),
    };
}

export function addSessionMessagePin(
    pins: readonly PersistedSessionMessagePinV1[],
    pin: PersistedSessionMessagePinV1,
): readonly PersistedSessionMessagePinV1[] {
    const sanitizedPin = sanitizeSessionMessagePin(pin);
    if (!sanitizedPin) return pins;
    const incomingIdentity = buildSessionMessagePinIdentity(sanitizedPin);
    if (!incomingIdentity) return pins;

    const existingIndex = pins.findIndex((existingPin) => pinsAreSameTarget(existingPin, sanitizedPin));

    if (existingIndex >= 0) {
        const sanitizedExisting = sanitizeSessionMessagePin(pins[existingIndex]);
        if (!sanitizedExisting) {
            const next = pins.slice();
            next.splice(existingIndex, 1, sanitizedPin);
            return next.sort(comparePinsForOrder);
        }
        const merged = mergePinMetadata(sanitizedExisting, sanitizedPin);
        if (merged === sanitizedExisting) return pins;
        const next = pins.slice();
        next[existingIndex] = merged;
        return next.sort(comparePinsForOrder);
    }

    return [...pins, sanitizedPin].sort(comparePinsForOrder);
}

export function removeSessionMessagePin(
    pins: readonly PersistedSessionMessagePinV1[],
    identity: SessionMessagePinIdentity,
): readonly PersistedSessionMessagePinV1[] {
    const next = pins.filter((pin) => !pinMatchesIdentity(pin, identity));
    return next.length === pins.length ? pins : next;
}

export function toggleSessionMessagePin(
    pins: readonly PersistedSessionMessagePinV1[],
    pin: PersistedSessionMessagePinV1,
): readonly PersistedSessionMessagePinV1[] {
    const sanitizedPin = sanitizeSessionMessagePin(pin);
    if (!sanitizedPin) return pins;
    const identity = buildSessionMessagePinIdentity(sanitizedPin);
    if (!identity) return pins;
    const hasExistingTarget = pins.some((existing) => pinsAreSameTarget(existing, sanitizedPin));
    return hasExistingTarget
        ? pins.filter((existing) => !pinsAreSameTarget(existing, sanitizedPin))
        : addSessionMessagePin(pins, sanitizedPin);
}

export function reconcileSessionMessagePinRouteId(
    pin: PersistedSessionMessagePinV1,
    hydratedRouteMessageId: string | null | undefined,
): PersistedSessionMessagePinV1 {
    const routeMessageId = normalizeSessionMessagePinRouteMessageId(hydratedRouteMessageId);
    if (!routeMessageId || routeRank(routeMessageId) <= routeRank(pin.routeMessageId)) return pin;
    const sanitizedPin = sanitizeSessionMessagePin(pin);
    if (!sanitizedPin) return pin;
    return {
        ...sanitizedPin,
        routeMessageId,
    };
}

type IndexedHydrationFact = Readonly<{
    index: number;
    seq: number | null;
    routeMessageId: string;
    routeRank: number;
}>;

function blockRoleSuffix(blockIndex: number | null, role: SessionMessagePinRole): string {
    return `${blockIndex === null ? 'null' : blockIndex}|${role}`;
}

function appendIndexedFact(map: Map<string, IndexedHydrationFact[]>, key: string, fact: IndexedHydrationFact): void {
    const existing = map.get(key);
    if (existing) existing.push(fact);
    else map.set(key, [fact]);
}

function findNextUpgradingFact(
    candidates: readonly IndexedHydrationFact[] | undefined,
    minIndex: number,
    minRank: number,
): IndexedHydrationFact | null {
    if (!candidates) return null;
    for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (candidate.index >= minIndex && candidate.routeRank > minRank) {
            return candidate;
        }
    }
    return null;
}

export function reconcileSessionMessagePinRouteIds(
    pins: readonly PersistedSessionMessagePinV1[],
    hydrationFacts: readonly SessionMessagePinRouteHydrationFact[],
): readonly PersistedSessionMessagePinV1[] {
    if (pins.length === 0 || hydrationFacts.length === 0) return pins;

    // Pre-index hydration facts once in O(F) so each pin looks up matching facts in O(1)
    // instead of scanning all facts per pin in O(P * F).
    const byRouteKey = new Map<string, IndexedHydrationFact[]>();
    const byFallbackKey = new Map<string, IndexedHydrationFact[]>();
    const byPreviousRouteKey = new Map<string, IndexedHydrationFact[]>();

    for (let index = 0; index < hydrationFacts.length; index += 1) {
        const fact = hydrationFacts[index]!;
        const routeMessageId = normalizeSessionMessagePinRouteMessageId(fact.routeMessageId);
        if (!routeMessageId) continue;
        const rank = routeRank(routeMessageId);
        if (rank <= 0) continue;

        const seq = normalizeSessionMessagePinSeq(fact.seq);
        const blockIndex = normalizeSessionMessagePinTranscriptBlockIndex(fact.transcriptBlockIndex);
        const role = normalizeSessionMessagePinRole(fact.role);
        const suffix = blockRoleSuffix(blockIndex, role);
        const indexed: IndexedHydrationFact = { index, seq, routeMessageId, routeRank: rank };

        if (seq !== null) {
            appendIndexedFact(byRouteKey, `${routeMessageId}|${suffix}`, indexed);
            appendIndexedFact(byFallbackKey, `${seq}|${suffix}`, indexed);
        }

        const previousIds = fact.previousRouteMessageIds;
        if (previousIds && previousIds.length > 0) {
            for (let p = 0; p < previousIds.length; p += 1) {
                const prevRouteId = normalizeSessionMessagePinRouteMessageId(previousIds[p]);
                if (!prevRouteId) continue;
                appendIndexedFact(byPreviousRouteKey, `${prevRouteId}|${suffix}`, indexed);
            }
        }
    }

    let changed = false;
    const deduped: PersistedSessionMessagePinV1[] = [];
    const indexByIdentityKey = new Map<string, number>();
    const indexByFallbackKey = new Map<string, number>();

    for (const rawPin of pins) {
        const sanitizedPin = sanitizeSessionMessagePin(rawPin);
        if (!sanitizedPin) {
            changed = true;
            continue;
        }

        let nextPin = sanitizedPin;
        let currentRank = routeRank(nextPin.routeMessageId);
        let cursor = 0;
        const suffix = blockRoleSuffix(nextPin.transcriptBlockIndex, nextPin.role);

        // Route rank strictly increases (0 -> 1 -> 2 -> 3), so chaining terminates in <= 3 steps.
        while (currentRank < 3) {
            const routeHit = nextPin.routeMessageId
                ? findNextUpgradingFact(byRouteKey.get(`${nextPin.routeMessageId}|${suffix}`), cursor, currentRank)
                : null;
            const fallbackHit = findNextUpgradingFact(byFallbackKey.get(`${nextPin.seq}|${suffix}`), cursor, currentRank);
            const prevRouteHit = nextPin.routeMessageId
                ? findNextUpgradingFact(byPreviousRouteKey.get(`${nextPin.routeMessageId}|${suffix}`), cursor, currentRank)
                : null;

            let earliest: IndexedHydrationFact | null = null;
            let matchKind: SessionMessagePinHydrationMatchKind | null = null;
            if (routeHit) {
                earliest = routeHit;
                matchKind = 'identity';
            }
            if (fallbackHit && (!earliest || fallbackHit.index < earliest.index)) {
                earliest = fallbackHit;
                matchKind = 'identity';
            }
            if (prevRouteHit && (!earliest || prevRouteHit.index < earliest.index)) {
                earliest = prevRouteHit;
                matchKind = 'previous-route';
            }
            if (!earliest || !matchKind) break;

            const correctedSeq = matchKind === 'previous-route' ? earliest.seq : null;
            nextPin = {
                ...nextPin,
                seq: correctedSeq ?? nextPin.seq,
                routeMessageId: earliest.routeMessageId,
            };
            currentRank = earliest.routeRank;
            cursor = earliest.index + 1;
        }

        if (!persistedPinsEqual(rawPin, sanitizedPin) || !persistedPinsEqual(sanitizedPin, nextPin)) {
            changed = true;
        }

        const identity = buildSessionMessagePinIdentity(nextPin);
        const fallback = buildSessionMessagePinFallbackIdentity(nextPin);
        if (!identity || !fallback) continue;

        const idKey = sessionMessagePinIdentityKey(identity);
        const fbKey = sessionMessagePinFallbackIdentityKey(fallback);
        const idMatch = indexByIdentityKey.get(idKey);
        const fbMatch = indexByFallbackKey.get(fbKey);
        const existingIndex = idMatch !== undefined && fbMatch !== undefined
            ? Math.min(idMatch, fbMatch)
            : (idMatch ?? fbMatch);

        if (existingIndex !== undefined) {
            const existing = deduped[existingIndex]!;
            const merged = mergePinMetadata(existing, nextPin);
            if (merged !== existing) {
                deduped[existingIndex] = merged;
                changed = true;
                const mergedIdentity = buildSessionMessagePinIdentity(merged);
                if (mergedIdentity) {
                    const mergedIdKey = sessionMessagePinIdentityKey(mergedIdentity);
                    if (!indexByIdentityKey.has(mergedIdKey)) indexByIdentityKey.set(mergedIdKey, existingIndex);
                }
            }
        } else {
            const nextIndex = deduped.length;
            deduped.push(nextPin);
            if (!indexByIdentityKey.has(idKey)) indexByIdentityKey.set(idKey, nextIndex);
            if (!indexByFallbackKey.has(fbKey)) indexByFallbackKey.set(fbKey, nextIndex);
        }
    }

    if (!changed && deduped.length === pins.length) return pins;
    deduped.sort(comparePinsForOrder);
    return deduped;
}
