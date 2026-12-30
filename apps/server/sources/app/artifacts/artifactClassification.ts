import * as privacyKit from 'privacy-kit';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { ArtifactCoarseKindV1Schema, ArtifactStoredKindV1Schema, encodeArtifactKindV1, tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    APPROVAL_ARTIFACT_KINDS_V1, ApprovalArtifactQueryHintsV1Schema, deriveApprovalArtifactQueryHintsV1,
    type ApprovalArtifactQueryHintsV1,
} from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { getDbProviderFromEnv } from '@/storage/db';

export const approvalStoredKinds = ArtifactCoarseKindV1Schema.options.flatMap(kind =>
    Object.values(APPROVAL_ARTIFACT_KINDS_V1).map(kindHint => encodeArtifactKindV1({ kind, kindHint })));
export const approvalStoredKindPrefixes = ArtifactCoarseKindV1Schema.options.map(kind =>
    encodeArtifactKindV1({ kind, kindHint: `${APPROVAL_ARTIFACT_KINDS_V1.builtIn}#` }));

export function isApprovalStoredKind(kind: string | null | undefined): boolean {
    return kind != null && (approvalStoredKinds.includes(kind) || approvalStoredKindPrefixes.some(prefix =>
        kind.length > prefix.length && kind.startsWith(prefix)));
}

/** Plain writers already expose the header; opaque writers supply their search hint. */
export function artifactWriteKind(header: Uint8Array, plain: boolean, kind?: string,
    approvalHints: Readonly<{ approvalState?: unknown; approvalSessionId?: unknown }> = {}): ({ kind: string | null } & ApprovalArtifactQueryHintsV1) | null {
    if (kind !== undefined && !ArtifactStoredKindV1Schema.safeParse(kind).success) return null;
    const hints = ApprovalArtifactQueryHintsV1Schema.safeParse({ approvalState: approvalHints.approvalState ?? null,
        approvalSessionId: approvalHints.approvalSessionId ?? null });
    if (!hints.success) return null;
    let storedKind = kind ?? null;
    let approval = hints.data;
    if (plain) {
        const value: unknown = decodePlainArtifactStoredContent(privacyKit.encodeBase64(new Uint8Array(header)));
        approval = { approvalState: null, approvalSessionId: null };
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const privateHeader = value as Record<string, unknown>;
            storedKind = tryDeriveArtifactStoredKindV1(privateHeader) ?? null;
            approval = deriveApprovalArtifactQueryHintsV1(privateHeader);
        }
    }
    // MySQL Session.id and this optional relationship are VARCHAR(191). A longer
    // private reference cannot identify a live MySQL Session and must not reject content.
    const approvalSessionId = getDbProviderFromEnv(process.env, 'postgres') === 'mysql'
        && approval.approvalSessionId !== null && Array.from(approval.approvalSessionId).length > 191
        ? null : approval.approvalSessionId;
    return { kind: storedKind, approvalState: approval.approvalState, approvalSessionId };
}

type PluginArtifactOwner = Readonly<{
    accountId: string;
    pluginId: string;
}>;

type ArtifactClassificationRelations = Readonly<{
    pluginUiArtifact: Readonly<{ release: PluginArtifactOwner }> | null;
    packageAssetRelease: PluginArtifactOwner | null;
}>;

export type ArtifactClassification =
    | Readonly<{ kind: "ordinary" }>
    | Readonly<{ kind: "plugin"; pluginId: string }>
    | Readonly<{ kind: "invalid" }>;

/**
 * Generic Artifact APIs must see only independently owned Account Artifacts.
 * Plugin-owned artifacts are admitted only by their qualified Availability owner.
 */
export const artifactOrdinaryWhere = Object.freeze({
    pluginUiArtifact: { is: null },
    packageAssetRelease: { is: null },
});

/** Retiring rows keep physical-byte custody, but are unavailable to all live readers and writers. */
export const artifactVisibleWhere = Object.freeze({ ...artifactOrdinaryWhere, deletedAt: null });

/** Revision trimming is available for the owner of an admitted, ordinary browser Artifact. */
export function viewerMayTrimArtifactRevisions(canDelete: boolean, kindHint: string | null | undefined): boolean {
    return canDelete && getArtifactKindPolicyV1(kindHint).browserListed;
}

/** SQL projection of the same classification for byte aggregates that cannot hydrate content. */
export function artifactOrdinarySqlPredicate(mysql: boolean): string {
    const quote = (name: string) => mysql ? `\`${name}\`` : `"${name}"`;
    return `NOT EXISTS (SELECT 1 FROM ${quote("AccountPluginUiArtifact")} ui WHERE ui.${quote("artifactId")} = a.${quote("id")})
        AND NOT EXISTS (SELECT 1 FROM ${quote("AccountPluginRelease")} pr WHERE pr.${quote("packageAssetArtifactId")} = a.${quote("id")})`;
}

export function artifactClassificationFromRelations(
    relations: ArtifactClassificationRelations,
    expectedAccountId?: string,
): ArtifactClassification {
    const uiLink = relations.pluginUiArtifact ?? null;
    const uiOwner = uiLink?.release ?? null;
    const packageOwner = relations.packageAssetRelease ?? null;
    if ((uiLink !== null && uiOwner === null) || (relations.packageAssetRelease != null && packageOwner === null)) {
        return { kind: "invalid" };
    }
    if (uiOwner && packageOwner) return { kind: "invalid" };

    const owner = uiOwner ?? packageOwner;
    if (!owner) return { kind: "ordinary" };
    if (
        !owner.accountId
        || !owner.pluginId
        || (expectedAccountId !== undefined && owner.accountId !== expectedAccountId)
    ) {
        return { kind: "invalid" };
    }
    return { kind: "plugin", pluginId: owner.pluginId };
}
