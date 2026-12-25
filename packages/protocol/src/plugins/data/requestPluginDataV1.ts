import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginIdSchema } from '../pluginId.js';
import { PluginAccountStorageEntryV1Schema, type PluginAccountStorageEntryV1 } from './accountKvV1.js';
import { PluginAccountStorageLogicalKeyV1Schema } from './accountKvValueV1.js';

/**
 * What a plugin saved in the Account of the person who asks, for a computer that doesn't hold their encryption key.
 * Their own App opens it and sends it inside the sealed request. `null`: they saved nothing under that key.
 */
export const RequestPluginDataV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  kv: z.array(z.strictObject({ key: PluginAccountStorageLogicalKeyV1Schema, entry: z.nullable(PluginAccountStorageEntryV1Schema) })),
}));
export type RequestPluginDataV1 = z.infer<typeof RequestPluginDataV1Schema>;

/** What a plugin's App-side Action names for one request (`execution.requestDataFor`). The App reads exactly this. */
export const RequestPluginDataNamesV1Schema = lazyZodSchema(() => z.strictObject({
  kv: z.array(PluginAccountStorageLogicalKeyV1Schema),
}));
export type RequestPluginDataNamesV1 = z.infer<typeof RequestPluginDataNamesV1Schema>;

/** What the plugin changed of it there. The App saves it, unless `sentVersion` is no longer the one the person has. */
export const RequestPluginChangesV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  kv: z.array(z.strictObject({ key: PluginAccountStorageLogicalKeyV1Schema,
    sentVersion: z.nullable(z.number().check(z.int(), z.nonnegative())), entry: PluginAccountStorageEntryV1Schema })),
}));
export type RequestPluginChangesV1 = z.infer<typeof RequestPluginChangesV1Schema>;

const changedEntries = new WeakMap<RequestPluginDataV1, Map<string, PluginAccountStorageEntryV1>>();

/** The keys that came along, with what this request already changed. */
export function readRequestPluginKvV1(sent: RequestPluginDataV1): ReadonlyMap<string, PluginAccountStorageEntryV1 | null> {
  const changed = changedEntries.get(sent);
  return new Map(sent.kv.map(({ key, entry }) => [key, changed?.get(key) ?? entry]));
}

export function changeRequestPluginKvV1(sent: RequestPluginDataV1, key: string, entry: PluginAccountStorageEntryV1): void {
  let changed = changedEntries.get(sent);
  if (!changed) changedEntries.set(sent, changed = new Map());
  changed.set(key, entry);
}

/** For the sealed answer; also when the Action failed after a change. */
export function readRequestPluginChangesV1(sent: readonly RequestPluginDataV1[]): RequestPluginChangesV1[] {
  return sent.flatMap(data => {
    const changed = changedEntries.get(data);
    return changed ? [{ pluginId: data.pluginId, kv: data.kv.flatMap(({ key, entry }) => {
      const next = changed.get(key);
      return next ? [{ key, sentVersion: entry?.version ?? null, entry: next }] : [];
    }) }] : [];
  });
}
