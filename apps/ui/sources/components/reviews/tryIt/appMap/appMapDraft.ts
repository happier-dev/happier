import { AppFeaturePageV1Schema } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { AppFeaturePictureChoiceV1Schema, type AppFeatureDiscoveryV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { z } from 'zod/mini';

import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';

export type AppFeaturePictureChoice = NonNullable<AppFeatureDiscoveryV1['picture']>;

const name = AppFeaturePageV1Schema.shape.name;
const editsSchema = z.array(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('rename'), name, title: z.string() }),
    z.strictObject({ kind: z.literal('group'), name, group: z.nullable(z.string()) }),
    z.strictObject({ kind: z.literal('order'), name, order: z.number() }),
    z.strictObject({ kind: z.literal('join'), name, from: name }),
    z.strictObject({ kind: z.literal('separate'), name }),
    z.strictObject({ kind: z.literal('take_out'), name }),
    z.strictObject({ kind: z.literal('picture'), name, cover: z.nullable(AppFeaturePictureChoiceV1Schema) }),
    z.strictObject({ kind: z.literal('undo') }),
]));

export type AppMapEdit = z.infer<typeof editsSchema>[number];

function storageKey(scope: ServerAccountScope, reviewId: string): string {
    return serverAccountScopedStorageKey(`app-map-edits:v1:${encodeURIComponent(reviewId)}`, scope);
}

/** A detached Review has no Session draft. Keep only the person's edits in existing device storage. */
export function readAppMapDraft(scope: ServerAccountScope, reviewId: string): AppMapEdit[] {
    const saved = getPersistenceStorage().getString(storageKey(scope, reviewId));
    if (saved === undefined) return [];
    return z.parse(editsSchema, JSON.parse(saved));
}

export function writeAppMapDraft(scope: ServerAccountScope, reviewId: string, edits: readonly AppMapEdit[]): void {
    const storage = getPersistenceStorage();
    const key = storageKey(scope, reviewId);
    if (edits.length === 0) storage.delete(key);
    else storage.set(key, JSON.stringify(z.parse(editsSchema, edits)));
}
