import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { z } from '../../zodRuntimePolicy.js';
import type { PortableAccountSettingBindingV1 } from './accountSettingBindings.js';

const columnId = z.string().check(z.trim(), z.minLength(1));
const completePreferences = z.strictObject({
    orderedIds: z.array(columnId),
    placements: z.record(columnId, z.enum(['pinned', 'hidden'])),
});

export const CollectionColumnPreferencesSchema = z.union([
    completePreferences,
    z.pipe(z.strictObject({}), z.transform((): z.infer<typeof completePreferences> => ({ orderedIds: [], placements: {} }))),
]);

const intent = z.strictObject({
    collectionId: z.string().check(z.minLength(1)),
    preferences: z.nullable(CollectionColumnPreferencesSchema),
});

/** Apply one admitted column edit to the latest Account settings. */
export const collectionColumnsStorageBinding: PortableAccountSettingBindingV1 = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: settings => settings.collectionColumnPreferencesV1,
    parse: value => {
        const parsed = intent.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => {
        const { collectionId, preferences } = value as z.infer<typeof intent>;
        const current = settings.collectionColumnPreferencesV1;
        const previous = current[collectionId];
        if (preferences === null ? previous === undefined : sameStrictJsonValue(previous, preferences)) return {};
        const next = { ...current };
        if (preferences === null) delete next[collectionId];
        else next[collectionId] = preferences;
        return { collectionColumnPreferencesV1: next };
    },
};
