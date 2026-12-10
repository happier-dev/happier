import { isDeepStrictEqual } from 'node:util';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { isFilesystemPathAbsolute } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { z } from 'zod/mini';
import { PluginAgentExternalSessionLinkDataSchema } from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';

import { readProtectedLocalStateFile, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';

const timestamp = z.number().check(z.nonnegative());
const recordSchema = z.strictObject({
    agentId: z.string(),
    sourceKey: z.string(),
    remoteSessionId: z.string(),
    activityMs: timestamp,
    keptMs: timestamp,
    touchedMtimeMs: z.nullable(timestamp),
    noticeAtMs: z.optional(z.nullable(timestamp)),
    linkData: z.optional(PluginAgentExternalSessionLinkDataSchema),
    paths: z.optional(z.array(z.string().check(z.refine(isFilesystemPathAbsolute)))),
});
const fileSchema = z.strictObject({ v: z.literal(1), records: z.array(recordSchema) });
export type KeptSession = z.infer<typeof recordSchema>;

export function keptSessionKey(ref: Pick<KeptSession, 'agentId' | 'sourceKey' | 'remoteSessionId'>): string {
    return JSON.stringify([normalizeBundledAgentRoutingId(ref.agentId), ref.sourceKey, ref.remoteSessionId]);
}

export function readKeptSessionActivity(record: KeptSession, observedAtMs: number): number | null {
    const retained = record.touchedMtimeMs === null
        ? observedAtMs <= record.keptMs
        : observedAtMs === record.touchedMtimeMs;
    return retained ? record.activityMs : null;
}

export function createKeptSessionsStore(deps: Readonly<{
    filename: string;
    initialDueAtMs?: number | null;
    publishDueAtMs(dueAtMs: number | null): void | Promise<void>;
    onPublicationFailure?(): void;
}>) {
    let pending = Promise.resolve<unknown>(undefined);
    let dueAtMs = deps.initialDueAtMs;

    async function read(): Promise<readonly KeptSession[]> {
        try {
            const raw = await readProtectedLocalStateFile(deps.filename);
            return fileSchema.parse(JSON.parse(raw)).records;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
    }

    function change<T>(operation: (records: readonly KeptSession[]) => Promise<Readonly<{
        records: readonly KeptSession[];
        dueAtMs: number | null;
        value: T;
    }>>): Promise<T> {
        const changed = pending.then(async () => {
            const previous = await read();
            const next = await operation(previous);
            if (!isDeepStrictEqual(previous, next.records)) {
                const stored = fileSchema.parse({ v: 1, records: next.records });
                await writeProtectedLocalStateFileAtomic(deps.filename, JSON.stringify(stored), { authority: 'owned' });
            }
            if (next.dueAtMs !== dueAtMs) {
                try {
                    await deps.publishDueAtMs(next.dueAtMs);
                    dueAtMs = next.dueAtMs;
                } catch {
                    deps.onPublicationFailure?.();
                }
            }
            return next.value;
        });
        pending = changed.catch(() => {});
        return changed;
    }

    return { read, change, dueAtMs: () => dueAtMs ?? null };
}
