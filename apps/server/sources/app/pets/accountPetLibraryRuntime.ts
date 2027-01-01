import { readPetsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import type { RetentionRule } from "@/app/retention/runtime/retentionRuleRegistry";
import { accountPetPrivateFiles, createAccountPetPrivateFileKey } from "@/storage/blob/files";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";

import { createPrismaAccountPetLibraryPersistence } from "./accountPetLibraryPersistence";
import { createAccountPetLibraryServices, type AccountPetLibraryServices } from "./accountPetLibraryService";

type DefaultAccountPetLibraryServicesCache = Readonly<{
    key: string;
    services: AccountPetLibraryServices;
}>;

let defaultAccountPetLibraryServicesCache: DefaultAccountPetLibraryServicesCache | null = null;

function createDefaultAccountPetLibraryServicesCacheKey(params: {
    maxManifestBytes: number;
    maxCanonicalSpritesheetBytes: number;
    maxCanonicalPackageBytes: number;
    maxImportedPetsPerAccount: number;
    maxImportedPetBytesPerAccount: number;
}): string {
    return JSON.stringify(params);
}

export function getDefaultAccountPetLibraryServices() {
    const petsFeatureEnv = readPetsFeatureEnv(process.env);
    const key = createDefaultAccountPetLibraryServicesCacheKey({
        maxManifestBytes: petsFeatureEnv.maxManifestBytes,
        maxCanonicalSpritesheetBytes: petsFeatureEnv.maxCanonicalSpritesheetBytes,
        maxCanonicalPackageBytes: petsFeatureEnv.maxCanonicalPackageBytes,
        maxImportedPetsPerAccount: petsFeatureEnv.maxImportedPetsPerAccount,
        maxImportedPetBytesPerAccount: petsFeatureEnv.maxImportedPetBytesPerAccount,
    });

    if (defaultAccountPetLibraryServicesCache?.key === key) {
        return defaultAccountPetLibraryServicesCache.services;
    }

    const services = createAccountPetLibraryServices({
        privateFiles: accountPetPrivateFiles,
        createPrivateFileKey: createAccountPetPrivateFileKey,
        persistence: createPrismaAccountPetLibraryPersistence(),
        maxManifestBytes: petsFeatureEnv.maxManifestBytes,
        maxSpritesheetBytes: petsFeatureEnv.maxCanonicalSpritesheetBytes,
        maxPackageBytes: petsFeatureEnv.maxCanonicalPackageBytes,
        maxImportedPetsPerAccount: petsFeatureEnv.maxImportedPetsPerAccount,
        maxImportedPetBytesPerAccount: petsFeatureEnv.maxImportedPetBytesPerAccount,
    });
    defaultAccountPetLibraryServicesCache = { key, services };
    return services;
}

export async function deleteDefaultAccountPetPrivateObject(objectKey: string): Promise<void> {
    await accountPetPrivateFiles.deletePrivateFile(objectKey);
}

export function createDeletedPetAssetCleanupRule(): RetentionRule {
    const id = "deletedPetAssets";
    let afterId: string | undefined;
    return {
        id,
        scheduledMaintenance: true,
        async run({ batchSize, shouldContinue }) {
            const assets = await db.accountPetAsset.findMany({
                where: { id: { gt: afterId }, petPackage: { deletedAt: { not: null } } },
                orderBy: { id: "asc" },
                take: batchSize,
                select: { id: true, objectKey: true },
            });
            let candidatesExamined = 0;
            let deleted = 0;
            let failed = 0;
            for (const asset of assets) {
                if (shouldContinue && !shouldContinue()) break;
                afterId = asset.id;
                candidatesExamined++;
                try {
                    await deleteDefaultAccountPetPrivateObject(asset.objectKey);
                    deleted += (await db.accountPetAsset.deleteMany({ where: { id: asset.id } })).count;
                } catch {
                    failed++;
                }
            }
            if (failed > 0) log({ module: "pets", level: "warn", failed }, "Could not reclaim deleted pet assets");
            return { id, deleted, deferred: failed, candidatesExamined,
                hasMore: candidatesExamined < assets.length || assets.length === batchSize };
        },
    };
}
