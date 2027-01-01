import { stripArtifactVersionDetailsFromHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHeaderRestorationV1';
import { isDeepStrictEqual } from "node:util";
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, isPlainArtifactDataKeyMarker, isPlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1, joinPlainArtifactRevisionFrameV1,
    readArtifactManagerFactsV1, readArtifactRevisionDetailsFrameV1, readBoundPlainArtifactRevisionFrameV1, type ArtifactRevisionDetailsFrameV1,
    type PlainArtifactRevisionFrameV1,
} from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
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

type ArtifactProvenanceModeParams = Readonly<{
    mode: EffectiveAccountEncryptionMode; artifactId: string; bodyVersion: number;
    provenance: Uint8Array | null | undefined; provenanceDataEncryptionKey: Uint8Array | null | undefined;
}>;

export function artifactProvenanceMatchesAccountMode(params: ArtifactProvenanceModeParams & Readonly<{
    accountRecipientAdmitted?: boolean;
}>): boolean {
    const key = params.provenanceDataEncryptionKey;
    if (key && !isLegacyEncryptedDataKeyEnvelopeV1(key) && !(params.accountRecipientAdmitted === true
        && readEncryptedDataKeyEnvelopeV1Tag(key) === ENCRYPTED_DATA_KEY_OTHER_TAG)) return false;
    return artifactStoredProvenanceMatchesAccountMode(params);
}

export function artifactStoredProvenanceMatchesAccountMode(params: ArtifactProvenanceModeParams): boolean {
    const key = params.provenanceDataEncryptionKey;
    if (key && (params.mode === 'plain' || readEncryptedDataKeyEnvelopeV1Tag(key) === null)) return false;
    if (params.provenance == null) return true;
    const frame = readArtifactRevisionDetailsFrameV1(params);
    return frame !== undefined && frameMatchesMode(params, frame) && (params.mode === 'plain' || !frame.managers || !!key);
}

function frameMatchesMode(binding: Pick<ArtifactProvenanceModeParams, 'mode' | 'artifactId' | 'bodyVersion'>,
    frame: ArtifactRevisionDetailsFrameV1): boolean {
    if (binding.mode === 'plain') return readBoundPlainArtifactRevisionFrameV1(binding, frame) !== undefined;
    try {
        return [frame.managers, frame.readers].every(part => !part || (part.t === 'encrypted'
            && readSessionDataKeyBundleV0(privacyKit.decodeBase64(part.c)).status === 'ready'));
    } catch {
        return false;
    }
}

function plainArtifactAttributionMatchesWriter(
    actorAccountId: string,
    { savedBy, checks, skillCreator }: Pick<ArtifactRevisionProvenanceV1, 'savedBy' | 'checks' | 'skillCreator'>,
): boolean {
    return [savedBy, checks?.by, skillCreator].every(author => !author || author.accountId === actorAccountId);
}

export function artifactRevisionFrameBytes(mode: EffectiveAccountEncryptionMode, frame: ArtifactRevisionDetailsFrameV1) {
    return frame.managers || frame.readers ? privacyKit.decodeBase64(encodeArtifactRevisionDetailsFrameV1(mode, definedFacts(frame))) : null;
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

/** Plain headers are frequently sent to other audiences; file the location only in version details. */
export function stripPlainArtifactHeaderLocation(bytes: Uint8Array): Uint8Array {
    const header = decodePlainArtifactStoredContent(bytes);
    if (!header || typeof header !== 'object' || Array.isArray(header)
        || !('returned' in header || 'projectKey' in header || 'projectSourceId' in header)) return bytes;
    return privacyKit.decodeBase64(encodePlainArtifactStoredContent(stripArtifactVersionDetailsFromHeaderV1(header)));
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

/**
 * The version details one save stores. The writer's own part is admitted; a managers' part the writer didn't or may not
 * send stays the current one, untouched, with the version that sealed it.
 */
export function prepareArtifactRevisionDetailsWrite(input: ArtifactStorageOwner & Readonly<{
    mode: EffectiveAccountEncryptionMode; artifactId: string; bodyVersion: number; dataEncryptionKey: Uint8Array;
    actorAccountId: string; sameVersion: boolean; mayWriteManagers: boolean;
    submitted?: Uint8Array; stored: Uint8Array | null;
}>): { ok: true; provenance: Uint8Array<ArrayBuffer> | null } | { ok: false; error: 'invalid-params' | 'internal' } {
    const submitted = input.submitted && readArtifactRevisionDetailsFrameV1({ mode: input.mode, provenance: input.submitted });
    if (input.submitted && (!submitted || submitted.managers?.from !== undefined || !frameMatchesMode(input, submitted))) {
        return { ok: false, error: 'invalid-params' };
    }
    const opened = input.stored
        ? readArtifactStoredContentBytes({ ...input, field: 'provenance', content: input.stored }) : null;
    if (opened === 'storage_key_unavailable') return { ok: false, error: 'internal' };
    const storedVersion = input.sameVersion ? input.bodyVersion : input.bodyVersion - 1;
    const stored = readArtifactRevisionDetailsFrameV1({ mode: input.mode, provenance: opened });
    const sentManagers = input.mayWriteManagers ? submitted?.managers : undefined;

    if (input.mode === 'e2ee') {
        return { ok: true, provenance: artifactRevisionFrameBytes(input.mode, {
            managers: sentManagers ?? keepManagers(stored?.managers, storedVersion, input.sameVersion),
            readers: submitted?.readers ?? (input.sameVersion ? stored?.readers : undefined),
        }) };
    }

    const current = stored && readBoundPlainArtifactRevisionFrameV1({ artifactId: input.artifactId, bodyVersion: storedVersion }, stored);
    const keptManagers = keepManagers(current?.managers, storedVersion, input.sameVersion);
    if (!submitted) return { ok: true, provenance: artifactRevisionFrameBytes(input.mode, { managers: keptManagers }) };
    const plain = readBoundPlainArtifactRevisionFrameV1(input, submitted);
    const facts = plain && joinPlainArtifactRevisionFrameV1(plain);
    if (!facts) return { ok: false, error: 'invalid-params' };
    const currentReaders = current?.readers?.v.facts;
    // Split again: a private Project never stays in the part every reader receives.
    const split = buildPlainArtifactRevisionFrameV1({ ...input, provenance: facts, writeManagers: sentManagers !== undefined });
    const readers = split.readers?.v.facts;
    const managers = split.managers?.v.facts;
    const currentManagers = current?.managers && readArtifactManagerFactsV1(current.managers);

    if (!input.sameVersion) {
        const sameCreator = readers?.skillCreator !== undefined && isDeepStrictEqual(readers.skillCreator, currentReaders?.skillCreator);
        if (!plainArtifactAttributionMatchesWriter(input.actorAccountId, {
            savedBy: readers?.savedBy, checks: readers?.checks, skillCreator: sameCreator ? undefined : readers?.skillCreator,
        })) return { ok: false, error: 'invalid-params' };
        // The Session that made a skill is recorded once; a later save can't name another one for the same creator.
        const { skillCreatorSession, ...sentFacts } = managers ?? {};
        const creatorSession = sameCreator ? currentManagers?.skillCreatorSession : skillCreatorSession;
        return { ok: true, provenance: artifactRevisionFrameBytes(input.mode, {
            managers: managers ? managersPart(input, { ...sentFacts,
                ...(creatorSession === undefined ? {} : { skillCreatorSession: creatorSession }) }) : keptManagers,
            readers: split.readers,
        }) };
    }

    // The version stays: who saved it, from where and what it restored don't change with its title.
    const { checks, returned, projectKey, projectSourceId } = readers ?? {};
    const sameChecks = isDeepStrictEqual(checks, currentReaders?.checks);
    if (!sameChecks && !plainArtifactAttributionMatchesWriter(input.actorAccountId, { checks })) return { ok: false, error: 'invalid-params' };
    const readerFacts = { ...currentReaders };
    if (!sameChecks) readerFacts.checks = checks;
    if (returned !== undefined) readerFacts.returned = returned;
    if (submitted.readers || managers) Object.assign(readerFacts, { projectKey, projectSourceId });
    const { projectKey: _key, projectSourceId: _source, checksSession: currentChecksSession, ...versionFacts } = currentManagers ?? {};
    return { ok: true, provenance: artifactRevisionFrameBytes(input.mode, {
        managers: managers ? managersPart(input, definedFacts({ ...versionFacts,
            projectKey: managers.projectKey, projectSourceId: managers.projectSourceId,
            checksSession: sameChecks ? currentChecksSession : managers.checksSession })) : keptManagers,
        readers: hasDetailFacts(readerFacts) ? { t: 'plain', v: {
            v: 1, artifactId: input.artifactId, bodyVersion: input.bodyVersion, part: 'readers', facts: definedFacts(readerFacts),
        } } : undefined,
    }) };
}

type PlainManagers = NonNullable<PlainArtifactRevisionFrameV1['managers']>;

function managersPart({ artifactId, bodyVersion }: Readonly<{ artifactId: string; bodyVersion: number }>,
    facts: PlainManagers['v']['facts']): PlainManagers {
    return { t: 'plain', v: { v: 1, artifactId, bodyVersion, part: 'managers', facts } };
}

function keepManagers<T extends { from?: number }>(part: T | undefined, storedVersion: number, sameVersion: boolean): T | undefined {
    return !part || sameVersion || part.from !== undefined ? part : { ...part, from: storedVersion };
}

function definedFacts<T extends object>(facts: T): T {
    return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;
}

function hasDetailFacts(facts?: object): boolean {
    return Object.values(facts ?? {}).some(value => value !== undefined);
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
            type Transferred = Uint8Array<ArrayBuffer> | 'invalid_stored_content' | 'storage_key_unavailable';
            function openAndReseal(field: 'header' | 'body', content: Uint8Array): Transferred;
            /** Details in a form this Home doesn't know go over as absent. */
            function openAndReseal(field: 'provenance', content: Uint8Array, bodyVersion: number): Transferred | null;
            function openAndReseal(field: ArtifactContentField, content: Uint8Array, bodyVersion?: number): Transferred | null {
                const opened = readArtifactStoredContentBytes({ accountId, artifactId, field, content,
                    mode: 'plain', dataEncryptionKey: row.dataEncryptionKey });
                if (opened === 'storage_key_unavailable' || opened === null) return opened ?? 'invalid_stored_content';
                let transferred = opened;
                if (bodyVersion !== undefined) {
                    const frame = readArtifactRevisionDetailsFrameV1({ mode: 'plain', provenance: opened });
                    if (frame === undefined) return null;
                    const details = readBoundPlainArtifactRevisionFrameV1({ artifactId, bodyVersion }, frame);
                    if (!details) return 'invalid_stored_content';
                    if (details.managers) {
                        // The Team's managers don't learn which private Project the person kept it in.
                        const { projectKey: _key, projectSourceId: _source, ...facts } = details.managers.v.facts;
                        const managers = { ...details.managers, v: { ...details.managers.v, facts } };
                        transferred = privacyKit.decodeBase64(encodeArtifactRevisionDetailsFrameV1('plain', { ...details, managers }));
                    }
                }
                // Preserve past sealing when the default for new writes has since changed.
                return serverSealed || !isPlainStoredContent(content)
                    ? sealPlainArtifactDbBytes({ owner, artifactId, field, content: transferred }) : transferred;
            }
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
