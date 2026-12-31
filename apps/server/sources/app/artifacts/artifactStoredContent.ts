import { isDeepStrictEqual } from "node:util";
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { isPlainArtifactDataKeyMarker, isPlainArtifactStoredContent, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactPrivateRevisionMetadataV1Schema, ArtifactPrivateRevisionMetadataV1StoredSchema, projectArtifactReaderProvenanceV1, type ArtifactPrivateRevisionMetadataV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { isLegacyEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { decodeArtifactKindV1, readArtifactKindFromHintV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { StoredJsonContentEnvelopeSchema, isStoredJsonContentEnvelopeModeCompatible, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { createStoredReadSchema } from "@happier-dev/protocol/json/storedReadSchema";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

import { resolveEffectiveAccountEncryptionModeFromAccountRow, type EffectiveAccountEncryptionMode } from "@/app/encryption/accountEncryptionMode";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { decryptString, encryptString, ServerSealingKeyUnavailableError } from "@/modules/encrypt";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const ArtifactDbSealedContentV1Schema = createStoredReadSchema(z.strictObject({
    t: z.literal("sealed_v1"),
    c: z.string().check(z.minLength(1)),
}));

// Transfers clear the Account's slot and retain the existing recipient envelope suite.
export function artifactRecipientEnvelopeSuite(ownerIsTeam: boolean, ownerKeySlot: Uint8Array): 'other' | undefined {
    return ownerIsTeam && ownerKeySlot.byteLength !== 0 ? 'other' : undefined;
}

type ArtifactContentField = "header" | "body" | "provenance";
export type ArtifactStorageOwner = Readonly<{ owner: ArtifactOwnerV1; accountId?: never }>
    | Readonly<{ accountId: string; owner?: never }>;

export const HOSTED_DEPLOYMENT_ARTIFACT_STORED_KINDS_V1 = [
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
] as const;

export function isHostedDeploymentArtifactStoredKind(kind: string | null): boolean {
    return kind !== null && HOSTED_DEPLOYMENT_ARTIFACT_STORED_KINDS_V1.includes(kind as typeof HOSTED_DEPLOYMENT_ARTIFACT_STORED_KINDS_V1[number]);
}

/** Private metadata follows Account mode and its independent key, never the public content key. */
type ArtifactProvenanceModeParams = Readonly<{
    mode: EffectiveAccountEncryptionMode; artifactId: string; bodyVersion: number;
    provenance: Uint8Array | null | undefined; provenanceDataEncryptionKey: Uint8Array | null | undefined;
}>;

export function artifactProvenanceMatchesAccountMode(params: ArtifactProvenanceModeParams & Readonly<{
    accountRecipientAdmitted?: boolean;
    actorAccountId?: string;
}>): boolean {
    return provenanceMatchesAccountMode(params, ArtifactPrivateRevisionMetadataV1Schema, envelope =>
        isLegacyEncryptedDataKeyEnvelopeV1(envelope) || (params.accountRecipientAdmitted === true
            && readEncryptedDataKeyEnvelopeV1Tag(envelope) === ENCRYPTED_DATA_KEY_OTHER_TAG));
}

/** Persisted metadata projects known fields, but keeps the same mode and revision checks. */
export function artifactStoredProvenanceMatchesAccountMode(params: ArtifactProvenanceModeParams): boolean {
    return provenanceMatchesAccountMode(params, ArtifactPrivateRevisionMetadataV1StoredSchema,
        envelope => readEncryptedDataKeyEnvelopeV1Tag(envelope) !== null);
}

function provenanceMatchesAccountMode(params: ArtifactProvenanceModeParams & Readonly<{ actorAccountId?: string }>,
    schema: typeof ArtifactPrivateRevisionMetadataV1Schema, isAdmittedEnvelope: (bytes: Uint8Array) => boolean): boolean {
    if (params.mode === "plain") {
        if (params.provenanceDataEncryptionKey != null) return false;
        if (params.provenance == null) return true;
        const version = readBoundPlainArtifactProvenance(params, decodePlainArtifactStoredContent(params.provenance), schema);
        return version !== null && (params.actorAccountId === undefined
            || plainArtifactAttributionMatchesWriter(params.actorAccountId, version.provenance));
    }
    if (params.provenanceDataEncryptionKey != null && !isAdmittedEnvelope(params.provenanceDataEncryptionKey)) return false;
    return params.provenance == null || (params.provenanceDataEncryptionKey != null
        && readSessionDataKeyBundleV0(params.provenance).status === "ready");
}

function plainArtifactAttributionMatchesWriter(
    actorAccountId: string,
    facts: Partial<Pick<ArtifactPrivateRevisionMetadataV1['provenance'], 'savedBy' | 'checks'>>,
): boolean {
    return (!facts.savedBy || facts.savedBy.accountId === actorAccountId)
        && (!facts.checks || facts.checks.by.accountId === actorAccountId);
}

function readBoundPlainArtifactProvenance(
    params: Pick<ArtifactProvenanceModeParams, 'artifactId' | 'bodyVersion'>,
    value: unknown,
    schema: typeof ArtifactPrivateRevisionMetadataV1Schema,
): ArtifactPrivateRevisionMetadataV1 | null {
    const parsed = schema.safeParse(value);
    return parsed.success && parsed.data.artifactId === params.artifactId && parsed.data.bodyVersion === params.bodyVersion
        ? parsed.data : null;
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy;
}

/** Retain the released Account path and bind Team-owned bytes to the stable Team. */
export function artifactStoragePath(owner: ArtifactStorageOwner, artifactId: string, ...contentPath: string[]): string[] {
    const principal = owner.owner;
    const namespace = principal
        ? principal.kind === "team" ? ["team", principal.teamId] : [principal.accountId]
        : [owner.accountId];
    return ["storage", "artifact", ...namespace, artifactId, ...contentPath, "v1"];
}

function isPlainStoredContent(bytes: Uint8Array): boolean {
    return isPlainArtifactStoredContent(bytes);
}

export function isPlainArtifactDataKeyBytes(bytes: Uint8Array): boolean {
    return isPlainArtifactDataKeyMarker(privacyKit.encodeBase64(copyBytes(bytes)));
}

export function artifactDataKeyMatchesAccountMode(params: Readonly<{
    mode: EffectiveAccountEncryptionMode;
    dataEncryptionKey: Uint8Array;
}>): boolean {
    return (params.mode === "plain")
        === isPlainArtifactDataKeyBytes(params.dataEncryptionKey);
}

export function artifactStoredContentMatchesAccountMode(params: Readonly<{
    mode: EffectiveAccountEncryptionMode;
    header: Uint8Array;
    body: Uint8Array;
    dataEncryptionKey: Uint8Array;
    kind?: string | null;
    /** Internal authority supplied by the Home's Account recipient sealer. */
    homeSealedArtifact?: true;
    /** Set only after recipient admission or when comparing an exact retained owner envelope. */
    accountRecipientAdmitted?: boolean;
}>): boolean {
    const plain = isPlainArtifactDataKeyBytes(params.dataEncryptionKey);
    if ((params.mode === "plain") !== plain) return false;
    if (plain) {
        return plain
            && isPlainStoredContent(params.header)
            && isPlainStoredContent(params.body);
    }
    {
        const ownerTag = readEncryptedDataKeyEnvelopeV1Tag(params.dataEncryptionKey);
        const kind = readArtifactKindFromHintV1(decodeArtifactKindV1(params.kind).kindHint);
        const homeSealedArtifact = params.homeSealedArtifact === true
            && ownerTag === ENCRYPTED_DATA_KEY_OTHER_TAG
            && (kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1 || kind === APPROVAL_ARTIFACT_KINDS_V1.builtIn);
        const currentAccount = ownerTag === ENCRYPTED_DATA_KEY_OTHER_TAG && params.accountRecipientAdmitted === true;
        if (ownerTag !== ENCRYPTED_DATA_KEY_LEGACY_TAG && ownerTag !== ENCRYPTED_DATA_KEY_SELF_TAG && !homeSealedArtifact && !currentAccount) return false;
    }
    return !isPlainStoredContent(params.header) && !isPlainStoredContent(params.body);
}

export function artifactUpdateMatchesStoredMode(params: Readonly<{
    dataEncryptionKey: Uint8Array;
    header?: Uint8Array;
    body?: Uint8Array;
}>): boolean {
    if (isPlainArtifactDataKeyBytes(params.dataEncryptionKey)) {
        return (!params.header || isPlainStoredContent(params.header))
            && (!params.body || isPlainStoredContent(params.body));
    }
    return (!params.header || !isPlainStoredContent(params.header))
        && (!params.body || !isPlainStoredContent(params.body));
}

type PlainArtifactDbWrite = ArtifactStorageOwner & Readonly<{
    artifactId: string;
    field: ArtifactContentField;
    content: Uint8Array;
}>;

export function storePlainArtifactDbBytes(params: PlainArtifactDbWrite): Uint8Array<ArrayBuffer> | null {
    if (!isPlainStoredContent(params.content)) return null;

    if (readEncryptionFeatureEnv(process.env).plainAccountArtifactsAtRest === "none") {
        return copyBytes(params.content);
    }

    return sealPlainArtifactDbBytes(params);
}

function sealPlainArtifactDbBytes(params: PlainArtifactDbWrite): Uint8Array<ArrayBuffer> {
    return sealArtifactDbBytes(artifactStoragePath(params, params.artifactId, params.field), params.content);
}

function sealArtifactDbBytes(path: string[], content: Uint8Array): Uint8Array<ArrayBuffer> {
    const ciphertext = encryptString(path, UTF8_DECODER.decode(content));
    const wrapper = JSON.stringify({
        t: "sealed_v1",
        c: privacyKit.encodeBase64(copyBytes(ciphertext)),
    });
    return UTF8_ENCODER.encode(wrapper);
}

export function readArtifactStoredContentBytes(params: ArtifactStorageOwner & Readonly<{
    artifactId: string;
    mode: EffectiveAccountEncryptionMode;
    field: ArtifactContentField;
    dataEncryptionKey: Uint8Array;
    content: Uint8Array;
}>): Uint8Array<ArrayBuffer> | 'storage_key_unavailable' | null {
    const plain = isPlainArtifactDataKeyBytes(params.dataEncryptionKey);
    if ((params.mode === "plain") !== plain) return null;
    if (!plain) {
        if (isPlainStoredContent(params.content)) return null;
        return copyBytes(params.content);
    }
    if (isPlainStoredContent(params.content)) {
        return copyBytes(params.content);
    }

    try {
        const opened = openArtifactDbSealedBytes(artifactStoragePath(params, params.artifactId, params.field),
            JSON.parse(UTF8_DECODER.decode(params.content)));
        return opened && isPlainStoredContent(opened) ? opened : null;
    } catch (error) {
        return error instanceof ServerSealingKeyUnavailableError ? 'storage_key_unavailable' : null;
    }
}

function openArtifactDbSealedBytes(path: string[], parsed: unknown): Uint8Array<ArrayBuffer> | null {
    const wrapper = ArtifactDbSealedContentV1Schema.safeParse(parsed);
    return wrapper.success ? UTF8_ENCODER.encode(decryptString(path, copyBytes(privacyKit.decodeBase64(wrapper.data.c)))) : null;
}

type ArtifactDesignBuildContentScope = ArtifactStorageOwner & Readonly<{
    artifactId: string; number: number; mode: EffectiveAccountEncryptionMode;
}>;

type ArtifactDesignBuildContentField = 'design-build' | 'design-build-decisions';

function storeArtifactDesignBuildContent(
    scope: ArtifactDesignBuildContentScope, field: ArtifactDesignBuildContentField, content: StoredJsonContentEnvelope,
): Uint8Array<ArrayBuffer> | null {
    if (!isStoredJsonContentEnvelopeModeCompatible(scope.mode, content)) return null;
    const bytes = UTF8_ENCODER.encode(JSON.stringify(content));
    if (scope.mode !== 'plain' || readEncryptionFeatureEnv(process.env).plainAccountArtifactsAtRest === 'none') return bytes;
    return sealArtifactDbBytes(artifactStoragePath(scope, scope.artifactId, field, String(scope.number)), bytes);
}

function openArtifactDesignBuildContent(
    scope: ArtifactDesignBuildContentScope, field: ArtifactDesignBuildContentField, content: Uint8Array,
): StoredJsonContentEnvelope | null {
    try {
        const json: unknown = JSON.parse(UTF8_DECODER.decode(content));
        let envelope = StoredJsonContentEnvelopeSchema.safeParse(json);
        if (!envelope.success && scope.mode === 'plain') {
            const path = artifactStoragePath(scope, scope.artifactId, field, String(scope.number));
            const opened = openArtifactDbSealedBytes(path, json);
            if (!opened) return null;
            envelope = StoredJsonContentEnvelopeSchema.safeParse(JSON.parse(UTF8_DECODER.decode(opened)));
        }
        return envelope.success && isStoredJsonContentEnvelopeModeCompatible(scope.mode, envelope.data) ? envelope.data : null;
    } catch {
        return null;
    }
}

export function storeArtifactDesignBuildManifest(params: ArtifactDesignBuildContentScope & Readonly<{
    manifest: StoredJsonContentEnvelope;
}>): Uint8Array<ArrayBuffer> | null {
    return storeArtifactDesignBuildContent(params, 'design-build', params.manifest);
}

export function openArtifactDesignBuildManifest(params: ArtifactDesignBuildContentScope & Readonly<{
    content: Uint8Array;
}>): StoredJsonContentEnvelope | null {
    return openArtifactDesignBuildContent(params, 'design-build', params.content);
}

export function sealArtifactDesignBuildDecisions(params: ArtifactDesignBuildContentScope & Readonly<{
    decisions: StoredJsonContentEnvelope;
}>): Uint8Array<ArrayBuffer> | null {
    return storeArtifactDesignBuildContent(params, 'design-build-decisions', params.decisions);
}

export function openArtifactDesignBuildDecisions(params: ArtifactDesignBuildContentScope & Readonly<{
    content: Uint8Array;
}>): StoredJsonContentEnvelope | null {
    return openArtifactDesignBuildContent(params, 'design-build-decisions', params.content);
}

export function openArtifactStoredContentBytes(
    params: Parameters<typeof readArtifactStoredContentBytes>[0],
): Uint8Array<ArrayBuffer> | null {
    const read = readArtifactStoredContentBytes(params);
    return read === 'storage_key_unavailable' ? null : read;
}

export function openArtifactStoredContentPair(params: ArtifactStorageOwner & Readonly<{
    artifactId: string;
    mode: EffectiveAccountEncryptionMode;
    dataEncryptionKey: Uint8Array;
    header: Uint8Array;
    body: Uint8Array;
}>): Readonly<{
    header: Uint8Array<ArrayBuffer>;
    body: Uint8Array<ArrayBuffer>;
}> | null {
    const header = openArtifactStoredContentBytes({
        ...params,
        field: "header",
        content: params.header,
    });
    if (!header) return null;
    const body = openArtifactStoredContentBytes({
        ...params,
        field: "body",
        content: params.body,
    });
    return body ? { header, body } : null;
}

/** Open and parse the stored plain envelope once for metadata that will be projected. */
export function openPlainArtifactProvenance(params: ArtifactStorageOwner & Readonly<{
    artifactId: string; bodyVersion: number; dataEncryptionKey: Uint8Array;
    provenanceDataEncryptionKey: Uint8Array | null; content: Uint8Array;
}>) {
    if (params.provenanceDataEncryptionKey !== null) return null;
    const opened = openArtifactStoredContentBytes({ ...params, mode: 'plain', field: 'provenance' });
    if (!opened) return null;
    const raw = decodePlainArtifactStoredContent(opened);
    const metadata = readBoundPlainArtifactProvenance(params, raw, ArtifactPrivateRevisionMetadataV1StoredSchema);
    // Keep the validated envelope's original fields for same-version writes.
    return metadata ? { metadata, raw: raw as { provenance: Record<string, unknown> } } : null;
}

export function replacePlainArtifactVersionChecks(
    owner: ArtifactOwnerV1,
    row: Readonly<{ id: string; bodyVersion: number; dataEncryptionKey: Uint8Array;
        provenance: Uint8Array | null; provenanceDataEncryptionKey: Uint8Array | null }>,
    submitted: Uint8Array,
    actorAccountId: string,
) {
    if (!row.provenance || row.provenanceDataEncryptionKey !== null) return { ok: false, error: 'invalid-params' } as const;
    const binding = { artifactId: row.id, bodyVersion: row.bodyVersion };
    const update = readBoundPlainArtifactProvenance(binding, decodePlainArtifactStoredContent(submitted), ArtifactPrivateRevisionMetadataV1Schema);
    if (!update) return { ok: false, error: 'invalid-params' } as const;
    const current = openPlainArtifactProvenance({
        ...binding, owner, dataEncryptionKey: row.dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: row.provenance,
    });
    if (!current) return { ok: false, error: 'internal' } as const;
    const { checks: _previousChecks, ...unchanged } = current.raw.provenance;
    const { checks } = update.provenance;
    // A title save can carry either the full checks or the same checks from the reader projection.
    if (isDeepStrictEqual(checks, current.metadata.provenance.checks)
        || isDeepStrictEqual(checks, projectArtifactReaderProvenanceV1(current.metadata.provenance).checks)) {
        return { ok: true, provenance: privacyKit.decodeBase64(encodePlainArtifactStoredContent(current.raw)) } as const;
    }
    if (!plainArtifactAttributionMatchesWriter(actorAccountId, { checks })) return { ok: false, error: 'invalid-params' } as const;
    return { ok: true, provenance: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
        ...current.raw, provenance: { ...unchanged, ...(checks === undefined ? {} : { checks }) },
    })) } as const;
}

/** Open server at-rest private metadata and validate its Account mode and revision binding. */
export function openArtifactProvenanceBytes(params: ArtifactStorageOwner & Readonly<{
    artifactId: string; mode: EffectiveAccountEncryptionMode; bodyVersion: number;
    dataEncryptionKey: Uint8Array; provenanceDataEncryptionKey: Uint8Array | null; content: Uint8Array;
}>): Uint8Array<ArrayBuffer> | null {
    const opened = openArtifactStoredContentBytes({ ...params, field: 'provenance' });
    return opened && artifactStoredProvenanceMatchesAccountMode({ ...params, provenance: opened }) ? opened : null;
}


type PlainArtifactTeamTransferFailure = 'e2ee' | 'invalid_stored_content' | 'storage_key_unavailable';
type PlainArtifactTeamTransferPreparation = Readonly<{ ok: true; apply: () => Promise<void> }>
    | Readonly<{ ok: false; artifactId: string; reason: PlainArtifactTeamTransferFailure }>;

/** If the removed file was the head, retain the newest inline revision as the head. */
export function readInlineArtifactTransferHistory<T extends { bodyVersion: number; body: Uint8Array; provenance: Uint8Array | null; blobId: string | null }>(
    row: Omit<T, 'blobId'> & { currentBlobId: string | null; revisions: readonly T[] },
): readonly Omit<T, 'blobId'>[] {
    const inline = row.revisions.filter(revision => revision.blobId === null);
    return row.currentBlobId === null ? [row, ...inline] : inline.sort((a, b) => b.bodyVersion - a.bodyVersion);
}

/** Prepare under Account erasure's existing content fence and apply within that same transaction. */
export async function preparePlainArtifactTeamTransfersInTx(tx: Tx, accountId: string,
    destinations: ReadonlyMap<string, string>,
): Promise<PlainArtifactTeamTransferPreparation> {
    const writes: Array<() => Promise<void>> = [];
    const serverSealed = readEncryptionFeatureEnv(process.env).plainAccountArtifactsAtRest !== 'none';
    for (const ids of portableQueryChunks({ values: [...destinations.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.artifact.findMany({ where: { accountId, id: { in: [...ids] } }, select: {
            id: true, kind: true, account: { select: { encryptionMode: true } },
            header: true, updatedAt: true, dataEncryptionKey: true, provenanceDataEncryptionKey: true,
            body: true, bodyVersion: true, provenance: true, currentBlobId: true,
            revisions: { select: { body: true, bodyVersion: true, provenance: true, blobId: true } },
        } });
        for (const row of rows) {
            const { id: artifactId, updatedAt } = row;
            const refuse = (reason: PlainArtifactTeamTransferFailure) => ({ ok: false as const, artifactId, reason });
            const accountMode = row.account && resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
            if (!isPlainArtifactDataKeyBytes(row.dataEncryptionKey)) {
                return refuse(accountMode?.status === 'ready' && accountMode.mode === 'e2ee'
                    || readEncryptedDataKeyEnvelopeV1Tag(row.dataEncryptionKey) !== null ? 'e2ee' : 'invalid_stored_content');
            }
            // Home-authored Plain deployment kinds are the exception to Account-mode storage.
            if (accountMode?.status !== 'ready' || (accountMode.mode !== 'plain' && !isHostedDeploymentArtifactStoredKind(row.kind))
                || row.provenanceDataEncryptionKey !== null) return refuse('invalid_stored_content');
            const teamId = destinations.get(artifactId)!;
            const owner = { kind: 'team' as const, teamId };
            const openAndReseal = (field: ArtifactContentField, content: Uint8Array, bodyVersion?: number):
                Uint8Array<ArrayBuffer> | 'invalid_stored_content' | 'storage_key_unavailable' => {
                const opened = readArtifactStoredContentBytes({ accountId, artifactId, field, content,
                    mode: 'plain', dataEncryptionKey: row.dataEncryptionKey });
                if (opened === 'storage_key_unavailable' || opened === null) return opened ?? 'invalid_stored_content';
                if (bodyVersion !== undefined && !artifactStoredProvenanceMatchesAccountMode({
                    mode: 'plain', artifactId, bodyVersion, provenance: opened, provenanceDataEncryptionKey: null,
                })) return 'invalid_stored_content';
                // Preserve past sealing when the default for new writes has since changed.
                return serverSealed || !isPlainStoredContent(content)
                    ? sealPlainArtifactDbBytes({ owner, artifactId, field, content: opened }) : opened;
            };
            const header = openAndReseal('header', row.header);
            if (typeof header === 'string') return refuse(header);
            const revisions = [];
            for (const revision of readInlineArtifactTransferHistory(row)) {
                const { bodyVersion } = revision;
                const body = openAndReseal('body', revision.body);
                if (typeof body === 'string') return refuse(body);
                const provenance = revision.provenance === null ? null : openAndReseal('provenance', revision.provenance, bodyVersion);
                if (typeof provenance === 'string') return refuse(provenance);
                revisions.push({ bodyVersion, body, provenance });
            }
            const [head, ...history] = revisions;
            if (!head) return refuse('invalid_stored_content');
            writes.push(async () => {
                await eraseArtifactBlobRevisionsForTeamTransferInTx(tx, artifactId, row.bodyVersion, head.bodyVersion);
                await tx.artifact.update({ where: { id: artifactId, accountId }, data: {
                    accountId: null, ownerTeamId: teamId, teamEncryptionMode: 'plain',
                    header, body: head.body, provenance: head.provenance, updatedAt,
                    ...(row.currentBlobId !== null ? { bodyVersion: head.bodyVersion, currentBlobId: null, lastUpdateOperation: null } : {}),
                } });
                for (const { bodyVersion, ...data } of history) {
                    await tx.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId, bodyVersion } }, data });
                }
            });
        }
    }
    return { ok: true, apply: async () => { for (const write of writes) await write(); } };
}

/** The chosen head is stored on the parent. Blob files and their inventory rows are erased by the Account owner. */
export async function eraseArtifactBlobRevisionsForTeamTransferInTx(
    tx: Tx, artifactId: string, previousHeadBodyVersion: number, headBodyVersion: number,
): Promise<void> {
    const erased = await tx.artifactRevision.findMany({
        where: { artifactId, blobId: { not: null }, bodyVersion: { not: headBodyVersion } },
        select: { bodyVersion: true },
    });
    const versions = erased.map(row => row.bodyVersion);
    if (previousHeadBodyVersion !== headBodyVersion) versions.push(previousHeadBodyVersion);
    for (const chunk of portableQueryChunks({ values: versions, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.artifactRevisionAcceptance.deleteMany({ where: { artifactId, bodyVersion: { in: [...chunk] } } });
    }
    await tx.artifactRevision.deleteMany({ where: { artifactId, OR: [{ blobId: { not: null } }, { bodyVersion: headBodyVersion }] } });
}
