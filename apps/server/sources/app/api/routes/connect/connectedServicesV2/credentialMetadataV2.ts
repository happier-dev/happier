import { SealedConnectedServiceCredentialV1Schema, type ConnectedServiceCredentialHealthV1, type SealedConnectedServiceCredentialV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { hasValidCredentialHealth, parseConnectedServiceCredentialHealth } from "../credentialHealthMetadata";
import { isConnectedServiceCredentialRevision } from "../credentials/credentialRevision";

export type ConnectedServiceCredentialMetadataV2 = Readonly<{
    v: 2;
    format: SealedConnectedServiceCredentialV1['format'];
    kind: "oauth" | "token";
    providerEmail?: string | null;
    providerAccountId?: string | null;
    providerOrganizationId?: string | null;
    credentialRevision?: string;
    health?: ConnectedServiceCredentialHealthV1;
}>;

export function isConnectedServiceCredentialMetadataV2(raw: unknown): raw is ConnectedServiceCredentialMetadataV2 {
    if (!raw || typeof raw !== "object") return false;
    const rec = raw as any;
    return rec.v === 2
        && SealedConnectedServiceCredentialV1Schema.shape.format.safeParse(rec.format).success
        && (rec.kind === "oauth" || rec.kind === "token")
        && (rec.credentialRevision === undefined || isConnectedServiceCredentialRevision(rec.credentialRevision))
        && hasValidCredentialHealth(rec.health);
}

export function normalizeConnectedServiceCredentialMetadataV2(
    raw: ConnectedServiceCredentialMetadataV2,
): ConnectedServiceCredentialMetadataV2 {
    return {
        ...raw,
        health: parseConnectedServiceCredentialHealth(raw.health),
    };
}
