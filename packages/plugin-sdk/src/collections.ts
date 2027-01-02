/** @moduleRealm daemon */
import { PluginMachineExecutionOriginV1JsonSchema as canonicalPluginMachineExecutionOriginV1JsonSchema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type {
    NormalizedPluginCollectionUiQueryDescriptorV1,
    PluginAccountCollectionContributionV1,
    PluginCollectionIndexScalarValueV1,
    PluginCollectionIndexV1,
    PluginCollectionMutationConflictV1,
    PluginCollectionMutationErrorV1,
    PluginCollectionMutationResultV1,
    PluginCollectionUiQueryParameterV1,
    PluginCollectionUiQueryRequestV1,
    PluginCollectionUiQueryErrorV1,
    PluginCollectionUiQueryResultV1,
    PluginCollectionUiQueryValueV1,
} from '@happier-dev/protocol';
export { PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, PLUGIN_COLLECTION_REVISION_MAX } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';

import type { JsonValue, PluginJsonSchema } from './identity.js';
import type { Disposable, PluginCancellationOptions } from './lifecycle.js';
import type { ProtocolComposableSchema, ProtocolSchemaOutput } from './protocol/protocolFacade.js';
import type { ProtocolCollectionContractRefV1 } from './protocol/collectionContractRef.js';
import type { PluginCollectionBatchAssertV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceAccessGrantRowV1, ResourceCallerAccessV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { PluginCollectionSharingIdentityV1, PluginCollectionSharingListRequestV1, PluginCollectionSharingListResponseV1, PluginCollectionSharingResourceV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
export { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 };

/**
 * Target-artifact code for one static Collection migration identity. The host
 * supplies an opened, source-contract-validated value and its validated
 * physical row revision; an author cannot
 * name Account, collection, contract, storage, or writer authority here. The
 * host may invoke the callback at least once while preparing or retrying a
 * candidate, until that exact staged output is accepted, so callbacks must be
 * pure, idempotent, and free of external side effects.
 */
export type PluginAccountCollectionMigration<
    TSource extends Readonly<Record<string, JsonValue>> = Readonly<Record<string, JsonValue>>,
    TTarget extends Readonly<Record<string, JsonValue>> = Readonly<Record<string, JsonValue>>,
> = Readonly<{
    id: string;
    fromSchemaVersion: number;
    toSchemaVersion: number;
    migrate: (value: TSource, context: Readonly<{ currentRevision: number }>) => TTarget | Promise<TTarget>;
}>;

/**
 * Static, manifest-validated identity used when the host projects Collection
 * migration callbacks. Its migrations stay opaque here because the canonical
 * manifest parser has already validated their static shape.
 */
export type PluginAccountCollectionDeclaration = Readonly<{
    id: string;
    migrations?: unknown;
}>;

/**
 * Canonical reusable JSON-schema fragment for a Collection field that stores
 * an Account-portable machine execution origin.
 */
export const PluginMachineExecutionOriginV1JsonSchema: PluginJsonSchema =
    canonicalPluginMachineExecutionOriginV1JsonSchema;

/**
 * Account Collection declarations are raw, readonly author data. The manifest
 * parser remains the canonical JSON-schema validator and normalizer. Passing
 * the executable composable schema preserves the typed Collection row shape;
 * its plain JSON-schema projection carries no inference evidence.
 */
export type PluginAccountCollectionDefinition<
    TValue extends Readonly<Record<string, JsonValue>> = Readonly<Record<string, JsonValue>>,
    TIndexes extends PluginCollectionIndexV1[] = PluginCollectionIndexV1[],
> = Readonly<Omit<
    PluginAccountCollectionContributionV1,
    'schema' | 'indexes' | 'rowIdField' | 'uiQueries' | 'relations' | 'migrations'
>> & Readonly<Partial<Pick<
    PluginAccountCollectionContributionV1,
    'rowIdField' | 'uiQueries' | 'relations'
>>> & Readonly<{
    schema: ProtocolComposableSchema<TValue, TValue> | PluginJsonSchema;
    indexes: TIndexes;
    migrations?: readonly PluginAccountCollectionMigration<
        Readonly<Record<string, JsonValue>>,
        TValue
    >[];
}>;

export type PluginAccountCollectionValue<
    TDefinition extends PluginAccountCollectionDefinition,
> = TDefinition extends Readonly<{ schema: infer TSchema }>
    ? TSchema extends ProtocolComposableSchema<unknown, unknown>
        ? ProtocolSchemaOutput<TSchema> extends Readonly<Record<string, JsonValue>>
            ? ProtocolSchemaOutput<TSchema>
            : Readonly<Record<string, JsonValue>>
        : Readonly<Record<string, JsonValue>>
    : Readonly<Record<string, JsonValue>>;

export type PluginAccountCollectionIndexes<
    TDefinition extends PluginAccountCollectionDefinition,
> = TDefinition extends PluginAccountCollectionDefinition<Readonly<Record<string, JsonValue>>, infer TIndexes>
    ? TIndexes
    : readonly PluginCollectionIndexV1[];

export type PluginCollectionIndexId<
    TIndexes extends readonly PluginCollectionIndexV1[],
> = TIndexes[number] extends Readonly<{ id: infer TId extends string }>
    ? TId
    : string;

export type PluginCollectionRow<TValue extends Readonly<Record<string, JsonValue>>> = Readonly<{
    rowId: string;
    revision: number;
    value: TValue;
    /** The host opened an encrypted row key copy that the Account did not make. */
    keyCopyNotAccountMade?: true;
}>;

/** One item retains its owner's identity when read or edited by a grantee. */
export type PluginSharedCollectionRow<TValue extends Readonly<Record<string, JsonValue>>> =
    PluginCollectionRow<TValue> & Readonly<{ ownerAccountId: string; access: ResourceCallerAccessV1 }>;

export type PluginCollectionSharing<
    TValue extends Readonly<Record<string, JsonValue>>,
    TIndexId extends string = string,
> = Readonly<{
    setGrant(rowId: string, request: Readonly<{
        principal: PrincipalRefV1;
        accessLevel: 'view' | 'edit';
        expectedRevision: number;
        preserveHigherAccess?: true;
    }>, options?: PluginCancellationOptions): Promise<Readonly<{ changed: boolean; revision?: number }>>;
    listGrants(rowId: string, options?: PluginCancellationOptions): Promise<Readonly<{
        ownerAccountId: string;
        access: ResourceCallerAccessV1;
        grants: readonly ResourceAccessGrantRowV1[];
    }>>;
    revokeTeamGrants(rowIds: readonly string[], options?: PluginCancellationOptions): Promise<Readonly<{ changed: boolean }>>;
    revokeGrant(rowId: string, request: Readonly<{ principal: PrincipalRefV1 }>, options?: PluginCancellationOptions): Promise<Readonly<{ changed: boolean }>>;
    sharedWithMe(request?: Readonly<Pick<PluginCollectionSharingListRequestV1, 'cursor' | 'limit' | 'sharedWithTeamId'> & {
        query?: PluginCollectionQuery<TIndexId | typeof PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1>;
    }>, options?: PluginCancellationOptions): Promise<Readonly<{
        rows: readonly (PluginSharedCollectionRow<TValue> & Pick<PluginCollectionSharingResourceV1, 'sharedWithTeamScope'>)[];
        nextCursor?: string;
    } & Pick<PluginCollectionSharingListResponseV1, 'changeCursor'> & {
        /** Admitted Team rows whose bodies were unavailable on this page. */
        identities?: readonly PluginCollectionSharingIdentityV1[];
    }>>;
    get(address: Readonly<{ ownerAccountId: string; rowId: string }>, options?: PluginCancellationOptions): Promise<PluginSharedCollectionRow<TValue>>;
    put(request: Readonly<{ ownerAccountId: string; value: TValue; expectedRevision: number }>, options?: PluginCancellationOptions): Promise<PluginSharedCollectionRow<TValue>>;
}>;

/** One bounded keyset query against a declared index or native row recency. */
export type PluginCollectionQuery<TIndexId extends string = string> = Readonly<{
    index: TIndexId;
    prefix?: readonly PluginCollectionIndexScalarValueV1[];
    /** Union of exact index prefixes in one authorized paged read; cannot accompany a nonempty prefix. */
    prefixes?: readonly (readonly PluginCollectionIndexScalarValueV1[])[];
    range?: Readonly<{
        lower?: PluginCollectionIndexScalarValueV1;
        upper?: PluginCollectionIndexScalarValueV1;
    }>;
    /** Keyset order; both directions are supported by the Account Collection owner. */
    order: 'asc' | 'desc';
    cursor?: string;
    limit?: number;
    /** Include the exact writer contract that Home admitted for this page. */
    includeWriterContractRef?: true;
}>;

export type PluginCollectionPage<TValue extends Readonly<Record<string, JsonValue>>> = Readonly<{
    rows: readonly PluginCollectionRow<TValue>[];
    nextCursor?: string;
    writerContractRef?: ProtocolCollectionContractRefV1;
    /** AccountChange cursor, not a page or row revision. */
    changeCursor: number;
}>;

export type PluginCollectionPutMutation<TValue extends Readonly<Record<string, JsonValue>>> = Readonly<{
    kind: 'put';
    value: TValue;
    expectedRevision: number | 'absent';
}>;

export type PluginCollectionDeleteMutation = Readonly<{
    kind: 'delete';
    rowId: string;
    expectedRevision: number;
}>;

/** An exact-currentness precondition for a live row in this Account and plugin. */
export type PluginCollectionBatchAssert = Readonly<PluginCollectionBatchAssertV1>;

export type PluginCollectionMutation<TValue extends Readonly<Record<string, JsonValue>>> =
    | PluginCollectionPutMutation<TValue>
    | PluginCollectionDeleteMutation
    | PluginCollectionBatchAssert;

/** Server-authoritative updated/conflict outcome for a bounded atomic batch. */
export type PluginCollectionBatchResult<_TValue extends Readonly<Record<string, JsonValue>>> =
    | Readonly<Omit<Extract<
        PluginCollectionMutationResultV1,
        Readonly<{ status: 'updated' }>
    >, 'results'> & Readonly<{
        results: readonly Extract<
            PluginCollectionMutationResultV1,
            Readonly<{ status: 'updated' }>
        >['results'][number][];
    }>>
    | Readonly<Omit<Extract<
        PluginCollectionMutationResultV1,
        Readonly<{ status: 'conflict' }>
    >, 'conflicts'> & Readonly<{
        conflicts: readonly Extract<
            PluginCollectionMutationResultV1,
            Readonly<{ status: 'conflict' }>
        >['conflicts'][number][];
    }>>;

/**
 * Watches are content-free, level-triggered invalidations. Consumers reread
 * after a change or reset rather than treating this as a FIFO row stream.
 */
export type PluginCollectionInvalidation = Readonly<{
    /** AccountChange cursor, not a page or row revision. */
    changeCursor: number;
}> & (
    | Readonly<{
        kind: 'changed';
        /** Complete mutation row IDs when available, including any outside the watch's selector. */
        rowIds?: readonly string[];
    }>
    | Readonly<{ kind: 'reset' }>
);

export type PluginCollectionWatchQuery<
    TIndexes extends readonly PluginCollectionIndexV1[],
> = PluginCollectionQuery<PluginCollectionIndexId<TIndexes>>
    | Readonly<{ kind: 'collection' }>
    | Readonly<{ kind: 'row'; rowId: string }>;

/**
 * The Account Collection limits in force for one bound collection: the
 * connected deployment's published policy narrowed by this collection's own
 * admitted quota. The server remains the enforcement owner; these are the
 * numbers a plugin plans against so it never has to guess one.
 */
export type PluginCollectionLimits = Readonly<{
  maxRowEncodedBytes: number;
  /** Effective live-row ceiling for this collection. */
  maxRows: number;
  /** Effective encoded-byte ceiling for this collection. */
  maxCollectionEncodedBytes: number;
  maxBatchBytes: number;
  maxBatchRows: number;
  /** Deployment-wide aggregate ceiling across all Account collections. */
  maxAccountRows: number;
  /** Deployment-wide aggregate byte ceiling across all Account collections. */
  maxAccountBytes: number;
  /**
   * `deployment` when the connected deployment published its effective policy.
   * `default` when it has not yet, and these are the platform's shipped
   * deployment defaults; an operator may have lowered a dimension the client
   * cannot see, so a batch planned on a `default` basis can still be rejected.
   */
  basis: 'deployment' | 'default';
}>;

/**
 * Encoded wire cost of candidate mutations, measured through the same
 * seal-and-serialize path `batch` uses, so a plugin never re-models the private
 * envelope, the projection, or the request shell to size its own batches.
 *
 * Costs are additive: any subset of the measured operations sent as one atomic
 * batch encodes to at most `overheadEncodedBytes` plus that subset's entries in
 * `operationEncodedBytes`.
 */
export type PluginCollectionBatchMeasurement = Readonly<{
  /** Encoded bytes one mutation request costs before any operation. */
  overheadEncodedBytes: number;
  /**
   * Encoded bytes each measured operation adds, in the order supplied,
   * including the separator that joins it to a preceding operation.
   */
  operationEncodedBytes: readonly number[];
}>;

export interface PluginAccountCollection<
    TValue extends Readonly<Record<string, JsonValue>>,
    TIndexes extends readonly PluginCollectionIndexV1[] = readonly PluginCollectionIndexV1[],
> {
    /** Item grants use the host's existing Account/Team/Group authority and key custody. */
    readonly sharing: PluginCollectionSharing<TValue, PluginCollectionIndexId<TIndexes>>;
    get(
        rowId: string,
        options?: PluginCancellationOptions,
    ): Promise<PluginCollectionRow<TValue> | null>;
    /**
     * Derive the Account-mode-aware identity value for one declared field of
     * this collection.
     *
     * Row ids and indexed values are plaintext server metadata even on an E2EE
     * Account, so a natural provider key must never become one directly. This is
     * a closed operation, not a key-derivation API: the handle is already bound
     * to one plugin and one admitted contract, and the mode, version, plugin,
     * collection and field are stamped by the host. A plugin supplies only the
     * identity components, and there is no parameter through which it could name
     * another plugin's, collection's, or field's derivation domain.
     *
     * `field` must be this collection's row-id field or a field of one declared
     * index; anything else is rejected rather than derived.
     * Treat the returned tag as opaque and store or pass it through unchanged.
     */
    identityTag(
        request: Readonly<{
            field: Extract<keyof TValue, string>;
            components: readonly string[];
        }>,
        options?: PluginCancellationOptions,
    ): Promise<string>;
    put(
        value: TValue,
        options: Readonly<{
            expectedRevision: number | 'absent';
            signal?: AbortSignal;
        }>,
    ): Promise<PluginCollectionRow<TValue>>;
    delete(
        rowId: string,
        options: Readonly<{
            expectedRevision: number;
            signal?: AbortSignal;
        }>,
    ): Promise<Readonly<{
        rowId: string;
        revision: number;
        deleted: true;
    }>>;
    /**
     * Physically reclaim one exact live row or logical-delete tombstone.
     * Callers must own the row's retention/replay proof; the exact revision is
     * the whole currentness witness, and the host issues one CAS that answers
     * forgotten or conflicted. Collection absence currentness stays a server
     * fact advanced inside that same transaction.
     */
    forget(
        rowId: string,
        options: Readonly<{
            expectedRevision: number;
            signal?: AbortSignal;
        }>,
    ): Promise<Readonly<{ rowId: string; forgotten: true }>>;
    query<TIndexId extends PluginCollectionIndexId<TIndexes> | typeof PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1>(
        request: PluginCollectionQuery<TIndexId>,
        options?: PluginCancellationOptions,
    ): Promise<PluginCollectionPage<TValue>>;
    batch(
        operations: readonly PluginCollectionMutation<TValue>[],
        options?: PluginCancellationOptions,
    ): Promise<PluginCollectionBatchResult<TValue>>;
    /**
     * The Account Collection limits in force for this bound collection. Read
     * them instead of assuming a ceiling: a deployment can lower any dimension,
     * and only the host knows which value is actually in force.
     */
    limits(options?: PluginCancellationOptions): Promise<PluginCollectionLimits>;
    /**
     * Measure what these mutations would cost on the wire, through the same
     * seal-and-serialize path `batch` uses. Use it with `limits()` to size
     * multi-batch work rather than estimating the private envelope yourself.
     *
     * More operations may be measured than one batch can carry — that is the
     * point — and the reported costs stay exact for any subset of them.
     */
    measureBatch(
        operations: readonly PluginCollectionMutation<TValue>[],
        options?: PluginCancellationOptions,
    ): Promise<PluginCollectionBatchMeasurement>;
    watch(
        request: PluginCollectionWatchQuery<TIndexes>,
        listener: (invalidation: PluginCollectionInvalidation) => void,
    ): Disposable;
}

export type PluginAccountCollectionForDefinition<
    TDefinition extends PluginAccountCollectionDefinition,
> = PluginAccountCollection<
    PluginAccountCollectionValue<TDefinition>,
    PluginAccountCollectionIndexes<TDefinition>
>;

/**
 * Keeps collection declarations as values for `definePlugin` while preserving
 * their schema and index inference. Manifest admission remains the sole
 * runtime validation and contract-normalization owner.
 */
export function defineAccountCollection<
    const TDefinition extends PluginAccountCollectionDefinition,
>(definition: TDefinition & Readonly<{
    schema: TDefinition extends Readonly<{ schema: infer TSchema }>
        ? TSchema extends ProtocolComposableSchema<unknown, unknown>
            ? unknown extends ProtocolSchemaOutput<TSchema>
                ? TSchema
                : ProtocolSchemaOutput<TSchema> extends Readonly<Record<string, JsonValue>>
                    ? TSchema
                    : never
            : TSchema
        : never;
}>): TDefinition {
    return definition;
}

/** Exact Data Protocol outcomes exposed by the semantic SDK leaf. */
export type {
    NormalizedPluginCollectionUiQueryDescriptorV1,
    PluginAccountCollectionContributionV1,
    PluginCollectionIndexScalarValueV1,
    PluginCollectionIndexV1,
    PluginCollectionMutationConflictV1,
    PluginCollectionMutationErrorV1,
    PluginCollectionMutationResultV1,
    PluginCollectionUiQueryParameterV1,
    PluginCollectionUiQueryRequestV1,
    PluginCollectionUiQueryErrorV1,
    PluginCollectionUiQueryResultV1,
    PluginCollectionUiQueryValueV1,
};
