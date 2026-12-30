import { PluginCollectionLogicalQueryV1Schema } from './collectionQueryWireV1.js';
import { PluginCollectionOpaqueCursorV1Schema } from './collectionOpaqueCursorV1.js';
import { PluginCollectionContractRefV1Schema } from './collectionContractRefV1.js';
import { PluginCollectionSharingIdentityV1Schema, PluginCollectionSharingListRequestV1Schema } from './collectionSharingV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginIdSchema } from '../pluginId.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { ResourceCallerAccessV1Schema, ResourceTeamShareScopeV1Schema } from '../../teams/resourceGrantAccessV1.js';
import { PluginAccountStorageEntryV1Schema, type PluginAccountStorageEntryV1 } from './accountKvV1.js';
import { StrictJsonValueSchema, type JsonObject } from '../../json/strictJsonValue.js';
import { PluginAccountStorageLogicalKeyV1Schema } from './accountKvValueV1.js';
import { PluginCollectionPrivatePayloadV1Schema, PluginCollectionRevisionV1Schema } from './collectionRowV1.js';
import { PluginCollectionRowIdV1Schema } from './collectionUiQueryWireV1.js';

const ownRow = () => ({ collectionId: asProtocolZod(PluginContributionLocalIdSchema), rowId: PluginCollectionRowIdV1Schema });
const collectionIdentity = () => ({ pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema) });

export const RequestPluginCollectionQueryV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('query'), ...collectionIdentity(), query: PluginCollectionLogicalQueryV1Schema }),
  z.strictObject({ kind: z.literal('sharedWithMe'), ...collectionIdentity(), query: z.pick(
    PluginCollectionSharingListRequestV1Schema, { cursor: true, limit: true, sharedWithTeamId: true, query: true },
  ) }),
]));
export type RequestPluginCollectionQueryV1 = z.input<typeof RequestPluginCollectionQueryV1Schema>;

const collectionQueryRow = () => ({
    rowId: PluginCollectionRowIdV1Schema,
    revision: PluginCollectionRevisionV1Schema,
    value: PluginCollectionPrivatePayloadV1Schema,
    keyCopyNotAccountMade: z.optional(z.literal(true)),
});

export const RequestPluginCollectionQueryPageV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(z.strictObject(collectionQueryRow())),
  changeCursor: z.number().check(z.int(), z.nonnegative()),
  nextCursor: z.optional(asProtocolZod(PluginCollectionOpaqueCursorV1Schema)),
  writerContractRef: z.optional(PluginCollectionContractRefV1Schema),
}));

export const RequestPluginSharedCollectionPageV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(z.strictObject({
    ...collectionQueryRow(),
    ownerAccountId: z.string().check(z.minLength(1)),
    access: ResourceCallerAccessV1Schema,
    sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  })),
  changeCursor: z.optional(z.number().check(z.int(), z.nonnegative())),
  nextCursor: z.optional(z.string()),
  identities: z.optional(z.array(PluginCollectionSharingIdentityV1Schema)),
}));

const secretRef = z.string().check(z.minLength(1));
const requestRowValue: z.ZodMiniType<JsonObject> = PluginCollectionPrivatePayloadV1Schema;
/** With `ownerAccountId`: a row that somebody shared with the person. */
const readableRow = () => ({ ...ownRow(), ownerAccountId: z.optional(z.string().check(z.minLength(1))) });

/**
 * What a plugin saved in the Account of the person who asks, for a computer that doesn't hold their encryption key.
 * Their own App opens it and sends it inside the sealed request. `null`: they saved nothing there.
 */
export const RequestPluginDataV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  kv: z.array(z.strictObject({ key: PluginAccountStorageLogicalKeyV1Schema, entry: z.nullable(PluginAccountStorageEntryV1Schema) })),
  /** App-backed reads admitted for this invocation. */
  queries: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
  rows: z.optional(z.array(z.strictObject({ ...readableRow(), entry: z.nullable(z.strictObject({
    revision: PluginCollectionRevisionV1Schema, value: requestRowValue,
    /** What the owner lets the person do with a shared row. */
    access: z.optional(ResourceCallerAccessV1Schema),
  })) }))),
  /** Saved Secrets this request uses, by reference. `refused`: the App did not send this one, and why. */
  secrets: z.optional(z.array(z.union([z.strictObject({ ref: secretRef, value: z.string() }),
    z.strictObject({ ref: secretRef, refused: z.enum(['belongs_to_somebody_else', 'unavailable']) })]))),
  /** With an approved Ask only: the App has done this work itself, and that computer answers the Agent with it. */
  result: z.optional(StrictJsonValueSchema),
}));
export type RequestPluginDataV1 = z.infer<typeof RequestPluginDataV1Schema>;

/**
 * What a plugin's App-side Action answers for one request (`execution.requestDataFor`): the names of what the App
 * reads and sends, or the finished `result`, when the work needs nothing of that computer.
 */
export const RequestPluginDataNamesV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kv: z.optional(z.array(PluginAccountStorageLogicalKeyV1Schema)),
    rows: z.optional(z.array(z.strictObject(readableRow()))),
    queries: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
    secrets: z.optional(z.array(secretRef)),
  }),
  z.strictObject({ result: StrictJsonValueSchema }),
]));
export type RequestPluginDataNamesV1 = z.infer<typeof RequestPluginDataNamesV1Schema>;

/** What the plugin changed of it there. The App saves it, unless `sentVersion` is no longer the one the person has. */
export const RequestPluginChangesV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  kv: z.array(z.strictObject({ key: PluginAccountStorageLogicalKeyV1Schema,
    sentVersion: z.nullable(z.number().check(z.int(), z.nonnegative())), entry: PluginAccountStorageEntryV1Schema })),
  /** Only the person's own rows. `value: null` removes one. */
  rows: z.optional(z.array(z.strictObject({ ...ownRow(), sentRevision: z.nullable(PluginCollectionRevisionV1Schema),
    value: z.nullable(requestRowValue) }))),
}));
export type RequestPluginChangesV1 = z.infer<typeof RequestPluginChangesV1Schema>;

type SentRow = NonNullable<RequestPluginDataV1['rows']>[number];
type RowAddress = Pick<SentRow, 'collectionId' | 'rowId' | 'ownerAccountId'>;
const isRow = (address: RowAddress) => (row: SentRow) => row.collectionId === address.collectionId && row.rowId === address.rowId
  && row.ownerAccountId === address.ownerAccountId;

type Changed = Readonly<{ kv: Map<string, PluginAccountStorageEntryV1>; rows: Map<SentRow, SentRow['entry']> }>;
const changedEntries = new WeakMap<RequestPluginDataV1, Changed>();
function changesOf(sent: RequestPluginDataV1): Changed {
  let changed = changedEntries.get(sent);
  if (!changed) changedEntries.set(sent, changed = { kv: new Map(), rows: new Map() });
  return changed;
}

/** The keys that came along, with what this request already changed. */
export function readRequestPluginKvV1(sent: RequestPluginDataV1): ReadonlyMap<string, PluginAccountStorageEntryV1 | null> {
  const changed = changedEntries.get(sent);
  return new Map(sent.kv.map(({ key, entry }) => [key, changed?.kv.get(key) ?? entry]));
}

export function changeRequestPluginKvV1(sent: RequestPluginDataV1, key: string, entry: PluginAccountStorageEntryV1): void {
  changesOf(sent).kv.set(key, entry);
}

/** The row as this request left it. `null`: there is none; `undefined`: it did not come along. */
export function readRequestPluginRowV1(sent: RequestPluginDataV1, address: RowAddress): SentRow['entry'] | undefined {
  const row = sent.rows?.find(isRow(address));
  if (!row) return undefined;
  const changed = changedEntries.get(sent)?.rows;
  return changed?.has(row) ? changed.get(row) : row.entry;
}

export function changeRequestPluginRowV1(sent: RequestPluginDataV1, address: Omit<RowAddress, 'ownerAccountId'>, entry: SentRow['entry']): void {
  const row = sent.rows?.find(isRow(address));
  if (row) changesOf(sent).rows.set(row, entry);
}

/** For the sealed answer; also when the Action failed after a change. */
export function readRequestPluginChangesV1(sent: readonly RequestPluginDataV1[]): RequestPluginChangesV1[] {
  return sent.flatMap(data => {
    const changed = changedEntries.get(data);
    if (!changed) return [];
    const rows = [...changed.rows].map(([{ collectionId, rowId, entry }, next]) => (
      { collectionId, rowId, sentRevision: entry?.revision ?? null, value: next?.value ?? null }));
    return [{ pluginId: data.pluginId, kv: data.kv.flatMap(({ key, entry }) => {
      const next = changed.kv.get(key);
      return next ? [{ key, sentVersion: entry?.version ?? null, entry: next }] : [];
    }), ...(rows.length ? { rows } : {}) }];
  });
}
