import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

import {
    readExternalSessionFollowPolicyV1,
    resolveLinkedExternalSessionMetadataV1,
} from '@happier-dev/protocol/sessions/external/linked-metadata';

import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';

const InventoryV1Schema = z.object({
    v: z.literal(1),
    bootstrapComplete: z.boolean(),
    identityBackfillComplete: z.literal(true).optional(),
    sessionIds: z.array(z.string().min(1)),
});
type InventoryV1 = z.infer<typeof InventoryV1Schema>;

export function readOptedInExternalSessionLink(metadata: unknown) {
    const resolved = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
    if (!resolved.ok) return resolved.error === 'linked_session_not_found' ? null : undefined;
    const link = resolved.linkedSession;
    return readExternalSessionFollowPolicyV1(link.followPolicyV1, 'stored')?.policy === 'background_follow'
        ? link
        : null;
}

function readInventory(path: string): InventoryV1 {
    try {
        return InventoryV1Schema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return { v: 1, bootstrapComplete: false, sessionIds: [] };
    }
}

const bootstrapListeners = new Set<(path: string, sessionIds: readonly string[]) => void>();

export function subscribeExternalSessionFollowInventoryBootstrap(listener: (path: string, sessionIds: readonly string[]) => void) {
    bootstrapListeners.add(listener);
    return () => { bootstrapListeners.delete(listener); };
}

export function createExternalSessionFollowInventory(path: string) {
    let state: InventoryV1 | undefined;
    const read = () => state ??= readInventory(path);
    const pendingWrites = new Map<string, Promise<void>>();
    const update = (next: InventoryV1) => {
        writeJsonAtomicSync(path, next);
        state = next;
    };
    const setCandidate = (sessionId: string, enabled: boolean) => {
        const current = read();
        if (current.sessionIds.includes(sessionId) === enabled) return;
        update({
            ...current,
            sessionIds: enabled
                ? [...current.sessionIds, sessionId]
                : current.sessionIds.filter((id) => id !== sessionId),
        });
    };

    return {
        path,
        isBootstrapComplete: () => read().bootstrapComplete,
        isIdentityBackfillComplete: () => read().identityBackfillComplete === true,
        completeIdentityBackfill() {
            const current = read();
            if (!current.identityBackfillComplete) update({ ...current, identityBackfillComplete: true });
        },
        completeBootstrap(sessionIds: readonly string[]) {
            const current = read();
            if (current.bootstrapComplete) return;
            update({
                ...current,
                bootstrapComplete: true,
                sessionIds: [...new Set([...current.sessionIds, ...sessionIds])],
            });
            const restored = sessionIds.filter(id => !current.sessionIds.includes(id));
            if (restored.length) for (const listener of bootstrapListeners) listener(path, restored);
        },
        capture() {
            const snapshot = read();
            const canPrune = pendingWrites.size === 0;
            return {
                sessionIds: snapshot.sessionIds,
                prune(sessionIds: ReadonlySet<string>) {
                    if (!sessionIds.size || !canPrune || pendingWrites.size > 0 || read() !== snapshot) return;
                    update({
                        ...snapshot,
                        sessionIds: snapshot.sessionIds.filter((id) => !sessionIds.has(id)),
                    });
                },
            };
        },
        async writePolicy(
            sessionId: string,
            enabled: boolean,
            write: () => Promise<void>,
            reportCleanupError: (error: unknown) => void,
        ) {
            const operation = (pendingWrites.get(sessionId) ?? Promise.resolve()).then(async () => {
                // Stage before the durable policy write. An interrupted enable
                // leaves a candidate which exact restoration can safely disprove.
                if (enabled) setCandidate(sessionId, true);
                await write();
                if (!enabled) {
                    try {
                        setCandidate(sessionId, false);
                    } catch (error) {
                        reportCleanupError(error);
                    }
                }
            });
            const tail = operation.catch(() => undefined);
            pendingWrites.set(sessionId, tail);
            try {
                await operation;
            } finally {
                // An exact read admitted before this write cannot prune its result,
                // even when an enable reused an already staged id.
                if (state) state = { ...state };
                if (pendingWrites.get(sessionId) === tail) pendingWrites.delete(sessionId);
            }
        },
    };
}

const inventories = new Map<string, ReturnType<typeof createExternalSessionFollowInventory>>();

export function getExternalSessionFollowInventory(credentials: StoredCredentials, machineId: string) {
    const key = createHash('sha256')
        .update(JSON.stringify([resolveAccountSettingsScopeKey(credentials), machineId]))
        .digest('hex');
    const path = join(configuration.activeServerDir, 'external-session-follow', `${key}.json`);
    const existing = inventories.get(path);
    if (existing) return existing;
    const inventory = createExternalSessionFollowInventory(path);
    inventories.set(path, inventory);
    return inventory;
}
