import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import type { ParsedPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginAccountAvailabilityIntentReadResponseV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginUiArtifactDigestV1Schema, type PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';

import type { Tx } from "@/storage/inTx";
import { readDeclarationIntentIdentitiesTx, readSelectedDeclarationManifestsTx, type DeclarationIntentIdentity } from './declarationReadRows';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/**
 * The admitted normalized manifest a daemon-selected (bundled first-party,
 * trusted development, drop-in) host claimed for a release-less Account
 * intent. The digest is computed here, never supplied by the claimant.
 */
export type ReleaseLessDeclarationV1 = Readonly<{
    manifestDigestSha256: PluginUiArtifactDigestV1;
    manifest: ParsedPluginManifestV2;
}>;

export type PluginDeclarationMachineV1 = Readonly<{
    machineId: string;
    machineInstallationId?: string;
}>;

type MachineReleaseLessDeclarationV2 = Readonly<{
    machineId: string;
    machineInstallationId: string;
    declaration: ReleaseLessDeclarationV1;
}>;

/** Versioned replacement of the existing private declaration column, not another registry. */
export type ReleaseLessDeclarationsV2 = Readonly<{
    schemaVersion: 2;
    machines: readonly MachineReleaseLessDeclarationV2[];
    legacyDeclaration: ReleaseLessDeclarationV1 | null;
}>;

type DeclarationReferenceV3 = Readonly<{
    manifestDigestSha256: PluginUiArtifactDigestV1;
    manifest: Pick<ParsedPluginManifestV2, 'schemaVersion' | 'id' | 'version'> & { contributes: Record<string, never> };
}>;

/** Bodies stay inside their Account/plugin row; Machines refer to the existing digest. */
export type ReleaseLessDeclarationsV3 = Readonly<{
    schemaVersion: 3;
    manifests: Readonly<Record<string, ParsedPluginManifestV2>>;
    machines: readonly Readonly<{ machineId: string; machineInstallationId: string; declaration: DeclarationReferenceV3 }>[];
    legacyDeclaration: DeclarationReferenceV3 | null;
}>;

type ReleaseLessDeclarationsV4 = Readonly<Omit<ReleaseLessDeclarationsV3, 'schemaVersion' | 'manifests'> & {
    schemaVersion: 4;
}>;

export type PluginDeclarationChange = Readonly<{
    referenceText: string;
    inserted: ReadonlyArray<Readonly<{ digest: string; manifestText: string }>>;
    retired: readonly string[];
}>;

export function isSplitReleaseLessDeclaration(stored: unknown): boolean {
    return stored !== null && typeof stored === 'object' && 'schemaVersion' in stored && stored.schemaVersion === 4;
}

/** Render references and new bodies before taking the Account publication lock. */
export function planPluginDeclarationChange(
    previous: unknown,
    merged: ReleaseLessDeclarationsV3,
    claimed: ReleaseLessDeclarationV1,
): PluginDeclarationChange {
    const held = new Set<string>();
    if (isSplitReleaseLessDeclaration(previous)) {
        const store = readReleaseLessDeclarationsV2(previous, claimed.manifest.id);
        for (const machine of store.machines) held.add(machine.declaration.manifestDigestSha256);
        if (store.legacyDeclaration) held.add(store.legacyDeclaration.manifestDigestSha256);
    }
    const { manifests, machines, legacyDeclaration } = merged;
    const references: ReleaseLessDeclarationsV4 = { schemaVersion: 4, machines, legacyDeclaration };
    const next = new Set(Object.keys(manifests));
    const inserted = Object.entries(manifests).flatMap(([digest, manifest]) => held.has(digest) ? []
        : [{ digest, manifestText: JSON.stringify(digest === claimed.manifestDigestSha256 ? claimed.manifest : manifest) }]);
    return { referenceText: JSON.stringify(references), inserted,
        retired: [...held].filter(digest => !next.has(digest)) };
}

/**
 * References left once a Machine is gone for good, and the bodies nobody else
 * holds. Null when this row has nothing to drop; inline rows of older formats
 * keep their bodies in place until a claim or the backfill splits them.
 */
export function planMachineDeclarationRemoval(stored: unknown, pluginId: string, machineId: string):
    Readonly<{ referenceText: string | null; retired: readonly string[] }> | null {
    if (!isSplitReleaseLessDeclaration(stored)) return null;
    const { machines: held, legacyDeclaration } = readReleaseLessDeclarationsV2(stored, pluginId);
    const machines = held.filter(entry => entry.machineId !== machineId);
    if (machines.length === held.length) return null;
    const kept = new Set<string>(machines.map(entry => entry.declaration.manifestDigestSha256));
    if (legacyDeclaration) kept.add(legacyDeclaration.manifestDigestSha256);
    return {
        referenceText: kept.size === 0 ? null : JSON.stringify({ schemaVersion: 4, machines, legacyDeclaration }),
        retired: [...new Set(held.map(entry => entry.declaration.manifestDigestSha256))].filter(digest => !kept.has(digest)),
    };
}

/** Physical encoding only: admission, provenance and currentness remain unchanged. */
export function compactReleaseLessDeclarations(stored: unknown, pluginId: string): ReleaseLessDeclarationsV3 {
    const expanded = readReleaseLessDeclarationsV2(stored, pluginId);
    const manifests: Record<string, ParsedPluginManifestV2> = {};
    const reference = (declaration: ReleaseLessDeclarationV1): DeclarationReferenceV3 => {
        manifests[declaration.manifestDigestSha256] = declaration.manifest;
        const { schemaVersion, id, version } = declaration.manifest;
        return { manifestDigestSha256: declaration.manifestDigestSha256,
            manifest: { schemaVersion, id, version, contributes: {} } };
    };
    const machines = expanded.machines.map(entry => ({ ...entry, declaration: reference(entry.declaration) }));
    const legacyDeclaration = expanded.legacyDeclaration ? reference(expanded.legacyDeclaration) : null;
    return { schemaVersion: 3, manifests, machines, legacyDeclaration };
}

/**
 * The manifest that currently declares a plugin's Account-scoped
 * contributions (webhooks, automation Events) for one exact version, plus the
 * declaration identity Event definitions bind to: the selected release's
 * archive digest, or the claimed manifest digest of a release-less intent.
 */
export type CurrentPluginDeclarationV1 = Readonly<{
    manifest: ParsedPluginManifestV2;
    declarationDigestSha256: PluginUiArtifactDigestV1;
}>;

type StoredDeclarationIntentRow = Readonly<{
    enabled: boolean;
    desiredVersion: string | null;
    releaseLessDeclaration: unknown;
}>;

/** Projects the already-read Account selection without rereading its immutable declaration. */
export function readCurrentPluginDeclarationV1(params: Readonly<{
    pluginId: string;
    intent: StoredDeclarationIntentRow | null | undefined;
    release: Readonly<{ version: string; normalizedManifest: unknown; archiveDigestSha256: unknown }> | null | undefined;
    machineId?: string;
    machineInstallationId?: string;
}>): CurrentPluginDeclarationV1 | null {
    const { intent, pluginId, release } = params;
    if (!intent?.enabled) return null;
    if (intent.desiredVersion !== null) {
        if (release?.version !== intent.desiredVersion) return null;
        const manifest = readStoredPluginManifestV2(release.normalizedManifest, pluginId);
        const digest = PluginUiArtifactDigestV1Schema.safeParse(release.archiveDigestSha256);
        return manifest?.version === intent.desiredVersion && digest.success
            ? { manifest, declarationDigestSha256: digest.data } : null;
    }
    const declaration = readCurrentReleaseLessDeclarationV1(intent, pluginId,
        params.machineId === undefined ? undefined : { machineId: params.machineId,
            ...(params.machineInstallationId === undefined ? {} : { machineInstallationId: params.machineInstallationId }) });
    return declaration ? { manifest: declaration.manifest, declarationDigestSha256: declaration.manifestDigestSha256 } : null;
}

export function createReleaseLessDeclarationV1(manifest: ParsedPluginManifestV2): ReleaseLessDeclarationV1 {
    return {
        manifestDigestSha256: computePluginManifestDigestV2(manifest),
        manifest,
    };
}

/**
 * Claims and release publication validate and normalize the body before the
 * sole Availability writer stores it. Reads check its identifying envelope;
 * they do not re-admit every contribution in that server-owned body.
 */
function hasStoredManifestIdentity(stored: unknown, pluginId: string): boolean {
    if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return false;
    const value = stored as Readonly<Record<string, unknown>>;
    if (value.schemaVersion !== 2 || value.id !== pluginId || typeof value.version !== "string"
            || value.contributes === null || typeof value.contributes !== "object" || Array.isArray(value.contributes)) return false;
    return true;
}

export function readStoredPluginManifestV2(stored: unknown, pluginId: string): ParsedPluginManifestV2 | null {
    if (!hasStoredManifestIdentity(stored, pluginId)) return null;
    // This database boundary reads the normalized output of the validated producer above.
    return stored as ParsedPluginManifestV2;
}

function readReleaseLessDeclarationEnvelope(
    stored: unknown,
    pluginId: string,
) {
    if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return null;
    const value = stored as Readonly<Record<string, unknown>>;
    const digest = PluginUiArtifactDigestV1Schema.safeParse(value.manifestDigestSha256);
    if (!digest.success || !hasStoredManifestIdentity(value.manifest, pluginId)) return null;
    return { manifestDigestSha256: digest.data, manifest: value.manifest };
}

function readReleaseLessDeclarationV1(stored: unknown, pluginId: string): ReleaseLessDeclarationV1 | null {
    const envelope = readReleaseLessDeclarationEnvelope(stored, pluginId);
    return envelope ? { ...envelope, manifest: envelope.manifest as ParsedPluginManifestV2 } : null;
}

function readReleaseLessDeclarations<T>(stored: unknown, pluginId: string,
    readDeclaration: (stored: unknown, pluginId: string, entry: number | 'legacy' | 'root') => T | null,
) {
    if (stored !== null && typeof stored === "object" && !Array.isArray(stored)
        && "schemaVersion" in stored && (stored.schemaVersion === 2 || stored.schemaVersion === 3 || stored.schemaVersion === 4)
        && "machines" in stored && Array.isArray(stored.machines)) {
        const read = (entry: unknown, location: number | 'legacy') => {
            if (stored.schemaVersion !== 3) return readDeclaration(entry, pluginId, location);
            if (!('manifests' in stored) || stored.manifests === null || typeof stored.manifests !== 'object'
                || entry === null || typeof entry !== 'object' || !('manifestDigestSha256' in entry)
                || typeof entry.manifestDigestSha256 !== 'string') return null;
            const bodies = stored.manifests as Readonly<Record<string, unknown>>;
            return readDeclaration({ ...entry, manifest: bodies[entry.manifestDigestSha256] }, pluginId, location);
        };
        const machines = stored.machines.flatMap((entry: unknown, index: number) => {
            if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
            const value = entry as Readonly<Record<string, unknown>>;
            const declaration = read(value.declaration, index);
            return typeof value.machineId === "string" && typeof value.machineInstallationId === "string" && declaration
                ? [{ machineId: value.machineId, machineInstallationId: value.machineInstallationId, declaration }] : [];
        });
        return { schemaVersion: 2 as const, machines,
            legacyDeclaration: read("legacyDeclaration" in stored ? stored.legacyDeclaration : null, 'legacy') };
    }
    // Supported old daemon/stored-row shape has no Machine provenance. Never assign it one.
    return { schemaVersion: 2 as const, machines: [], legacyDeclaration: readDeclaration(stored, pluginId, 'root') };
}

export function readReleaseLessDeclarationsV2(stored: unknown, pluginId: string): ReleaseLessDeclarationsV2 {
    return readReleaseLessDeclarations(stored, pluginId, readReleaseLessDeclarationV1);
}

function selectCurrentReleaseLessDeclaration<T extends Readonly<{ manifestDigestSha256: PluginUiArtifactDigestV1 }>>(
    store: Readonly<{ machines: readonly Readonly<{ machineId: string; machineInstallationId: string; declaration: T }>[];
        legacyDeclaration: T | null }>,
    machine?: PluginDeclarationMachineV1,
): T | null {
    if (store.machines.length === 0) return store.legacyDeclaration;
    if (machine) {
        return store.machines.find(entry => entry.machineId === machine.machineId
            && (machine.machineInstallationId === undefined || entry.machineInstallationId === machine.machineInstallationId))?.declaration ?? null;
    }
    // An Account-wide single declaration exists only when every Machine agrees.
    const first = store.machines[0]!.declaration;
    return store.machines.every(entry => entry.declaration.manifestDigestSha256 === first.manifestDigestSha256) ? first : null;
}

type ReleaseLessDeclarationListSummary = Readonly<{
    currentDeclaration: Readonly<{ manifestDigestSha256: PluginUiArtifactDigestV1; manifestPath: readonly string[]; manifestVersion: string }> | null;
    machineDeclarations: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['machineDeclarations']>;
}>;

function declarationManifestPath(location: number | 'legacy' | 'root'): readonly string[] {
    return typeof location === 'number' ? ['machines', String(location), 'declaration', 'manifest']
        : location === 'legacy' ? ['legacyDeclaration', 'manifest'] : ['manifest'];
}

/**
 * The held declaration with this digest and its storage path, through the same
 * envelope parser. Over body-free identities its manifest carries no contributions.
 */
export function findReleaseLessDeclarationByDigest(stored: unknown, pluginId: string, digest: string):
    Readonly<{ declaration: ReleaseLessDeclarationV1; manifestPath: readonly string[] }> | null {
    const store = readReleaseLessDeclarations(stored, pluginId, (entry, id, location) => {
        const declaration = readReleaseLessDeclarationV1(entry, id);
        return declaration ? { declaration, manifestPath: declarationManifestPath(location) } : null;
    });
    return [...store.machines.map(entry => entry.declaration), store.legacyDeclaration]
        .find(held => held?.declaration.manifestDigestSha256 === digest) ?? null;
}

/** Select from body-free storage identities through the same parser and currentness owner. */
export function readReleaseLessDeclarationListSummary(stored: unknown, pluginId: string, machine?: PluginDeclarationMachineV1): ReleaseLessDeclarationListSummary {
    const store = readReleaseLessDeclarations(stored, pluginId, (entry, id, location) => {
        const envelope = readReleaseLessDeclarationEnvelope(entry, id);
        if (!envelope) return null;
        return { manifestDigestSha256: envelope.manifestDigestSha256, manifestPath: declarationManifestPath(location),
            manifestVersion: (envelope.manifest as ParsedPluginManifestV2).version };
    });
    return {
        currentDeclaration: selectCurrentReleaseLessDeclaration(store, machine),
        machineDeclarations: store.machines.map(entry => ({ machineId: entry.machineId,
            machineInstallationId: entry.machineInstallationId,
            declaration: { declarationDigestSha256: entry.declaration.manifestDigestSha256 } })),
    };
}

/** Merge one authenticated publisher's declaration without choosing between Machines or versions. */
export function mergeReleaseLessDeclarationV2(params: Readonly<{
    stored: unknown;
    declaration: ReleaseLessDeclarationV1;
    publisher?: Readonly<{ machineId: string; installationId: string }>;
}>): Readonly<{ stored: ReleaseLessDeclarationsV3; unchanged: boolean }> {
    const store = readReleaseLessDeclarationsV2(params.stored, params.declaration.manifest.id);
    if (!params.publisher) {
        return { stored: compactReleaseLessDeclarations(store.machines.length === 0 ? params.declaration : { ...store, legacyDeclaration: params.declaration }, params.declaration.manifest.id),
            unchanged: store.legacyDeclaration?.manifestDigestSha256 === params.declaration.manifestDigestSha256 };
    }
    const publisher = params.publisher;
    const incumbent = store.machines.find(entry => entry.machineId === publisher.machineId);
    return { stored: compactReleaseLessDeclarations({ ...store, machines: [
        ...store.machines.filter(entry => entry.machineId !== publisher.machineId),
        { machineId: publisher.machineId, machineInstallationId: publisher.installationId, declaration: params.declaration },
    ].sort((left, right) => left.machineId.localeCompare(right.machineId)) }, params.declaration.manifest.id),
    unchanged: incumbent?.machineInstallationId === publisher.installationId
        && incumbent.declaration.manifestDigestSha256 === params.declaration.manifestDigestSha256 };
}

/** The Account-wide projection is derived from the Machine entries at the same owner. */
export function readCurrentMachinePluginDeclarationsV1(
    intent: StoredDeclarationIntentRow | null | undefined,
    pluginId: string,
): { machineId: string; machineInstallationId: string; declaration: CurrentPluginDeclarationV1 }[] {
    if (!intent?.enabled || intent.desiredVersion !== null) return [];
    return readReleaseLessDeclarationsV2(intent.releaseLessDeclaration, pluginId).machines.map(entry => ({
        machineId: entry.machineId,
        machineInstallationId: entry.machineInstallationId,
        declaration: { manifest: entry.declaration.manifest, declarationDigestSha256: entry.declaration.manifestDigestSha256 },
    }));
}

/**
 * Content-addressed bodies of the release-less declarations an enabled intent
 * currently holds (Machine entries and the legacy declaration), each requested
 * digest at most once. A selected release's body is its release facts.
 */
export async function readReleaseLessDeclarationBodiesTx(
    tx: Tx,
    accountId: string,
    intent: StoredDeclarationIntentRow | null | undefined,
    pluginId: string,
    digests: readonly PluginUiArtifactDigestV1[],
): Promise<readonly CurrentPluginDeclarationV1[]> {
    if (!intent?.enabled || intent.desiredVersion !== null) return [];
    const store = readReleaseLessDeclarations(intent.releaseLessDeclaration, pluginId, (entry, id, location) => {
        const envelope = readReleaseLessDeclarationEnvelope(entry, id);
        return envelope ? { digest: envelope.manifestDigestSha256, path: declarationManifestPath(location) } : null;
    });
    const held = new Map(store.machines.map(({ declaration }) => [declaration.digest, declaration.path] as const));
    if (store.legacyDeclaration) held.set(store.legacyDeclaration.digest, store.legacyDeclaration.path);
    const selected = [...new Set(digests)].flatMap(digest => {
        const path = held.get(digest);
        return path ? [{ key: digest, pluginId, path, declarationDigestSha256: digest }] : [];
    });
    const bodies = await readSelectedDeclarationManifestsTx(tx, accountId, selected);
    return selected.flatMap(({ key, declarationDigestSha256 }) => {
        const manifest = readStoredPluginManifestV2(bodies.get(key), pluginId);
        return manifest ? [{ declarationDigestSha256, manifest }] : [];
    });
}

/** Read the declaration selected by this Account for an Account-scoped operation. */
export async function readAccountSelectedPluginDeclarationInTx(tx: Tx, accountId: string, pluginId: string) {
    const intent = await tx.accountPluginIntent.findUnique({
        where: { accountId_pluginId: { accountId, pluginId } },
        select: { enabled: true, desiredVersion: true, releaseLessDeclaration: true },
    });
    const release = intent?.enabled && intent.desiredVersion ? await tx.accountPluginRelease.findUnique({
        where: { accountId_pluginId_version: { accountId, pluginId, version: intent.desiredVersion } },
        select: { version: true, normalizedManifest: true, archiveDigestSha256: true },
    }) : null;
    return readCurrentPluginDeclarationTx(tx, accountId, { pluginId, intent, release });
}

/** Hydrate only the selected body when the caller consumes contributions. */
export async function readCurrentPluginDeclarationTx(
    tx: Tx,
    accountId: string,
    params: Parameters<typeof readCurrentPluginDeclarationV1>[0],
): Promise<CurrentPluginDeclarationV1 | null> {
    const { intent, pluginId } = params;
    if (!intent?.enabled) return null;
    if (intent.desiredVersion !== null || !isSplitReleaseLessDeclaration(intent.releaseLessDeclaration)) {
        return readCurrentPluginDeclarationV1(params);
    }
    const machine = params.machineId === undefined ? undefined : { machineId: params.machineId,
        ...(params.machineInstallationId === undefined ? {} : { machineInstallationId: params.machineInstallationId }) };
    const current = readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, pluginId, machine).currentDeclaration;
    if (!current) return null;
    const selected = await readSelectedDeclarationManifestsTx(tx, accountId, [{ key: pluginId, pluginId,
        path: current.manifestPath, declarationDigestSha256: current.manifestDigestSha256 }]);
    const manifest = readStoredPluginManifestV2(selected.get(pluginId), pluginId);
    return manifest?.version === current.manifestVersion
        ? { manifest, declarationDigestSha256: current.manifestDigestSha256 } : null;
}

/**
 * The release-less declaration of an intent, only while no release is
 * selected: a present-user release selection always wins over a claim.
 */
export function readCurrentReleaseLessDeclarationV1(
    intent: Readonly<{ desiredVersion: string | null; releaseLessDeclaration: unknown }> | null | undefined,
    pluginId: string,
    machine?: PluginDeclarationMachineV1,
): ReleaseLessDeclarationV1 | null {
    if (!intent || intent.desiredVersion !== null) return null;
    const store = readReleaseLessDeclarationsV2(intent.releaseLessDeclaration, pluginId);
    return selectCurrentReleaseLessDeclaration(store, machine);
}

/** An enabled intent that selects either a portable release or a claimed declaration. */
export function isPluginIntentSelectingDeclarationV1(
    intent: StoredDeclarationIntentRow | null | undefined,
    pluginId: string,
): boolean {
    return intent?.enabled === true
        && (intent.desiredVersion !== null || readReleaseLessDeclarationsV2(intent.releaseLessDeclaration, pluginId).machines.length > 0
            || readCurrentReleaseLessDeclarationV1(intent, pluginId) !== null);
}

function declarationRefKey(pluginId: string, version: string, machineId?: string, machineInstallationId?: string): string {
    return `${pluginId}\0${version}${machineId === undefined ? "" : `\0${machineId}\0${machineInstallationId ?? ""}`}`;
}

/**
 * The one current-declaration reader for Account-scoped plugin contributions.
 * An exact `pluginId@version` is current only while the Account intent is
 * enabled and selects it: through the selected portable release, or, when no
 * release is selected, through the release-less declaration its host claimed.
 * Fixed database work regardless of the number of refs.
 */
export async function resolveCurrentPluginDeclarationsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    refs: readonly Readonly<{ pluginId: string; version: string; machineId?: string; machineInstallationId?: string;
        /** Recheck selection by identity while reusing this previously admitted immutable body. */
        admittedDeclaration?: CurrentPluginDeclarationV1 }>[];
    prefetchedIntents?: ReadonlyMap<string, DeclarationIntentIdentity | null>;
}>): Promise<ReadonlyMap<string, CurrentPluginDeclarationV1>> {
    const resolved = new Map<string, CurrentPluginDeclarationV1>();
    if (params.refs.length === 0) return resolved;
    const pluginIds = [...new Set(params.refs.map((ref) => ref.pluginId))];
    const missingIntentPluginIds = params.prefetchedIntents
        ? pluginIds.filter((pluginId) => !params.prefetchedIntents!.has(pluginId))
        : pluginIds;
    const intents = missingIntentPluginIds.length > 0
        ? await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, missingIntentPluginIds)
        : [];
    const intentsByPluginId = new Map<string, DeclarationIntentIdentity>();
    if (params.prefetchedIntents) {
        for (const pluginId of pluginIds) {
            const prefetched = params.prefetchedIntents.get(pluginId);
            if (prefetched) intentsByPluginId.set(pluginId, prefetched);
        }
    }
    for (const intent of intents) {
        intentsByPluginId.set(intent.pluginId, intent);
    }
    const releaseRefs = new Map<string, typeof params.refs[number]>();
    for (const ref of params.refs) {
        if (intentsByPluginId.get(ref.pluginId)?.desiredVersion !== ref.version) continue;
        const key = declarationRefKey(ref.pluginId, ref.version);
        // A mixed batch fetches a body only when one of its consumers needs it.
        if (!releaseRefs.has(key) || !ref.admittedDeclaration) releaseRefs.set(key, ref);
    }
    const releases: Array<Readonly<{ pluginId: string; version: string; archiveDigestSha256: unknown;
        normalizedManifest?: unknown }>> = [];
    for (const reuseAdmitted of [false, true]) {
        const requested = [...releaseRefs.values()].filter(ref => Boolean(ref.admittedDeclaration) === reuseAdmitted);
        if (requested.length === 0) continue;
        const requestedKeys = new Set(requested.map(ref => declarationRefKey(ref.pluginId, ref.version)));
        const uniqueVersions = [...new Set(requested.map(ref => ref.version))];
        const select = { pluginId: true, version: true, archiveDigestSha256: true, normalizedManifest: !reuseAdmitted } as const;
        if (uniqueVersions.length <= 100) {
            const uniquePluginIds = [...new Set(requested.map(ref => ref.pluginId))];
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
                    select,
                });
                for (const release of found) {
                    if (requestedKeys.has(declarationRefKey(release.pluginId, release.version))) {
                        releases.push(release);
                    }
                }
            }
        } else {
            for (const refs of portableQueryChunks({ values: requested, bindingsPerValue: 2, fixedBindings: 3 })) {
                const chunkPluginIds = [...new Set(refs.map(ref => ref.pluginId))];
                const chunkVersions = [...new Set(refs.map(ref => ref.version))];
                const found = await params.tx.accountPluginRelease.findMany({
                    where: {
                        accountId: params.accountId,
                        pluginId: chunkPluginIds.length === 1 ? chunkPluginIds[0]! : { in: chunkPluginIds },
                        version: chunkVersions.length === 1 ? chunkVersions[0]! : { in: chunkVersions },
                    },
                    select,
                });
                for (const release of found) {
                    if (requestedKeys.has(declarationRefKey(release.pluginId, release.version))) {
                        releases.push(release);
                    }
                }
            }
        }
    }
    const releasesByRef = new Map(releases.map((release) => [
        declarationRefKey(release.pluginId, release.version),
        release,
    ] as const));
    const selected = new Map(params.refs.flatMap(ref => {
        const intent = intentsByPluginId.get(ref.pluginId);
        if (ref.admittedDeclaration || !intent?.enabled || intent.desiredVersion !== null) return [];
        const current = readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, ref.pluginId,
            ref.machineId === undefined ? undefined : { machineId: ref.machineId,
                ...(ref.machineInstallationId === undefined ? {} : { machineInstallationId: ref.machineInstallationId }) }).currentDeclaration;
        if (!current || current.manifestVersion !== ref.version) return [];
        const key = declarationRefKey(ref.pluginId, ref.version, ref.machineId, ref.machineInstallationId);
        return [[key, { key, pluginId: ref.pluginId, path: current.manifestPath,
            declarationDigestSha256: current.manifestDigestSha256 }] as const];
    }));
    const manifests = await readSelectedDeclarationManifestsTx(params.tx, params.accountId, [...selected.values()]);
    for (const ref of params.refs) {
        const intent = intentsByPluginId.get(ref.pluginId);
        const key = declarationRefKey(ref.pluginId, ref.version, ref.machineId, ref.machineInstallationId);
        const chosen = selected.get(key);
        const manifest = chosen ? readStoredPluginManifestV2(manifests.get(key), ref.pluginId) : null;
        const admitted = ref.admittedDeclaration;
        const release = releasesByRef.get(declarationRefKey(ref.pluginId, ref.version));
        const declaration = !admitted && intent?.desiredVersion === null
            ? chosen && manifest ? { manifest, declarationDigestSha256: chosen.declarationDigestSha256 } : null
            : admitted && intent?.enabled && intent.desiredVersion === null
                ? (() => {
                    const current = readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, ref.pluginId,
                        ref.machineId === undefined ? undefined : { machineId: ref.machineId,
                            ...(ref.machineInstallationId === undefined ? {} : { machineInstallationId: ref.machineInstallationId }) }).currentDeclaration;
                    return current && current.manifestVersion === ref.version
                        && current.manifestDigestSha256 === admitted.declarationDigestSha256
                        ? { manifest: admitted.manifest, declarationDigestSha256: current.manifestDigestSha256 }
                        : null;
                })()
                : readCurrentPluginDeclarationV1({ ...ref, intent,
                    release: release && { ...release, normalizedManifest: admitted?.manifest ?? release.normalizedManifest } });
        if (declaration?.manifest.version === ref.version
            && (!admitted || (admitted.manifest.id === ref.pluginId && admitted.manifest.version === ref.version
                && declaration.declarationDigestSha256 === admitted.declarationDigestSha256))) {
            resolved.set(key, admitted ?? declaration);
        }
    }
    return resolved;
}

export async function resolveCurrentPluginDeclarationTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    version: string;
    machineId?: string;
    machineInstallationId?: string;
    admittedDeclaration?: CurrentPluginDeclarationV1;
    prefetchedIntents?: ReadonlyMap<string, DeclarationIntentIdentity | null>;
}>): Promise<CurrentPluginDeclarationV1 | null> {
    const resolved = await resolveCurrentPluginDeclarationsTx({
        tx: params.tx,
        accountId: params.accountId,
        refs: [params],
        ...(params.prefetchedIntents ? { prefetchedIntents: params.prefetchedIntents } : {}),
    });
    return resolved.get(declarationRefKey(params.pluginId, params.version, params.machineId, params.machineInstallationId)) ?? null;
}

/**
 * Whether the Account selects any declaration of this plugin for the exact
 * Machine installation, read body-free. A refusal uses it to tell a missing
 * installation declaration from a selected one that does not match.
 */
export async function hasCurrentPluginDeclarationSelectionTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    machineId: string;
    machineInstallationId: string;
}>): Promise<boolean> {
    const [intent] = await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, [params.pluginId]);
    if (!intent?.enabled) return false;
    if (intent.desiredVersion !== null) return true;
    return readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, params.pluginId,
        { machineId: params.machineId, machineInstallationId: params.machineInstallationId }).currentDeclaration !== null;
}

export function currentPluginDeclarationKeyV1(pluginId: string, version: string, machineId?: string, machineInstallationId?: string): string {
    return declarationRefKey(pluginId, version, machineId, machineInstallationId);
}
