import {
    parseTeamCredentialDirectMaterialStoredV1,
    type TeamCredentialDirectMaterialStoredV1,
} from "@happier-dev/protocol/teams/credentials/directMaterialV1";

import {
    decodeSensitiveContentFromAtRestStorage,
    encodeSensitiveContentForAtRestStorage,
} from "@/app/encryption/sensitiveContentAtRestStorage";

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

type RecipientMaterialKey = Readonly<{
    resourceId: string;
    recipientAccountId: string;
    sourceMemberKey: string;
}>;

function recipientMaterialKeyPath(key: RecipientMaterialKey): string[] {
    return ["storage", "team_credential_recipient_material", key.resourceId, key.recipientAccountId, key.sourceMemberKey, "v1"];
}

export function encodeTeamCredentialRecipientMaterial(
    key: RecipientMaterialKey,
    stored: TeamCredentialDirectMaterialStoredV1,
    env?: NodeJS.ProcessEnv,
): Uint8Array<ArrayBuffer> {
    const json = stored.t === "plain"
        ? encodeSensitiveContentForAtRestStorage({
            contentMode: "plain",
            keyPath: recipientMaterialKeyPath(key),
            content: stored,
            env,
        })
        : JSON.stringify(stored);
    return UTF8_ENCODER.encode(json);
}

export function readLegacyPlainTeamCredentialRecipientMaterial(raw: unknown) {
    return raw && typeof raw === "object" && "t" in raw && raw.t === "plain"
        ? parseTeamCredentialDirectMaterialStoredV1(raw)
        : null;
}

export function decodeTeamCredentialRecipientMaterial(
    key: RecipientMaterialKey & Readonly<{ recipientMode: "plain" | "e2ee" }>,
    value: Uint8Array,
): TeamCredentialDirectMaterialStoredV1 | null {
    try {
        const json = UTF8_DECODER.decode(value);
        const raw: unknown = JSON.parse(json);
        if (key.recipientMode === "e2ee") return parseTeamCredentialDirectMaterialStoredV1(raw);
        return readLegacyPlainTeamCredentialRecipientMaterial(raw) ?? decodeSensitiveContentFromAtRestStorage({
            keyPath: recipientMaterialKeyPath(key),
            value: json,
            contentSchema: { parse: parseTeamCredentialDirectMaterialStoredV1 },
        });
    } catch {
        return null;
    }
}
