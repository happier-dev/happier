import {
    isExactPluginMachineMaterializationReleaseCorrespondenceV1,
    PluginMachineMaterializationV1Schema,
    PluginUiReleaseSlotV1Schema,
    type PluginMachineMaterializationV1,
} from '@happier-dev/protocol/plugins/availability/v1';
import { supportsMachineOperationProtocolCapabilityV1, type MachineOperationProtocolCapabilityNameV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { PluginUiArtifactDigestV1Schema, type PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';

import { persistentMachineWhere } from '@/app/machines/machineSelection';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

import { readReleaseLessDeclarationListSummary, readReleaseLessDeclarationsV2 } from './currentDeclaration';
import { readDeclarationIntentIdentitiesTx, type DeclarationIntentIdentity } from './declarationReadRows';

export type StoredMaterializationRow = Readonly<{
    serverIdentityId: string;
    machineId: string;
    materializationId: string;
    pluginId: string;
    version: string;
    sourceClass: string;
    portableRelease: boolean;
    archiveDigestSha256: string | null;
    uiArtifacts: unknown;
    enabled: boolean;
    trustState: string;
    observedAt: Date;
}>;

export const storedMaterializationRowSelect = {
    serverIdentityId: true,
    machineId: true,
    materializationId: true,
    pluginId: true,
    version: true,
    sourceClass: true,
    portableRelease: true,
    archiveDigestSha256: true,
    uiArtifacts: true,
    enabled: true,
    trustState: true,
    observedAt: true,
} satisfies Record<keyof StoredMaterializationRow, true>;

export function materializationInputFromRow(row: StoredMaterializationRow) {
    return {
        serverIdentityId: row.serverIdentityId,
        machineId: row.machineId,
        materializationId: row.materializationId,
        pluginId: row.pluginId,
        version: row.version,
        sourceClass: row.sourceClass,
        portableRelease: row.portableRelease,
        ...(row.archiveDigestSha256 === null
            ? {}
            : { archiveDigestSha256: row.archiveDigestSha256 }),
        uiArtifacts: row.uiArtifacts,
        enabled: row.enabled,
        trustState: row.trustState,
        observedAt: row.observedAt.getTime(),
    };
}

function materializationFromRow(row: StoredMaterializationRow) {
    return PluginMachineMaterializationV1Schema.parse(materializationInputFromRow(row));
}

const releaseCorrespondenceSelect = {
    pluginId: true,
    version: true,
    archiveDigestSha256: true,
    uiSlots: true,
} as const;

function releaseCorrespondenceFactsFromRow(
    row: Readonly<{ pluginId: string; version: string; archiveDigestSha256: string; uiSlots: unknown }>,
): Parameters<typeof isExactPluginMachineMaterializationReleaseCorrespondenceV1>[1] | null {
    if (!Array.isArray(row.uiSlots)) {
        return null;
    }
    return {
        ref: { pluginId: row.pluginId, version: row.version },
        archiveDigestSha256: PluginUiArtifactDigestV1Schema.parse(row.archiveDigestSha256),
        uiSlots: row.uiSlots.map(slot => PluginUiReleaseSlotV1Schema.parse(slot)),
    };
}

/**
 * Availability keeps immutable release facts at the Account release owner.
 * A portable machine report becomes claimable only when its exact installed
 * coordinate and UI slots correspond to the immutable Account release.
 */
async function hasExactAccountReleaseCorrespondenceTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    materialization: PluginMachineMaterializationV1;
}>): Promise<boolean> {
    if (!input.materialization.portableRelease) {
        return false;
    }
    const release = await input.tx.accountPluginRelease.findUnique({
        where: {
            accountId_pluginId_version: {
                accountId: input.accountId,
                pluginId: input.materialization.pluginId,
                version: input.materialization.version,
            },
        },
        select: releaseCorrespondenceSelect,
    });
    if (!release) return false;
    try {
        const facts = releaseCorrespondenceFactsFromRow(release);
        return facts !== null && isExactPluginMachineMaterializationReleaseCorrespondenceV1(input.materialization, facts);
    } catch {
        return false;
    }
}

export type CurrentClaimablePluginMachineMaterialization =
    | Readonly<{
        kind: "current";
        materialization: PluginMachineMaterializationV1;
        /**
         * Identity of the declaration this materialization executes: the
         * portable release archive digest, or the claimed manifest digest of
         * a release-less intent.
         */
        declarationDigestSha256: PluginUiArtifactDigestV1;
        machineInstallationId: string;
        pluginMaterializationRevision: bigint | null;
        /** Included for release-less resolutions so same-tx declaration readers reuse the fetched row. */
        declarationIntent?: DeclarationIntentIdentity;
    }>
    | Readonly<{ kind: "notCurrent" }>;

/**
 * A daemon-selected (bundled/development) materialization has no portable
 * release. It is claimable only while the Account intent is a release-less
 * claim whose declaration names this exact version; a present-user release
 * selection displaces the claim.
 */
function releaseLessDeclarationDigestForMaterialization(
    materialization: PluginMachineMaterializationV1,
    intent: Readonly<{ desiredVersion: string | null; releaseLessDeclaration: unknown }> | null | undefined,
): PluginUiArtifactDigestV1 | null {
    if (materialization.portableRelease) return null;
    if (!intent || intent.desiredVersion !== null) return null;
    const declaration = readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, materialization.pluginId,
        { machineId: materialization.machineId }).currentDeclaration;
    return declaration?.manifestVersion === materialization.version
        ? declaration.manifestDigestSha256
        : null;
}

type ClaimableMachineRowV1 = Readonly<{
    pluginMaterializationRevision: bigint | null;
    operationProtocolCapabilities: unknown;
    operationProtocolCapabilitiesRevision: number | null;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
}>;

function isClaimableMachineRowV1(
    machine: ClaimableMachineRowV1 | null,
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1,
    retainedInstallation = false,
): machine is ClaimableMachineRowV1 & { pluginMaterializationRevision: bigint } {
    return machine !== null
        && machine.pluginMaterializationRevision !== null
        && (retainedInstallation || classifyMachineAvailabilityState(machine) === "available")
        && (
            requiredMachineOperationCapability === undefined
            || (
                typeof machine.operationProtocolCapabilitiesRevision === "number"
                && machine.operationProtocolCapabilitiesRevision >= 1
                && supportsMachineOperationProtocolCapabilityV1(
                    machine.operationProtocolCapabilities,
                    requiredMachineOperationCapability,
                )
            )
        );
}

type ClaimableMaterializationTarget = Readonly<{
    machineId: string;
    machineInstallationId: string;
    pluginId?: string;
}>;

/**
 * Classifies every current materialization for one authenticated machine
 * installation with a fixed number of database queries. Consumers that select
 * work across materializations use this projection instead of re-running the
 * exact currentness reader once per candidate. A consumer of one plugin scopes
 * the database read before loading or parsing other plugins' declarations.
 */
export async function resolveCurrentClaimablePluginMachineMaterializationsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    version?: string;
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1;
    /** An admitted row reads what its exact installation published; admission owns lifecycle. */
    retainedInstallation?: boolean;
}> & (ClaimableMaterializationTarget & Readonly<{ orderByMaterializationId?: true }>
    | Readonly<{ targets: readonly ClaimableMaterializationTarget[] }>)): Promise<readonly (PluginMachineMaterializationV1 & { machineInstallationId: string })[]> {
    const targets = [...new Map(('targets' in params ? params.targets : [params]).map(target =>
        [JSON.stringify([target.machineId, target.machineInstallationId, target.pluginId]), target])).values()];
    if (targets.length === 0) return [];
    const machineSelect = {
            id: true, installationId: true,
            pluginMaterializationRevision: true,
            operationProtocolCapabilities: true,
            operationProtocolCapabilitiesRevision: true,
            revokedAt: true,
            replacedByMachineId: true,
    } as const;
    let currentTargets: readonly ClaimableMaterializationTarget[];
    if ('targets' in params) {
        const machines = [];
        const uniqueMachineIds = [...new Set(targets.map(target => target.machineId))];
        for (const chunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            machines.push(...await params.tx.machine.findMany({
                where: { accountId: params.accountId, id: { in: [...chunk] } },
                select: machineSelect,
            }));
        }
        const currentInstallations = new Set(machines.filter(machine => isClaimableMachineRowV1(machine,
            params.requiredMachineOperationCapability, params.retainedInstallation)).map(machine => JSON.stringify([machine.id, machine.installationId])));
        currentTargets = targets.filter(target => currentInstallations.has(JSON.stringify([target.machineId, target.machineInstallationId])));
    } else {
        const machine = await params.tx.machine.findFirst({ where: { accountId: params.accountId,
            id: params.machineId, installationId: params.machineInstallationId }, select: machineSelect });
        currentTargets = isClaimableMachineRowV1(machine, params.requiredMachineOperationCapability, params.retainedInstallation) ? [params] : [];
    }
    if (currentTargets.length === 0) return [];

    const installationsByMachineId = new Map(currentTargets.map(target => [target.machineId, target.machineInstallationId]));
    const rows: StoredMaterializationRow[] = [];
    if ('targets' in params) {
        const wildcardMachineIds = new Set<string>();
        const exactMachinePluginPairs = new Set<string>();
        for (const target of currentTargets) {
            if (target.pluginId === undefined) {
                wildcardMachineIds.add(target.machineId);
            } else {
                exactMachinePluginPairs.add(`${target.machineId}\0${target.pluginId}`);
            }
        }
        const uniqueMachineIds = [...new Set(currentTargets.map(target => target.machineId))];
        const scopedPluginIds = wildcardMachineIds.size === 0
            ? [...new Set(currentTargets.map(target => target.pluginId!))]
            : null;
        const pushedPluginIds = scopedPluginIds !== null && scopedPluginIds.length > 0 && scopedPluginIds.length <= 200
            ? scopedPluginIds
            : null;
        const fixedBindings = 6 + (params.version === undefined ? 0 : 1) + (pushedPluginIds ? pushedPluginIds.length : 0);
        for (const machineIdChunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings })) {
            const fetched = await params.tx.pluginMachineMaterialization.findMany({
                where: {
                    accountId: params.accountId,
                    serverIdentityId: params.serverIdentityId,
                    machineId: machineIdChunk.length === 1 ? machineIdChunk[0]! : { in: [...machineIdChunk] },
                    ...(pushedPluginIds === null ? {} : {
                        pluginId: pushedPluginIds.length === 1 ? pushedPluginIds[0]! : { in: pushedPluginIds },
                    }),
                    ...(params.version === undefined ? {} : { version: params.version }),
                    enabled: true,
                    trustState: "trusted",
                },
                select: storedMaterializationRowSelect,
            });
            for (const row of fetched) {
                if (wildcardMachineIds.has(row.machineId) || exactMachinePluginPairs.has(`${row.machineId}\0${row.pluginId}`)) {
                    rows.push(row);
                }
            }
        }
    } else {
        rows.push(...await params.tx.pluginMachineMaterialization.findMany({
            where: {
                accountId: params.accountId,
                serverIdentityId: params.serverIdentityId,
                machineId: params.machineId,
                ...(params.pluginId === undefined ? {} : { pluginId: params.pluginId }),
                ...(params.version === undefined ? {} : { version: params.version }),
                enabled: true,
                trustState: "trusted",
            },
            ...(params.orderByMaterializationId ? { orderBy: { materializationId: 'asc' } } : {}),
            select: storedMaterializationRowSelect,
        }));
    }
    if (rows.length === 0) return [];

    const portableRows = rows.filter((row) => row.portableRelease);
    const nonPortablePluginIds = [...new Set(rows.flatMap((row) => (
        row.portableRelease ? [] : [row.pluginId]
    )))];
    const intents = await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, nonPortablePluginIds);
    const intentsByPluginId = new Map(intents.map((intent) => [intent.pluginId, intent] as const));
    const releases: Array<Readonly<{ pluginId: string; version: string; archiveDigestSha256: string; uiSlots: unknown }>> = [];
    const releaseRefs = [...new Map(portableRows.map(row => [`${row.pluginId}\0${row.version}`, row])).values()];
    if (releaseRefs.length > 0) {
        const requestedReleaseKeys = new Set(releaseRefs.map(row => `${row.pluginId}\0${row.version}`));
        const uniqueVersions = [...new Set(releaseRefs.map(row => row.version))];
        if (uniqueVersions.length <= 100) {
            const uniquePluginIds = [...new Set(releaseRefs.map(row => row.pluginId))];
            for (const pluginIdChunk of portableQueryChunks({
                values: uniquePluginIds,
                bindingsPerValue: 1,
                fixedBindings: 3 + uniqueVersions.length,
            })) {
                const found = await params.tx.accountPluginRelease.findMany({
                    where: {
                        accountId: params.accountId,
                        pluginId: pluginIdChunk.length === 1 ? pluginIdChunk[0]! : { in: [...pluginIdChunk] },
                        version: uniqueVersions.length === 1 ? uniqueVersions[0]! : { in: uniqueVersions },
                    },
                    select: releaseCorrespondenceSelect,
                });
                for (const release of found) {
                    if (requestedReleaseKeys.has(`${release.pluginId}\0${release.version}`)) {
                        releases.push(release);
                    }
                }
            }
        } else {
            for (const refs of portableQueryChunks({ values: releaseRefs, bindingsPerValue: 2, fixedBindings: 3 })) {
                const chunkPluginIds = [...new Set(refs.map(row => row.pluginId))];
                const chunkVersions = [...new Set(refs.map(row => row.version))];
                const found = await params.tx.accountPluginRelease.findMany({
                    where: {
                        accountId: params.accountId,
                        pluginId: chunkPluginIds.length === 1 ? chunkPluginIds[0]! : { in: chunkPluginIds },
                        version: chunkVersions.length === 1 ? chunkVersions[0]! : { in: chunkVersions },
                    },
                    select: releaseCorrespondenceSelect,
                });
                for (const release of found) {
                    if (requestedReleaseKeys.has(`${release.pluginId}\0${release.version}`)) {
                        releases.push(release);
                    }
                }
            }
        }
    }
    const releaseFactsByRef = new Map<
        string,
        ReturnType<typeof releaseCorrespondenceFactsFromRow>
    >();
    for (const release of releases) {
        const refKey = `${release.pluginId}\0${release.version}`;
        try {
            releaseFactsByRef.set(refKey, releaseCorrespondenceFactsFromRow(release));
        } catch {
            releaseFactsByRef.set(refKey, null);
        }
    }
    // Parse each release-less intent once per pluginId and index by machineId
    // instead of re-parsing the full machine array on every materialization row (O(M^2) -> O(M)).
    const releaseLessVersionsByPluginId = new Map<
        string,
        Readonly<{ byMachineId: ReadonlyMap<string, string>; legacyVersion: string | null; hasMachines: boolean }> | null
    >();
    for (const [pluginId, intent] of intentsByPluginId) {
        if (intent.desiredVersion !== null) {
            releaseLessVersionsByPluginId.set(pluginId, null);
            continue;
        }
        const parsed = readReleaseLessDeclarationsV2(intent.releaseLessDeclaration, pluginId);
        const byMachineId = new Map<string, string>();
        for (const entry of parsed.machines) {
            if (!byMachineId.has(entry.machineId)) {
                byMachineId.set(entry.machineId, entry.declaration.manifest.version);
            }
        }
        releaseLessVersionsByPluginId.set(pluginId, {
            byMachineId,
            legacyVersion: parsed.legacyDeclaration?.manifest.version ?? null,
            hasMachines: parsed.machines.length > 0,
        });
    }
    const dedupedRows = new Map<string, StoredMaterializationRow>();
    for (const row of rows) {
        dedupedRows.set(`${row.machineId.length}:${row.machineId}\0${row.materializationId}`, row);
    }
    const admitted: Array<PluginMachineMaterializationV1 & { machineInstallationId: string }> = [];
    for (const row of dedupedRows.values()) {
        try {
            const machineInstallationId = installationsByMachineId.get(row.machineId);
            if (machineInstallationId === undefined) continue;
            const materialization = { ...materializationFromRow(row), machineInstallationId };
            if (!materialization.portableRelease) {
                const summary = releaseLessVersionsByPluginId.get(materialization.pluginId);
                if (!summary) continue;
                const expectedVersion = summary.hasMachines
                    ? summary.byMachineId.get(materialization.machineId)
                    : summary.legacyVersion;
                if (expectedVersion === materialization.version) {
                    admitted.push(materialization);
                }
                continue;
            }
            const facts = releaseFactsByRef.get(`${row.pluginId}\0${row.version}`) ?? null;
            if (facts && isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, facts)) {
                admitted.push(materialization);
            }
        } catch {
            // Invalid persisted row is excluded fail-closed.
        }
    }
    return admitted;
}

/**
 * Revalidates the machine installation and its exact current Availability row
 * within the caller's transaction. Consumers use this for admission only;
 * this owner deliberately does not choose an execution source or target.
 */
export async function resolveCurrentClaimablePluginMachineMaterializationTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    machineId: string;
    /** Exact callers bind their installation. Legacy routing resolves the live installation here. */
    machineInstallationId?: string;
    materializationId: string;
    pluginId: string;
    /** Exact release holders supply their version. Occurrence callers use the selected row's version. */
    version?: string;
    requirePersistentMachine?: true;
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1;
}>): Promise<CurrentClaimablePluginMachineMaterialization> {
    const { sql, identifier } = storageSql();
    const installation = params.machineInstallationId === undefined
        ? sql.sql`m.${identifier("installationId")} IS NOT NULL`
        : sql.sql`m.${identifier("installationId")} = ${params.machineInstallationId}`;
    // Machine admission and its materialization must describe the same installation snapshot.
    const [row] = await params.tx.$queryRaw<(Omit<StoredMaterializationRow, "enabled" | "portableRelease">
        & Omit<ClaimableMachineRowV1, "pluginMaterializationRevision"> & {
        installationId: string;
        enabled: boolean | number | bigint;
        portableRelease: boolean | number | bigint;
        pluginMaterializationRevision: bigint | number | string | null;
    })[]>(sql.sql`
        SELECT ${sql.join(Object.keys(storedMaterializationRowSelect).map(name => sql.sql`p.${identifier(name)}`))},
            m.${identifier("installationId")}, m.${identifier("pluginMaterializationRevision")},
            m.${identifier("operationProtocolCapabilities")}, m.${identifier("operationProtocolCapabilitiesRevision")},
            m.${identifier("revokedAt")}, m.${identifier("replacedByMachineId")}
        FROM ${identifier("PluginMachineMaterialization")} p
        JOIN ${identifier("Machine")} m ON m.id = p.${identifier("machineId")} AND m.${identifier("accountId")} = p.${identifier("accountId")}
        WHERE p.${identifier("accountId")} = ${params.accountId} AND p.${identifier("machineId")} = ${params.machineId}
            AND p.${identifier("serverIdentityId")} = ${params.serverIdentityId} AND p.${identifier("materializationId")} = ${params.materializationId}
            AND p.${identifier("pluginId")} = ${params.pluginId} AND ${installation}
            ${params.version === undefined ? sql.empty : sql.sql`AND p.version = ${params.version}`}
            ${params.requirePersistentMachine ? sql.sql`AND m.kind = ${persistentMachineWhere.kind}` : sql.empty}
    `);
    if (!row) return { kind: "notCurrent" };
    const machine = {
        ...row,
        pluginMaterializationRevision: row.pluginMaterializationRevision === null ? null : BigInt(row.pluginMaterializationRevision),
    };
    if (!isClaimableMachineRowV1(machine, params.requiredMachineOperationCapability)) return { kind: "notCurrent" };
    const { pluginMaterializationRevision } = machine;

    let materialization: PluginMachineMaterializationV1;
    try {
        materialization = materializationFromRow({ ...row, enabled: Boolean(row.enabled), portableRelease: Boolean(row.portableRelease) });
    } catch {
        return { kind: "notCurrent" };
    }
    if (!materialization.enabled || materialization.trustState !== "trusted") {
        return { kind: "notCurrent" };
    }
    if (!materialization.portableRelease) {
        const [intent] = await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, [materialization.pluginId]);
        const declarationDigestSha256 = releaseLessDeclarationDigestForMaterialization(
            materialization,
            intent,
        );
        return declarationDigestSha256 === null
            ? { kind: "notCurrent" }
            : {
                kind: "current",
                materialization,
                declarationDigestSha256,
                machineInstallationId: row.installationId,
                pluginMaterializationRevision,
                ...(intent ? { declarationIntent: intent } : {}),
            };
    }
    if (
        materialization.archiveDigestSha256 !== undefined
        && await hasExactAccountReleaseCorrespondenceTx({
            tx: params.tx,
            accountId: params.accountId,
            materialization,
        })
    ) {
        return {
            kind: "current",
            materialization,
            declarationDigestSha256: materialization.archiveDigestSha256,
            machineInstallationId: row.installationId,
            pluginMaterializationRevision,
        };
    }
    return { kind: "notCurrent" };
}
