import type { PluginUiResourceProjection } from '@happier-dev/plugin-ui';

import type { TriageReadSourceSessionLinksResultV1 } from '../actions/sessionLinksProtocol.js';
import { entryReferenceComponents } from '../corpus/identity/components.js';
import { decodeTriageSessionLinksResource } from './sessionLinksResource.js';

function sameProjectedValue(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
        return false;
    }
    if (Array.isArray(left)) {
        if (!Array.isArray(right) || left.length !== right.length) return false;
        for (let index = 0; index < left.length; index += 1) {
            if (!sameProjectedValue(left[index], right[index])) return false;
        }
        return true;
    }
    if (Array.isArray(right)) return false;
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    let leftDefinedCount = 0;
    for (let index = 0; index < leftKeys.length; index += 1) {
        const key = leftKeys[index]!;
        const leftValue = leftRecord[key];
        if (leftValue === undefined) continue;
        leftDefinedCount += 1;
        if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
        if (!sameProjectedValue(leftValue, rightRecord[key])) return false;
    }
    let rightDefinedCount = 0;
    for (let index = 0; index < rightKeys.length; index += 1) {
        if (rightRecord[rightKeys[index]!] !== undefined) rightDefinedCount += 1;
    }
    return leftDefinedCount === rightDefinedCount;
}

function encodeKeyParts(parts: readonly (string | undefined)[]): string {
    let out = '';
    for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        out += part === undefined ? '-|' : `${part.length}:${part}|`;
    }
    return out;
}

function retainRows<T>(rows: readonly T[], previous: readonly T[] | undefined, key: (row: T) => string): readonly T[] {
    if (previous === undefined) return rows;
    const baseline = new Map<string, T>();
    for (let index = 0; index < previous.length; index += 1) {
        const row = previous[index]!;
        baseline.set(key(row), row);
    }
    const retained = rows.map(row => {
        const prior = baseline.get(key(row));
        return prior !== undefined && sameProjectedValue(prior, row) ? prior : row;
    });
    return retained.length === previous.length && retained.every((row, index) => row === previous[index]) ? previous : retained;
}

type SessionLink = TriageReadSourceSessionLinksResultV1['links'][number];
const entryRefKey = (entryRef: SessionLink['entryRef']) => encodeKeyParts(entryReferenceComponents(entryRef));
const relationKey = (link: SessionLink) => `${entryRefKey(link.entryRef)}${link.sessionId.length}:${link.sessionId}`;
const laneKey = (source: SessionLink['entryRef']['source'], instanceId?: string) => encodeKeyParts([source.pluginId, source.localId, instanceId]);

/** A failed slice cannot replace its last answer with absence. Missing lanes,
 * unlike failed lanes, have retired from this Resource's current source scope. */
function retainFailedLinks(result: TriageReadSourceSessionLinksResultV1, previous: TriageReadSourceSessionLinksResultV1 | undefined): readonly SessionLink[] {
    if (previous === undefined || previous.links.length === 0) return result.links;
    const failedKinds = new Map<string, Set<string>>();
    const unknownKinds = new Set<string>();
    const unavailableEntries = new Map<string, Set<string>>();
    for (const lane of result.lanes ?? []) {
        if (lane.health.kind === 'complete') continue;
        // An unqualified relationship can have been observed through any of
        // this source's configured instances. Preserve it while one is unreadable.
        for (const key of [laneKey(lane.source, lane.sourceInstanceId), laneKey(lane.source)]) {
            if (lane.health.kind === 'partial') {
                const entries = unavailableEntries.get(key) ?? new Set<string>();
                for (const entry of lane.health.unavailableRefs) entries.add(entryRefKey(entry));
                unavailableEntries.set(key, entries);
            } else if (lane.kindIds === undefined) unknownKinds.add(key);
            else {
                const kinds = failedKinds.get(key) ?? new Set<string>();
                for (const kind of lane.kindIds) kinds.add(kind);
                failedKinds.set(key, kinds);
            }
        }
    }
    const present = new Set(result.links.map(relationKey));
    const retained = previous.links.filter(link => {
        if (present.has(relationKey(link))) return false;
        // A prior producer omitted coverage entirely. It establishes neither
        // removal nor source retirement; the existing seam marks it incomplete.
        if (result.lanes === undefined) return true;
        const key = laneKey(link.entryRef.source, link.sourceInstanceId);
        return unknownKinds.has(key) || failedKinds.get(key)?.has(link.entryRef.kindId) === true
            || unavailableEntries.get(key)?.has(entryRefKey(link.entryRef)) === true;
    });
    return retained.length === 0 ? result.links : [...result.links, ...retained];
}

/** One store-owned decode and keyed baseline for every mounted relation consumer. */
export const TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1: PluginUiResourceProjection<ReturnType<typeof decodeTriageSessionLinksResource>> = {
    decode(content, previous) {
        const result = decodeTriageSessionLinksResource(content.bytes);
        const links = retainRows(retainFailedLinks(result, previous), previous?.links, link => encodeKeyParts([
            ...entryReferenceComponents(link.entryRef), link.sessionId, link.sourceInstanceId,
        ]));
        const lanes = result.lanes === undefined ? undefined : retainRows(result.lanes, previous?.lanes, lane => encodeKeyParts([
            lane.source.pluginId, lane.source.localId, lane.sourceInstanceId,
            ...(lane.kindIds === undefined ? [undefined] : [String(lane.kindIds.length), ...lane.kindIds]),
        ]));
        const configureSources = result.configureSources === undefined ? undefined
            : retainRows(result.configureSources, previous?.configureSources,
                offer => encodeKeyParts([offer.destination.pluginId, offer.destination.localId]));
        const channels = sameProjectedValue(result.channels, previous?.channels) ? previous?.channels : result.channels;
        const sourceReadError = sameProjectedValue(result.sourceReadError, previous?.sourceReadError)
            ? previous?.sourceReadError : result.sourceReadError;
        if (previous !== undefined && result.kind === previous.kind && result.nextCursor === previous.nextCursor && channels === previous.channels
            && sourceReadError === previous.sourceReadError
            && links === previous.links && lanes === previous.lanes && configureSources === previous.configureSources) return previous;
        return { ...result, links, ...(channels === undefined ? {} : { channels }), ...(lanes === undefined ? {} : { lanes }),
            ...(sourceReadError === undefined ? {} : { sourceReadError }),
            ...(configureSources === undefined ? {} : { configureSources }) };
    },
};
