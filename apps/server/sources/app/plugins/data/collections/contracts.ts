import type { Prisma } from "@prisma/client";
import { PluginCollectionMigrationDeclarationV1Schema, PluginCollectionQuotaRequestV1Schema, PluginCollectionUiQueryDescriptorV1Schema, type PluginAccountCollectionContributionV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { doesPluginCollectionContractMatchRefV1, pluginCollectionContractKeyV1, PluginCollectionContractRefV1Schema, type PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { preparePluginAccountCollectionContractV1, normalizePluginAccountCollectionContractsV1, type NormalizedPluginAccountCollectionContractV1, type PluginCollectionQuotaDimensionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { z } from "zod/mini";

import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { isPrismaErrorCode } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";

import {
    findPluginCollectionActivationQuotaIncompatibility,
    pluginCollectionIndexStateKey,
    PluginCollectionQuotaCensusInconsistencyError,
    readPluginCollectionAccountActivationUsageInTx,
    readPluginCollectionPrefixQuotaUsageInTx,
    type PluginCollectionAccountActivationUsage,
    type PluginCollectionQuotaIncompatibility,
    type PluginCollectionPrefixQuotaUsage,
} from "./quota";

const PersistedPrivacyProjectionV1Schema = z.strictObject({
    v: z.literal(1),
    rowIdField: z.string(),
    serverReadable: z.array(z.string()),
    uiQueries: z.array(PluginCollectionUiQueryDescriptorV1Schema),
    quota: z.optional(PluginCollectionQuotaRequestV1Schema),
    readableSchemaVersions: z.array(z.number().check(z.int(), z.minimum(1))),
    // Absent on contracts materialized before finite migration identities were
    // added. The normalized empty chain deliberately retains the legacy digest.
    migrations: z._default(z.array(PluginCollectionMigrationDeclarationV1Schema), []),
    // Absent on contracts materialized before mode-derived identity was
    // declarable. An empty set is semantically "no mode-derived identity" and
    // likewise retains the legacy digest.
    identityFields: z._default(z.array(z.string()), []),
});

type StoredPluginCollectionContractRow = Readonly<{
    pluginId: string;
    collectionId: string;
    schemaVersion: number;
    contractDigest: string;
    normalizedSchema: unknown;
    indexes: unknown;
    relations: unknown;
    privacyProjection: unknown;
}>;

type PreparedMaterializedCollectionContract = ReturnType<typeof preparePluginAccountCollectionContractV1>;

// Materialized contract versions are immutable, global declaration facts:
// Account writer changes do not retire a version another Account or retained
// reader still uses. Keep one preparation per qualified version for this server
// lifetime, shared by reads, mutations, readiness and migration declarations.
// Account admission and persisted-row existence are still read by each caller.
const preparedMaterializedContracts = new Map<string, Readonly<{
    stored: string;
    prepared: PreparedMaterializedCollectionContract;
}>>();

export class PluginCollectionContractMaterializationError extends Error {
    constructor(readonly code: "collection_contract_invalid" | "collection_contract_inconsistent") {
        super(code);
        this.name = "PluginCollectionContractMaterializationError";
    }
}

export type PluginCollectionWriterReadinessErrorCode =
    | "collection_writer_contract_invalid"
    | "collection_writer_contract_unavailable"
    | "collection_writer_contract_not_ready"
    | "collection_quota_incompatible";

/**
 * The Data-owned readiness outcome consumed by the Availability intent CAS.
 * It deliberately has no release/version result: Availability remains the
 * owner of release selection and Account currentness.
 */
export class PluginCollectionWriterReadinessError extends Error {
    readonly dimension: PluginCollectionQuotaDimensionV1 | undefined;
    readonly effectiveMaximum: number | undefined;

    constructor(
        readonly code: PluginCollectionWriterReadinessErrorCode,
        quota?: PluginCollectionQuotaIncompatibility,
    ) {
        super(code);
        this.name = "PluginCollectionWriterReadinessError";
        this.dimension = quota?.dimension;
        this.effectiveMaximum = quota?.effectiveMaximum;
    }
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new PluginCollectionContractMaterializationError("collection_contract_inconsistent");
    }
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

function storedPrivacyProjection(contract: NormalizedPluginAccountCollectionContractV1): Prisma.InputJsonValue {
    return toPrismaJson({
        v: 1,
        rowIdField: contract.rowIdField,
        serverReadable: contract.serverReadable,
        uiQueries: contract.uiQueries.map((query) => ({
            id: query.id,
            indexId: query.indexId,
            parameters: query.parameters,
            prefix: query.prefix,
            ...(query.range ? { range: query.range } : {}),
            order: query.order,
            pageSize: query.pageSize,
            projectedFields: query.projectedFields.map((field) => field.field),
        })),
        ...(contract.quota ? { quota: contract.quota } : {}),
        readableSchemaVersions: contract.readableSchemaVersions,
        migrations: contract.migrations,
        identityFields: contract.identityFields,
    });
}

function contractRef(contract: NormalizedPluginAccountCollectionContractV1): PluginCollectionContractRefV1 {
    return {
        pluginId: contract.pluginId,
        collectionId: contract.collectionId,
        schemaVersion: contract.schemaVersion,
        contractDigest: contract.contractDigest,
    };
}

export type MaterializedPluginCollectionContract = Readonly<{
    ref: PluginCollectionContractRefV1;
    contract: NormalizedPluginAccountCollectionContractV1;
    id?: string;
}>;

function canonicalizeWritableContractRefs(input: Readonly<{
    pluginId: string;
    contracts: unknown;
}>): readonly PluginCollectionContractRefV1[] {
    try {
        const pluginId = PluginIdSchema.parse(input.pluginId);
        const contracts = z.array(PluginCollectionContractRefV1Schema).check(z.maxLength(32)).parse(input.contracts);
        const collectionIds = new Set<string>();
        for (const contract of contracts) {
            if (contract.pluginId !== pluginId || collectionIds.has(contract.collectionId)) {
                throw new Error("Writable contracts must be unique and belong to the selected plugin.");
            }
            collectionIds.add(contract.collectionId);
        }
        return Object.freeze([...contracts].sort((left, right) => (
            left.collectionId < right.collectionId ? -1 : left.collectionId > right.collectionId ? 1 : 0
        )));
    } catch {
        throw new PluginCollectionWriterReadinessError("collection_writer_contract_invalid");
    }
}

const materializedContractSelect = {
    id: true,
    pluginId: true,
    collectionId: true,
    schemaVersion: true,
    contractDigest: true,
    normalizedSchema: true,
    indexes: true,
    relations: true,
    privacyProjection: true,
} as const;

function materializedContractIdentity(ref: PluginCollectionContractRefV1) {
    return { pluginId: ref.pluginId, collectionId: ref.collectionId,
        schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest };
}

/** Reads one immutable contract for Data-owned readiness and query callers. */
export async function findExactMaterializedPluginCollectionContractTx(input: Readonly<{
    tx: Pick<Tx, 'pluginCollectionContract'>;
    ref: PluginCollectionContractRefV1;
}>): Promise<(StoredPluginCollectionContractRow & Readonly<{ id: string }>) | null> {
    return await input.tx.pluginCollectionContract.findFirst({
        where: materializedContractIdentity(input.ref),
        select: materializedContractSelect,
    });
}

/** Capture the exact writer and, when different, its admitted reader together. */
export async function findMaterializedPluginCollectionReadContractsTx(input: Readonly<{
    tx: Pick<Tx, 'pluginCollectionContract'>;
    writer: PluginCollectionContractRefV1;
    reader?: PluginCollectionContractRefV1;
}>) {
    return await input.tx.pluginCollectionContract.findMany({
        where: { OR: [materializedContractIdentity(input.writer),
            ...(input.reader ? [materializedContractIdentity(input.reader)] : [])] },
        select: materializedContractSelect,
    });
}

function readExactMaterializedPluginCollectionContract(
    ref: PluginCollectionContractRefV1,
    persisted: (StoredPluginCollectionContractRow & Readonly<{ id: string }>) | undefined,
) {
    if (!persisted) {
        throw new PluginCollectionWriterReadinessError("collection_writer_contract_unavailable");
    }
    try {
        const contract = readMaterializedPluginCollectionContract(persisted);
        if (!doesPluginCollectionContractMatchRefV1(contract, ref)) {
            throw new Error("Persisted contract did not reconstruct to the requested immutable ref.");
        }
        return { ref, id: persisted.id, contract };
    } catch {
        throw new PluginCollectionWriterReadinessError("collection_writer_contract_unavailable");
    }
}

/** Reads only unresolved immutable refs, without reconstructing rows before their claim uses them. */
export async function resolveMaterializedPluginCollectionContractsTx(
    tx: Tx,
    refs: readonly PluginCollectionContractRefV1[],
    materialized?: readonly MaterializedPluginCollectionContract[],
) {
    const knownByCollection = new Map(materialized?.map(fact => [fact.ref.collectionId, fact]));
    const findKnown = (ref: PluginCollectionContractRefV1) => {
        const fact = knownByCollection.get(ref.collectionId);
        return fact?.id !== undefined && doesPluginCollectionContractMatchRefV1(fact.ref, ref)
            ? { ref, id: fact.id, contract: fact.contract }
            : undefined;
    };
    const unresolved = refs.filter(ref => !findKnown(ref));
    const persisted = unresolved.length === 0 ? [] : await tx.pluginCollectionContract.findMany({
        where: { OR: unresolved.map(materializedContractIdentity) },
        select: materializedContractSelect,
    });
    const persistedByCollection = new Map(persisted.map(row => [row.collectionId, row]));
    return (ref: PluginCollectionContractRefV1) => (
        findKnown(ref) ?? readExactMaterializedPluginCollectionContract(ref, persistedByCollection.get(ref.collectionId))
    );
}

const indexReadinessSelect = {
    contractId: true,
    buildState: true,
    indexedThroughRevision: true,
} as const;

function assertReadyIndexState(input: Readonly<{
    state: Prisma.PluginCollectionIndexStateGetPayload<{ select: typeof indexReadinessSelect }> | null | undefined;
    contractId: string;
}>): void {
    if (
        !input.state
        || input.state.contractId !== input.contractId
        || input.state.buildState !== "ready"
        || input.state.indexedThroughRevision === null
    ) {
        throw new PluginCollectionWriterReadinessError("collection_writer_contract_not_ready");
    }
}

async function prepareIndexStateTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    collectionId: string;
    indexId: string;
    contractId: string;
    contractDigest: string;
    hasRows: boolean;
    state: Prisma.PluginCollectionIndexStateGetPayload<{ select: typeof indexReadinessSelect }> | undefined;
}>): Promise<void> {
    const identity = {
        accountId: input.accountId,
        pluginId: input.pluginId,
        collectionId: input.collectionId,
        indexId: input.indexId,
        contractDigest: input.contractDigest,
    };
    let state: Parameters<typeof assertReadyIndexState>[0]["state"] = input.state;
    if (!state && !input.hasRows) {
        try {
            state = await input.tx.pluginCollectionIndexState.create({
                data: {
                    ...identity,
                    contractId: input.contractId,
                    buildState: "ready",
                    indexedThroughRevision: 0,
                },
                select: indexReadinessSelect,
            });
        } catch (error) {
            if (!isPrismaErrorCode(error, "P2002")) throw error;
            state = await input.tx.pluginCollectionIndexState.findUnique({
                where: { accountId_pluginId_collectionId_indexId_contractDigest: identity },
                select: indexReadinessSelect,
            });
        }
    }
    assertReadyIndexState({ state, contractId: input.contractId });
}

/**
 * Reconstructs the admitted static contract from its immutable Data-owned
 * columns. A malformed/corrupt persisted contract is never interpreted as a
 * looser query descriptor.
 */
function reconstructMaterializedPluginCollectionContract(
    row: StoredPluginCollectionContractRow,
): PreparedMaterializedCollectionContract {
    try {
        const key = JSON.stringify([row.pluginId, row.collectionId, row.schemaVersion, row.contractDigest]);
        // Prisma returns fresh JSON objects. Compare their stored representation,
        // without parsing or normalizing the schema again. A changed/corrupt row
        // under the same digest must still pass the original consistency check.
        const stored = JSON.stringify([row.normalizedSchema, row.indexes, row.relations, row.privacyProjection]);
        const admitted = preparedMaterializedContracts.get(key);
        if (admitted?.stored === stored) return admitted.prepared;
        const privacy = PersistedPrivacyProjectionV1Schema.parse(row.privacyProjection);
        const { contribution, normalized } = preparePluginAccountCollectionContractV1({
            pluginId: row.pluginId,
            contribution: {
                id: row.collectionId,
                schemaVersion: row.schemaVersion,
                schema: row.normalizedSchema,
                rowIdField: privacy.rowIdField,
                serverReadable: privacy.serverReadable,
                indexes: row.indexes,
                uiQueries: privacy.uiQueries,
                relations: row.relations,
                ...(privacy.quota ? { quota: privacy.quota } : {}),
                // Author declarations imply their own version. Persisted
                // projections already include it in the canonical list.
                readableSchemaVersions: privacy.readableSchemaVersions.filter(version => version !== row.schemaVersion),
                migrations: privacy.migrations,
                identityFields: privacy.identityFields,
            },
        });
        if (
            normalized.contractDigest !== row.contractDigest
            || normalized.readableSchemaVersions.length !== privacy.readableSchemaVersions.length
        ) {
            throw new PluginCollectionContractMaterializationError("collection_contract_inconsistent");
        }
        const prepared = Object.freeze({ contribution, normalized });
        preparedMaterializedContracts.set(key, Object.freeze({ stored, prepared }));
        return prepared;
    } catch (error) {
        if (error instanceof PluginCollectionContractMaterializationError) throw error;
        throw new PluginCollectionContractMaterializationError("collection_contract_inconsistent");
    }
}

export function readMaterializedPluginCollectionContract(
    row: StoredPluginCollectionContractRow,
): NormalizedPluginAccountCollectionContractV1 {
    return reconstructMaterializedPluginCollectionContract(row).normalized;
}

export function readMaterializedPluginCollectionDeclaration(
    row: StoredPluginCollectionContractRow,
): PluginAccountCollectionContributionV1 {
    return reconstructMaterializedPluginCollectionContract(row).contribution;
}

/**
 * Contract identity is the digest: the same `(plugin, collection,
 * schemaVersion)` may exist under several digests because each Account's
 * writer pointer, not a global row, selects the one it writes. A global
 * schemaVersion uniqueness would let any Account's first materialization
 * squat that coordinate for every other Account on the server.
 */
async function findExistingContract(
    tx: Tx,
    contract: NormalizedPluginAccountCollectionContractV1,
): Promise<MaterializedPluginCollectionContract | undefined> {
    const existing = await tx.pluginCollectionContract.findFirst({
        where: {
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            contractDigest: contract.contractDigest,
        },
        select: materializedContractSelect,
    });
    if (!existing) return undefined;
    // Reconstruction recomputes the digest from the stored columns, so a
    // corrupt row is typed inconsistent rather than silently reused.
    return { ref: contractRef(contract), id: existing.id, contract: readMaterializedPluginCollectionContract(existing) };
}

async function materializeOnePluginCollectionContractTx(
    tx: Tx,
    contract: NormalizedPluginAccountCollectionContractV1,
): Promise<MaterializedPluginCollectionContract> {
    const ref = contractRef(contract);
    const data = {
        pluginId: contract.pluginId,
        collectionId: contract.collectionId,
        schemaVersion: contract.schemaVersion,
        contractDigest: contract.contractDigest,
        normalizedSchema: toPrismaJson(contract.schema),
        indexes: toPrismaJson(contract.indexes),
        relations: toPrismaJson(contract.relations),
        privacyProjection: storedPrivacyProjection(contract),
    };
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider !== "sqlite") {
        // Contracts are shared across Accounts, whose publication fences are
        // independent. A duplicate insert must not abort PostgreSQL before
        // this canonical owner can reconstruct and validate the winner.
        if (provider === "mysql") {
            const inserted = await tx.pluginCollectionContract.createMany({ data, skipDuplicates: true });
            // MySQL's duplicate-safe insert does not return the generated id.
            if (inserted.count > 0) return { ref, contract };
        } else {
            const [inserted] = await tx.pluginCollectionContract.createManyAndReturn({
                data, skipDuplicates: true, select: { id: true },
            });
            if (inserted) return { ref, contract, id: inserted.id };
        }
        const existing = await findExistingContract(tx, contract);
        if (existing) return existing;
        throw new PluginCollectionContractMaterializationError("collection_contract_inconsistent");
    }
    try {
        const { id } = await tx.pluginCollectionContract.create({ data, select: { id: true } });
        return { ref, contract, id };
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        const existing = await findExistingContract(tx, contract);
        if (!existing) throw error;
        return existing;
    }
}

/**
 * The sole server ingress from admitted author declarations to immutable Data
 * contracts. It deliberately receives no Account, release, artifact,
 * generation, or package identity; the digest is always recomputed here.
 */
export async function materializePluginCollectionContractsTx(input: Readonly<{
    tx: Tx;
    pluginId: string;
    contributions: readonly PluginAccountCollectionContributionV1[];
}>): Promise<readonly MaterializedPluginCollectionContract[]> {
    let contracts: readonly NormalizedPluginAccountCollectionContractV1[];
    try {
        contracts = normalizePluginAccountCollectionContractsV1({
            pluginId: input.pluginId,
            contributions: input.contributions,
        });
    } catch {
        throw new PluginCollectionContractMaterializationError("collection_contract_invalid");
    }
    if (contracts.length === 0) return Object.freeze([]);
    const existing = await input.tx.pluginCollectionContract.findMany({
        where: {
            pluginId: input.pluginId,
            OR: contracts.map(({ collectionId, contractDigest }) => ({ collectionId, contractDigest })),
        },
        select: materializedContractSelect,
    });
    const existingByCollection = new Map(existing.map(row => [row.collectionId, row]));
    const materialized: MaterializedPluginCollectionContract[] = [];
    for (const contract of contracts) {
        const persisted = existingByCollection.get(contract.collectionId);
        if (persisted) {
            // Validate stored columns even when the immutable identity already exists.
            materialized.push({
                ref: contractRef(contract),
                id: persisted.id,
                contract: readMaterializedPluginCollectionContract(persisted),
            });
        } else {
            materialized.push(await materializeOnePluginCollectionContractTx(input.tx, contract));
        }
    }
    return Object.freeze(materialized);
}

/** Release publication's manifest wrapper over the declaration ingress. */
export async function materializePluginCollectionContractsFromManifestTx(input: Readonly<{
    tx: Tx;
    manifest: unknown;
}>): Promise<readonly PluginCollectionContractRefV1[]> {
    const manifest = PluginManifestV2Schema.parse(input.manifest);
    const materialized = await materializePluginCollectionContractsTx({
        tx: input.tx,
        pluginId: manifest.id,
        contributions: manifest.contributes.accountCollections,
    });
    return Object.freeze(materialized.map(({ ref }) => ref));
}

/**
 * Data's one readiness gate before Availability atomically publishes an
 * Account's current writable contract references. It has no release lookup or
 * currentness decision: Availability verifies that the requested references
 * belong to its selected release, then stores this canonical result in its
 * own intent row in the same transaction.
 *
 * Empty collections receive their ready index-state records here. A collection
 * with existing rows must already match the requested contract and have every
 * declared index prepared; this gate does not transform existing rows.
 */
export function preparePluginCollectionWritableContractsTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    contracts: unknown;
    materialized?: readonly MaterializedPluginCollectionContract[];
}>) {
    return prepareWritableContractsInTx(input);
}

/** Shares Account reads across distinct plugins in one claim batch attempt. */
export function createCollectionWriterContractPreparer(tx: Tx, accountId: string) {
    let accountPresent = false;
    let usage: PluginCollectionAccountActivationUsage | undefined;
    return (
        pluginId: string,
        contracts: unknown,
        materialized: readonly MaterializedPluginCollectionContract[] | undefined,
        promoted: boolean,
    ) => prepareWritableContractsInTx({
        tx, accountId, pluginId, contracts, materialized,
    }, async () => {
        if (!accountPresent) {
            await requireCollectionWriterAccount(tx, accountId);
            accountPresent = true;
        }
    }, async () => {
        // A promotion can change the stored byte usage or the census's contract identities.
        if (!usage || promoted) usage = await readActivationUsage(tx, accountId);
        return usage;
    });
}

async function requireCollectionWriterAccount(tx: Tx, accountId: string): Promise<void> {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { id: true } });
    if (!account) throw new PluginCollectionWriterReadinessError("collection_writer_contract_unavailable");
}

function readActivationUsage(tx: Tx, accountId: string) {
    return readPluginCollectionAccountActivationUsageInTx({
        tx, accountId, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
    });
}

async function prepareWritableContractsInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    contracts: unknown;
    materialized?: readonly MaterializedPluginCollectionContract[];
}>, requireAccount = () => requireCollectionWriterAccount(input.tx, input.accountId),
    readUsage: () => Promise<PluginCollectionAccountActivationUsage> = () => readActivationUsage(input.tx, input.accountId),
): Promise<Readonly<{
    contracts: readonly PluginCollectionContractRefV1[];
}>> {
    const contracts = canonicalizeWritableContractRefs({
        pluginId: input.pluginId,
        contracts: input.contracts,
    });
    await requireAccount();

    const resolveContract = await resolveMaterializedPluginCollectionContractsTx(input.tx, contracts, input.materialized);
    const materializedContracts = contracts.map(resolveContract);

    let usage;
    try {
        usage = await readUsage();
    } catch (error) {
        if (error instanceof PluginCollectionQuotaCensusInconsistencyError) {
            throw new PluginCollectionWriterReadinessError("collection_writer_contract_not_ready");
        }
        throw error;
    }
    const indexedContracts = materializedContracts.filter(({ contract }) => contract.indexes.length > 0);
    const states = indexedContracts.length === 0 ? [] : await input.tx.pluginCollectionIndexState.findMany({
        where: {
            accountId: input.accountId,
            pluginId: input.pluginId,
            OR: indexedContracts.map(({ ref, contract }) => ({
                collectionId: ref.collectionId,
                contractDigest: ref.contractDigest,
                indexId: { in: contract.indexes.map(index => index.id) },
            })),
        },
        select: {
            ...indexReadinessSelect,
            id: true,
            pluginId: true,
            collectionId: true,
            indexId: true,
            contractDigest: true,
        },
    });
    let prefixUsage: PluginCollectionPrefixQuotaUsage;
    try {
        prefixUsage = await readPluginCollectionPrefixQuotaUsageInTx({
            tx: input.tx,
            usage,
            states,
            policies: materializedContracts.map(({ id, contract }) => ({
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                contractId: id,
                contractDigest: contract.contractDigest,
                quota: contract.quota,
                schema: contract.schema,
                indexes: contract.indexes,
            })),
        });
    } catch (error) {
        if (error instanceof PluginCollectionQuotaCensusInconsistencyError) {
            throw new PluginCollectionWriterReadinessError("collection_writer_contract_not_ready");
        }
        throw error;
    }
    const quotaIncompatibility = findPluginCollectionActivationQuotaIncompatibility({
        deployment: readPluginsFeatureEnv(process.env).collectionLimits,
        usage,
        collections: materializedContracts.map(({ id, contract }) => ({
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            contractId: id,
            quota: contract.quota,
        })),
        prefixUsage,
    });
    if (quotaIncompatibility) {
        throw new PluginCollectionWriterReadinessError(
            "collection_quota_incompatible",
            quotaIncompatibility,
        );
    }

    const stateByKey = new Map(states.map(state => [pluginCollectionIndexStateKey(state), state]));
    for (const { ref, id, contract } of indexedContracts) {
        // The activation census already observed live rows under this Account's write fence.
        const hasRows = (usage.collections.get(pluginCollectionContractKeyV1(ref))?.rows ?? 0) > 0;
        for (const index of contract.indexes) {
            const identity = {
                pluginId: ref.pluginId,
                collectionId: ref.collectionId,
                contractDigest: ref.contractDigest,
                indexId: index.id,
            };
            await prepareIndexStateTx({
                ...identity,
                tx: input.tx,
                accountId: input.accountId,
                contractId: id,
                hasRows,
                state: stateByKey.get(pluginCollectionIndexStateKey(identity)),
            });
        }
    }
    return { contracts };
}
