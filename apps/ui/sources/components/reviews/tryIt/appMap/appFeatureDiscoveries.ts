import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { AppFeatureDiscoveryV1Schema, type AppFeatureDiscoveryV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type AppFeatureUpdate = Readonly<{ seq: number; discovery: AppFeatureDiscoveryV1 }>;

export type AppFeatureDiscoveryRead =
    | Readonly<{ ok: true; items: readonly AppFeatureUpdate[] }>
    | Readonly<{ ok: false; errorCode: string; errorMessage: string }>;

/** Project committed agent events from the authorized Session feed. */
export function readAppFeatureUpdate(event: unknown, seq: number | undefined): AppFeatureUpdate | null {
    if (seq === undefined) return null;
    const record = readRecord(event);
    if (record.type !== 'worker-report' || record.appFeature === undefined) return null;
    const parsed = AppFeatureDiscoveryV1Schema.safeParse(record.appFeature);
    return parsed.success ? { seq, discovery: parsed.data } : null;
}

/** All items belong to one tester Session. A replay of an older row cannot replace its later correction. */
export function mergeAppFeatureDiscoveries(previous: readonly AppFeatureUpdate[], next: readonly AppFeatureUpdate[]): AppFeatureUpdate[] {
    const byName = new Map<string, AppFeatureUpdate>();
    for (const entries of [previous, next]) for (const item of entries) {
        const name = item.discovery.page.name;
        const known = byName.get(name);
        if (!known || item.seq > known.seq) byName.set(name, item);
    }
    return [...byName.values()].sort((a, b) => a.seq - b.seq);
}

/** Open the committed discoveries on the Session's Home, under the active Account's current Session grants. */
export async function readAppFeatureDiscoveries(
    scope: ServerAccountScope,
    input: Readonly<{ sessionId: string; afterSeq?: number; signal?: AbortSignal }>,
): Promise<AppFeatureDiscoveryRead> {
    const items: AppFeatureUpdate[] = [];
    let cursor = input.afterSeq === undefined ? null : String(input.afterSeq);
    do {
        const page = await readSessionTranscriptForAction({
            sessionId: input.sessionId, direction: 'after', roles: [], includeEvents: true, includeRaw: true,
            signal: input.signal, ...(cursor === null ? {} : { cursor }),
        }, scope, { passive: true });
        if (!page.ok) return page;
        for (const { seq, raw } of page.items) {
            const row = readRecord(raw);
            const content = readRecord(row.content);
            if (row.role !== 'agent' || content.type !== 'event') continue;
            const update = readAppFeatureUpdate(content.data, seq);
            if (update) items.push(update);
        }
        cursor = page.hasMore ? page.nextCursor : null;
    } while (cursor !== null);
    return { ok: true, items: mergeAppFeatureDiscoveries([], items) };
}
